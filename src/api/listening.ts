import type { MusicTrack, OperationContext, PluginContext } from '@shiqianjiang/ceru-plugin-sdk'
import { unzlibSync } from 'fflate'
import { ANDROID_USER_AGENT, PERMISSION_KEYS, PLAY_REPORT_URL } from '../constants.js'
import { bytesToBase64, decodeHtmlEntities, ensureHttpsUrl, md5Hex } from '../crypto/hash.js'
import type {
  HubSerializedTrack,
  NormalizedTrackInfo,
  QqListeningChartBar,
  QqListeningProfileCard,
  QqListeningReportState,
  QqScrobbleStatus,
} from '../types.js'
import type { AuthCallContext, QqCatalogApi } from './catalog.js'
import { buildSessionCookie, QqApiError, type QqMusicClient } from './client.js'
import type { QqLibraryApi } from './library.js'
import {
  normalizeQqSong,
  normalizeWriteSongType,
  toMusicTrack,
  toSerializedHubTrack,
} from './normalizer.js'

const PLAY_REPORT_SALT = 'gk2$Lh-&l4#!4iow'
const MAX_PLAY_REPORT_SECONDS = 86_400
const MIN_PLAY_REPORT_SECONDS = 5
const ANDROID_SESSION_TTL_MS = 30 * 60 * 1000
const STORAGE_RECENT_PLAYS_KEY = 'tx.recentPlays.v1'
const MAX_STORED_RECENT_PER_UIN = 80

export interface PlayDurationReportInput {
  songMid: string
  songId: number
  songType?: number
  playedSeconds: number
  audioDurationMs: number
  vkey?: string
  singerId?: number
  coSinger?: string
  trackInfo?: NormalizedTrackInfo | null
  countTrack?: boolean
}

export interface ActiveListeningStateInput {
  songMid: string
  songId: number
  songType?: number
  pauseFlag: boolean
  durationMs: number
  positionMs: number
  trackInfo?: NormalizedTrackInfo | null
}

function getChinaYmd(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .format(new Date())
      .replace(/-/g, '')
  } catch {
    const d = new Date()
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  }
}

function escapeXmlText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeXmlAttr(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function decodeStatGatewayBody(rawBuffer: ArrayBuffer | Uint8Array | unknown): Record<string, any> | null {
  if (rawBuffer && typeof rawBuffer === 'object' && !(rawBuffer instanceof ArrayBuffer) && !ArrayBuffer.isView(rawBuffer)) {
    return rawBuffer as Record<string, any>
  }
  const bytes =
    rawBuffer instanceof Uint8Array
      ? rawBuffer
      : rawBuffer instanceof ArrayBuffer
        ? new Uint8Array(rawBuffer)
        : ArrayBuffer.isView(rawBuffer)
          ? new Uint8Array(rawBuffer.buffer, rawBuffer.byteOffset, rawBuffer.byteLength)
          : null
  if (!bytes || bytes.length === 0) return null

  let jsonBytes: Uint8Array
  if (
    bytes.length > 5 &&
    bytes[0] === 0 &&
    bytes[1] === 0 &&
    bytes[2] === 0 &&
    bytes[3] === 0 &&
    bytes[4] === 0
  ) {
    jsonBytes = unzlibSync(bytes.subarray(5))
  } else {
    jsonBytes = bytes
  }
  const text = new TextDecoder('utf-8').decode(jsonBytes).trim()
  if (!text) return null
  return JSON.parse(text) as Record<string, any>
}

export class QqListeningService {
  private readonly androidSessions = new Map<
    string,
    { uid: string; sid: string; expiresAt: number }
  >()
  private readonly sessionRecentByUin = new Map<string, NormalizedTrackInfo[]>()
  private recentLoadPromise: Promise<void> | null = null
  private recentPersistChain: Promise<void> = Promise.resolve()

  // Tracks same-day reported seconds so UI reflects newly scrobbled duration immediately
  // even during the 5-30s window before Tencent's SoundPowerSvr `todayLT` cache updates.
  private readonly todayTrackerByUin = new Map<
    string,
    { ymd: string; baselineServerSec: number; pendingDeltaSec: number }
  >()

  private sessionReportedCount = 0
  private sessionReportedSeconds = 0
  private lastTrackTitle?: string
  private lastTrackSeconds?: number
  private lastReportedAt?: number
  private lastActiveReportAt?: number
  private lastError?: string

  constructor(
    private readonly ctx: PluginContext,
    private readonly pluginId: string,
    private readonly client: QqMusicClient,
    private readonly catalog: QqCatalogApi,
    private readonly library: QqLibraryApi,
  ) {}

  getScrobbleStatus(enabled: boolean): QqScrobbleStatus {
    return {
      enabled,
      sessionReportedCount: this.sessionReportedCount,
      sessionReportedSeconds: this.sessionReportedSeconds,
      ...(this.lastTrackTitle ? { lastTrackTitle: this.lastTrackTitle } : {}),
      ...(this.lastTrackSeconds ? { lastTrackSeconds: this.lastTrackSeconds } : {}),
      ...(this.lastReportedAt ? { lastReportedAt: this.lastReportedAt } : {}),
      ...(this.lastActiveReportAt ? { lastActiveReportAt: this.lastActiveReportAt } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
    }
  }

  private ensureRecentLoaded(): Promise<void> {
    if (!this.recentLoadPromise) {
      this.recentLoadPromise = (async () => {
        try {
          const saved = (await this.ctx.storage.get(STORAGE_RECENT_PLAYS_KEY)) as {
            byUin?: Record<string, NormalizedTrackInfo[]>
          } | null
          const byUin = saved?.byUin
          if (byUin && typeof byUin === 'object') {
            for (const [uin, list] of Object.entries(byUin)) {
              if (!Array.isArray(list) || !uin) continue
              const existing = this.sessionRecentByUin.get(uin) || []
              const seen = new Set<string>()
              const merged: NormalizedTrackInfo[] = []
              for (const item of [...existing, ...list]) {
                if (!item?.songMid || seen.has(item.songMid)) continue
                seen.add(item.songMid)
                merged.push(item)
              }
              this.sessionRecentByUin.set(uin, merged.slice(0, MAX_STORED_RECENT_PER_UIN))
            }
          }
        } catch {
          // Non-fatal on fresh storage
        }
      })()
    }
    return this.recentLoadPromise
  }

  private schedulePersistRecent(): void {
    this.recentPersistChain = this.recentPersistChain
      .then(async () => {
        const byUin: Record<string, NormalizedTrackInfo[]> = {}
        for (const [uin, list] of this.sessionRecentByUin.entries()) {
          if (uin && list.length > 0) {
            byUin[uin] = list.slice(0, MAX_STORED_RECENT_PER_UIN)
          }
        }
        await this.ctx.storage.set(STORAGE_RECENT_PLAYS_KEY, { byUin } as any)
      })
      .catch(() => {})
  }

  recordLocalRecentTrack(uin: string, info: NormalizedTrackInfo): void {
    const cleanUin = String(uin || '').replace(/^o+/i, '').trim()
    if (!cleanUin || !info.songMid) return
    const current = this.sessionRecentByUin.get(cleanUin) || []
    this.sessionRecentByUin.set(
      cleanUin,
      [info, ...current.filter((item) => item.songMid !== info.songMid)].slice(
        0,
        MAX_STORED_RECENT_PER_UIN,
      ),
    )
    void this.ensureRecentLoaded().then(() => {
      const merged = this.sessionRecentByUin.get(cleanUin) || []
      this.sessionRecentByUin.set(
        cleanUin,
        [info, ...merged.filter((item) => item.songMid !== info.songMid)].slice(
          0,
          MAX_STORED_RECENT_PER_UIN,
        ),
      )
      this.schedulePersistRecent()
    })
  }

  private recordSameDayScrobbleSeconds(cleanUin: string, addedSeconds: number): void {
    if (!cleanUin || addedSeconds <= 0) return
    const ymd = getChinaYmd()
    const cur = this.todayTrackerByUin.get(cleanUin)
    if (!cur || cur.ymd !== ymd) {
      this.todayTrackerByUin.set(cleanUin, {
        ymd,
        baselineServerSec: 0,
        pendingDeltaSec: addedSeconds,
      })
    } else {
      cur.pendingDeltaSec = Math.min(MAX_PLAY_REPORT_SECONDS, cur.pendingDeltaSec + addedSeconds)
    }
  }

  private reconcileTodaySeconds(cleanUin: string, serverTodaySeconds: number): number {
    const clampedServer = Math.min(
      MAX_PLAY_REPORT_SECONDS,
      Math.max(0, Math.round(Number(serverTodaySeconds) || 0)),
    )
    if (!cleanUin) return clampedServer
    const ymd = getChinaYmd()
    const cur = this.todayTrackerByUin.get(cleanUin)
    if (!cur || cur.ymd !== ymd) {
      this.todayTrackerByUin.set(cleanUin, {
        ymd,
        baselineServerSec: clampedServer,
        pendingDeltaSec: 0,
      })
      return clampedServer
    }
    if (clampedServer > cur.baselineServerSec) {
      const absorbed = clampedServer - cur.baselineServerSec
      cur.baselineServerSec = clampedServer
      cur.pendingDeltaSec = Math.max(0, cur.pendingDeltaSec - absorbed)
    }
    return Math.min(MAX_PLAY_REPORT_SECONDS, cur.baselineServerSec + cur.pendingDeltaSec)
  }

  /**
   * Reads QQ Music cloud recent play history overlaid with persisted tracks played in CeruMusic.
   */
  async readMergedHistory(
    auth: AuthCallContext,
    operation: OperationContext,
    limit = 40,
    options?: { accountScoped?: boolean; connectionId?: string },
  ): Promise<MusicTrack[]> {
    await this.ensureRecentLoaded()
    const cleanUin = String(auth.session?.uin || '').replace(/^o+/i, '').trim()
    const localInfos = cleanUin ? this.sessionRecentByUin.get(cleanUin) || [] : []
    const remoteTracks = await this.library
      .getRecentHistoryTracks(limit, auth, operation, options)
      .catch((err: unknown) => {
        if (localInfos.length > 0) return [] as MusicTrack[]
        throw err
      })

    if (localInfos.length === 0) return remoteTracks

    const seen = new Set<string>()
    const merged: MusicTrack[] = []
    for (const info of localInfos) {
      if (seen.has(info.songMid)) continue
      seen.add(info.songMid)
      merged.push(
        toMusicTrack(this.pluginId, info, {
          accountScoped: options?.accountScoped,
          connectionId: options?.connectionId,
        }),
      )
    }
    for (const track of remoteTracks) {
      if (seen.has(track.ref.id)) continue
      seen.add(track.ref.id)
      merged.push(track)
    }
    return merged.slice(0, Math.max(1, limit))
  }

  private async ensureAndroidSession(
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<{ uid: string; sid: string }> {
    const session = auth.session
    const cleanUin = String(session?.uin || '').replace(/^o+/i, '').trim()
    if (!cleanUin) return { uid: '', sid: '' }

    const cached = this.androidSessions.get(cleanUin)
    if (cached && cached.expiresAt > Date.now()) {
      return { uid: cached.uid, sid: cached.sid }
    }

    try {
      const data = await this.client.rpc<any>(
        {
          module: 'music.getSession.session',
          method: 'GetSession',
          param: {
            uid: '',
            vkey: 0,
            caller: 0,
          },
        },
        {
          platform: 'android',
          session,
          credential: auth.credential,
          operation,
          timeoutMs: 8000,
        },
      )
      const uid = String(data?.session?.uid || '').trim()
      const sid = String(data?.session?.sid || '').trim()
      this.androidSessions.set(cleanUin, {
        uid,
        sid,
        expiresAt: Date.now() + ANDROID_SESSION_TTL_MS,
      })
      return { uid, sid }
    } catch {
      return { uid: '', sid: '' }
    }
  }

  /**
   * Publishes active listening state (`music.richFlag.listening.ListeningMusicReport`) to `u.y.qq.com`
   * so QQ Music cloud knows the account is actively playing / pausing this track across devices.
   */
  async reportActiveListeningState(
    input: ActiveListeningStateInput,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<boolean> {
    const session = auth.session
    if (!session?.uin || !session.musickey) return false
    const songMid = String(input.songMid || '').trim()
    const songId = Math.max(0, Math.floor(Number(input.songId) || 0))
    if (!songMid || songMid.length > 128) return false

    const cleanUin = String(session.uin).replace(/^o+/i, '').trim()
    if (input.trackInfo && cleanUin) {
      this.recordLocalRecentTrack(cleanUin, input.trackInfo)
    }

    const durationMs = Math.max(0, Math.round(Number(input.durationMs) || 0))
    const positionMs =
      durationMs > 0
        ? Math.min(durationMs, Math.max(0, Math.round(Number(input.positionMs) || 0)))
        : 0
    const remainingMs = Math.max(0, durationMs - positionMs)

    try {
      const data = await this.client.rpc<any>(
        {
          module: 'music.richFlag.listening',
          method: 'ListeningMusicReport',
          param: {
            songmid: songMid,
            songtype: normalizeWriteSongType(input.songType),
            pauseFlag: Boolean(input.pauseFlag),
            remainingTime: remainingMs,
            songPlayTime: durationMs,
            songid: songId,
            speed: 1.0,
            icon2: 0,
          },
        },
        {
          platform: 'android',
          signed: true,
          preserveBool: true,
          session,
          credential: auth.credential,
          operation,
          timeoutMs: 8000,
        },
      )
      const ok = Number(data?.code ?? 0) === 0
      if (ok) {
        this.lastActiveReportAt = Date.now()
      }
      return ok
    } catch {
      return false
    }
  }

  /**
   * Reports real listened track duration to QQ Music's official Android stat gateway (`stat6.y.qq.com/android/fcgi-bin/imusic_tj`)
   * so QQ Music SoundPower daily listening time (`todayLT`), rankings, and Listening Reports stay synchronized.
   *
   * IMPORTANT: Never pass `credential: auth.credential` to `stat6.y.qq.com` because CeruMusic's vault
   * binds `auth.credential` exclusively to `https://u.y.qq.com` (`AccountController.authorizeRequest`).
   * `stat6.y.qq.com` authenticates via `headers.Cookie` + XML `<qq>` & `<authst>`.
   */
  async reportPlayDuration(
    input: PlayDurationReportInput,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<boolean> {
    const session = auth.session
    if (!session?.uin || !session.musickey) return false

    const songId = Math.floor(Number(input.songId) || 0)
    const playedSeconds = Math.min(
      MAX_PLAY_REPORT_SECONDS,
      Math.max(0, Math.round(Number(input.playedSeconds) || 0)),
    )
    if (songId <= 0 || playedSeconds < MIN_PLAY_REPORT_SECONDS) return false

    await this.client.ensurePermission(PERMISSION_KEYS.NETWORK, operation, true)
    const cleanUin = String(session.uin).replace(/^o+/i, '').trim()
    if (!cleanUin || cleanUin === '0') return false

    if (input.trackInfo) {
      this.recordLocalRecentTrack(cleanUin, input.trackInfo)
    }

    const androidSession = await this.ensureAndroidSession(auth, operation)
    const deviceIds = this.client.getAndroidDeviceIds()
    const optime = Math.floor(Date.now() / 1000)
    const loginType = session.loginType || (session.musickey.startsWith('W_X') ? 1 : 2)

    const timekey = md5Hex(
      `${optime}${playedSeconds}${cleanUin}${PLAY_REPORT_SALT}`,
    ).toUpperCase()
    const playedMs = playedSeconds * 1000
    const audioDurationMs = Math.max(playedMs, Math.round(Number(input.audioDurationMs) || playedMs))
    const scenePayload = JSON.stringify({
      screen_on: 1,
      app_in: 1,
      app_time: playedSeconds,
      playpage_time: Math.floor((playedSeconds * 2) / 5),
    })
    const sceneB64 = bytesToBase64(new TextEncoder().encode(scenePayload))

    const vkey = String(input.vkey || '').slice(0, 4096)
    const coSinger = String(input.coSinger || '').slice(0, 256)
    const singerId = Math.max(0, Math.floor(Number(input.singerId) || 0))
    const songType = normalizeWriteSongType(input.songType)

    const commFields: [string, string][] = [
      ['ct', '11'],
      ['cv', '20090008'],
      ['v', '20090008'],
      ['chid', '10003505'],
      ['qq', cleanUin],
      ['authst', session.musickey],
      ['tmeAppID', 'qqmusic'],
      ['tmeLoginType', String(loginType)],
      ['traceid', `10002_${cleanUin}_${optime}`],
      ['QIMEI36', deviceIds.qimei36],
      ['OpenUDID', deviceIds.openUdid],
      ['udid', deviceIds.openUdid],
      ...(androidSession.uid ? ([['uid', androidSession.uid]] as [string, string][]) : []),
      ['OpenUDID2', deviceIds.guid],
      ...(androidSession.sid ? ([['sid', androidSession.sid]] as [string, string][]) : []),
      ['aid', deviceIds.openUdid.slice(0, 16)],
      ['os_ver', '14'],
      ['phonetype', 'CeruDesktop'],
    ]

    const itemAttrs: [string, string][] = [
      ['cmd', '1'],
      ['optime', String(optime)],
      ['nettype', '1030'],
      ['QQ', cleanUin],
      ['uid', androidSession.uid],
      ['os', '14'],
      ['model', 'CeruDesktop'],
      ['version', '20.9.0.8'],
      ['songtype', String(songType)],
      ['playtype', '5'],
      ['from', '8,'],
      ['openstore', '0'],
      ['crytype', '2'],
      ['paytype', '1'],
      ['hijackflag', '1001'],
      ['desktoplyric', '0'],
      ['playdevice', '0'],
      ['playlist_mode', '0'],
      ['outdev', '0'],
      ['url', '16'],
      ['playmode', '1'],
      ['repeat_times', '-1'],
      ['string25', 'free'],
      ['string26', 'n'],
      ['string29', '0'],
      ['supersound', '5'],
      ['cdn', ''],
      ['cdnip', ''],
      ['hasFirstBuffer', '3'],
      ['filetype', '4'],
      ['err', '0'],
      ['time2', '161'],
      ['issoftdecode', '1'],
      ['component_type', '-1'],
      ['wait_time', '325'],
      ['player_retry', '0'],
      ['audiotime', String(audioDurationMs)],
      ['timekey', timekey],
      ['co_singer', coSinger],
      ['vkey', vkey],
      ['time', String(playedSeconds)],
      ['play_duration_mi', String(playedMs)],
      ['errcode', ''],
      ['play_speed', '1.0'],
      ['vip_level', '69632'],
      ['audio_effect', '0:0'],
      ['string27', sceneB64],
      ['songid', String(songId)],
      ['singerid', String(singerId)],
      ['fversion', '0'],
      ['buildver', '1'],
    ]

    const commXml = commFields
      .map(([k, v]) => `    <${k}>${escapeXmlText(v)}</${k}>`)
      .join('\r\n')
    const attrXml = itemAttrs
      .map(([k, v]) => `${k}="${escapeXmlAttr(v)}"`)
      .join(' ')
    const xml =
      `<?xml version="1.0" encoding="UTF-8"?>\r\n` +
      `<root>\r\n` +
      `${commXml}\r\n` +
      `    <cid>228</cid>\r\n` +
      `    <item ${attrXml}/>\r\n` +
      `</root>`

    const headers: Record<string, string> = {
      'Content-Type': 'application/xml; charset=utf-8',
      Accept: '*/*',
      'User-Agent': ANDROID_USER_AGENT,
      Cookie: buildSessionCookie(session),
    }

    try {
      const resp = await this.ctx.http.request({
        url: PLAY_REPORT_URL,
        method: 'POST',
        headers,
        body: xml,
        responseType: 'arraybuffer',
        permissionKey: PERMISSION_KEYS.NETWORK,
        operation,
        timeoutMs: 10_000,
      })

      if (resp.status < 200 || resp.status >= 300) {
        this.lastError = `HTTP ${resp.status}`
        this.ctx.log.warn('上报 QQ音乐听歌时长返回非 2xx 状态', { status: resp.status })
        return false
      }

      const decoded = decodeStatGatewayBody(resp.body)
      const code = Number(decoded?.code ?? -1)
      const ok = code === 0
      if (ok) {
        this.lastError = undefined
        if (input.countTrack !== false) {
          this.sessionReportedCount += 1
        }
        this.sessionReportedSeconds += playedSeconds
        this.recordSameDayScrobbleSeconds(cleanUin, playedSeconds)
        if (input.trackInfo?.title) {
          this.lastTrackTitle = input.trackInfo.title
        }
        this.lastTrackSeconds = playedSeconds
        this.lastReportedAt = Date.now()
      } else {
        this.lastError = `网关错误码 ${code}`
        this.ctx.log.warn('上报 QQ音乐听歌时长被网关拒绝', { code, msg: decoded?.msg })
      }
      return ok
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.lastError = message
      this.ctx.log.warn('上报 QQ音乐听歌时长异常', { message })
      throw err
    }
  }

  private normalizeSongList(rawList: unknown): HubSerializedTrack[] {
    if (!Array.isArray(rawList)) return []
    const seen = new Set<string>()
    const out: HubSerializedTrack[] = []
    for (const item of rawList) {
      const info = normalizeQqSong(item?.songInfo || item?.track || item)
      if (!info || seen.has(info.songMid)) continue
      seen.add(info.songMid)
      this.catalog.cacheTrack(info)
      out.push(toSerializedHubTrack(this.pluginId, info))
    }
    return out
  }

  /**
   * Fetches QQ Music cloud Listening Report (`ListenReportSvr`), SoundPower daily listening time (`SoundPowerSvr`),
   * Listening Profile rankings (`UserMusicProfileSvr`), and Cloud Recent Plays (`RecentPlayList`).
   */
  async fetchListeningReport(
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<QqListeningReportState> {
    const session = auth.session
    if (!session?.uin || !session.musickey) {
      throw new QqApiError('AUTH_REQUIRED', '请先登录 QQ音乐账号以查看听歌报告与时长')
    }
    await this.ensureRecentLoaded()
    const cleanUin = String(session.uin).replace(/^o+/i, '').trim()

    const rpcOpts = {
      platform: 'web' as const,
      session,
      credential: auth.credential,
      operation,
      timeoutMs: 12_000,
    }

    const [powerRes, homeRes, overviewRes, profileRes, recentRes] = await Promise.allSettled([
      this.client.rpc<any>(
        {
          module: 'music.soundPower.SoundPowerSvr',
          method: 'QueryLevelDetailPage',
          param: {},
        },
        rpcOpts,
      ),
      this.client.rpc<any>(
        {
          module: 'music.individuation.ListenReportSvr',
          method: 'GetListenReportHome',
          param: {},
        },
        rpcOpts,
      ),
      this.client.rpc<any>(
        {
          module: 'music.individuation.ListenReportSvr',
          method: 'GetOverview',
          param: {},
        },
        rpcOpts,
      ),
      this.client.rpc<any>(
        {
          module: 'music.individuation.UserMusicProfileSvr',
          method: 'GetUserMusicProfileList',
          param: {},
        },
        rpcOpts,
      ),
      this.client.rpc<any>(
        {
          module: 'music.musichallSong.RecentPlayList',
          method: 'GetRecentPlayList',
          param: {
            uin: cleanUin,
            begin: 0,
            num: 40,
          },
        },
        rpcOpts,
      ),
    ])

    const settled = [powerRes, homeRes, overviewRes, profileRes, recentRes]
    for (const item of settled) {
      if (
        item.status === 'rejected' &&
        item.reason instanceof QqApiError &&
        item.reason.code === 'PERMISSION_DENIED'
      ) {
        throw item.reason
      }
    }
    const coreAuthFulfilled = [powerRes, recentRes, homeRes].some((r) => r.status === 'fulfilled')
    if (!coreAuthFulfilled) {
      for (const item of settled) {
        if (
          item.status === 'rejected' &&
          item.reason instanceof QqApiError &&
          (item.reason.code === 'AUTH_EXPIRED' || item.reason.code === 'AUTH_REQUIRED')
        ) {
          throw item.reason
        }
      }
    }
    const rejectedCount = settled.filter((r) => r.status === 'rejected').length
    if (rejectedCount === settled.length) {
      const firstErr = (settled[0] as PromiseRejectedResult).reason
      throw firstErr instanceof Error
        ? firstErr
        : new QqApiError('NETWORK_ERROR', '获取 QQ音乐听歌报告失败，请稍后重试')
    }
    if (rejectedCount > 0) {
      this.client.log('warn', '[listening] QQ音乐听歌报告部分子接口请求失败，已自动降级可用数据', {
        uin: cleanUin,
        rejectedCount,
      })
    }

    const powerData = powerRes.status === 'fulfilled' ? powerRes.value : null
    const homeData = homeRes.status === 'fulfilled' ? homeRes.value : null
    const overviewData = overviewRes.status === 'fulfilled' ? overviewRes.value : null
    const profileData = profileRes.status === 'fulfilled' ? profileRes.value : null
    const recentData = recentRes.status === 'fulfilled' ? recentRes.value : null

    const todayListenSeconds = this.reconcileTodaySeconds(
      cleanUin,
      Number(powerData?.todayLT ?? 0) || 0,
    )
    const powerInfo = powerData?.powerInfo || {}
    const levelName = String(powerInfo.name || (powerInfo.level ? `S${powerInfo.level}` : '')).trim()
    const levelValue = Number(powerInfo.value ?? powerInfo.currentValue ?? 0) || 0
    const nextLevelValue = Number(powerInfo.nextValue ?? 0) || 0
    const medalCount = Number(powerData?.medalNum ?? 0) || 0

    // Note: QQ Music's `ListenReportSvr.GetListenReportHome` returns daily durations in SECONDS
    // inside both `listenTime.listenTimeMin` and `listenTime.durationchart[i].value` (e.g. 7012 = 1h56m52s).
    const reportDate = String(homeData?.reportDate || '').trim()
    const reportListenSeconds =
      homeData?.listenTime?.enable !== false
        ? Math.min(
            MAX_PLAY_REPORT_SECONDS,
            Math.max(0, Math.round(Number(homeData?.listenTime?.listenTimeMin ?? 0) || 0)),
          )
        : 0
    const reportListenMinutes =
      reportListenSeconds > 0
        ? Math.min(1440, Math.max(1, Math.round(reportListenSeconds / 60)))
        : 0
    const overviewListenSeconds = Math.max(
      0,
      Math.round(Number(overviewData?.listenTime?.listenTimeSec ?? 0) || 0),
    )
    const overviewListenCount = Math.max(
      0,
      Number(overviewData?.listenTime?.listenCnt ?? 0) || 0,
    )
    const activeHourRaw = Number(overviewData?.listenTime?.activeHour)
    const activeHour =
      Number.isInteger(activeHourRaw) && activeHourRaw >= 0 && activeHourRaw <= 23
        ? activeHourRaw
        : undefined

    const consecutiveDays = Math.max(0, Number(homeData?.consecutiveDays ?? 0) || 0)
    const totalDays = Math.max(0, Number(homeData?.totalDays ?? 0) || 0)
    const personaName = decodeHtmlEntities(String(homeData?.userInfo?.personaName || '').trim())
    const musicAge =
      homeData?.musicAge?.enable !== false && Number(homeData?.musicAge?.age) > 0
        ? Number(Number(homeData.musicAge.age).toFixed(1))
        : undefined
    const musicMood =
      homeData?.musicMood?.enable !== false
        ? decodeHtmlEntities(String(homeData?.musicMood?.mood || '').trim())
        : ''
    const tasteScore =
      homeData?.tasteDiversitys?.enable !== false && Number(homeData?.tasteDiversitys?.score) > 0
        ? Math.round(Number(homeData.tasteDiversitys.score))
        : undefined
    const topArtistName =
      homeData?.starCloud?.enable !== false
        ? decodeHtmlEntities(String(homeData?.starCloud?.mainNode?.name || '').trim())
        : ''
    const topArtistCover =
      homeData?.starCloud?.enable !== false
        ? ensureHttpsUrl(String(homeData?.starCloud?.mainNode?.cover || '').trim())
        : ''

    const durationChart: QqListeningChartBar[] = Array.isArray(
      homeData?.listenTime?.durationchart,
    )
      ? homeData.listenTime.durationchart
          .map((row: any) => {
            const rawSeconds = Math.min(
              MAX_PLAY_REPORT_SECONDS,
              Math.max(0, Math.round(Number(row?.value ?? 0) || 0)),
            )
            const minutes =
              rawSeconds > 0 ? Math.min(1440, Math.max(1, Math.round(rawSeconds / 60))) : 0
            return {
              label: String(row?.date || row?.label || '').trim(),
              value: minutes,
              seconds: rawSeconds,
            }
          })
          .filter((item: QqListeningChartBar) => Boolean(item.label))
          .slice(-10)
      : []

    const monthlyChart: QqListeningChartBar[] =
      overviewData?.bar && typeof overviewData.bar === 'object'
        ? Object.entries(overviewData.bar as Record<string, unknown>)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([month, count]) => ({
              label: month.length === 6 ? `${month.slice(4)}月` : month,
              value: Math.max(0, Number(count) || 0),
            }))
            .slice(-8)
        : []

    // Merge persisted CeruMusic plays ahead of cloud RecentPlayList
    const localRecent = (this.sessionRecentByUin.get(cleanUin) || []).map((info) =>
      toSerializedHubTrack(this.pluginId, info),
    )
    const cloudRecent = this.normalizeSongList(
      recentData?.songlist ?? recentData?.vecPlayRecord ?? [],
    )
    const seenRecent = new Set<string>()
    const recentTracks: HubSerializedTrack[] = []
    for (const track of [...localRecent, ...cloudRecent]) {
      if (seenRecent.has(track.id)) continue
      seenRecent.add(track.id)
      recentTracks.push(track)
    }

    const dayTracks = this.normalizeSongList(
      overviewData?.dayTracks?.length ? overviewData.dayTracks : overviewData?.card?.tracks,
    )
    const weekTracks = this.normalizeSongList(overviewData?.weekTracks)
    const monthTracks = this.normalizeSongList(overviewData?.monthTracks)
    const yearTracks = this.normalizeSongList(overviewData?.yearTracks)

    const profileCards: QqListeningProfileCard[] = []
    const rows = Array.isArray(profileData?.rows) ? profileData.rows : []
    rows.forEach((row: any, rowIdx: number) => {
      const rowTitle = decodeHtmlEntities(String(row?.title || '').trim())
      const cards = Array.isArray(row?.cards) ? row.cards : []
      cards.forEach((card: any, cardIdx: number) => {
        const cmd = Number(card?.cmd ?? 0) || 0
        const title = decodeHtmlEntities(String(card?.title || '').trim())
        const idList = Array.isArray(card?.idList) ? card.idList : []
        const url = String(card?.url || '').trim()
        if (cmd <= 0 || !title || url || idList.length === 0) return
        profileCards.push({
          id: `${rowIdx}:${cardIdx}:${cmd}`,
          cmd,
          tjReport: String(card?.tj_report || '').trim(),
          title,
          subtitle:
            decodeHtmlEntities(String(card?.subTitle || rowTitle || '').trim()) ||
            `${idList.length} 首歌曲`,
          coverUrl: ensureHttpsUrl(String(card?.cover || '').trim()),
          trackCount: idList.length,
          ...(card?.ext && typeof card.ext === 'object' ? { ext: card.ext } : {}),
        })
      })
    })

    return {
      loaded: true,
      updatedAt: Date.now(),
      todayListenSeconds,
      ...(reportDate ? { reportDate } : {}),
      ...(reportListenSeconds > 0 ? { reportListenSeconds } : {}),
      reportListenMinutes,
      overviewListenSeconds,
      overviewListenCount,
      ...(activeHour !== undefined ? { activeHour } : {}),
      consecutiveDays,
      totalDays,
      ...(levelName ? { levelName } : {}),
      ...(levelValue > 0 ? { levelValue } : {}),
      ...(nextLevelValue > 0 ? { nextLevelValue } : {}),
      ...(medalCount > 0 ? { medalCount } : {}),
      ...(personaName ? { personaName } : {}),
      ...(musicAge !== undefined ? { musicAge } : {}),
      ...(musicMood ? { musicMood } : {}),
      ...(tasteScore !== undefined ? { tasteScore } : {}),
      ...(topArtistName ? { topArtistName } : {}),
      ...(topArtistCover ? { topArtistCover } : {}),
      durationChart,
      monthlyChart,
      recentTracks,
      dayTracks,
      weekTracks,
      monthTracks,
      yearTracks,
      profileCards,
    }
  }

  /**
   * Loads the full track ranking for an expandable `UserMusicProfileSvr` card (e.g. weekly chart, yearly favorites).
   */
  async fetchProfileCardDetail(
    card: Pick<QqListeningProfileCard, 'id' | 'cmd' | 'tjReport' | 'title' | 'subtitle' | 'ext'>,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<NonNullable<QqListeningReportState['activeProfileDetail']>> {
    const session = auth.session
    if (!session?.uin || !session.musickey) {
      throw new QqApiError('AUTH_REQUIRED', '请先登录 QQ音乐账号')
    }
    const data = await this.client.rpc<any>(
      {
        module: 'music.individuation.UserMusicProfileSvr',
        method: 'GetUserMusicProfileDetail',
        param: {
          cmd: Math.floor(card.cmd),
          tj_report: card.tjReport || '',
          ext: card.ext && typeof card.ext === 'object' ? card.ext : {},
        },
      },
      {
        platform: 'web',
        session,
        credential: auth.credential,
        preserveBool: true,
        operation,
      },
    )

    return {
      cardId: card.id,
      title: decodeHtmlEntities(String(data?.title || card.title).trim()) || card.title,
      subtitle: decodeHtmlEntities(String(data?.subTitle || card.subtitle).trim()),
      tracks: this.normalizeSongList(data?.tracks),
    }
  }
}
