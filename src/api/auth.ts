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
      refreshKey: obj.refresh_key ? String(obj.refresh_key) : undefined,
      refreshToken: obj.refresh_token ? String(obj.refresh_token) : undefined,
      accessToken: obj.access_token ? String(obj.access_token) : undefined,
      openid: obj.openid ? String(obj.openid) : undefined,
      unionid: obj.unionid ? String(obj.unionid) : undefined,
      musickeyCreateTime: Number(obj.musickeyCreateTime) || Math.floor(Date.now() / 1000),
      keyExpiresIn: Number(obj.keyExpiresIn) || 259200,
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

  return {
    uin,
    encryptUin: String(map.euin || map.encryptUin || '').trim(),
    musickey,
    loginType,
    refreshKey: map.qm_refresh_key || map.refresh_key || undefined,
    musickeyCreateTime: Math.floor(Date.now() / 1000),
    keyExpiresIn: 259200,
    updatedAt: Date.now(),
  }
}

export class QqAuthManager {
  private sessionsByConnection = new Map<string, QqSessionRecord>()
  private sessionsByUin = new Map<string, QqSessionRecord>()
  private pendingAdoptedSessions: QqSessionRecord[] = []
  private storageLoaded = false
  private refreshingTasks = new Map<string, Promise<QqSessionRecord>>()

  constructor(
    private readonly ctx: PluginContext,
    private readonly client: QqMusicClient,
  ) {}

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
    } catch {
      // Fresh install or empty storage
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

  stageLoginSession(record: QqSessionRecord): string {
    this.pendingAdoptedSessions.unshift(record)
    if (this.pendingAdoptedSessions.length > 8) {
      this.pendingAdoptedSessions.length = 8
    }
    this.sessionsByUin.set(record.uin, record)
    return buildSessionCookie(record)
  }

  async bindSessionToConnection(
    connectionId: string,
    credential: CredentialRef,
    operation: OperationContext,
  ): Promise<{ session: QqSessionRecord; profile: PluginAccountProfile }> {
    await this.ensureLoaded()

    let record =
      this.pendingAdoptedSessions.shift() ||
      this.sessionsByConnection.get(connectionId) ||
      undefined

    if (!record) {
      // Fallback: probe active profile via Vault credential on u.y.qq.com
      const probed = await this.probeSessionViaCredential(credential, operation)
      record = probed
    }

    record.connectionId = connectionId
    record.credentialId = credential.id
    const enriched = await this.enrichProfileAndVip(record, credential, operation)
    this.sessionsByConnection.set(connectionId, enriched)
    this.sessionsByUin.set(enriched.uin, enriched)
    await this.persistSessions()

    return {
      session: enriched,
      profile: {
        id: enriched.uin,
        displayName: enriched.nickname || `QQ音乐用户 ${enriched.uin}`,
        ...(enriched.avatarUrl ? { avatar: enriched.avatarUrl } : {}),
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
    if (existing) return { ...existing }
    return {
      uin,
      encryptUin: '',
      musickey: '',
      loginType: 2,
      musickeyCreateTime: Math.floor(Date.now() / 1000),
      keyExpiresIn: 259200,
      updatedAt: Date.now(),
    }
  }

  async enrichProfileAndVip(
    session: QqSessionRecord,
    credential: CredentialRef | null | undefined,
    operation: OperationContext,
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
      },
    )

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

    const vipNode = vipResp?.data || {}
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
      updatedAt: Date.now(),
    }
  }

  /**
   * Resolves the active (or `operation.connectionId`-scoped) account context and performs
   * silent `refresh_key` renewal when `musickey` is approaching expiration.
   */
  async getAuthContext(
    operation: OperationContext,
    options?: { required?: boolean; explicitConnectionId?: string },
  ): Promise<{ session: QqSessionRecord | null; credential: CredentialRef | null }> {
    await this.ensureLoaded()
    const current = await this.ctx.accounts.current(ACCOUNT_ID)
    if (!current || current.expired) {
      if (options?.required) {
        throw new QqApiError('AUTH_REQUIRED', '请先从右上角账号菜单登录 QQ音乐账号')
      }
      return { session: null, credential: null }
    }

    const targetConnId = options?.explicitConnectionId || operation.connectionId || current.connectionId
    if (targetConnId !== current.connectionId) {
      throw new QqApiError('AUTH_REQUIRED', '账号已切换，请重试当前操作')
    }

    const credential = await this.ctx.credentials.get(targetConnId)
    let session = this.sessionsByConnection.get(targetConnId) || null

    if (session && this.shouldProactivelyRefresh(session)) {
      session = await this.refreshSession(session, operation).catch(() => session)
    }

    return { session, credential }
  }

  private shouldProactivelyRefresh(session: QqSessionRecord): boolean {
    if (!session.refreshKey || !session.musickey) return false
    const nowSec = Math.floor(Date.now() / 1000)
    const created = session.musickeyCreateTime > 1e11
      ? Math.floor(session.musickeyCreateTime / 1000)
      : session.musickeyCreateTime
    const ttl = session.keyExpiresIn > 0 ? session.keyExpiresIn : 259200
    // Renew 20 minutes before expiry
    return nowSec >= created + ttl - 1200
  }

  async refreshSession(
    session: QqSessionRecord,
    operation: OperationContext,
  ): Promise<QqSessionRecord> {
    if (!session.refreshKey || !session.musickey) {
      throw new QqApiError('AUTH_EXPIRED', '当前会话不含 refresh_key，无法自动续期')
    }
    const key = session.connectionId || session.uin
    const existing = this.refreshingTasks.get(key)
    if (existing) return existing

    const task = (async () => {
      const param =
        session.loginType === 1
          ? {
              openid: session.openid || '',
              refresh_token: session.refreshToken || '',
              str_musicid: session.uin,
              musickey: session.musickey,
              unionid: session.unionid || '',
              refresh_key: session.refreshKey,
              loginMode: 2,
            }
          : {
              openid: session.openid || '',
              access_token: session.accessToken || '',
              refresh_token: session.refreshToken || '',
              expired_in: 1800000000,
              musicid: Number(session.uin) || 0,
              musickey: session.musickey,
              refresh_key: session.refreshKey,
              loginMode: 2,
            }

      const data = await this.client.rpc<any>(
        {
          module: 'music.login.LoginServer',
          method: 'Login',
          param,
        },
        {
          platform: 'android',
          session,
          operation,
        },
      )

      const newMusickey = String(data?.musickey || data?.musicKey || '').trim()
      const returnedUin = String(data?.str_musicid || data?.musicid || session.uin)
        .replace(/^o+/i, '')
        .trim()
      if (!newMusickey || (returnedUin && returnedUin !== session.uin)) {
        throw new QqApiError('AUTH_EXPIRED', '刷新 QQ音乐令牌失败')
      }

      const next: QqSessionRecord = {
        ...session,
        musickey: newMusickey,
        refreshKey: String(data?.refresh_key || session.refreshKey),
        refreshToken: data?.refresh_token ? String(data.refresh_token) : session.refreshToken,
        accessToken: data?.access_token ? String(data.access_token) : session.accessToken,
        encryptUin: String(data?.encryptUin || session.encryptUin || ''),
        musickeyCreateTime: Number(data?.musickeyCreateTime) || Math.floor(Date.now() / 1000),
        keyExpiresIn: Number(data?.keyExpiresIn) || session.keyExpiresIn || 259200,
        cookieOverridden: true,
        updatedAt: Date.now(),
      }
      if (next.connectionId) this.sessionsByConnection.set(next.connectionId, next)
      this.sessionsByUin.set(next.uin, next)
      await this.persistSessions()
      return next
    })().finally(() => {
      this.refreshingTasks.delete(key)
    })

    this.refreshingTasks.set(key, task)
    return task
  }

  /**
   * Executes an authenticated action and automatically retries once after silent `refresh_key` renewal
   * if upstream returns `AUTH_EXPIRED`.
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
          try {
            const refreshed = await this.refreshSession(auth.session, operation)
            return await fn({ session: refreshed, credential: null })
          } catch {
            // Refresh failed -> double check and mark expired
          }
        }
        if (auth.session.connectionId && auth.credential) {
          await this.ctx.accounts
            .reportExpired(ACCOUNT_ID, auth.session.connectionId, auth.credential)
            .catch(() => false)
        }
      }
      throw error
    }
  }

  async validateConnection(
    connectionId: string,
    credential: CredentialRef,
    operation: OperationContext,
  ): Promise<{ valid: boolean }> {
    await this.ensureLoaded()
    const session = this.sessionsByConnection.get(connectionId) || null
    try {
      await this.client.rpc(
        {
          module: 'VipLogin.VipLoginInter',
          method: 'vip_login_base',
          param: {},
        },
        {
          platform: 'web',
          session,
          credential,
          operation,
          timeoutMs: 4500,
        },
      )
      return { valid: true }
    } catch (error) {
      if (error instanceof QqApiError && error.code === 'AUTH_EXPIRED') {
        if (session?.refreshKey) {
          try {
            await this.refreshSession(session, operation)
            return { valid: true }
          } catch {
            return { valid: false }
          }
        }
        return { valid: false }
      }
      // Non-destructive on transient network / timeout errors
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
    if (session?.musickey) {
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
          },
        )
        .catch(() => null)
    }
    this.sessionsByConnection.delete(connectionId)
    if (session?.uin) {
      const byUin = this.sessionsByUin.get(session.uin)
      if (byUin?.connectionId === connectionId) {
        this.sessionsByUin.delete(session.uin)
      }
    }
    await this.persistSessions()
  }

  // ==================== QQ ptlogin2 QR Login ====================

  async createQqQrChallenge(operation: OperationContext): Promise<QqQrChallenge> {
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
      throw new QqApiError('NETWORK_ERROR', '获取 QQ 登录二维码签名 (qrsig) 失败')
    }

    const bytes = toUint8Bytes(resp.body)
    if (bytes.byteLength < 33) {
      throw new QqApiError('NETWORK_ERROR', '获取 QQ 登录二维码图片失败')
    }

    const qrImage = `data:image/png;base64,${bytesToBase64(bytes)}`
    const now = Date.now()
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
    if (code === '65' || code === '68') return { status: 'expired' }
    if (code !== '0' || !checkSigRawUrl) return { status: 'waiting' }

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
    const cookieString = this.stageLoginSession(session)
    return { status: 'done', session, cookieString }
  }

  // ==================== WeChat QR Login ====================

  async createWxQrChallenge(operation: OperationContext): Promise<WxQrChallenge> {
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
      throw new QqApiError('NETWORK_ERROR', '获取微信二维码图片数据失败')
    }

    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50
    const mime = isPng ? 'image/png' : 'image/jpeg'
    const qrImage = `data:${mime};base64,${bytesToBase64(bytes)}`
    const now = Date.now()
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
    if (errCode === 402 || errCode === 403) return { status: 'expired' }
    if (errCode !== 405 || !wxCode) return { status: 'waiting' }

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
    const cookieString = this.stageLoginSession(session)
    return { status: 'done', session, cookieString }
  }

  private sessionFromLoginServer(data: any, defaultLoginType: 1 | 2): QqSessionRecord {
    const uin = String(data?.str_musicid || data?.musicid || data?.uin || '')
      .replace(/^o+/i, '')
      .trim()
    const musickey = String(data?.musickey || data?.musicKey || '').trim()
    if (!uin || !musickey) {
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
      musickeyCreateTime: Number(data?.musickeyCreateTime) || Math.floor(Date.now() / 1000),
      keyExpiresIn: Number(data?.keyExpiresIn) || 259200,
      nickname: data?.nick ? decodeHtmlEntities(String(data.nick)) : undefined,
      avatarUrl: data?.logo ? ensureHttpsUrl(data.logo) : undefined,
      updatedAt: Date.now(),
    }
  }
}
