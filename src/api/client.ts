import type {
  CredentialRef,
  JsonValue,
  OperationContext,
  PluginContext,
} from '@shiqianjiang/ceru-plugin-sdk'
import {
  MUSICU_URL,
  MUSICS_URL,
  PERMISSION_KEYS,
  PERMISSION_LABELS,
  QQ_ORIGIN,
  QQ_REFERER,
  WEB_USER_AGENT,
} from '../constants.js'
import { hash33, randomHex, zzcSign } from '../crypto/hash.js'
import type { QqSessionRecord } from '../types.js'

export type QqPlatformProfile = 'web' | 'webAnon' | 'android' | 'write'

export class QqApiError extends Error {
  readonly code:
    | 'AUTH_REQUIRED'
    | 'AUTH_EXPIRED'
    | 'RATE_LIMITED'
    | 'PERMISSION_DENIED'
    | 'NOT_FOUND'
    | 'INVALID_INPUT'
    | 'NETWORK_ERROR'
  readonly upstreamCode?: number

  constructor(
    code: QqApiError['code'],
    message: string,
    upstreamCode?: number,
  ) {
    super(message)
    this.name = 'QqApiError'
    this.code = code
    this.upstreamCode = upstreamCode
  }
}

export interface EnsurePermissionOptions {
  notifyOnDenied?: boolean
  contextLabel?: string
  forceToast?: boolean
  silentToast?: boolean
  skipPrompt?: boolean
}

export interface RpcSingleCall {
  module: string
  method: string
  param: Record<string, unknown>
}

export interface RpcCallOptions {
  platform?: QqPlatformProfile
  session?: QqSessionRecord | null
  credential?: CredentialRef | null
  signed?: boolean
  preserveBool?: boolean
  operation: OperationContext
  timeoutMs?: number
  permissionContext?: string
  silentPermissionToast?: boolean
  skipPermissionPrompt?: boolean
  /** True only during pre-login Cookie verification before credentials are stored in Vault */
  preLoginVerify?: boolean
  /** When true, return raw auth-expiry codes instead of throwing QqApiError('AUTH_EXPIRED') */
  ignoreAuthExpiry?: boolean
}

const STORAGE_DEVICE_IDS_KEY = 'tx.deviceIds.v1'
const PERMISSION_TOAST_COOLDOWN_MS = 15_000
const CREDENTIAL_AUTH_ERROR_RE = /未授权此来源使用账号凭据|账号授权已撤销|此功能尚未获得授权/
const AUTH_EXPIRED_CODES = new Set([1000, 1002, 104400, 104401])
const RATE_LIMIT_CODES = new Set([2000, 2001, 700000, 104604])

function convertBooleansToInts(value: unknown): unknown {
  if (typeof value === 'boolean') return value ? 1 : 0
  if (Array.isArray(value)) return value.map(convertBooleansToInts)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = convertBooleansToInts(v)
    }
    return out
  }
  return value
}

function sanitizeCookieTokenValue(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[^\x21-\x7e]/g, '')
    .replace(/[;,\\"]/g, '')
    .trim()
}

export function buildSessionCookie(
  session: Pick<QqSessionRecord, 'uin' | 'musickey' | 'loginType' | 'encryptUin'>,
): string {
  const cleanUin = sanitizeCookieTokenValue(String(session.uin).replace(/^o+/i, ''))
  const cleanKey = sanitizeCookieTokenValue(session.musickey)
  const loginType = session.loginType || (cleanKey.startsWith('W_X') ? 1 : 2)
  const parts = [
    `uin=o${cleanUin}`,
    `qqmusic_uin=${cleanUin}`,
    `qm_keyst=${cleanKey}`,
    `qqmusic_key=${cleanKey}`,
    `tmeLoginType=${loginType}`,
  ]
  const cleanEuin = sanitizeCookieTokenValue(session.encryptUin)
  if (cleanEuin) {
    parts.push(`euin=${cleanEuin}`)
  }
  return parts.join('; ')
}

export class QqMusicClient {
  private openUdid: string
  private qimei36: string
  private guid: string
  private loaded = false
  private readonly lastPermissionToastAt = new Map<string, number>()

  constructor(private readonly ctx: PluginContext) {
    this.openUdid = randomHex(16)
    this.qimei36 = randomHex(18)
    this.guid = randomHex(16)
  }

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const saved = (await this.ctx.storage.get(STORAGE_DEVICE_IDS_KEY)) as {
        openUdid?: string
        qimei36?: string
        guid?: string
      } | null
      if (
        saved &&
        typeof saved.openUdid === 'string' &&
        /^[0-9a-f]{24,64}$/i.test(saved.openUdid) &&
        typeof saved.qimei36 === 'string' &&
        /^[0-9a-f]{24,64}$/i.test(saved.qimei36) &&
        typeof saved.guid === 'string' &&
        /^[0-9a-f]{24,64}$/i.test(saved.guid)
      ) {
        this.openUdid = saved.openUdid
        this.qimei36 = saved.qimei36
        this.guid = saved.guid
        return
      }
      await this.ctx.storage.set(STORAGE_DEVICE_IDS_KEY, {
        openUdid: this.openUdid,
        qimei36: this.qimei36,
        guid: this.guid,
      } as unknown as JsonValue)
    } catch (err) {
      this.ctx.log?.debug?.('[client] 读取持久化设备标识失败，使用当前会话随机标识', {
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  getDeviceGuid(): string {
    return this.guid
  }

  getAndroidDeviceIds(): { openUdid: string; qimei36: string; guid: string } {
    return {
      openUdid: this.openUdid,
      qimei36: this.qimei36,
      guid: this.guid,
    }
  }

  log(
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    details?: Record<string, unknown>,
  ): void {
    this.ctx.log?.[level]?.(message, details as unknown as Record<string, JsonValue>)
  }

  formatPermissionMessage(key: string, contextLabel?: string): string {
    const label = PERMISSION_LABELS[key] || key
    const actionHint = contextLabel ? `，无法${contextLabel}` : ''
    return `未开启「${label}」权限${actionHint}。请前往「设置 → 插件管理 → QQ音乐 → 权限管理」手动开启后重试`
  }

  notifyPermissionMissing(
    key: string,
    contextLabel?: string,
    options?: { force?: boolean },
  ): string {
    const message = this.formatPermissionMessage(key, contextLabel)
    const now = Date.now()
    const lastAt = this.lastPermissionToastAt.get(key) || 0
    if (options?.force || now - lastAt >= PERMISSION_TOAST_COOLDOWN_MS) {
      this.lastPermissionToastAt.set(key, now)
      this.ctx.log?.warn?.('[perm] 插件权限未开启', {
        key,
        label: PERMISSION_LABELS[key] || key,
        context: contextLabel || '',
      })
      if (this.ctx.ui && typeof this.ctx.ui.toast === 'function') {
        void this.ctx.ui.toast({ level: 'warning', message }).catch(() => {})
      }
    }
    return message
  }

  async ensurePermission(
    key: string,
    operation?: OperationContext,
    requiredOrOptions: boolean | EnsurePermissionOptions = true,
    explicitOptions?: EnsurePermissionOptions,
  ): Promise<boolean> {
    const options =
      typeof requiredOrOptions === 'object' && requiredOrOptions !== null
        ? requiredOrOptions
        : explicitOptions
    const required =
      typeof requiredOrOptions === 'boolean'
        ? requiredOrOptions
        : requiredOrOptions?.notifyOnDenied !== false

    let { status } = await this.ctx.permissions.query({ key })
    if (status === 'prompt' && !options?.skipPrompt) {
      const grant = await this.ctx.permissions.request({
        key,
        intent: operation?.userIntent,
      })
      status = grant.status
    }
    if (status !== 'granted') {
      const message =
        (required || options?.notifyOnDenied) && !options?.silentToast
          ? this.notifyPermissionMissing(key, options?.contextLabel, {
              force: options?.forceToast,
            })
          : this.formatPermissionMessage(key, options?.contextLabel)
      if (required) {
        throw new QqApiError('PERMISSION_DENIED', message)
      }
      return false
    }
    return true
  }

  private buildComm(platform: QqPlatformProfile, session?: QqSessionRecord | null): Record<string, unknown> {
    const uin = session?.uin ? String(session.uin).replace(/^o+/i, '').trim() : '0'
    const numericUin = Number(uin) || 0
    const musickey = session?.musickey || ''
    const gtk = musickey ? hash33(musickey, 5381) : 5381
    const loginType = Number(session?.loginType || (musickey.startsWith('W_X') ? 1 : 2))

    if (platform === 'webAnon') {
      return {
        ct: 24,
        cv: 0,
        platform: 'yqq.json',
        format: 'json',
        inCharset: 'utf-8',
        outCharset: 'utf-8',
        g_tk: 5381,
      }
    }

    if (platform === 'android') {
      return {
        ct: 11,
        cv: 20090008,
        v: 20090008,
        chid: '10003505',
        tmeAppID: 'qqmusic',
        format: 'json',
        inCharset: 'utf-8',
        outCharset: 'utf-8',
        OpenUDID: this.openUdid,
        udid: this.openUdid,
        QIMEI36: this.qimei36,
        ...(musickey && uin !== '0'
          ? {
              qq: uin,
              uin: numericUin || uin,
              authst: musickey,
              tmeLoginType: loginType,
              g_tk: gtk,
            }
          : {}),
      }
    }

    if (platform === 'write') {
      return {
        ct: '11',
        cv: 13020508,
        v: 13020508,
        tmeAppID: 'qqmusic',
        format: 'json',
        inCharset: 'utf-8',
        outCharset: 'utf-8',
        notice: 0,
        needNewCode: 1,
        platform: 'yqq.json',
        uid: uin,
        qq: uin,
        uin,
        loginUin: uin,
        authst: musickey,
        tmeLoginType: String(loginType),
        g_tk: gtk,
        g_tk_new_20200303: gtk,
      }
    }

    // Default `web`
    return {
      ct: '24',
      cv: '4747474',
      platform: 'yqq.json',
      chid: '0',
      uin,
      g_tk: String(gtk),
      g_tk_new_20200303: String(gtk),
      format: 'json',
      inCharset: 'utf-8',
      outCharset: 'utf-8',
      notice: '0',
      needNewCode: 1,
      ...(musickey ? { authst: musickey, tmeLoginType: loginType } : {}),
    }
  }

  private async delayMs(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      const onAbort = () => {
        clearTimeout(timer)
        reject(signal.reason ?? new Error('Aborted'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  async batchRpc(calls: RpcSingleCall[], options: RpcCallOptions): Promise<any[]> {
    const {
      platform = options.session ? 'web' : 'webAnon',
      session,
      credential,
      signed = false,
      preserveBool = false,
      operation,
      timeoutMs = 12000,
    } = options

    const callNames = calls.map((c) => `${c.module}.${c.method}`)
    const startedAt = Date.now()

    operation.signal.throwIfAborted()
    await this.ensureLoaded()
    await this.ensurePermission(PERMISSION_KEYS.NETWORK, operation, true, {
      contextLabel: options.permissionContext || '连接 QQ音乐服务接口',
      silentToast: options.silentPermissionToast,
      skipPrompt: options.skipPermissionPrompt,
    })

    const hasAccountAuth = Boolean(credential?.kind === 'credential' || session?.musickey)
    if (hasAccountAuth && !options.preLoginVerify) {
      await this.ensurePermission(PERMISSION_KEYS.CREDENTIAL, operation, true, {
        contextLabel: options.permissionContext || '使用当前登录账号访问 QQ音乐接口',
        silentToast: options.silentPermissionToast,
        skipPrompt: options.skipPermissionPrompt,
      })
    }

    const envelope: Record<string, unknown> = {
      comm: this.buildComm(platform, session),
    }
    calls.forEach((call, idx) => {
      envelope[`req_${idx}`] = {
        module: call.module,
        method: call.method,
        param: preserveBool ? call.param : (convertBooleansToInts(call.param) as Record<string, unknown>),
      }
    })

    const bodyText = JSON.stringify(envelope)
    const targetUrl = signed
      ? `${MUSICS_URL}?_=${Date.now()}&sign=${encodeURIComponent(zzcSign(bodyText))}`
      : MUSICU_URL

    // Use Host Vault credential for initial un-rotated `u.y.qq.com` sessions, and switch to live
    // `session.musickey` Cookie whenever the session has been rotated/renewed or overridden in-place
    // (`ensurePermission` above strictly enforces `tx.credential` in both modes).
    const isSessionRotated = Boolean(
      session?.cookieOverridden ||
        session?.lastRefreshAt ||
        (session?.credentialId && credential?.id && session.credentialId !== credential.id),
    )
    const useVaultCredential = Boolean(
      credential?.kind === 'credential' && !isSessionRotated && !options.preLoginVerify,
    )
    const authMode = useVaultCredential
      ? 'vault'
      : session?.musickey
        ? 'session-cookie'
        : 'anon'

    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      Referer: QQ_REFERER,
      Origin: QQ_ORIGIN,
      'User-Agent': WEB_USER_AGENT,
    }

    if (session?.musickey && !useVaultCredential) {
      headers.Cookie = buildSessionCookie(session)
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      operation.signal.throwIfAborted()
      let resp
      try {
        resp = await this.ctx.http.request({
          url: targetUrl,
          method: 'POST',
          headers,
          body: bodyText,
          permissionKey: PERMISSION_KEYS.NETWORK,
          operation,
          timeoutMs,
          ...(useVaultCredential && credential ? { credential } : {}),
        })
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        if (CREDENTIAL_AUTH_ERROR_RE.test(errMsg)) {
          const contextLabel = options.permissionContext || '使用当前登录账号访问 QQ音乐接口'
          const message = options.silentPermissionToast
            ? this.formatPermissionMessage(PERMISSION_KEYS.CREDENTIAL, contextLabel)
            : this.notifyPermissionMissing(PERMISSION_KEYS.CREDENTIAL, contextLabel)
          throw new QqApiError('PERMISSION_DENIED', message)
        }
        if (attempt === 0 && !operation.signal.aborted) {
          this.ctx.log?.warn?.('[rpc] QQ音乐网络请求异常，准备第 2 次重试', {
            calls: callNames,
            platform,
            authMode,
            elapsedMs: Date.now() - startedAt,
            message: errMsg,
          })
          await this.delayMs(350, operation.signal)
          continue
        }
        if (!operation.signal.aborted) {
          this.ctx.log?.error?.('[rpc] QQ音乐网络请求失败', {
            calls: callNames,
            platform,
            authMode,
            elapsedMs: Date.now() - startedAt,
            message: errMsg,
          })
        }
        throw err
      }

      const elapsedMs = Date.now() - startedAt
      const parsed = this.parseJsonBody(resp.body)
      if (resp.status < 200 || resp.status >= 300 || !parsed) {
        if (attempt === 0 && resp.status >= 500 && !operation.signal.aborted) {
          this.ctx.log?.warn?.('[rpc] QQ音乐网关返回 5xx，准备重试', {
            calls: callNames,
            status: resp.status,
            elapsedMs,
          })
          await this.delayMs(350, operation.signal)
          continue
        }
        this.ctx.log?.error?.('[rpc] QQ音乐服务响应异常', {
          calls: callNames,
          platform,
          authMode,
          status: resp.status,
          hasJson: Boolean(parsed),
          elapsedMs,
        })
        throw new QqApiError('NETWORK_ERROR', `QQ音乐服务响应异常 (HTTP ${resp.status})`)
      }

      const globalCode = Number(parsed.code ?? 0)
      if (AUTH_EXPIRED_CODES.has(globalCode)) {
        if (options.ignoreAuthExpiry) {
          return calls.map((_, idx) => parsed[`req_${idx}`] ?? { code: globalCode, data: {} })
        }
        this.ctx.log?.warn?.('[rpc] QQ音乐网关返回登录过期状态码', {
          calls: callNames,
          platform,
          authMode,
          uin: session?.uin || '',
          globalCode,
          elapsedMs,
        })
        throw new QqApiError('AUTH_EXPIRED', 'QQ音乐登录状态已过期', globalCode)
      }
      if (RATE_LIMIT_CODES.has(globalCode)) {
        this.ctx.log?.warn?.('[rpc] QQ音乐网关触发限流/风控状态码', {
          calls: callNames,
          platform,
          authMode,
          globalCode,
          attempt: attempt + 1,
          elapsedMs,
        })
        if (attempt === 0) {
          await this.delayMs(650, operation.signal)
          continue
        }
        throw new QqApiError('RATE_LIMITED', 'QQ音乐接口请求过于频繁，请稍后再试', globalCode)
      }
      if (globalCode !== 0) {
        this.ctx.log?.error?.('[rpc] QQ音乐网关返回非 0 顶层错误码', {
          calls: callNames,
          platform,
          authMode,
          globalCode,
          elapsedMs,
        })
        throw new QqApiError('NETWORK_ERROR', `QQ音乐网关返回错误 (${globalCode})`, globalCode)
      }

      let hitRateLimit = false
      let rateLimitSubCode = 0
      const results: any[] = []
      const subCodes: Record<string, number> = {}
      for (let idx = 0; idx < calls.length; idx++) {
        const sub = parsed[`req_${idx}`] ?? (calls.length === 1 ? parsed.req : undefined)
        const subCode = Number(sub?.code ?? 0)
        subCodes[callNames[idx]] = subCode
        if (AUTH_EXPIRED_CODES.has(subCode) && !options.ignoreAuthExpiry) {
          this.ctx.log?.warn?.('[rpc] QQ音乐子接口返回登录凭据失效状态码', {
            call: callNames[idx],
            platform,
            authMode,
            uin: session?.uin || '',
            subCode,
            elapsedMs,
          })
          throw new QqApiError('AUTH_EXPIRED', 'QQ音乐登录凭据已失效', subCode)
        }
        if (RATE_LIMIT_CODES.has(subCode)) {
          hitRateLimit = true
          rateLimitSubCode = subCode
          break
        }
        if (subCode !== 0) {
          this.ctx.log?.warn?.('[rpc] QQ音乐子接口返回非 0 业务码', {
            call: callNames[idx],
            platform,
            authMode,
            subCode,
            elapsedMs,
          })
        }
        results.push(sub)
      }

      if (hitRateLimit) {
        this.ctx.log?.warn?.('[rpc] QQ音乐子接口触发限流', {
          calls: callNames,
          platform,
          authMode,
          subCode: rateLimitSubCode,
          attempt: attempt + 1,
          elapsedMs,
        })
        if (attempt === 0 && session?.musickey) {
          await this.delayMs(500, operation.signal)
          continue
        }
        throw new QqApiError('RATE_LIMITED', 'QQ音乐接口访问繁忙，请稍后重试', rateLimitSubCode)
      }

      if (elapsedMs >= 2500) {
        this.ctx.log?.info?.('[rpc] QQ音乐慢请求完成', {
          calls: callNames,
          platform,
          authMode,
          subCodes,
          elapsedMs,
        })
      } else {
        this.ctx.log?.debug?.('[rpc] QQ音乐请求完成', {
          calls: callNames,
          platform,
          authMode,
          subCodes,
          elapsedMs,
        })
      }

      return results
    }

    throw new QqApiError('NETWORK_ERROR', 'QQ音乐请求未完成')
  }

  async rpc<T = any>(call: RpcSingleCall, options: RpcCallOptions): Promise<T> {
    const [sub] = await this.batchRpc([call], options)
    const subCode = Number(sub?.code ?? -1)
    if (subCode !== 0) {
      if (subCode === 10004) {
        throw new QqApiError('NOT_FOUND', '歌单或资源不存在，或当前账号无访问权限', subCode)
      }
      if (subCode === 80120) {
        throw new QqApiError('AUTH_REQUIRED', '此个性化歌单需要先登录 QQ音乐账号', subCode)
      }
      throw new QqApiError(
        'NETWORK_ERROR',
        `QQ音乐业务错误 (${call.module}.${call.method}: ${subCode})`,
        subCode,
      )
    }
    return (sub?.data ?? sub) as T
  }

  async getJson<T = any>(
    url: string,
    options: {
      query?: Record<string, string | number | undefined>
      headers?: Record<string, string>
      session?: QqSessionRecord | null
      operation: OperationContext
      timeoutMs?: number
    },
  ): Promise<T> {
    const rawText = await this.getText(url, options)
    const cleaned = this.stripJsonp(rawText)
    try {
      return JSON.parse(cleaned) as T
    } catch {
      this.ctx.log?.warn?.('[http] 解析 QQ音乐 JSON 响应失败', {
        url,
        previewLen: cleaned.length,
      })
      throw new QqApiError('NETWORK_ERROR', '无法解析 QQ音乐 JSON 响应')
    }
  }

  async getText(
    url: string,
    options: {
      query?: Record<string, string | number | undefined>
      headers?: Record<string, string>
      session?: QqSessionRecord | null
      operation: OperationContext
      timeoutMs?: number
    },
  ): Promise<string> {
    options.operation.signal.throwIfAborted()
    await this.ensureLoaded()
    await this.ensurePermission(PERMISSION_KEYS.NETWORK, options.operation, true)
    if (options.session?.musickey) {
      await this.ensurePermission(PERMISSION_KEYS.CREDENTIAL, options.operation, true, {
        contextLabel: '携带账号状态访问 QQ音乐页面接口',
      })
    }

    const fullUrl = this.appendQuery(url, options.query)
    const headers: Record<string, string> = {
      Referer: QQ_REFERER,
      Origin: QQ_ORIGIN,
      'User-Agent': WEB_USER_AGENT,
      ...options.headers,
    }
    if (options.session?.musickey && !headers.Cookie) {
      headers.Cookie = buildSessionCookie(options.session)
    }

    const startedAt = Date.now()
    const resp = await this.ctx.http.request({
      url: fullUrl,
      method: 'GET',
      headers,
      permissionKey: PERMISSION_KEYS.NETWORK,
      operation: options.operation,
      timeoutMs: options.timeoutMs ?? 12000,
    })
    this.ctx.log?.debug?.('[http] GET 文本请求完成', {
      url,
      status: resp.status,
      elapsedMs: Date.now() - startedAt,
    })

    if (typeof resp.body === 'string') return resp.body
    if (resp.body && typeof resp.body === 'object') return JSON.stringify(resp.body)
    return ''
  }

  async rawRequest(options: {
    url: string
    method?: 'GET' | 'POST'
    query?: Record<string, string | number | undefined>
    headers?: Record<string, string>
    body?: string
    responseType?: 'arraybuffer'
    operation: OperationContext
    timeoutMs?: number
  }) {
    options.operation.signal.throwIfAborted()
    await this.ensureLoaded()
    await this.ensurePermission(PERMISSION_KEYS.NETWORK, options.operation, true)
    const fullUrl = this.appendQuery(options.url, options.query)
    const startedAt = Date.now()
    try {
      const resp = await this.ctx.http.request({
        url: fullUrl,
        method: options.method ?? 'GET',
        headers: {
          'User-Agent': WEB_USER_AGENT,
          ...options.headers,
        },
        ...(options.body !== undefined ? { body: options.body } : {}),
        ...(options.responseType === 'arraybuffer' ? { responseType: 'arraybuffer' } : {}),
        permissionKey: PERMISSION_KEYS.NETWORK,
        operation: options.operation,
        timeoutMs: options.timeoutMs ?? 15000,
      })
      this.ctx.log?.debug?.('[http] 原始请求完成', {
        method: options.method ?? 'GET',
        url: options.url,
        status: resp.status,
        elapsedMs: Date.now() - startedAt,
      })
      return resp
    } catch (err) {
      if (!options.operation.signal.aborted) {
        this.ctx.log?.warn?.('[http] 原始请求失败', {
          method: options.method ?? 'GET',
          url: options.url,
          elapsedMs: Date.now() - startedAt,
          message: err instanceof Error ? err.message : String(err),
        })
      }
      throw err
    }
  }

  private appendQuery(baseUrl: string, query?: Record<string, string | number | undefined>): string {
    if (!query) return baseUrl
    const target = new URL(baseUrl)
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) {
        target.searchParams.set(k, String(v))
      }
    }
    return target.href
  }

  private stripJsonp(raw: string): string {
    const trimmed = raw.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) return trimmed
    const match = /^[a-zA-Z0-9_$]+\s*\(([\s\S]*)\)\s*;?$/.exec(trimmed)
    return match ? match[1] : trimmed
  }

  private parseJsonBody(body: unknown): any {
    if (!body) return null
    if (typeof body === 'object') return body
    if (typeof body === 'string') {
      try {
        return JSON.parse(this.stripJsonp(body))
      } catch {
        return null
      }
    }
    return null
  }
}
