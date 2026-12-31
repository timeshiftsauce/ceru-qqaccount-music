import type {
  CredentialRef,
  JsonValue,
  OperationContext,
  PluginAccountProfile,
  PluginContext,
} from '@shiqianjiang/ceru-plugin-sdk'
import { ACCOUNT_ID, QQ_REFERER } from '../constants.js'
import { bytesToBase64, decodeHtmlEntities, ensureHttpsUrl, hash33, randomHex } from '../crypto/hash.js'
import type { QqSessionRecord } from '../types.js'
import { buildSessionCookie, QqApiError, type QqMusicClient } from './client.js'

const STORAGE_SESSIONS_KEY = 'tx.sessions.v1'

export interface QqQrChallenge {
  channel: 'qq'
  qrImage: string // data:image/png;base64,...
  qrsig: string
  cookies: Record<string, string>
  createdAt: number
  expiresAt: number
}

export interface WxQrChallenge {
  channel: 'wx'
  uuid: string
  qrImage: string // data:image/jpeg;base64,...
  createdAt: number
  expiresAt: number
}

export type ActiveQrChallenge = QqQrChallenge | WxQrChallenge

function toUint8Bytes(body: unknown): Uint8Array {
  if (body instanceof ArrayBuffer) return new Uint8Array(body)
  if (ArrayBuffer.isView(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
  }
  return new Uint8Array(0)
}

function parseSetCookieHeader(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw) return out
  // Split multiple Set-Cookie values while avoiding `Expires=Wed, 21 Oct...` commas
  const parts = raw.split(/,(?=\s*[A-Za-z0-9_.-]+=)/)
  for (const part of parts) {
    const firstPair = part.split(';')[0]?.trim()
    if (!firstPair) continue
    const eq = firstPair.indexOf('=')
    if (eq <= 0) continue
    const k = firstPair.slice(0, eq).trim()
    const v = firstPair.slice(eq + 1).trim()
    if (k && v) out[k] = v
  }
  return out
}

function serializeCookieJar(jar: Record<string, string>): string {
  return Object.entries(jar)
    .filter(([, v]) => v !== '')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')
}

export interface AuthExpiryNotice {
  connectionId?: string
  credential?: CredentialRef | null
  uin?: string
  nickname?: string
  hasRefreshKey: boolean
  reason: string
  upstreamCode?: number
}

export function parseUserCookieInput(rawInput: string): QqSessionRecord {
  const trimmed = rawInput.trim()
  if (!trimmed) {
    throw new QqApiError('INVALID_INPUT', '请输入有效的 QQ音乐 Cookie 或 JSON 凭据')
  }

  if (trimmed.startsWith('{')) {
    let obj: Record<string, any>
    try {
      obj = JSON.parse(trimmed)
    } catch {
      throw new QqApiError('INVALID_INPUT', 'JSON 凭据格式无效')
    }
    const uin = String(obj.uin || obj.str_musicid || obj.musicid || obj.qqmusic_uin || '')
      .replace(/^o+/i, '')
      .trim()
    const musickey = String(obj.musickey || obj.musicKey || obj.qm_keyst || obj.qqmusic_key || '').trim()
    if (!uin || !musickey) {
      throw new QqApiError('INVALID_INPUT', 'JSON 凭据缺少 uin 或 musickey')
    }
    const loginType: 1 | 2 =
      Number(obj.loginType ?? obj.tmeLoginType) === 1 || musickey.startsWith('W_X') ? 1 : 2
    return {
      uin,
      encryptUin: String(obj.encryptUin || obj.euin || '').trim(),
      musickey,
      loginType,
      refreshKey: obj.refresh_key || obj.refreshKey ? String(obj.refresh_key || obj.refreshKey) : undefined,
      refreshToken: obj.refresh_token || obj.refreshToken ? String(obj.refresh_token || obj.refreshToken) : undefined,
      accessToken: obj.access_token || obj.accessToken ? String(obj.access_token || obj.accessToken) : undefined,
      openid: obj.openid ? String(obj.openid) : undefined,
      unionid: obj.unionid ? String(obj.unionid) : undefined,
      expiredAt: Number(obj.expired_at ?? obj.expiredAt) || undefined,
      needRefreshKeyIn: Number(obj.needRefreshKeyIn) || undefined,
      musickeyCreateTime: Number(obj.musickeyCreateTime) || Math.floor(Date.now() / 1000),
      keyExpiresIn: Number(obj.keyExpiresIn) || 259200,
      authExpired: false,
      updatedAt: Date.now(),
    }
  }

  const cleaned = trimmed.replace(/^cookie:\s*/i, '')
  const map: Record<string, string> = {}
  for (const seg of cleaned.split(/[;\r\n]+/)) {
    const idx = seg.indexOf('=')
    if (idx <= 0) continue
    const k = seg.slice(0, idx).trim()
    const v = seg.slice(idx + 1).trim()
    if (k && v) map[k] = v
  }

  const uin = String(map.qqmusic_uin || map.uin || map.p_uin || map.luin || '')
    .replace(/^o+/i, '')
    .trim()
  const musickey = String(map.qm_keyst || map.qqmusic_key || map.musickey || '').trim()
  if (!uin || !/^\d{4,16}$/.test(uin)) {
    throw new QqApiError('INVALID_INPUT', '未在 Cookie 中找到有效的 uin / qqmusic_uin（QQ号/音乐ID）')
  }
  if (!musickey) {
    throw new QqApiError('INVALID_INPUT', '未在 Cookie 中找到 qm_keyst 或 qqmusic_key')
  }
  const loginType: 1 | 2 =
    Number(map.tmeLoginType) === 1 || musickey.startsWith('W_X') ? 1 : 2

  const createTimeRaw = Number(map.psrf_musickey_createtime || 0)
  const musickeyCreateTime =
    createTimeRaw > 1e11
      ? Math.floor(createTimeRaw / 1000)
      : createTimeRaw > 1e9
        ? Math.floor(createTimeRaw)
        : Math.floor(Date.now() / 1000)
  const expiredAtRaw = Number(map.psrf_access_token_expiresAt || 0)

  return {
    uin,
    encryptUin: String(map.euin || map.encryptUin || '').trim(),
    musickey,
    loginType,
    refreshKey: map.qm_refresh_key || map.psrf_refresh_key || map.refresh_key || undefined,
    refreshToken: map.psrf_qqrefresh_token || map.wxrefresh_token || map.refresh_token || undefined,
    accessToken: map.psrf_qqaccess_token || map.wxaccess_token || map.access_token || undefined,
    openid: map.psrf_qqopenid || map.wxopenid || map.openid || undefined,
    unionid: map.psrf_qqunionid || map.wxunionid || map.unionid || undefined,
    ...(expiredAtRaw > 0 ? { expiredAt: expiredAtRaw } : {}),
    musickeyCreateTime,
    keyExpiresIn: 259200,
    authExpired: false,
    updatedAt: Date.now(),
  }
}

const TRANSIENT_REFRESH_BACKOFF_MS = 5 * 60_000
const PROACTIVE_ALIVE_FALLBACK_BACKOFF_MS = 60 * 60_000
const DEFAULT_MAX_PROACTIVE_REFRESH_SEC = 8 * 3600 // Renew every 8h well ahead of Tencent's ~24h Q_H_L_ / W_X_ cliff

export class QqAuthManager {
  private sessionsByConnection = new Map<string, QqSessionRecord>()
  private sessionsByUin = new Map<string, QqSessionRecord>()
  private pendingAdoptedSessions: QqSessionRecord[] = []
  private storageLoaded = false
  private refreshingTasks = new Map<string, Promise<QqSessionRecord>>()
  private refreshBackoffUntil = new Map<string, number>()
  private onAuthExpiredHandler?: (notice: AuthExpiryNotice) => Promise<void> | void
  private onSessionRefreshedHandler?: (session: QqSessionRecord) => Promise<void> | void

  constructor(
    private readonly ctx: PluginContext,
    private readonly client: QqMusicClient,
  ) {}

  setAuthLifecycleHooks(hooks: {
    onAuthExpired?: (notice: AuthExpiryNotice) => Promise<void> | void
    onSessionRefreshed?: (session: QqSessionRecord) => Promise<void> | void
  }): void {
    this.onAuthExpiredHandler = hooks.onAuthExpired
    this.onSessionRefreshedHandler = hooks.onSessionRefreshed
  }

  async ensureLoaded(): Promise<void> {
    if (this.storageLoaded) return
    this.storageLoaded = true
    try {
      const saved = (await this.ctx.storage.get(STORAGE_SESSIONS_KEY)) as {
        list?: QqSessionRecord[]
      } | null
      const list = Array.isArray(saved?.list) ? saved.list : []
      for (const rec of list) {
        if (!rec || !rec.uin || !rec.musickey) continue
        if (rec.connectionId) this.sessionsByConnection.set(rec.connectionId, rec)
        this.sessionsByUin.set(rec.uin, rec)
      }
      this.ctx.log?.info?.('[auth] 已加载本地 QQ音乐会话缓存', {
        sessionCount: this.sessionsByConnection.size,
        accounts: [...this.sessionsByConnection.values()].map((s) => ({
          uin: s.uin,
          loginType: s.loginType === 1 ? 'wx' : 'qq',
          hasRefreshKey: Boolean(s.refreshKey),
          authExpired: Boolean(s.authExpired),
          cookieOverridden: Boolean(s.cookieOverridden),
        })),
      })
    } catch (err) {
      this.ctx.log?.warn?.('[auth] 读取本地 QQ音乐会话缓存失败', {
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  private async persistSessions(): Promise<void> {
    const merged = new Map<string, QqSessionRecord>()
    for (const rec of this.sessionsByUin.values()) {
      merged.set(`${rec.connectionId || ''}:${rec.uin}`, rec)
    }
    for (const rec of this.sessionsByConnection.values()) {
      merged.set(`${rec.connectionId || ''}:${rec.uin}`, rec)
    }
    await this.ctx.storage.set(STORAGE_SESSIONS_KEY, {
      list: [...merged.values()],
    } as unknown as JsonValue)
  }

  getCachedSession(connectionId?: string): QqSessionRecord | null {
    if (connectionId && this.sessionsByConnection.has(connectionId)) {
      return this.sessionsByConnection.get(connectionId)!
    }
    return this.sessionsByConnection.values().next().value || null
  }

  stageLoginSession(record: QqSessionRecord): string {
    const clean: QqSessionRecord = {
      ...record,
      authExpired: false,
      lastVerifiedAt: Date.now(),
      updatedAt: Date.now(),
    }
    this.pendingAdoptedSessions.unshift(clean)
    if (this.pendingAdoptedSessions.length > 8) {
      this.pendingAdoptedSessions.length = 8
    }
    this.sessionsByUin.set(clean.uin, clean)
    this.ctx.log?.info?.('[auth] 已暂存待绑定 QQ音乐登录凭据', {
      uin: clean.uin,
      loginType: clean.loginType === 1 ? 'wx' : 'qq',
      hasRefreshKey: Boolean(clean.refreshKey),
      hasRefreshToken: Boolean(clean.refreshToken),
      keyExpiresIn: clean.keyExpiresIn,
      needRefreshKeyIn: clean.needRefreshKeyIn || 0,
    })
    return buildSessionCookie(clean)
  }

  async getExpiredActiveSession(): Promise<{
    connectionId: string
    uin?: string
    nickname?: string
  } | null> {
    await this.ensureLoaded()
    const current = await this.ctx.accounts.current(ACCOUNT_ID).catch(() => null)
    if (!current || !current.connectionId) return null
    const saved = this.sessionsByConnection.get(current.connectionId)
    if (current.expired || saved?.authExpired) {
      return {
        connectionId: current.connectionId,
        uin: saved?.uin,
        nickname: saved?.nickname || (current as any).displayName || saved?.uin,
      }
    }
    return null
  }

  /**
   * Used when `LoginModal.vue` is auto-opened via `ctx.ui.openView('login')` after token + refresh_key expiry.
   * Recovers the active host connection in-place via `cookieOverridden: true` without requiring a host restart.
   */
  async adoptStandaloneReloginSession(
    rawSession: QqSessionRecord,
    operation: OperationContext,
  ): Promise<{ recovered: boolean; session: QqSessionRecord }> {
    await this.ensureLoaded()
    await this.client.ensurePermission('tx.credential', operation, true, {
      contextLabel: '完成 QQ音乐重新登录',
      forceToast: true,
    })
    const current = await this.ctx.accounts.current(ACCOUNT_ID).catch(() => null)
    const enriched = await this.enrichProfileAndVip(rawSession, null, operation, {
      preLoginVerify: false,
    }).catch(() => ({
      ...rawSession,
      updatedAt: Date.now(),
    }))
    if (current && !current.expired && current.connectionId) {
      const prev = this.sessionsByConnection.get(current.connectionId)
      const next: QqSessionRecord = {
        ...enriched,
        connectionId: current.connectionId,
        credentialId: prev?.credentialId,
        boundPlatformId: prev?.boundPlatformId || prev?.uin || enriched.uin,
        cookieOverridden: true,
        authExpired: false,
        lastRefreshAt: Date.now(),
        lastVerifiedAt: Date.now(),
        updatedAt: Date.now(),
      }
      this.sessionsByConnection.set(current.connectionId, next)
      this.sessionsByUin.set(next.uin, next)
      this.refreshBackoffUntil.delete(current.connectionId)
      await this.persistSessions()
      this.ctx.log?.info?.('[auth] 弹窗内重新登录成功，已原地恢复当前 QQ音乐连接会话', {
        connectionId: current.connectionId,
        uin: next.uin,
        nickname: next.nickname || '',
        vipLevel: next.vipLevel || 'FREE',
        hasRefreshKey: Boolean(next.refreshKey),
      })
      if (this.onSessionRefreshedHandler) {
        await this.onSessionRefreshedHandler(next)
      }
      return { recovered: true, session: next }
    }
    this.stageLoginSession(enriched)
    return { recovered: false, session: enriched }
  }

  async bindSessionToConnection(
    connectionId: string,
    credential: CredentialRef,
    operation: OperationContext,
  ): Promise<{ session: QqSessionRecord; profile: PluginAccountProfile }> {
    await this.ensureLoaded()
    await this.client.ensurePermission('tx.credential', operation, true, {
      contextLabel: '完成 QQ音乐账号登录与资料同步',
      forceToast: true,
    })

    const existingConn = this.sessionsByConnection.get(connectionId)
    const stagedCandidate = this.pendingAdoptedSessions[0]
    let record = stagedCandidate || existingConn || undefined

    if (!record) {
      const probed = await this.probeSessionViaCredential(credential, operation)
      record = probed
    }

    let enriched: QqSessionRecord
    try {
      enriched = await this.enrichProfileAndVip(record, credential, operation)
    } catch (err) {
      if (
        record?.uin &&
        record?.musickey &&
        !(
          err instanceof QqApiError &&
          (err.code === 'PERMISSION_DENIED' || err.code === 'AUTH_EXPIRED' || err.code === 'AUTH_REQUIRED')
        )
      ) {
        this.ctx.log?.warn?.('[auth] 绑定账号拉取详细资料遇瞬时异常，回退使用已验证登录资料', {
          uin: record.uin,
          message: err instanceof Error ? err.message : String(err),
        })
        enriched = { ...record, updatedAt: Date.now() }
      } else {
        throw err
      }
    }

    if (stagedCandidate && this.pendingAdoptedSessions[0] === stagedCandidate) {
      this.pendingAdoptedSessions.shift()
    }

    // Compatibility with un-updated desktop hosts:
    // Older hosts check `state.rows.some(row => row.id !== connection.id && row.platformId === details.platformId)`
    // even against `row.expired === true` rows and swallow collisions as "无法添加账号，请确认账号资料或是否已登录".
    const currentHost = await this.ctx.accounts.current(ACCOUNT_ID).catch(() => null)
    let boundPlatformId: string
    if (existingConn) {
      boundPlatformId =
        existingConn.uin === enriched.uin
          ? existingConn.boundPlatformId || enriched.uin
          : enriched.uin
    } else if (currentHost?.connectionId === connectionId) {
      boundPlatformId = enriched.uin
    } else {
      let liveSameUin: QqSessionRecord | undefined
      const staleConnectionIds: string[] = []
      for (const [savedConnId, savedSession] of this.sessionsByConnection.entries()) {
        if (savedConnId === connectionId || savedSession.uin !== enriched.uin) continue
        const liveCred = await this.ctx.credentials.get(savedConnId).catch(() => null)
        if (liveCred) {
          liveSameUin = savedSession
        } else {
          staleConnectionIds.push(savedConnId)
        }
      }
      for (const staleId of staleConnectionIds) {
        this.sessionsByConnection.delete(staleId)
      }
      if (liveSameUin) {
        boundPlatformId = liveSameUin.boundPlatformId || enriched.uin
        if (this.ctx.ui && typeof this.ctx.ui.toast === 'function') {
          void this.ctx.ui
            .toast({
              level: 'warning',
              message: `QQ音乐账号「${enriched.nickname || enriched.uin}」已处于登录状态，请在右上角账号菜单直接切换`,
            })
            .catch(() => {})
        }
      } else {
        const suffix = String(connectionId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8)
        boundPlatformId = suffix ? `${enriched.uin}#${suffix}` : enriched.uin
      }
    }

    enriched = {
      ...enriched,
      connectionId,
      credentialId: credential.id,
      boundPlatformId,
      cookieOverridden: Boolean(stagedCandidate ? false : enriched.cookieOverridden),
      authExpired: false,
      lastVerifiedAt: Date.now(),
      updatedAt: Date.now(),
    }
    this.sessionsByConnection.set(connectionId, enriched)
    this.sessionsByUin.set(enriched.uin, enriched)
    this.refreshBackoffUntil.delete(connectionId)
    await this.persistSessions()

    this.ctx.log?.info?.('[auth] QQ音乐账号绑定完成', {
      connectionId,
      uin: enriched.uin,
      boundPlatformId,
      nickname: enriched.nickname || '',
      loginType: enriched.loginType === 1 ? 'wx' : 'qq',
      vipLevel: enriched.vipLevel || 'FREE',
      hasRefreshKey: Boolean(enriched.refreshKey),
    })

    return {
      session: enriched,
      profile: {
        id: boundPlatformId,
        displayName: (enriched.nickname || `QQ音乐用户 ${enriched.uin}`).slice(0, 180),
        ...(enriched.avatarUrl ? { avatar: ensureHttpsUrl(enriched.avatarUrl) } : {}),
        ...(enriched.vipLevel === 'VIP' || enriched.vipLevel === 'SVIP' ? { vip: true } : {}),
      },
    }
  }

  private async probeSessionViaCredential(
    credential: CredentialRef,
    operation: OperationContext,
  ): Promise<QqSessionRecord> {
    const vipData = await this.client.rpc<any>(
      {
        module: 'VipLogin.VipLoginInter',
        method: 'vip_login_base',
        param: {},
      },
      {
        platform: 'web',
        credential,
        operation,
        permissionContext: '验证 QQ音乐账号登录状态',
      },
    )
    const uin = String(
      vipData?.userinfo?.uin || vipData?.identity?.uin || vipData?.uin || '',
    )
      .replace(/^o+/i, '')
      .trim()
    if (!uin || uin === '0') {
      throw new QqApiError('AUTH_REQUIRED', '无法识别 QQ音乐登录账号信息')
    }
    const existing = this.sessionsByUin.get(uin)
    if (existing) return { ...existing, authExpired: false }
    return {
      uin,
      encryptUin: '',
      musickey: '',
      loginType: 2,
      musickeyCreateTime: Math.floor(Date.now() / 1000),
      keyExpiresIn: 259200,
      authExpired: false,
      updatedAt: Date.now(),
    }
  }

  async enrichProfileAndVip(
    session: QqSessionRecord,
    credential: CredentialRef | null | undefined,
    operation: OperationContext,
    opts?: { preLoginVerify?: boolean },
  ): Promise<QqSessionRecord> {
    const [baseResp, vipResp] = await this.client.batchRpc(
      [
        {
          module: 'userInfo.BaseUserInfoServer',
          method: 'get_user_baseinfo_v2',
          param: {
            vec_uin: [String(session.uin)],
            need_profile: 1,
          },
        },
        {
          module: 'VipLogin.VipLoginInter',
          method: 'vip_login_base',
          param: {},
        },
      ],
      {
        platform: 'web',
        session,
        credential: credential ?? null,
        operation,
        preLoginVerify: opts?.preLoginVerify,
        permissionContext: '读取 QQ音乐账号资料与会员状态',
      },
    )

    const vipNode = vipResp?.data || {}
    const verifiedUin = String(
      vipNode?.userinfo?.uin || vipNode?.identity?.uin || vipNode?.uin || '',
    )
      .replace(/^o+/i, '')
      .trim()
    if (opts?.preLoginVerify && (!verifiedUin || verifiedUin === '0')) {
      throw new QqApiError('AUTH_EXPIRED', '所提供的 QQ音乐 Cookie 已失效或未登录，请重新获取')
    }

    const baseMap = baseResp?.data?.map_userinfo || {}
    const userNode =
      baseMap[session.uin] ||
      Object.values(baseMap)[0] ||
      baseResp?.data?.userinfo ||
      {}

    const nickname = decodeHtmlEntities(
      String(userNode?.nick || userNode?.nickname || session.nickname || '').trim(),
    )
    const avatarUrl = ensureHttpsUrl(
      userNode?.headurl || userNode?.logo || session.avatarUrl || '',
    )
    const encryptUin = String(
      userNode?.encrypt_uin || session.encryptUin || '',
    ).trim()

    const isSvip = Number(vipNode?.svip ?? vipNode?.identity?.HugeVip ?? 0) > 0
    const isVip =
      isSvip ||
      Number(vipNode?.identity?.vip ?? vipNode?.vip ?? vipNode?.userinfo?.vip ?? 0) > 0
    const rawExpire = Number(vipNode?.userinfo?.expire ?? 0)
    const vipExpireAt =
      rawExpire > 1e12 ? rawExpire : rawExpire > 0 ? rawExpire * 1000 : undefined

    return {
      ...session,
      ...(encryptUin ? { encryptUin } : {}),
      ...(nickname ? { nickname } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
      vipLevel: isSvip ? 'SVIP' : isVip ? 'VIP' : 'FREE',
      ...(vipExpireAt ? { vipExpireAt } : {}),
      authExpired: false,
      lastVerifiedAt: Date.now(),
      updatedAt: Date.now(),
    }
  }

  private getTokenAgeAndWindow(session: QqSessionRecord): {
    ageSec: number
    ttlSec: number
    refreshAfterSec: number
  } {
    const nowSec = Math.floor(Date.now() / 1000)
    const createdSec =
      session.musickeyCreateTime > 1e11
        ? Math.floor(session.musickeyCreateTime / 1000)
        : session.musickeyCreateTime > 0
          ? session.musickeyCreateTime
          : nowSec
    const ttlSec = session.keyExpiresIn > 0 ? session.keyExpiresIn : 259200
    const ageSec = Math.max(0, nowSec - createdSec)
    const refreshAfterSec =
      session.needRefreshKeyIn && session.needRefreshKeyIn > 0
        ? Math.max(1800, session.needRefreshKeyIn - 1800)
        : Math.min(Math.max(3600, Math.floor(ttlSec * 0.5)), DEFAULT_MAX_PROACTIVE_REFRESH_SEC)
    return { ageSec, ttlSec, refreshAfterSec }
  }

  private shouldProactivelyRefresh(session: QqSessionRecord): boolean {
    if (!session.refreshKey || !session.musickey || session.authExpired) return false
    const key = session.connectionId || session.uin
    const backoffUntil = this.refreshBackoffUntil.get(key) || 0
    if (Date.now() < backoffUntil) return false
    const { ageSec, refreshAfterSec } = this.getTokenAgeAndWindow(session)
    return ageSec >= refreshAfterSec
  }

  /**
   * Resolves the active (or `operation.connectionId`-scoped) account context and performs
   * proactive `refresh_key` renewal when `musickey` reaches its renewal window.
   *
   * If proactive renewal fails while `musickey` itself still has remaining valid life,
   * probes `probeSessionAliveStatus` before ever marking the session expired!
   */
  async getAuthContext(
    operation: OperationContext,
    options?: { required?: boolean; explicitConnectionId?: string },
  ): Promise<{ session: QqSessionRecord | null; credential: CredentialRef | null }> {
    await this.ensureLoaded()
    const current = await this.ctx.accounts.current(ACCOUNT_ID)
    if (!current || current.expired) {
      if (options?.required) {
        throw new QqApiError('AUTH_REQUIRED', '请先登录 QQ音乐账号')
      }
      return { session: null, credential: null }
    }

    const targetConnId = options?.explicitConnectionId || operation.connectionId || current.connectionId
    if (targetConnId !== current.connectionId) {
      throw new QqApiError('AUTH_REQUIRED', '账号已切换，请重试当前操作')
    }

    const credential = await this.ctx.credentials.get(targetConnId)
    let session = this.sessionsByConnection.get(targetConnId) || null

    if (session?.authExpired) {
      if (options?.required) {
        throw new QqApiError('AUTH_EXPIRED', 'QQ音乐登录状态已过期，请重新登录')
      }
      return { session: null, credential: null }
    }

    if (session && this.shouldProactivelyRefresh(session)) {
      const { ageSec, ttlSec, refreshAfterSec } = this.getTokenAgeAndWindow(session)
      try {
        session = await this.refreshSession(
          session,
          operation,
          `proactive(age=${ageSec}s>=${refreshAfterSec}s,ttl=${ttlSec}s)`,
        )
      } catch (err) {
        if (err instanceof QqApiError && err.code === 'AUTH_EXPIRED') {
          const aliveStatus = await this.probeSessionAliveStatus(session, credential, operation, {
            silentPermission: true,
            timeoutMs: 4200,
          })
          if (aliveStatus !== 'expired') {
            this.refreshBackoffUntil.set(
              targetConnId,
              Date.now() + PROACTIVE_ALIVE_FALLBACK_BACKOFF_MS,
            )
            this.ctx.log?.warn?.(
              '[auth] 主动续期未通过，但当前 musickey 探活仍有效，保留登录态并延后重试',
              {
                uin: session.uin,
                aliveStatus,
                upstreamCode: err.upstreamCode ?? null,
              },
            )
            return { session, credential }
          }
          await this.handleIrrecoverableAuthExpiry(session, credential, {
            reason: `主动续期时 musickey 与 refresh_key 均已失效: ${err.message}`,
            upstreamCode: err.upstreamCode,
          })
          if (options?.required) throw err
          return { session: null, credential: null }
        }
        this.refreshBackoffUntil.set(targetConnId, Date.now() + TRANSIENT_REFRESH_BACKOFF_MS)
      }
    }

    return { session, credential }
  }

  async refreshSession(
    session: QqSessionRecord,
    operation: OperationContext,
    reason = 'reactive',
  ): Promise<QqSessionRecord> {
    if (!session.refreshKey || !session.musickey) {
      this.ctx.log?.warn?.('[auth] 当前 QQ音乐会话缺少 refresh_key，无法自动续期（通常来自无 refresh_key 的纯 Cookie 登录）', {
        uin: session.uin,
        loginType: session.loginType === 1 ? 'wx' : 'qq',
        reason,
      })
      throw new QqApiError('AUTH_EXPIRED', '当前会话不含续期令牌 (refresh_key)，请重新扫码登录')
    }
    const key = session.connectionId || session.uin
    const existing = this.refreshingTasks.get(key)
    if (existing) return existing

    const { ageSec, ttlSec } = this.getTokenAgeAndWindow(session)
    const startedAt = Date.now()
    this.ctx.log?.info?.('[auth] 开始自动续期 QQ音乐登录令牌', {
      uin: session.uin,
      connectionId: session.connectionId || '',
      loginType: session.loginType === 1 ? 'wx' : 'qq',
      reason,
      ageSec,
      ttlSec,
      hasRefreshToken: Boolean(session.refreshToken),
      hasAccessToken: Boolean(session.accessToken),
    })

    const task = (async () => {
      const cleanUin = String(session.uin).replace(/^o+/i, '').trim()
      const parsedNumericId = Number(cleanUin)
      const safeMusicId =
        Number.isSafeInteger(parsedNumericId) && parsedNumericId > 0 ? parsedNumericId : 0
      const param =
        session.loginType === 1
          ? {
              openid: session.openid || '',
              refresh_token: session.refreshToken || '',
              str_musicid: cleanUin,
              musickey: session.musickey,
              unionid: session.unionid || '',
              refresh_key: session.refreshKey,
              loginMode: 2,
            }
          : {
              openid: session.openid || '',
              access_token: session.accessToken || '',
              refresh_token: session.refreshToken || '',
              expired_in: Number(session.expiredAt) || 0,
              musicid: safeMusicId,
              str_musicid: cleanUin,
              musickey: session.musickey,
              refresh_key: session.refreshKey,
              loginMode: 2,
            }

      let sub: any
      try {
        ;[sub] = await this.client.batchRpc(
          [
            {
              module: 'music.login.LoginServer',
              method: 'Login',
              param,
            },
          ],
          {
            platform: 'android',
            session: { ...session, cookieOverridden: true },
            credential: null,
            operation,
            ignoreAuthExpiry: true,
            permissionContext: '自动续期 QQ音乐登录凭据',
          },
        )
        const firstCode = Number(sub?.code ?? -1)
        // Cookie-imported sessions with `qm_refresh_key` may lack mobile OAuth `openid`/`access_token`;
        // retry once via `platform: 'web'` if Android LoginServer rejects parameter mode (`1002` / `20272`).
        if ((firstCode === 1002 || firstCode === 20272) && !session.openid) {
          ;[sub] = await this.client.batchRpc(
            [
              {
                module: 'music.login.LoginServer',
                method: 'Login',
                param: {
                  musicid: safeMusicId,
                  str_musicid: cleanUin,
                  musickey: session.musickey,
                  refresh_key: session.refreshKey,
                  loginMode: 2,
                },
              },
            ],
            {
              platform: 'web',
              session: { ...session, cookieOverridden: true },
              credential: null,
              operation,
              ignoreAuthExpiry: true,
              permissionContext: '自动续期 QQ音乐网页登录凭据',
            },
          )
        }
      } catch (err) {
        this.ctx.log?.warn?.('[auth] QQ音乐令牌续期请求异常', {
          uin: session.uin,
          reason,
          code: err instanceof QqApiError ? err.code : 'UNKNOWN',
          upstreamCode: (err instanceof QqApiError ? err.upstreamCode : undefined) ?? null,
          elapsedMs: Date.now() - startedAt,
          message: err instanceof Error ? err.message : String(err),
        })
        throw err
      }

      const subCode = Number(sub?.code ?? -1)
      const data = sub?.data ?? sub
      if (subCode !== 0) {
        const irrecoverableCodes = new Set([
          1000, 1002, 20261, 20272, 20274, 20277, 20278, 20279, 20450, 104400, 104401,
        ])
        const errCode: QqApiError['code'] = irrecoverableCodes.has(subCode)
          ? 'AUTH_EXPIRED'
          : 'NETWORK_ERROR'
        this.ctx.log?.error?.('[auth] QQ音乐 LoginServer 拒绝续期请求', {
          uin: session.uin,
          loginType: session.loginType === 1 ? 'wx' : 'qq',
          reason,
          subCode,
          errCode,
          elapsedMs: Date.now() - startedAt,
        })
        throw new QqApiError(errCode, `刷新 QQ音乐登录令牌失败 (错误码 ${subCode})`, subCode)
      }

      const newMusickey = String(data?.musickey || data?.musicKey || '').trim()
      const returnedUin = String(data?.str_musicid || data?.musicid || cleanUin)
        .replace(/^o+/i, '')
        .trim()
      if (!newMusickey || (returnedUin && returnedUin !== cleanUin)) {
        this.ctx.log?.error?.('[auth] QQ音乐续期响应缺少有效 musickey 或账号不匹配', {
          uin: cleanUin,
          returnedUin,
          hasNewMusickey: Boolean(newMusickey),
          elapsedMs: Date.now() - startedAt,
        })
        throw new QqApiError('AUTH_EXPIRED', '刷新 QQ音乐令牌未返回有效凭据，请重新登录')
      }

      const next: QqSessionRecord = {
        ...session,
        musickey: newMusickey,
        refreshKey: String(data?.refresh_key || session.refreshKey),
        refreshToken: data?.refresh_token ? String(data.refresh_token) : session.refreshToken,
        accessToken: data?.access_token ? String(data.access_token) : session.accessToken,
        openid: data?.openid ? String(data.openid) : session.openid,
        unionid: data?.unionid ? String(data.unionid) : session.unionid,
        expiredAt: Number(data?.expired_at) || session.expiredAt,
        needRefreshKeyIn: Number(data?.needRefreshKeyIn) || session.needRefreshKeyIn,
        encryptUin: String(data?.encryptUin || data?.euin || session.encryptUin || ''),
        musickeyCreateTime: Number(data?.musickeyCreateTime) || Math.floor(Date.now() / 1000),
        keyExpiresIn: Number(data?.keyExpiresIn) || session.keyExpiresIn || 259200,
        cookieOverridden: true,
        authExpired: false,
        lastRefreshAt: Date.now(),
        lastVerifiedAt: Date.now(),
        updatedAt: Date.now(),
      }
      if (next.connectionId) {
        this.sessionsByConnection.set(next.connectionId, next)
        this.refreshBackoffUntil.delete(next.connectionId)
      }
      this.refreshBackoffUntil.delete(next.uin)
      this.sessionsByUin.set(next.uin, next)
      await this.persistSessions()

      this.ctx.log?.info?.('[auth] QQ音乐令牌自动续期成功', {
        uin: next.uin,
        connectionId: next.connectionId || '',
        loginType: next.loginType === 1 ? 'wx' : 'qq',
        reason,
        keyExpiresIn: next.keyExpiresIn,
        needRefreshKeyIn: next.needRefreshKeyIn || 0,
        elapsedMs: Date.now() - startedAt,
      })

      if (this.onSessionRefreshedHandler) {
        await this.onSessionRefreshedHandler(next)
      }
      return next
    })().finally(() => {
      this.refreshingTasks.delete(key)
    })

    this.refreshingTasks.set(key, task)
    return task
  }

  async handleIrrecoverableAuthExpiry(
    session: QqSessionRecord | null,
    credential: CredentialRef | null | undefined,
    details: { reason: string; upstreamCode?: number },
  ): Promise<void> {
    const alreadyExpired = Boolean(session?.authExpired)
    if (session) {
      const marked: QqSessionRecord = {
        ...session,
        authExpired: true,
        updatedAt: Date.now(),
      }
      if (marked.connectionId) this.sessionsByConnection.set(marked.connectionId, marked)
      this.sessionsByUin.set(marked.uin, marked)
      await this.persistSessions().catch(() => {})
    }

    if (!alreadyExpired) {
      this.ctx.log?.error?.('[auth] QQ音乐登录凭据已失效且无法自动续期，切换为待重新登录状态', {
        connectionId: session?.connectionId || '',
        uin: session?.uin || '',
        nickname: session?.nickname || '',
        hasRefreshKey: Boolean(session?.refreshKey),
        upstreamCode: details.upstreamCode ?? null,
        reason: details.reason,
      })
    }

    if (this.onAuthExpiredHandler) {
      await this.onAuthExpiredHandler({
        connectionId: session?.connectionId,
        credential: credential ?? null,
        uin: session?.uin,
        nickname: session?.nickname,
        hasRefreshKey: Boolean(session?.refreshKey),
        reason: details.reason,
        upstreamCode: details.upstreamCode,
      })
    }
  }

  /**
   * Non-throwing liveness probe (`'alive' | 'expired' | 'unknown'`) against QQ Music's core account
   * identity services (`GetLoginUserInfo` + `vip_login_base` with `ignoreAuthExpiry: true`).
   *
   * - Never mistakes WeChat (`W_X`) `vip_login_base` responses where `identity.login === 1` but
   *   `userinfo.uin` is omitted for expired sessions.
   * - Never marks transient network/5xx/rate-limit errors as `'expired'`.
   */
  async probeSessionAliveStatus(
    session: QqSessionRecord | null,
    credential: CredentialRef | null,
    operation: OperationContext,
    options?: { silentPermission?: boolean; timeoutMs?: number },
  ): Promise<'alive' | 'expired' | 'unknown'> {
    const timeoutMs = options?.timeoutMs ?? 4500
    const silent = Boolean(options?.silentPermission)
    const expiredCodes = new Set([1000, 1002, 104400, 104401])

    try {
      if (session?.musickey) {
        const [userSub] = await this.client.batchRpc(
          [
            {
              module: 'music.UserInfo.userInfoServer',
              method: 'GetLoginUserInfo',
              param: {},
            },
          ],
          {
            platform: 'android',
            session,
            credential,
            operation,
            timeoutMs,
            ignoreAuthExpiry: true,
            silentPermissionToast: silent,
            skipPermissionPrompt: silent,
          },
        )
        const subCode = Number(userSub?.code ?? -1)
        if (expiredCodes.has(subCode)) {
          return 'expired'
        }
        const userData = userSub?.data
        if (subCode === 0 && userData && typeof userData === 'object' && Object.keys(userData).length > 0) {
          session.lastVerifiedAt = Date.now()
          return 'alive'
        }
      }

      const [vipSub] = await this.client.batchRpc(
        [
          {
            module: 'VipLogin.VipLoginInter',
            method: 'vip_login_base',
            param: {},
          },
        ],
        {
          platform: 'web',
          session,
          credential,
          operation,
          timeoutMs,
          ignoreAuthExpiry: true,
          silentPermissionToast: silent,
          skipPermissionPrompt: silent,
        },
      )
      const vipCode = Number(vipSub?.code ?? -1)
      if (expiredCodes.has(vipCode)) {
        return 'expired'
      }
      if (vipCode !== 0) {
        return 'unknown'
      }
      const vipData = vipSub?.data ?? vipSub ?? {}
      const vipUin = String(
        vipData?.userinfo?.uin || vipData?.identity?.uin || vipData?.uin || '',
      )
        .replace(/^o+/i, '')
        .trim()
      const loginFlag = vipData?.identity?.login
      const explicitlyLoggedOut =
        loginFlag !== undefined && Number(loginFlag) === 0 && (!vipUin || vipUin === '0')
      const missingAuthOnCredProbe = !session?.musickey && (!vipUin || vipUin === '0')
      if (explicitlyLoggedOut || missingAuthOnCredProbe) {
        return 'expired'
      }
      if (session) {
        session.lastVerifiedAt = Date.now()
      }
      return 'alive'
    } catch {
      return 'unknown'
    }
  }

  /**
   * Verifies that the session's `musickey` is genuinely accepted by QQ Music servers.
   */
  async verifySessionAlive(
    session: QqSessionRecord | null,
    credential: CredentialRef | null,
    operation: OperationContext,
    options?: { silentPermission?: boolean; timeoutMs?: number },
  ): Promise<void> {
    const status = await this.probeSessionAliveStatus(session, credential, operation, options)
    if (status === 'expired') {
      throw new QqApiError('AUTH_EXPIRED', 'QQ音乐登录会话已失效', 1000)
    }
  }

  /**
   * Executes an authenticated action and automatically retries once after silent `refresh_key` renewal
   * if upstream returns `AUTH_EXPIRED`.
   *
   * Critical anti-false-drop guarantees:
   * 1. `refreshSession` is strictly isolated from the retried downstream `fn({ session: refreshed })` so
   *    a feature-specific sub-RPC still returning `1000` NEVER destroys a freshly renewed valid session.
   * 2. For Cookie-only sessions without `refreshKey`, probes `probeSessionAliveStatus` before ever calling
   *    `handleIrrecoverableAuthExpiry`, so non-core endpoint quirks never log out a live Cookie session.
   */
  async withAuthRetry<T>(
    operation: OperationContext,
    required: boolean,
    fn: (auth: { session: QqSessionRecord | null; credential: CredentialRef | null }) => Promise<T>,
  ): Promise<T> {
    const auth = await this.getAuthContext(operation, { required })
    try {
      return await fn(auth)
    } catch (error) {
      if (error instanceof QqApiError && error.code === 'AUTH_EXPIRED' && auth.session) {
        if (auth.session.refreshKey) {
          let refreshed: QqSessionRecord
          try {
            refreshed = await this.refreshSession(
              auth.session,
              operation,
              `reactive(upstreamCode=${error.upstreamCode ?? 'unknown'})`,
            )
          } catch (refreshErr) {
            const isNetworkOnly =
              !(refreshErr instanceof QqApiError && refreshErr.code === 'AUTH_EXPIRED')
            if (isNetworkOnly) {
              this.ctx.log?.warn?.('[auth] 被动续期遇瞬时网络错误，暂不销毁会话', {
                uin: auth.session.uin,
                message: refreshErr instanceof Error ? refreshErr.message : String(refreshErr),
              })
              throw error
            }
            await this.handleIrrecoverableAuthExpiry(auth.session, auth.credential, {
              reason: refreshErr instanceof Error ? refreshErr.message : '续期令牌已过期',
              upstreamCode:
                refreshErr instanceof QqApiError ? refreshErr.upstreamCode : error.upstreamCode,
            })
            if (!required) {
              return await fn({ session: null, credential: null })
            }
            throw refreshErr
          }

          // `refreshSession` succeeded: the user's global QQ Music session is now freshly renewed!
          // If the specific downstream RPC still throws `AUTH_EXPIRED` (e.g. feature/region/endpoint restriction),
          // keep the renewed session intact instead of falsely logging out the user.
          try {
            return await fn({ session: refreshed, credential: null })
          } catch (postRefreshErr) {
            if (
              postRefreshErr instanceof QqApiError &&
              postRefreshErr.code === 'AUTH_EXPIRED'
            ) {
              this.ctx.log?.warn?.(
                '[auth] 令牌续期已成功，但单个子接口仍返回鉴权受限，保留新会话不触发掉线',
                {
                  uin: refreshed.uin,
                  upstreamCode: postRefreshErr.upstreamCode ?? null,
                },
              )
              if (!required) {
                return await fn({ session: null, credential: null })
              }
            }
            throw postRefreshErr
          }
        }

        // Pure Cookie login (no `refresh_key`): verify core account liveness before expiring!
        const aliveStatus = await this.probeSessionAliveStatus(
          auth.session,
          auth.credential,
          operation,
          { silentPermission: true, timeoutMs: 4200 },
        )
        if (aliveStatus !== 'expired') {
          this.ctx.log?.warn?.(
            '[auth] 子接口返回鉴权错误但核心账号探活仍有效，保留纯 Cookie 登录态',
            {
              uin: auth.session.uin,
              aliveStatus,
              upstreamCode: error.upstreamCode ?? null,
            },
          )
          if (!required) {
            return await fn({ session: null, credential: null })
          }
          throw error
        }

        await this.handleIrrecoverableAuthExpiry(auth.session, auth.credential, {
          reason: 'musickey 已过期且当前会话不含 refresh_key',
          upstreamCode: error.upstreamCode,
        })
        if (!required) {
          return await fn({ session: null, credential: null })
        }
      }
      throw error
    }
  }

  /**
   * Periodic background maintenance (run every 30m and on window focus) so long-running desktop
   * sessions renew tokens proactively before expiry and detect expired cookies promptly.
   */
  async runBackgroundMaintenance(
    operation: OperationContext,
    trigger: 'timer' | 'focus' | 'poll' = 'timer',
  ): Promise<void> {
    await this.ensureLoaded()
    const current = await this.ctx.accounts.current(ACCOUNT_ID).catch(() => null)
    if (!current || current.expired || !current.connectionId) return

    const [netGrant, credGrant] = await Promise.all([
      this.ctx.permissions.query({ key: 'tx.network' }),
      this.ctx.permissions.query({ key: 'tx.credential' }),
    ])
    if (netGrant.status !== 'granted' || credGrant.status !== 'granted') return

    const session = this.sessionsByConnection.get(current.connectionId) || null
    if (!session || session.authExpired) return
    const credential = await this.ctx.credentials.get(current.connectionId).catch(() => null)

    if (this.shouldProactivelyRefresh(session)) {
      try {
        await this.refreshSession(session, operation, `background-${trigger}`)
        return
      } catch (err) {
        if (err instanceof QqApiError && err.code === 'AUTH_EXPIRED') {
          const aliveStatus = await this.probeSessionAliveStatus(session, credential, operation, {
            silentPermission: true,
            timeoutMs: 4500,
          })
          if (aliveStatus !== 'expired') {
            this.refreshBackoffUntil.set(
              current.connectionId,
              Date.now() + PROACTIVE_ALIVE_FALLBACK_BACKOFF_MS,
            )
            return
          }
          await this.handleIrrecoverableAuthExpiry(session, credential, {
            reason: `后台续期失败且会话已过期 (${trigger}): ${err.message}`,
            upstreamCode: err.upstreamCode,
          })
        } else {
          this.refreshBackoffUntil.set(
            current.connectionId,
            Date.now() + TRANSIENT_REFRESH_BACKOFF_MS,
          )
        }
        return
      }
    }

    // Re-verify liveness at most once every 15 minutes in background
    if (session.lastVerifiedAt && Date.now() - session.lastVerifiedAt < 15 * 60_000) {
      return
    }

    const aliveStatus = await this.probeSessionAliveStatus(session, credential, operation, {
      silentPermission: true,
      timeoutMs: 5000,
    })
    if (aliveStatus === 'expired') {
      if (session.refreshKey) {
        try {
          await this.refreshSession(session, operation, `background-verify-${trigger}`)
          return
        } catch (refreshErr) {
          if (!(refreshErr instanceof QqApiError && refreshErr.code === 'AUTH_EXPIRED')) {
            return
          }
        }
      }
      await this.handleIrrecoverableAuthExpiry(session, credential, {
        reason: `后台巡检发现登录态已失效 (${trigger})`,
        upstreamCode: 1000,
      })
    }
  }

  async validateConnection(
    connectionId: string,
    credential: CredentialRef,
    operation: OperationContext,
  ): Promise<{ valid: boolean }> {
    await this.ensureLoaded()
    const [netGrant, credGrant] = await Promise.all([
      this.ctx.permissions.query({ key: 'tx.network' }),
      this.ctx.permissions.query({ key: 'tx.credential' }),
    ])
    if (netGrant.status !== 'granted' || credGrant.status !== 'granted') {
      this.ctx.log?.debug?.('[auth] 启动校验跳过：网络或账号凭据权限尚未授予，保留登录态', {
        connectionId,
        netStatus: netGrant.status,
        credStatus: credGrant.status,
      })
      return { valid: true }
    }

    const session = this.sessionsByConnection.get(connectionId) || null
    try {
      if (session && this.shouldProactivelyRefresh(session)) {
        try {
          await this.refreshSession(session, operation, 'validate-proactive')
          return { valid: true }
        } catch (proactiveErr) {
          if (!(proactiveErr instanceof QqApiError && proactiveErr.code === 'AUTH_EXPIRED')) {
            this.refreshBackoffUntil.set(
              connectionId,
              Date.now() + TRANSIENT_REFRESH_BACKOFF_MS,
            )
            return { valid: true }
          }
          // Fall through to `verifySessionAlive` below to check if `musickey` itself is still valid!
          this.refreshBackoffUntil.set(
            connectionId,
            Date.now() + PROACTIVE_ALIVE_FALLBACK_BACKOFF_MS,
          )
        }
      }
      await this.verifySessionAlive(session, credential, operation, {
        silentPermission: true,
        timeoutMs: 4200,
      })
      this.ctx.log?.info?.('[auth] QQ音乐账号启动校验通过', {
        connectionId,
        uin: session?.uin || '',
      })
      return { valid: true }
    } catch (error) {
      if (error instanceof QqApiError && error.code === 'AUTH_EXPIRED') {
        if (session?.refreshKey) {
          try {
            await this.refreshSession(session, operation, 'validate-reactive')
            return { valid: true }
          } catch (refreshErr) {
            if (!(refreshErr instanceof QqApiError && refreshErr.code === 'AUTH_EXPIRED')) {
              this.ctx.log?.warn?.('[auth] 启动校验续期遇瞬时网络异常，保留登录态稍后重试', {
                connectionId,
                uin: session.uin,
                message: refreshErr instanceof Error ? refreshErr.message : String(refreshErr),
              })
              return { valid: true }
            }
            await this.handleIrrecoverableAuthExpiry(session, credential, {
              reason: '启动校验发现登录及续期令牌均已过期',
              upstreamCode: refreshErr.upstreamCode,
            })
            return { valid: true }
          }
        }
        await this.handleIrrecoverableAuthExpiry(session, credential, {
          reason: '启动校验发现登录凭据已过期且无 refresh_key',
          upstreamCode: error.upstreamCode,
        })
        return { valid: true }
      }
      this.ctx.log?.warn?.('[auth] 启动校验遇瞬时网络或超时异常，无损保留登录态', {
        connectionId,
        uin: session?.uin || '',
        message: error instanceof Error ? error.message : String(error),
      })
      return { valid: true }
    }
  }

  async removeConnection(
    connectionId: string,
    credential: CredentialRef,
    operation: OperationContext,
  ): Promise<void> {
    await this.ensureLoaded()
    const session = this.sessionsByConnection.get(connectionId)
    this.ctx.log?.info?.('[auth] 正在退出 QQ音乐账号连接', {
      connectionId,
      uin: session?.uin || '',
    })
    if (session?.musickey && !session.authExpired) {
      await this.client
        .rpc(
          {
            module: 'music.login.LoginServer',
            method: 'Logout',
            param: {},
          },
          {
            platform: 'web',
            session,
            credential,
            operation,
            timeoutMs: 4000,
            silentPermissionToast: true,
            skipPermissionPrompt: true,
          },
        )
        .catch(() => null)
    }
    this.sessionsByConnection.delete(connectionId)
    this.refreshBackoffUntil.delete(connectionId)
    if (session?.uin) {
      this.refreshBackoffUntil.delete(session.uin)
      const byUin = this.sessionsByUin.get(session.uin)
      if (byUin?.connectionId === connectionId) {
        this.sessionsByUin.delete(session.uin)
      }
    }
    await this.persistSessions()
  }

  // ==================== QQ ptlogin2 QR Login ====================

  async createQqQrChallenge(operation: OperationContext): Promise<QqQrChallenge> {
    this.ctx.log?.info?.('[auth:qr] 正在请求 QQ 扫码登录二维码')
    const resp = await this.client.rawRequest({
      url: 'https://ssl.ptlogin2.qq.com/ptqrshow',
      query: {
        appid: '716027609',
        e: 2,
        l: 'M',
        s: 3,
        d: 72,
        v: 4,
        t: `0.${Date.now()}`,
        daid: 383,
        pt_3rd_aid: '100497308',
        u1: 'https://graph.qq.com/oauth2.0/login_jump',
      },
      headers: {
        Referer: 'https://xui.ptlogin2.qq.com/',
      },
      responseType: 'arraybuffer',
      operation,
      timeoutMs: 10000,
    })

    const cookies = parseSetCookieHeader(resp.headers?.['set-cookie'])
    const qrsig = cookies.qrsig
    if (!qrsig) {
      this.ctx.log?.error?.('[auth:qr] QQ 二维码响应缺少 qrsig')
      throw new QqApiError('NETWORK_ERROR', '获取 QQ 登录二维码签名 (qrsig) 失败')
    }

    const bytes = toUint8Bytes(resp.body)
    if (bytes.byteLength < 33) {
      this.ctx.log?.error?.('[auth:qr] QQ 二维码图片字节长度异常', { byteLength: bytes.byteLength })
      throw new QqApiError('NETWORK_ERROR', '获取 QQ 登录二维码图片失败')
    }

    const qrImage = `data:image/png;base64,${bytesToBase64(bytes)}`
    const now = Date.now()
    this.ctx.log?.info?.('[auth:qr] QQ 扫码二维码生成成功', { byteLength: bytes.byteLength })
    return {
      channel: 'qq',
      qrImage,
      qrsig,
      cookies,
      createdAt: now,
      expiresAt: now + 120 * 1000,
    }
  }

  async pollQqQrChallenge(
    challenge: QqQrChallenge,
    operation: OperationContext,
  ): Promise<
    | { status: 'waiting' | 'scanned' | 'expired' }
    | { status: 'done'; session: QqSessionRecord; cookieString: string }
  > {
    const ptqrtoken = hash33(challenge.qrsig, 0)
    const resp = await this.client.rawRequest({
      url: 'https://ssl.ptlogin2.qq.com/ptqrlogin',
      query: {
        u1: 'https://graph.qq.com/oauth2.0/login_jump',
        ptqrtoken,
        ptredirect: 0,
        h: 1,
        t: 1,
        g: 1,
        from_ui: 1,
        ptlang: 2052,
        action: `0-0-${Date.now()}`,
        js_ver: 20102616,
        js_type: 1,
        pt_uistyle: 40,
        aid: '716027609',
        daid: 383,
        pt_3rd_aid: '100497308',
        has_onekey: 1,
      },
      headers: {
        Referer: 'https://xui.ptlogin2.qq.com/',
        Cookie: serializeCookieJar(challenge.cookies),
      },
      operation,
      timeoutMs: 8000,
    })

    Object.assign(challenge.cookies, parseSetCookieHeader(resp.headers?.['set-cookie']))
    const bodyText = typeof resp.body === 'string' ? resp.body : JSON.stringify(resp.body ?? '')

    const cbMatch = /ptuiCB\(\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*'([^']*)'/.exec(
      bodyText,
    )
    if (!cbMatch) {
      return { status: 'waiting' }
    }

    const code = cbMatch[1]
    const checkSigRawUrl = cbMatch[3]

    if (code === '66') return { status: 'waiting' }
    if (code === '67') return { status: 'scanned' }
    if (code === '65' || code === '68') {
      this.ctx.log?.info?.('[auth:qr] QQ 二维码已过期或被取消', { ptuiCode: code })
      return { status: 'expired' }
    }
    if (code !== '0' || !checkSigRawUrl) return { status: 'waiting' }

    this.ctx.log?.info?.('[auth:qr] QQ 扫码已确认，正在换取 OAuth 授权码与 QQ音乐凭据')
    const checkUrl = new URL(checkSigRawUrl)
    checkUrl.searchParams.set('nodirect', '1')
    const checkResp = await this.client.rawRequest({
      url: checkUrl.href,
      headers: {
        Referer: 'https://xui.ptlogin2.qq.com/',
        Cookie: serializeCookieJar(challenge.cookies),
      },
      operation,
      timeoutMs: 10000,
    })

    const sigCookies = {
      ...challenge.cookies,
      ...parseSetCookieHeader(checkResp.headers?.['set-cookie']),
    }
    const pSkey = sigCookies.p_skey
    if (!pSkey) {
      this.ctx.log?.error?.('[auth:qr] QQ check_sig 未返回 p_skey')
      throw new QqApiError('AUTH_REQUIRED', 'QQ 扫码授权未返回 p_skey，请重新扫码')
    }

    const gtk = hash33(pSkey, 5381)
    const formParams = new URLSearchParams({
      response_type: 'code',
      client_id: '100497308',
      redirect_uri: 'https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https://y.qq.com/',
      scope: 'get_user_info,get_app_friends',
      state: 'state',
      switch: '',
      from_ptlogin: '1',
      src: '1',
      update_auth: '1',
      openapi: '1010_1030',
      g_tk: String(gtk),
      auth_time: String(Date.now()),
      ui: randomHex(16),
    })

    const authResp = await this.client.rawRequest({
      url: 'https://graph.qq.com/oauth2.0/authorize',
      method: 'POST',
      headers: {
        Referer: 'https://graph.qq.com/oauth2.0/show',
        Origin: 'https://graph.qq.com',
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: serializeCookieJar(sigCookies),
      },
      body: formParams.toString(),
      operation,
      timeoutMs: 12000,
    })

    const finalUrl = String((authResp as any).url || '')
    let authCode = ''
    if (finalUrl) {
      try {
        authCode = new URL(finalUrl).searchParams.get('code') || ''
      } catch {
        // Ignore
      }
    }
    if (!authCode && typeof authResp.body === 'string') {
      authCode = /[?&]code=([A-Za-z0-9_-]+)/.exec(authResp.body)?.[1] || ''
    }
    if (!authCode) {
      this.ctx.log?.error?.('[auth:qr] QQ graph.qq.com authorize 未返回 code')
      throw new QqApiError('AUTH_REQUIRED', 'QQ OAuth 授权码换取失败，请重试')
    }

    const loginData = await this.client.rpc<any>(
      {
        module: 'QQConnectLogin.LoginServer',
        method: 'QQLogin',
        param: { code: authCode },
      },
      {
        platform: 'webAnon',
        operation,
      },
    )

    const session = this.sessionFromLoginServer(loginData, 2)
    this.ctx.log?.info?.('[auth:qr] QQ 扫码换取 QQ音乐会话成功', {
      uin: session.uin,
      hasRefreshKey: Boolean(session.refreshKey),
      keyExpiresIn: session.keyExpiresIn,
      needRefreshKeyIn: session.needRefreshKeyIn || 0,
    })
    const cookieString = this.stageLoginSession(session)
    return { status: 'done', session, cookieString }
  }

  // ==================== WeChat QR Login ====================

  async createWxQrChallenge(operation: OperationContext): Promise<WxQrChallenge> {
    this.ctx.log?.info?.('[auth:qr] 正在请求微信扫码登录二维码')
    const html = await this.client.getText('https://open.weixin.qq.com/connect/qrconnect', {
      query: {
        appid: 'wx48db31d50e334801',
        redirect_uri: 'https://y.qq.com/portal/wx_redirect.html?login_type=2&surl=https://y.qq.com/',
        response_type: 'code',
        scope: 'snsapi_login',
        state: 'state',
      },
      headers: {
        Referer: QQ_REFERER,
      },
      operation,
      timeoutMs: 10000,
    })

    const uuid =
      /uuid="([A-Za-z0-9_-]+)"/.exec(html)?.[1] ||
      /\/connect\/qrcode\/([A-Za-z0-9_-]+)/.exec(html)?.[1]
    if (!uuid) {
      this.ctx.log?.error?.('[auth:qr] 微信登录页未解析出二维码 UUID')
      throw new QqApiError('NETWORK_ERROR', '获取微信登录二维码 UUID 失败')
    }

    const imgResp = await this.client.rawRequest({
      url: `https://open.weixin.qq.com/connect/qrcode/${encodeURIComponent(uuid)}`,
      headers: {
        Referer: 'https://open.weixin.qq.com/connect/qrconnect',
      },
      responseType: 'arraybuffer',
      operation,
      timeoutMs: 10000,
    })

    const bytes = toUint8Bytes(imgResp.body)
    if (bytes.byteLength < 32) {
      this.ctx.log?.error?.('[auth:qr] 微信二维码图片字节长度异常', { byteLength: bytes.byteLength })
      throw new QqApiError('NETWORK_ERROR', '获取微信二维码图片数据失败')
    }

    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50
    const mime = isPng ? 'image/png' : 'image/jpeg'
    const qrImage = `data:${mime};base64,${bytesToBase64(bytes)}`
    const now = Date.now()
    this.ctx.log?.info?.('[auth:qr] 微信扫码二维码生成成功', { byteLength: bytes.byteLength })
    return {
      channel: 'wx',
      uuid,
      qrImage,
      createdAt: now,
      expiresAt: now + 180 * 1000,
    }
  }

  async pollWxQrChallenge(
    challenge: WxQrChallenge,
    operation: OperationContext,
  ): Promise<
    | { status: 'waiting' | 'scanned' | 'expired' }
    | { status: 'done'; session: QqSessionRecord; cookieString: string }
  > {
    let text = ''
    try {
      const resp = await this.client.rawRequest({
        url: 'https://lp.open.weixin.qq.com/connect/l/qrconnect',
        query: {
          uuid: challenge.uuid,
          _: Date.now(),
        },
        headers: {
          Referer: 'https://open.weixin.qq.com/',
        },
        operation,
        timeoutMs: 8000,
      })
      text = typeof resp.body === 'string' ? resp.body : ''
    } catch {
      operation.signal.throwIfAborted()
      // Long-poll timeout means still waiting for scan
      return { status: 'waiting' }
    }

    const errCode = Number(/wx_errcode\s*=\s*(\d+)/.exec(text)?.[1] || 0)
    const wxCode = /wx_code\s*=\s*['"]([^'"]*)['"]/.exec(text)?.[1] || ''

    if (errCode === 408 || errCode === 0) return { status: 'waiting' }
    if (errCode === 404) return { status: 'scanned' }
    if (errCode === 402 || errCode === 403) {
      this.ctx.log?.info?.('[auth:qr] 微信二维码已过期或被取消', { wxErrCode: errCode })
      return { status: 'expired' }
    }
    if (errCode !== 405 || !wxCode) return { status: 'waiting' }

    this.ctx.log?.info?.('[auth:qr] 微信扫码已确认，正在换取 QQ音乐登录凭据')
    const loginData = await this.client.rpc<any>(
      {
        module: 'music.login.LoginServer',
        method: 'Login',
        param: {
          code: wxCode,
          strAppid: 'wx48db31d50e334801',
        },
      },
      {
        platform: 'webAnon',
        operation,
      },
    )

    const session = this.sessionFromLoginServer(loginData, 1)
    this.ctx.log?.info?.('[auth:qr] 微信扫码换取 QQ音乐会话成功', {
      uin: session.uin,
      hasRefreshKey: Boolean(session.refreshKey),
      keyExpiresIn: session.keyExpiresIn,
      needRefreshKeyIn: session.needRefreshKeyIn || 0,
    })
    const cookieString = this.stageLoginSession(session)
    return { status: 'done', session, cookieString }
  }

  private sessionFromLoginServer(data: any, defaultLoginType: 1 | 2): QqSessionRecord {
    const uin = String(data?.str_musicid || data?.musicid || data?.uin || '')
      .replace(/^o+/i, '')
      .trim()
    const musickey = String(data?.musickey || data?.musicKey || '').trim()
    if (!uin || !musickey) {
      this.ctx.log?.error?.('[auth] LoginServer 未返回有效 uin 或 musickey', {
        hasUin: Boolean(uin),
        hasMusickey: Boolean(musickey),
      })
      throw new QqApiError('AUTH_REQUIRED', 'QQ音乐登录服务未返回有效凭据')
    }
    const loginType: 1 | 2 =
      Number(data?.loginType) === 1 || musickey.startsWith('W_X') ? 1 : defaultLoginType

    return {
      uin,
      encryptUin: String(data?.encryptUin || data?.euin || '').trim(),
      musickey,
      loginType,
      refreshKey: data?.refresh_key ? String(data.refresh_key) : undefined,
      refreshToken: data?.refresh_token ? String(data.refresh_token) : undefined,
      accessToken: data?.access_token ? String(data.access_token) : undefined,
      openid: data?.openid ? String(data.openid) : undefined,
      unionid: data?.unionid ? String(data.unionid) : undefined,
      expiredAt: Number(data?.expired_at) || undefined,
      needRefreshKeyIn: Number(data?.needRefreshKeyIn) || undefined,
      musickeyCreateTime: Number(data?.musickeyCreateTime) || Math.floor(Date.now() / 1000),
      keyExpiresIn: Number(data?.keyExpiresIn) || 259200,
      nickname: data?.nick ? decodeHtmlEntities(String(data.nick)) : undefined,
      avatarUrl: data?.logo ? ensureHttpsUrl(data.logo) : undefined,
      authExpired: false,
      lastVerifiedAt: Date.now(),
      updatedAt: Date.now(),
    }
  }
}
