import type {
  OperationContext,
  PluginContext,
  ResolveResult,
  ResourceRef,
} from '@shiqianjiang/ceru-plugin-sdk'
import {
  DEFAULT_CDN_BASE,
  PERMISSION_KEYS,
  QQ_ORIGIN,
  QQ_REFERER,
  QUALITIES,
  STREAM_TRANSFORM_ID,
  WEB_USER_AGENT,
  type TxQuality,
} from '../constants.js'
import { ensureHttpsUrl } from '../crypto/hash.js'
import type { NormalizedTrackInfo, PluginRuntimeSettings } from '../types.js'
import type { AuthCallContext, QqCatalogApi } from './catalog.js'
import { QqApiError, type QqMusicClient } from './client.js'

interface QualityFileSpec {
  quality: TxQuality
  prefix: string
  ext: string
  encrypted: boolean
  contentType: string
}

const PLAIN_SPECS_BY_QUALITY: Record<TxQuality, QualityFileSpec[]> = {
  master: [
    { quality: 'master', prefix: 'AI00', ext: '.flac', encrypted: false, contentType: 'audio/flac' },
  ],
  atmos_plus: [
    { quality: 'atmos_plus', prefix: 'Q001', ext: '.flac', encrypted: false, contentType: 'audio/flac' },
  ],
  atmos: [
    { quality: 'atmos', prefix: 'Q000', ext: '.flac', encrypted: false, contentType: 'audio/flac' },
  ],
  hires: [
    { quality: 'hires', prefix: 'RS01', ext: '.flac', encrypted: false, contentType: 'audio/flac' },
  ],
  flac: [
    { quality: 'flac', prefix: 'F000', ext: '.flac', encrypted: false, contentType: 'audio/flac' },
    { quality: 'flac', prefix: 'O801', ext: '.ogg', encrypted: false, contentType: 'audio/ogg' },
  ],
  '320k': [
    { quality: '320k', prefix: 'M800', ext: '.mp3', encrypted: false, contentType: 'audio/mpeg' },
    { quality: '320k', prefix: 'O800', ext: '.ogg', encrypted: false, contentType: 'audio/ogg' },
  ],
  '192k': [
    { quality: '192k', prefix: 'C600', ext: '.m4a', encrypted: false, contentType: 'audio/mp4' },
    { quality: '192k', prefix: 'O600', ext: '.ogg', encrypted: false, contentType: 'audio/ogg' },
  ],
  '128k': [
    { quality: '128k', prefix: 'M500', ext: '.mp3', encrypted: false, contentType: 'audio/mpeg' },
    { quality: '128k', prefix: 'C400', ext: '.m4a', encrypted: false, contentType: 'audio/mp4' },
  ],
}

const ENCRYPTED_SPECS_BY_QUALITY: Partial<Record<TxQuality, QualityFileSpec[]>> = {
  master: [
    { quality: 'master', prefix: 'AIM0', ext: '.mflac', encrypted: true, contentType: 'audio/flac' },
  ],
  atmos_plus: [
    { quality: 'atmos_plus', prefix: 'Q0M1', ext: '.mflac', encrypted: true, contentType: 'audio/flac' },
  ],
  atmos: [
    { quality: 'atmos', prefix: 'Q0M0', ext: '.mflac', encrypted: true, contentType: 'audio/flac' },
  ],
  flac: [
    { quality: 'flac', prefix: 'F0M0', ext: '.mflac', encrypted: true, contentType: 'audio/flac' },
    { quality: 'flac', prefix: 'O8M1', ext: '.mgg', encrypted: true, contentType: 'audio/ogg' },
  ],
  '320k': [
    { quality: '320k', prefix: 'O8M0', ext: '.mgg', encrypted: true, contentType: 'audio/ogg' },
  ],
}

const LEGACY_QUALITY_ALIASES: Record<string, TxQuality> = {
  low: '128k',
  standard: '192k',
  high: '320k',
  lossless: 'flac',
  flac24bit: 'hires',
}

function normalizeRequestedQuality(requested: string | undefined): TxQuality {
  if (!requested) return '320k'
  if ((QUALITIES as readonly string[]).includes(requested)) return requested as TxQuality
  return LEGACY_QUALITY_ALIASES[requested] || '320k'
}

function selectCdnBase(sipList: unknown): string {
  if (Array.isArray(sipList)) {
    for (const raw of sipList) {
      if (typeof raw !== 'string' || !raw.trim()) continue
      const https = ensureHttpsUrl(raw)
      try {
        const parsed = new URL(https)
        if (
          parsed.hostname.endsWith('.qqmusic.qq.com') ||
          parsed.hostname.endsWith('.music.tc.qq.com')
        ) {
          return parsed.href.endsWith('/') ? parsed.href : parsed.href + '/'
        }
      } catch {
        // Ignore malformed sip
      }
    }
  }
  return DEFAULT_CDN_BASE
}

function joinCdnUrl(base: string, purl: string): string {
  if (/^https?:\/\//i.test(purl)) return ensureHttpsUrl(purl)
  const cleanBase = base.endsWith('/') ? base : base + '/'
  const cleanPath = purl.startsWith('/') ? purl.slice(1) : purl
  return cleanBase + cleanPath
}

export class QqPlaybackService {
  private readonly playbackVkeys = new Map<string, { vkey: string; capturedAt: number }>()

  constructor(
    private readonly ctx: PluginContext,
    private readonly client: QqMusicClient,
    private readonly catalog: QqCatalogApi,
  ) {}

  rememberPlaybackVkey(songMid: string, resolvedUrl: string): void {
    const cleanMid = String(songMid || '').trim()
    if (!cleanMid || !resolvedUrl) return
    try {
      const vkey = new URL(resolvedUrl).searchParams.get('vkey')?.trim() || ''
      if (!vkey || vkey.length > 4096) return
      if (this.playbackVkeys.size >= 512) {
        const oldestKey = this.playbackVkeys.keys().next().value
        if (oldestKey) this.playbackVkeys.delete(oldestKey)
      }
      this.playbackVkeys.set(cleanMid, { vkey, capturedAt: Date.now() })
    } catch {
      // Ignore malformed URL
    }
  }

  getPlaybackVkey(songMid: string): string {
    const cleanMid = String(songMid || '').trim()
    if (!cleanMid) return ''
    const hit = this.playbackVkeys.get(cleanMid)
    if (!hit) return ''
    if (Date.now() - hit.capturedAt > 15 * 60 * 1000) {
      this.playbackVkeys.delete(cleanMid)
      return ''
    }
    return hit.vkey
  }

  async resolveTrack(
    resource: ResourceRef,
    requestedQuality: string | undefined,
    settings: PluginRuntimeSettings,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<ResolveResult> {
    try {
      const targetQuality = normalizeRequestedQuality(requestedQuality)
      const trackMeta = await this.resolveTrackMetadata(resource, auth, operation)
      const songMid = trackMeta.songMid
      const mediaMid = trackMeta.mediaMid || songMid
      if (!songMid) {
        return this.ctx.playback.failure({
          code: 'NOT_FOUND',
          message: '无效的 QQ音乐歌曲标识',
        })
      }

      const maxIdx = QUALITIES.indexOf(targetQuality)
      const descendingQualities = QUALITIES.slice(0, maxIdx + 1).reverse()

      const requestHeaders = {
        Referer: QQ_REFERER,
        Origin: QQ_ORIGIN,
        'User-Agent': WEB_USER_AGENT,
      }
      const expiresAt = Date.now() + 2 * 60 * 60 * 1000 // 2 hours

      // 1. If signed in and requesting high-end encrypted-primary tiers (`master`, `atmos_plus`, `atmos`),
      // try plain first for that tier, or EVkey QMCv2 stream when plain is absent.
      const plainCandidates: { spec: QualityFileSpec; filename: string }[] = []
      for (const q of descendingQualities) {
        for (const spec of PLAIN_SPECS_BY_QUALITY[q] || []) {
          plainCandidates.push({
            spec,
            filename: `${spec.prefix}${mediaMid}${spec.ext}`,
          })
        }
      }

      // Batch query `UrlGetVkey` (plain streams)
      const plainHit = await this.queryPlainVkey(songMid, plainCandidates, auth, operation)

      // Check if we got the exact requested tier in plain, OR if an encrypted tier higher than `plainHit` is available
      const needEncryptedAttempt =
        !!auth.session?.musickey &&
        settings.preferEncryptedLossless &&
        (!plainHit || QUALITIES.indexOf(plainHit.spec.quality) < maxIdx)

      if (needEncryptedAttempt) {
        const minBetterIdx = plainHit ? QUALITIES.indexOf(plainHit.spec.quality) + 1 : 0
        const encQualities = QUALITIES.slice(minBetterIdx, maxIdx + 1).reverse()
        const encCandidates: { spec: QualityFileSpec; filename: string }[] = []
        for (const q of encQualities) {
          for (const spec of ENCRYPTED_SPECS_BY_QUALITY[q] || []) {
            encCandidates.push({
              spec,
              filename: `${spec.prefix}${mediaMid}${spec.ext}`,
            })
          }
        }

        if (encCandidates.length > 0) {
          const streamGranted = await this.client.ensurePermission(
            PERMISSION_KEYS.STREAM,
            operation,
            false,
          )
          if (streamGranted) {
            const encHit = await this.queryEncryptedEVkey(
              songMid,
              encCandidates,
              auth,
              operation,
            ).catch((err) => {
              operation.signal.throwIfAborted()
              if (err instanceof QqApiError && err.code === 'AUTH_EXPIRED') {
                throw err
              }
              return null
            })
            if (encHit) {
              this.rememberPlaybackVkey(songMid, encHit.url)
              this.ctx.log?.info?.('[playback] QQ音乐音源解析成功 (QMCv2 加密无损流)', {
                songMid,
                targetQuality,
                resolvedQuality: encHit.spec.quality,
                ext: encHit.spec.ext,
              })
              return {
                ok: true,
                url: encHit.url,
                expiresAt,
                requestHeaders,
                stream: {
                  contentType: encHit.spec.contentType,
                  transform: STREAM_TRANSFORM_ID,
                  info: {
                    ekey: encHit.ekey,
                  },
                },
              }
            }
          }
        }
      }

      if (plainHit) {
        this.rememberPlaybackVkey(songMid, plainHit.url)
        this.ctx.log?.info?.('[playback] QQ音乐音源解析成功 (直出流)', {
          songMid,
          targetQuality,
          resolvedQuality: plainHit.spec.quality,
          ext: plainHit.spec.ext,
          signedIn: Boolean(auth.session?.musickey),
        })
        return {
          ok: true,
          url: plainHit.url,
          expiresAt,
          requestHeaders,
        }
      }

      // Optional trial preview fallback (`RS02<mediaMid>.mp3`) ONLY when explicitly enabled in settings
      if (settings.allowTrialFallback && trackMeta.trySize > 0) {
        const trialSpec: QualityFileSpec = {
          quality: '128k',
          prefix: 'RS02',
          ext: '.mp3',
          encrypted: false,
          contentType: 'audio/mpeg',
        }
        const trialHit = await this.queryPlainVkey(
          songMid,
          [{ spec: trialSpec, filename: `RS02${mediaMid}.mp3` }],
          auth,
          operation,
        ).catch((err) => {
          operation.signal.throwIfAborted()
          if (err instanceof QqApiError && err.code === 'AUTH_EXPIRED') {
            throw err
          }
          return null
        })
        if (trialHit) {
          this.ctx.log?.info?.('[playback] QQ音乐降级播放官方试听片段', { songMid })
          void this.ctx.ui
            .toast({
              level: 'info',
              message: '当前账号无完整版权权限，正在播放 QQ音乐官方试听片段',
            })
            .catch(() => {})
          return {
            ok: true,
            url: trialHit.url,
            expiresAt,
            requestHeaders,
          }
        }
      }

      // Explicit VIP / copyright failure message (recovery: default allows cross-source `player.resolve` hook)
      const isSignedIn = !!auth.session?.musickey
      this.ctx.log?.warn?.('[playback] QQ音乐音源不可用', {
        songMid,
        targetQuality,
        payPlay: trackMeta.payPlay,
        signedIn: isSignedIn,
      })
      if (trackMeta.payPlay > 0) {
        return this.ctx.playback.failure({
          code: isSignedIn ? 'PERMISSION_DENIED' : 'AUTH_REQUIRED',
          message: isSignedIn
            ? '此歌曲需要 QQ音乐绿钻 / 超级会员或数字专辑权限'
            : '此歌曲为 QQ音乐 VIP 曲目，请先从右上角账号菜单登录会员账号',
          recovery: { mode: 'default' },
        })
      }

      return this.ctx.playback.failure({
        code: 'NOT_FOUND',
        message: 'QQ音乐暂未提供此歌曲的可播放音源（可能受版权或地区限制）',
        recovery: { mode: 'default' },
      })
    } catch (error) {
      // Allow `withAuthRetry` wrapper to catch `AUTH_EXPIRED`, refresh `musickey`, and retry `resolveTrack`!
      if (error instanceof QqApiError && error.code === 'AUTH_EXPIRED' && auth.session) {
        throw error
      }
      this.ctx.log?.warn?.('[playback] 解析 QQ音乐播放地址异常', {
        resourceId: String(resource.id || ''),
        code: error instanceof QqApiError ? error.code : 'INTERNAL',
        message: error instanceof Error ? error.message : String(error),
      })
      if (error instanceof QqApiError) {
        return this.ctx.playback.failure({
          code:
            error.code === 'AUTH_REQUIRED' || error.code === 'AUTH_EXPIRED'
              ? 'AUTH_REQUIRED'
              : error.code === 'PERMISSION_DENIED'
                ? 'PERMISSION_DENIED'
                : error.code === 'NOT_FOUND'
                  ? 'NOT_FOUND'
                  : 'NETWORK_ERROR',
          message: error.message,
          recovery: { mode: 'default' },
        })
      }
      return this.ctx.playback.failure({
        code: 'INTERNAL',
        message: error instanceof Error ? error.message : '解析 QQ音乐播放地址失败',
        recovery: { mode: 'default' },
      })
    }
  }

  private async resolveTrackMetadata(
    resource: ResourceRef,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<
    Pick<NormalizedTrackInfo, 'songMid' | 'mediaMid' | 'payPlay' | 'trySize' | 'qualitySizes'>
  > {
    const rawId = String(resource.id || '').trim()
    const data = (resource.data || {}) as Record<string, any>

    if (typeof data.songMid === 'string' && data.songMid && typeof data.mediaMid === 'string' && data.mediaMid) {
      return {
        songMid: data.songMid,
        mediaMid: data.mediaMid,
        payPlay: Number(data.payPlay || 0),
        trySize: Number(data.trySize || 0),
        qualitySizes: (data.qualitySizes || {}) as Partial<Record<TxQuality, number>>,
      }
    }

    const cached = !/^\d+$/.test(rawId) ? this.catalog.getCachedTrack(rawId) : undefined
    if (cached) {
      return cached
    }

    // Fetch live song detail so cross-plugin routed tracks (`scope: 'provider'` without `ref.data`) resolve `media_mid` accurately!
    const detail = await this.catalog.getSongDetail(rawId, auth, operation).catch(() => null)
    if (detail) {
      return detail
    }

    return {
      songMid: rawId,
      mediaMid: rawId,
      payPlay: 0,
      trySize: 0,
      qualitySizes: {},
    }
  }

  private async queryPlainVkey(
    songMid: string,
    candidates: { spec: QualityFileSpec; filename: string }[],
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<{ spec: QualityFileSpec; url: string } | null> {
    if (!candidates.length) return null
    const uin = auth.session?.uin ? String(auth.session.uin) : '0'
    const data = await this.client.rpc<any>(
      {
        module: 'music.vkey.GetVkey',
        method: 'UrlGetVkey',
        param: {
          uin,
          guid: this.client.getDeviceGuid(),
          filename: candidates.map((c) => c.filename),
          songmid: new Array(candidates.length).fill(songMid),
          songtype: new Array(candidates.length).fill(0),
          ctx: 0,
        },
      },
      {
        // Guest mode uses Android profile for higher plain stream availability; signed-in uses Web/Android credentials
        platform: auth.session ? 'web' : 'android',
        session: auth.session,
        credential: auth.credential,
        operation,
      },
    )

    const byFilename = new Map<string, any>()
    const infoList = Array.isArray(data?.midurlinfo) ? data.midurlinfo : []
    for (const row of infoList) {
      const fn = String(row?.filename || '').trim()
      if (fn) byFilename.set(fn, row)
    }

    const cdnBase = selectCdnBase(data?.sip)
    for (const candidate of candidates) {
      const hit = byFilename.get(candidate.filename)
      const purl = String(hit?.purl || '').trim()
      const resCode = Number(hit?.result ?? 0)
      if (purl && (resCode === 0 || !hit?.result)) {
        return {
          spec: candidate.spec,
          url: joinCdnUrl(cdnBase, purl),
        }
      }
    }

    return null
  }

  private async queryEncryptedEVkey(
    songMid: string,
    candidates: { spec: QualityFileSpec; filename: string }[],
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<{ spec: QualityFileSpec; url: string; ekey: string } | null> {
    if (!candidates.length || !auth.session?.musickey) return null

    const data = await this.client.rpc<any>(
      {
        module: 'music.vkey.GetEVkey',
        method: 'CgiGetEVkey',
        param: {
          uin: String(auth.session.uin),
          guid: this.client.getDeviceGuid(),
          filename: candidates.map((c) => c.filename),
          songmid: new Array(candidates.length).fill(songMid),
          // `songtype: 1` is required on `CgiGetEVkey` so upstream includes `ekey` alongside `purl`!
          songtype: new Array(candidates.length).fill(1),
          ctx: 1,
          downloadfrom: 0,
          referer: 'y.qq.com',
          scene: 0,
        },
      },
      {
        platform: 'write',
        session: auth.session,
        credential: auth.credential,
        operation,
      },
    )

    const byFilename = new Map<string, any>()
    const infoList = Array.isArray(data?.midurlinfo) ? data.midurlinfo : []
    for (const row of infoList) {
      const fn = String(row?.filename || '').trim()
      if (fn) byFilename.set(fn, row)
    }

    const cdnBase = selectCdnBase(data?.sip)
    for (const candidate of candidates) {
      const hit = byFilename.get(candidate.filename)
      const purl = String(hit?.purl || '').trim()
      const ekey = String(hit?.ekey || '').trim()
      const resCode = Number(hit?.result ?? 0)
      if (purl && ekey && (resCode === 0 || !hit?.result)) {
        return {
          spec: candidate.spec,
          url: joinCdnUrl(cdnBase, purl),
          ekey,
        }
      }
    }

    return null
  }
}
