import type {
  CredentialRef,
  OperationContext,
  PluginContext,
} from '@shiqianjiang/ceru-plugin-sdk'
import {
  MUSICU_URL,
  MUSICS_URL,
  PERMISSION_KEYS,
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
}

const AUTH_EXPIRED_CODES = new Set([1000, 104400, 104401])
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

export function buildSessionCookie(session: Pick<QqSessionRecord, 'uin' | 'musickey' | 'loginType' | 'encryptUin'>): string {
  const cleanUin = String(session.uin).replace(/^o+/i, '').trim()
  const parts = [
    `uin=o${cleanUin}`,
    `qqmusic_uin=${cleanUin}`,
    `qm_keyst=${session.musickey}`,
    `qqmusic_key=${session.musickey}`,
    `tmeLoginType=${session.loginType || (session.musickey.startsWith('W_X') ? 1 : 2)}`,
  ]
  if (session.encryptUin) {
    parts.push(`euin=${session.encryptUin}`)
  }
  return parts.join('; ')
}

export class QqMusicClient {
  private readonly openUdid: string
  private readonly qimei36: string
  private readonly guid: string
  private networkDeniedLogged = false

  constructor(private readonly ctx: PluginContext) {
    this.openUdid = randomHex(16)
    this.qimei36 = randomHex(18)
    this.guid = randomHex(16)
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

  async ensurePermission(key: string, operation?: OperationContext, required = true): Promise<boolean> {
    let { status } = await this.ctx.permissions.query({ key })
    if (status === 'prompt') {
      const grant = await this.ctx.permissions.request({
        key,
        intent: operation?.userIntent,
      })
      status = grant.status
    }
    if (status !== 'granted') {
      if (required) {
        if (!this.networkDeniedLogged) {
          this.networkDeniedLogged = true
        }
        throw new QqApiError('PERMISSION_DENIED', `请在插件权限设置中允许「${key}」权限`)
      }
      return false
    }
    return true
  }

  private buildComm(platform: QqPlatformProfile, session?: QqSessionRecord | null): Record<string, unknown> {
    const uin = session?.uin ? String(session.uin).replace(/^o+/i, '') : '0'
    const musickey = session?.musickey || ''
    const gtk = musickey ? hash33(musickey, 5381) : 5381
    const loginType = session?.loginType || (musickey.startsWith('W_X') ? 1 : 2)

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
        ct: '11',
        cv: '20090008',
        v: '20090008',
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
              uin,
              authst: musickey,
              tmeLoginType: String(loginType),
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

    operation.signal.throwIfAborted()
    await this.ensurePermission(PERMISSION_KEYS.NETWORK, operation, true)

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

    const useVaultCredential =
      !!credential &&
      !session?.cookieOverridden &&
      (await this.ensurePermission(PERMISSION_KEYS.CREDENTIAL, operation, false))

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
        if (attempt === 0 && !operation.signal.aborted) {
          await this.delayMs(350, operation.signal)
          continue
        }
        throw err
      }

      const parsed = this.parseJsonBody(resp.body)
      if (resp.status < 200 || resp.status >= 300 || !parsed) {
        if (attempt === 0 && resp.status >= 500 && !operation.signal.aborted) {
          await this.delayMs(350, operation.signal)
          continue
        }
        throw new QqApiError('NETWORK_ERROR', `QQ音乐服务响应异常 (HTTP ${resp.status})`)
      }

      const globalCode = Number(parsed.code ?? 0)
      if (AUTH_EXPIRED_CODES.has(globalCode)) {
        throw new QqApiError('AUTH_EXPIRED', 'QQ音乐登录状态已过期', globalCode)
      }
      if (RATE_LIMIT_CODES.has(globalCode)) {
        if (attempt === 0) {
          await this.delayMs(650, operation.signal)
          continue
        }
        throw new QqApiError('RATE_LIMITED', 'QQ音乐接口请求过于频繁，请稍后再试', globalCode)
      }
      if (globalCode !== 0) {
        throw new QqApiError('NETWORK_ERROR', `QQ音乐网关返回错误 (${globalCode})`, globalCode)
      }

      let hitRateLimit = false
      const results: any[] = []
      for (let idx = 0; idx < calls.length; idx++) {
        const sub = parsed[`req_${idx}`] ?? (calls.length === 1 ? parsed.req : undefined)
        const subCode = Number(sub?.code ?? 0)
        if (AUTH_EXPIRED_CODES.has(subCode)) {
          throw new QqApiError('AUTH_EXPIRED', 'QQ音乐登录凭据已失效', subCode)
        }
        if (RATE_LIMIT_CODES.has(subCode)) {
          hitRateLimit = true
          break
        }
        results.push(sub)
      }

      if (hitRateLimit) {
        if (attempt === 0 && session?.musickey) {
          await this.delayMs(500, operation.signal)
          continue
        }
        throw new QqApiError('RATE_LIMITED', 'QQ音乐接口访问繁忙，请稍后重试')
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
    await this.ensurePermission(PERMISSION_KEYS.NETWORK, options.operation, true)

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

    const resp = await this.ctx.http.request({
      url: fullUrl,
      method: 'GET',
      headers,
      permissionKey: PERMISSION_KEYS.NETWORK,
      operation: options.operation,
      timeoutMs: options.timeoutMs ?? 12000,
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
    await this.ensurePermission(PERMISSION_KEYS.NETWORK, options.operation, true)
    const fullUrl = this.appendQuery(options.url, options.query)
    return this.ctx.http.request({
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
