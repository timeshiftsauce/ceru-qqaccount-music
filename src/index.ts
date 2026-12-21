import {
  defineNativeView,
  definePlugin,
  type ContentEntity,
  type JsonObject,
  type JsonValue,
  type MusicTrack,
  type NativeViewSection,
  type OperationContext,
  type ResourceRef,
} from '@shiqianjiang/ceru-plugin-sdk'
import type { PluginConfig } from '@ceru/plugin-config'
import {
  ACCOUNT_ID,
  IMPORTER_ID,
  LYRIC_CONVERTER_ID,
  PERMISSION_KEYS,
  PROVIDER_ID,
  STREAM_TRANSFORM_ID,
} from './constants.js'
import { createFallbackPngDataUrl } from './crypto/hash.js'
import { createQmc2StreamTransformFactory } from './crypto/qmc2.js'
import { buildQqCrLyric } from './crypto/qrc.js'
import {
  parseUserCookieInput,
  QqAuthManager,
  type ActiveQrChallenge,
  type AuthExpiryNotice,
} from './api/auth.js'
import { QqCatalogApi } from './api/catalog.js'
import { QqApiError, QqMusicClient } from './api/client.js'
import { QqLibraryApi } from './api/library.js'
import { QqListeningService } from './api/listening.js'
import {
  buildAlbumCoverUrl,
  buildQqHiresCandidateUrls,
  extractQqPhotoIdentity,
  extractValidQqMid,
  toMusicTrack,
  toPlaylistEntity,
  toSerializedHubTrack,
} from './api/normalizer.js'
import { QqPlaybackService } from './api/playback.js'
import { QqPlaylistAndChartApi } from './api/playlist.js'
import { QqRecommendService } from './api/recommend.js'
import { QqRadioController } from './sync/radio.js'
import { QqSyncService } from './sync/syncService.js'
import type {
  DiscoverSerializedPlaylist,
  DiscoverViewState,
  HubSerializedTrack,
  HubViewState,
  LoginModalCustomState,
  NormalizedTrackInfo,
  PluginRuntimeSettings,
  QqAlbumSummary,
  QqArtistSummary,
  QqListeningProfileCard,
  QqListeningReportState,
  QqPlaylistSummary,
  QqSessionRecord,
  SettingsViewState,
} from './types.js'

const STORAGE_SETTINGS_KEY = 'tx.settings.v1'

export default definePlugin(async (ctx) => {
  const client = new QqMusicClient(ctx)
  const authManager = new QqAuthManager(ctx, client)
  const catalogApi = new QqCatalogApi(client, ctx.plugin.id)
  const playbackService = new QqPlaybackService(ctx, client, catalogApi)
  const playlistApi = new QqPlaylistAndChartApi(client, catalogApi, ctx.plugin.id)
  const recommendService = new QqRecommendService(client, catalogApi, playlistApi, ctx.plugin.id)
  const libraryApi = new QqLibraryApi(client, catalogApi, ctx.plugin.id)
  const listeningService = new QqListeningService(
    ctx,
    ctx.plugin.id,
    client,
    catalogApi,
    libraryApi,
  )
  const radioController = new QqRadioController(ctx, client, authManager, catalogApi, recommendService)
  const syncService = new QqSyncService(
    ctx,
    client,
    authManager,
    catalogApi,
    playlistApi,
    libraryApi,
  )

  await Promise.all([client.ensureLoaded(), authManager.ensureLoaded()])
  ctx.log?.info?.('[plugin] QQ音乐插件已初始化', {
    pluginId: ctx.plugin.id,
    version: ctx.plugin.version,
  })

  // ==================== Runtime Settings Management ====================

  const defaultConfig = (await ctx.config.get<PluginConfig>().catch(() => ({}))) as Partial<PluginRuntimeSettings>
  let runtimeSettings: PluginRuntimeSettings = {
    syncLikeOnHeart: defaultConfig.syncLikeOnHeart !== false,
    syncListeningHistory: defaultConfig.syncListeningHistory !== false,
    allowTrialFallback: defaultConfig.allowTrialFallback === true,
    preferEncryptedLossless: defaultConfig.preferEncryptedLossless !== false,
    enableQrcWordTiming: defaultConfig.enableQrcWordTiming !== false,
    enableTranslation: defaultConfig.enableTranslation !== false,
    enableRomanization: defaultConfig.enableRomanization !== false,
  }

  const storedOverrides = await ctx.storage
    .get<Partial<PluginRuntimeSettings>>(STORAGE_SETTINGS_KEY)
    .catch(() => null)
  if (storedOverrides && typeof storedOverrides === 'object') {
    runtimeSettings = {
      ...runtimeSettings,
      ...Object.fromEntries(
        Object.entries(storedOverrides).filter(([, val]) => typeof val === 'boolean'),
      ),
    }
  }

  // ==================== Active Login Modal & Hub State ====================

  let activeQrChallenge: ActiveQrChallenge | null = null
  let pendingCookieCredential: string | null = null
  let pendingCookieSession: QqSessionRecord | null = null
  let hostLoginActive = false
  let standaloneReloginOpen = false
  let standaloneReloginPending: AuthExpiryNotice | null = null
  let standalonePollTimer: ReturnType<typeof setInterval> | null = null
  let standalonePollBusy = false
  let lastExpiryToastAt = 0
  let lastExpiryModalOpenAt = 0
  let lastBackgroundMaintenanceAt = 0
  let loginCustomState: LoginModalCustomState = {
    channel: 'qq',
    qrImage: '',
    status: 'waiting',
    message: '',
    expiresAt: 0,
  }

  const hiresCoverCache = new Map<string, string>()
  let cachedUserPlaylists: QqPlaylistSummary[] = []
  let lastPlaylistsSyncAt = 0
  let inflightPlaylistsPromise: Promise<QqPlaylistSummary[]> | null = null
  let cachedListeningReport: QqListeningReportState | undefined
  let lastReportSyncAt = 0
  let inflightReportPromise: Promise<QqListeningReportState | undefined> | null = null
  const profileCardDetailCache = new Map<
    string,
    {
      detail: NonNullable<QqListeningReportState['activeProfileDetail']> & { coverUrl?: string }
      expiresAt: number
    }
  >()
  let silentPlaylistsTimer: ReturnType<typeof setTimeout> | null = null
  let silentReportTimer: ReturnType<typeof setTimeout> | null = null

  let hubState: HubViewState = {
    signedIn: false,
    radio: radioController.snapshot(),
    settings: runtimeSettings,
    scrobbleStatus: listeningService.getScrobbleStatus(runtimeSettings.syncListeningHistory),
    activeTab: 'explore',
    qqPlaylists: [],
    localPlaylists: [],
  }

  let discoverState: DiscoverViewState = {
    loaded: false,
    signedIn: false,
    radio: radioController.snapshot(),
    radarTitle: '听歌雷达',
    dailyTracks: [],
    radarTracks: [],
    newTracks: [],
    playlists: [],
    updatedAt: 0,
  }

  function musicTrackToHubTrack(track: MusicTrack): HubSerializedTrack {
    const refData = (track.ref.data || {}) as Record<string, any>
    const artistNames = track.metadata?.artists || []
    return {
      id: track.ref.id,
      songId: Number(refData.songId || 0),
      title: track.title,
      artist: artistNames.join(' / ') || String(refData.artistName || '未知歌手'),
      artists:
        refData.artistMid && artistNames[0]
          ? [{ mid: String(refData.artistMid), name: artistNames[0] }]
          : artistNames.map((n) => ({ mid: '', name: n })),
      albumTitle: track.metadata?.album?.title || String(refData.albumTitle || ''),
      albumMid: track.metadata?.album?.id || String(refData.albumMid || ''),
      durationMs: Number(track.durationMs || track.metadata?.durationMs || 0),
      artworkUrl: track.metadata?.artworkUrl || '',
      vip: Number(refData.payPlay || 0) > 0,
      qualities: track.metadata?.qualities || [],
      ref: track.ref,
    }
  }

  function systemOperation(): OperationContext {
    return {
      id: `tx-sys-${Date.now().toString(36)}`,
      deadlineAt: Date.now() + 60_000,
      signal: new AbortController().signal,
    } as OperationContext
  }

  function invalidatePlaylistCachesForDiff(
    prevList: QqPlaylistSummary[],
    nextList: QqPlaylistSummary[],
  ) {
    if (!prevList.length) return
    const prevMap = new Map<string, QqPlaylistSummary>()
    for (const item of prevList) {
      prevMap.set(item.isFavoriteDir ? 'dir:201' : item.id, item)
    }
    const nextMap = new Map<string, QqPlaylistSummary>()
    for (const item of nextList) {
      const key = item.isFavoriteDir ? 'dir:201' : item.id
      nextMap.set(key, item)
      const prev = prevMap.get(key)
      if (!prev || prev.trackCount !== item.trackCount || prev.name !== item.name) {
        playlistApi.invalidatePlaylistCache(key)
      }
    }
    for (const key of prevMap.keys()) {
      if (!nextMap.has(key)) {
        playlistApi.invalidatePlaylistCache(key)
      }
    }
  }

  function prewarmFavoritePlaylist(uin?: string) {
    if (!uin || playlistApi.hasFirstPageCached('dir:201', uin)) return
    const op = systemOperation()
    void authManager
      .withAuthRetry(op, false, (auth) =>
        playlistApi.getPlaylistTracks('dir:201', undefined, 100, auth, op),
      )
      .catch(() => null)
  }

  async function syncUserPlaylistsCached(
    op: OperationContext,
    force = false,
    interactive = false,
    uin?: string,
  ): Promise<QqPlaylistSummary[]> {
    if (!force && cachedUserPlaylists.length > 0 && Date.now() - lastPlaylistsSyncAt <= 15_000) {
      return cachedUserPlaylists
    }
    if (inflightPlaylistsPromise) {
      return inflightPlaylistsPromise
    }
    const task = authManager
      .withAuthRetry(op, interactive, (a) => libraryApi.listUserPlaylists(a, op))
      .then((nextList) => {
        invalidatePlaylistCachesForDiff(cachedUserPlaylists, nextList)
        cachedUserPlaylists = nextList
        lastPlaylistsSyncAt = Date.now()
        prewarmFavoritePlaylist(uin)
        return nextList
      })
      .catch(() => cachedUserPlaylists)
      .finally(() => {
        if (inflightPlaylistsPromise === task) {
          inflightPlaylistsPromise = null
        }
      })
    inflightPlaylistsPromise = task
    return task
  }

  async function syncListeningReportCached(
    op: OperationContext,
    force = false,
    interactive = false,
  ): Promise<QqListeningReportState | undefined> {
    if (!force && cachedListeningReport && Date.now() - lastReportSyncAt <= 15_000) {
      return cachedListeningReport
    }
    if (inflightReportPromise) {
      return inflightReportPromise
    }
    const task = authManager
      .withAuthRetry(op, interactive, (a) => listeningService.fetchListeningReport(a, op))
      .then((next) => {
        const prevActiveDetail = cachedListeningReport?.activeProfileDetail
        const merged = prevActiveDetail ? { ...next, activeProfileDetail: prevActiveDetail } : next
        cachedListeningReport = merged
        lastReportSyncAt = Date.now()
        return merged
      })
      .catch((err) => {
        if (interactive) throw err
        return cachedListeningReport
      })
      .finally(() => {
        if (inflightReportPromise === task) {
          inflightReportPromise = null
        }
      })
    inflightReportPromise = task
    return task
  }

  function scheduleSilentPlaylistsRefresh(delayMs = 700) {
    if (!hubState.signedIn) return
    if (silentPlaylistsTimer) clearTimeout(silentPlaylistsTimer)
    silentPlaylistsTimer = setTimeout(() => {
      silentPlaylistsTimer = null
      if (!hubState.signedIn) return
      void refreshHubState(systemOperation(), {}, { forcePlaylists: true, silent: true }).catch(
        () => {},
      )
    }, delayMs)
  }

  function scheduleSilentReportRefresh(delayMs = 1200) {
    if (!hubState.signedIn) return
    if (hubState.activeTab !== 'report' && !cachedListeningReport) return
    if (silentReportTimer) clearTimeout(silentReportTimer)
    silentReportTimer = setTimeout(() => {
      silentReportTimer = null
      if (!hubState.signedIn) return
      void refreshHubState(systemOperation(), {}, { forceReport: true, silent: true }).catch(
        () => {},
      )
    }, delayMs)
  }

  async function publishLoginModalState(patch: Partial<LoginModalCustomState>) {
    loginCustomState = { ...loginCustomState, ...patch }
    await ctx.ui.views
      .setState('login', { custom: loginCustomState as unknown as JsonObject })
      .catch(() => {})
  }

  async function publishSettingsViewState(op: OperationContext): Promise<SettingsViewState> {
    const authCtx = await authManager.getAuthContext(op, { required: false }).catch(() => ({
      session: null,
      credential: null,
    }))
    const signedIn = !!authCtx.session?.musickey
    const vipLevel = authCtx.session?.vipLevel || 'FREE'
    const st: SettingsViewState = {
      signedIn,
      ...(signedIn && authCtx.session
        ? {
            nickname: authCtx.session.nickname || authCtx.session.uin,
            vipLabel:
              vipLevel === 'SVIP' ? '超级会员 SVIP' : vipLevel === 'VIP' ? '绿钻豪华版' : '普通用户',
          }
        : {}),
      settings: runtimeSettings,
      scrobbleStatus: listeningService.getScrobbleStatus(runtimeSettings.syncListeningHistory),
    }
    await ctx.ui.views.setState('settings', st as unknown as JsonObject).catch(() => {})
    return st
  }

  async function refreshRecommendState(
    op: OperationContext,
    forceRefresh = false,
  ): Promise<DiscoverViewState> {
    const bundle = await authManager.withAuthRetry(op, false, (auth) =>
      recommendService.getDiscoverBundle(auth, op, forceRefresh),
    )
    const expiredSession = bundle.signedIn ? null : await authManager.getExpiredActiveSession()
    const playlists: DiscoverSerializedPlaylist[] = bundle.recommendedPlaylists.map((pl) => ({
      id: pl.ref.id,
      title: pl.title,
      subtitle: pl.subtitle || pl.playlist?.author || '精选歌单',
      ...(pl.playlist?.author ? { author: pl.playlist.author } : {}),
      ...(pl.playlist?.description ? { description: pl.playlist.description } : {}),
      artworkUrl: pl.playlist?.artworkUrl || pl.metadata?.artworkUrl || '',
      ...(pl.playlist?.trackCount ? { trackCount: pl.playlist.trackCount } : {}),
      ref: pl.ref,
    }))

    discoverState = {
      loaded: true,
      signedIn: bundle.signedIn,
      ...(bundle.nickname ? { nickname: bundle.nickname } : {}),
      authExpired: Boolean(expiredSession),
      ...(expiredSession?.nickname
        ? { authExpiredAccountName: expiredSession.nickname }
        : { authExpiredAccountName: undefined }),
      radio: radioController.snapshot(),
      radarTitle: bundle.radarTitle || '听歌雷达',
      dailyTracks: bundle.dailyTracks.map(musicTrackToHubTrack),
      radarTracks: bundle.radarTracks.map(musicTrackToHubTrack),
      newTracks: bundle.newTracks.map(musicTrackToHubTrack),
      playlists,
      updatedAt: Date.now(),
    }

    await ctx.ui.views.setState('recommend', discoverState as unknown as JsonObject).catch(() => {})
    return discoverState
  }

  function buildCurrentPlayingInfo(
    track: ContentEntity | MusicTrack | null | undefined,
  ): HubViewState['currentPlaying'] {
    if (!track) return undefined
    const refData = (track.ref.data || {}) as Record<string, any>
    const cached =
      track.ref.providerId === PROVIDER_ID ? catalogApi.getCachedTrack(track.ref.id) : undefined
    const albumMid =
      String(refData.albumMid || cached?.albumMid || track.metadata?.album?.id || '') || undefined
    const artworkUrl =
      track.metadata?.artworkUrl ||
      cached?.artworkUrl ||
      (albumMid ? buildAlbumCoverUrl(albumMid, 300) : '') ||
      undefined
    return {
      songMid: track.ref.id,
      title: track.title,
      artistName:
        String(refData.artistName || '') ||
        cached?.artists.map((a) => a.name).join(' / ') ||
        track.metadata?.artists?.join(' / ') ||
        '',
      artistMid: String(refData.artistMid || cached?.artists[0]?.mid || '') || undefined,
      albumTitle:
        String(refData.albumTitle || cached?.albumTitle || track.metadata?.album?.title || '') ||
        undefined,
      albumMid,
      artworkUrl,
    }
  }

  async function refreshHubState(
    op: OperationContext,
    patch?: Partial<HubViewState>,
    options?: {
      interactive?: boolean
      ensureLibraryRead?: boolean
      forcePlaylists?: boolean
      forceReport?: boolean
      silent?: boolean
    },
  ): Promise<HubViewState> {
    const authCtx = await authManager.getAuthContext(op, { required: false }).catch(() => ({
      session: null,
      credential: null,
    }))

    const signedIn = !!authCtx.session?.musickey
    const expiredSession = signedIn ? null : await authManager.getExpiredActiveSession()
    let currentPlaying: HubViewState['currentPlaying'] | undefined
    const permStatus = (await ctx.permissions.query({ key: PERMISSION_KEYS.PLAYER_READ })).status
    const canReadPlayer =
      permStatus === 'granted' ||
      (!options?.silent && options?.interactive === true && permStatus !== 'denied')
    if (canReadPlayer) {
      const playerState = await ctx.player
        .getState({ permissionKey: PERMISSION_KEYS.PLAYER_READ, operation: op })
        .catch(() => null)
      currentPlaying = buildCurrentPlayingInfo(playerState?.track)
    }

    if (signedIn) {
      if (patch?.qqPlaylists !== undefined) {
        invalidatePlaylistCachesForDiff(cachedUserPlaylists, patch.qqPlaylists)
        cachedUserPlaylists = patch.qqPlaylists
        lastPlaylistsSyncAt = Date.now()
      } else {
        await syncUserPlaylistsCached(
          op,
          Boolean(options?.forcePlaylists),
          false,
          authCtx.session?.uin,
        )
      }
    } else {
      cachedUserPlaylists = []
      lastPlaylistsSyncAt = 0
    }

    if (!signedIn) {
      cachedListeningReport = undefined
      lastReportSyncAt = 0
    } else if ((patch?.activeTab ?? hubState.activeTab) === 'report' || options?.forceReport) {
      if (patch?.listeningReport === undefined) {
        await flushActiveListeningCheckpoint(op, 10).catch(() => {})
        await syncListeningReportCached(op, Boolean(options?.forceReport), false)
      } else {
        cachedListeningReport = patch.listeningReport
        lastReportSyncAt = Date.now()
      }
    }

    const localPlaylists = await syncService
      .listCeruPlaylists(op, { interactive: Boolean(options?.ensureLibraryRead) })
      .catch(() => [])

    // Re-read auth context after playlist/report RPCs in case `withAuthRetry` renewed the session or marked it `authExpired`!
    const finalAuthCtx = await authManager.getAuthContext(op, { required: false }).catch(() => ({
      session: null,
      credential: null,
    }))
    const finalSignedIn = !!finalAuthCtx.session?.musickey
    const finalExpiredSession = finalSignedIn ? null : await authManager.getExpiredActiveSession()
    if (!finalSignedIn) {
      cachedUserPlaylists = []
      cachedListeningReport = undefined
    }

    const vipLevel = finalAuthCtx.session?.vipLevel || 'FREE'
    const vipLabel =
      vipLevel === 'SVIP' ? '超级会员 SVIP' : vipLevel === 'VIP' ? '绿钻豪华版' : '普通用户'

    hubState = {
      ...hubState,
      ...patch,
      signedIn: finalSignedIn,
      authExpired: Boolean(finalExpiredSession),
      authExpiredAccountName: finalExpiredSession?.nickname || undefined,
      account:
        finalSignedIn && finalAuthCtx.session
          ? {
              uin: finalAuthCtx.session.uin,
              nickname: finalAuthCtx.session.nickname || finalAuthCtx.session.uin,
              avatarUrl: finalAuthCtx.session.avatarUrl || '',
              vipLevel,
              vipLabel,
            }
          : undefined,
      radio: radioController.snapshot(),
      settings: runtimeSettings,
      scrobbleStatus: listeningService.getScrobbleStatus(runtimeSettings.syncListeningHistory),
      ...(patch?.listeningReport !== undefined
        ? { listeningReport: patch.listeningReport }
        : cachedListeningReport
          ? { listeningReport: cachedListeningReport }
          : { listeningReport: undefined }),
      ...(currentPlaying ? { currentPlaying } : { currentPlaying: undefined }),
      qqPlaylists: cachedUserPlaylists,
      localPlaylists,
    }

    await ctx.ui.views.setState('hub', hubState as unknown as JsonObject).catch(() => {})
    return hubState
  }

  radioController.setChangeListener((snapshot) => {
    hubState = { ...hubState, radio: snapshot }
    discoverState = { ...discoverState, radio: snapshot }
    void ctx.ui.views.setState('hub', hubState as unknown as JsonObject).catch(() => {})
    void ctx.ui.views.setState('recommend', discoverState as unknown as JsonObject).catch(() => {})
  })

  // ==================== 1. Register QMCv2 Seekable Stream Transform ====================

  ctx.effects.add(
    ctx.streams.registerTransform(STREAM_TRANSFORM_ID, createQmc2StreamTransformFactory()),
  )

  // ==================== 2. Register Music Provider (`id: "tx"`) ====================

  ctx.effects.add(
    ctx.providers.register(PROVIDER_ID, {
      tracks: {
        async search(request, op) {
          const query = String(request?.query ?? (request as any)?.text ?? '')
          return authManager.withAuthRetry(op, false, (auth) =>
            catalogApi.searchTracks(
              query,
              request?.cursor ? Number(request.cursor) || 1 : 1,
              request?.limit || 30,
              auth,
              op,
            ),
          )
        },
        async resolve(resource, quality, op) {
          if (runtimeSettings.syncListeningHistory) {
            void client
              .ensurePermission(PERMISSION_KEYS.PLAYER_READ, op, {
                notifyOnDenied: false,
                silentToast: true,
              })
              .catch(() => false)
          }
          try {
            return await authManager.withAuthRetry(op, false, (auth) =>
              playbackService.resolveTrack(resource, quality, runtimeSettings, auth, op),
            )
          } catch (error) {
            if (error instanceof QqApiError) {
              return ctx.playback.failure({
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
            return ctx.playback.failure({
              code: 'INTERNAL',
              message: error instanceof Error ? error.message : '解析 QQ音乐播放地址失败',
              recovery: { mode: 'default' },
            })
          }
        },
        async lyrics(resource, op) {
          return authManager.withAuthRetry(op, false, (auth) =>
            catalogApi.getLyrics(resource, runtimeSettings, auth, op),
          )
        },
        async hotSearch(op) {
          return catalogApi.getHotSearch(op)
        },
        async artwork(resource, op) {
          const data = (resource.data || {}) as Record<string, any>
          const cachedMid = extractValidQqMid(
            data.albumMid || catalogApi.getCachedTrack(resource.id)?.albumMid,
          )
          if (cachedMid) {
            return buildAlbumCoverUrl(cachedMid, 500) || undefined
          }
          const detail = await authManager
            .withAuthRetry(op, false, (auth) => catalogApi.getSongDetail(resource.id, auth, op))
            .catch(() => null)
          return detail?.artworkUrl || undefined
        },
        async artworkHires(resource, request, op) {
          const song = (request as any)?.song || {}
          const urlCandidates: (unknown | undefined)[] = [
            request?.artworkUrl,
            song?.img,
            song?.metadata?.artworkUrl,
          ]

          let albumMid =
            extractValidQqMid((resource.data as any)?.albumMid) ||
            extractValidQqMid(song?.albumMid) ||
            extractValidQqMid(song?.albummid) ||
            extractValidQqMid(song?.albumId) ||
            extractValidQqMid(song?.albumMeta?.id) ||
            extractValidQqMid(song?.pluginResource?.data?.albumMid) ||
            extractValidQqMid(song?.metadata?.album?.id)

          const photoIdentity = extractQqPhotoIdentity(urlCandidates)
          if (!albumMid && !photoIdentity) {
            const songMid = String(
              resource?.id || song?.songmid || song?.pluginResource?.id || '',
            ).trim()
            if (songMid) {
              const cached = catalogApi.getCachedTrack(songMid)
              if (cached?.albumMid) {
                albumMid = extractValidQqMid(cached.albumMid)
              }
              if (cached?.artworkUrl) {
                urlCandidates.push(cached.artworkUrl)
              }
              if (!albumMid && !extractQqPhotoIdentity(urlCandidates)) {
                const detail = await authManager
                  .withAuthRetry(op, false, (auth) => catalogApi.getSongDetail(songMid, auth, op))
                  .catch(() => null)
                if (detail?.albumMid) {
                  albumMid = extractValidQqMid(detail.albumMid)
                }
                if (detail?.artworkUrl) {
                  urlCandidates.push(detail.artworkUrl)
                }
              }
            }
          }

          const candidates = buildQqHiresCandidateUrls(
            urlCandidates,
            albumMid,
            request?.targetSize,
          )
          if (candidates.length === 0) return undefined

          const cacheKey = `${photoIdentity?.kind || 'T002'}:${photoIdentity?.mid || albumMid || candidates[0]}:${request?.targetSize || 'max'}`
          const memoized = hiresCoverCache.get(cacheKey)
          if (memoized) return memoized

          const canProbe = await client
            .ensurePermission(PERMISSION_KEYS.NETWORK, op, false)
            .catch(() => false)
          if (!canProbe) {
            return candidates[candidates.length - 1]
          }

          for (const candidateUrl of candidates) {
            try {
              const resp = await ctx.http.request({
                url: candidateUrl,
                method: 'HEAD',
                permissionKey: PERMISSION_KEYS.NETWORK,
                operation: op,
                timeoutMs: 2500,
              })
              if (resp.status >= 200 && resp.status < 300) {
                if (hiresCoverCache.size >= 512) {
                  const oldest = hiresCoverCache.keys().next().value
                  if (oldest) hiresCoverCache.delete(oldest)
                }
                hiresCoverCache.set(cacheKey, candidateUrl)
                return candidateUrl
              }
            } catch {
              // Network timeout on HEAD probe: fall back to verified 800x800 tier without blocking SMTC
              return candidates[candidates.length - 1]
            }
          }

          return undefined
        },
      },
      playlists: {
        async search(request, op) {
          const query = String(request?.query ?? (request as any)?.text ?? '')
          return authManager.withAuthRetry(op, false, (auth) =>
            catalogApi.searchPlaylists(
              query,
              request?.cursor ? Number(request.cursor) || 1 : 1,
              request?.limit || 30,
              auth,
              op,
            ),
          )
        },
        async categories(op) {
          return playlistApi.getCategories(op)
        },
        async list(categoryRef, cursor, op) {
          return playlistApi.listByCategory(categoryRef, cursor, op)
        },
        async get(playlistRef, cursor, op) {
          const { hubTracks: _hubTracks, ...page } = await authManager.withAuthRetry(
            op,
            false,
            (auth) => playlistApi.getPlaylistTracks(playlistRef, cursor, 100, auth, op),
          )
          return page
        },
      },
      charts: {
        async list(op) {
          return playlistApi.listCharts(op)
        },
        async getTracks(chartRef, cursor, op) {
          return authManager.withAuthRetry(op, false, (auth) =>
            playlistApi.getChartTracks(chartRef, cursor, auth, op),
          )
        },
      },
    }),
  )

  // ==================== 3. Register Account (`id: "tx"`, QQ/WX QR + Cookie + Auto-Refresh) ====================

  function stopStandaloneReloginPolling() {
    if (standalonePollTimer) {
      clearInterval(standalonePollTimer)
      standalonePollTimer = null
    }
    standalonePollBusy = false
  }

  async function initChallengeForChannel(
    channel: 'qq' | 'wx',
    op: OperationContext,
    reason?: string,
  ) {
    const credPerm = await ctx.permissions.query({ key: PERMISSION_KEYS.CREDENTIAL })
    if (credPerm.status === 'denied') {
      const msg = client.notifyPermissionMissing(
        PERMISSION_KEYS.CREDENTIAL,
        '登录并保存 QQ音乐账号凭据',
        { force: true },
      )
      await publishLoginModalState({
        channel,
        status: 'error',
        message: msg,
        ...(reason !== undefined ? { reason } : {}),
      })
      throw new QqApiError('PERMISSION_DENIED', msg)
    }

    await publishLoginModalState({
      channel,
      status: 'loading',
      message: channel === 'qq' ? '正在获取 QQ 官方登录二维码…' : '正在获取微信官方登录二维码…',
      ...(reason !== undefined ? { reason } : {}),
    })
    try {
      const challenge =
        channel === 'qq'
          ? await authManager.createQqQrChallenge(op)
          : await authManager.createWxQrChallenge(op)
      activeQrChallenge = challenge
      await publishLoginModalState({
        channel,
        qrImage: challenge.qrImage,
        status: 'waiting',
        message: '',
        expiresAt: challenge.expiresAt,
        ...(reason !== undefined ? { reason } : {}),
      })
      return challenge
    } catch (error) {
      await publishLoginModalState({
        channel,
        status: 'error',
        message: error instanceof Error ? error.message : '获取二维码失败，请刷新重试',
        ...(reason !== undefined ? { reason } : {}),
      })
      throw error
    }
  }

  async function completeStandaloneRelogin(session: QqSessionRecord, op: OperationContext) {
    stopStandaloneReloginPolling()
    const { session: adopted } = await authManager.adoptStandaloneReloginSession(session, op)
    standaloneReloginPending = null
    standaloneReloginOpen = false
    pendingCookieCredential = null
    pendingCookieSession = null
    activeQrChallenge = null
    await publishLoginModalState({
      status: 'confirmed',
      message: '重新登录成功，已恢复 QQ音乐账号会话',
      reason: '',
    })
    await ctx.ui.closeView('login').catch(() => {})
    void ctx.ui
      .toast({
        level: 'success',
        message: `已恢复 QQ音乐登录：${adopted.nickname || adopted.uin}`,
      })
      .catch(() => {})

    recommendService.invalidate()
    playlistApi.invalidatePlaylistCache()
    profileCardDetailCache.clear()
    cachedUserPlaylists = []
    lastPlaylistsSyncAt = 0
    cachedListeningReport = undefined
    lastReportSyncAt = 0
    void ctx.entries.invalidate().catch(() => {})
    void refreshHubState(systemOperation(), {}, { forcePlaylists: true }).catch(() => {})
    void refreshRecommendState(systemOperation(), true).catch(() => {})
    void publishSettingsViewState(systemOperation()).catch(() => {})
  }

  async function openStandaloneReloginModal(
    notice: AuthExpiryNotice,
    options?: { manual?: boolean },
  ): Promise<boolean> {
    if (hostLoginActive) return false
    const now = Date.now()
    if (!options?.manual && (standaloneReloginOpen || now - lastExpiryModalOpenAt < 20_000)) {
      return standaloneReloginOpen
    }
    lastExpiryModalOpenAt = now
    standaloneReloginPending = notice
    pendingCookieCredential = null
    pendingCookieSession = null

    const who = notice.nickname || notice.uin ? `账号「${notice.nickname || notice.uin}」` : '当前 QQ音乐账号'
    const reasonText = `${who}登录已过期且自动续期失败，请重新扫码或粘贴 Cookie 登录`

    await initChallengeForChannel('qq', systemOperation(), reasonText).catch(() => null)

    try {
      if (typeof ctx.ui.openView !== 'function') {
        throw new Error('openView unavailable')
      }
      await ctx.ui.openView('login')
      standaloneReloginOpen = true
      ctx.log?.info?.('[auth] 已自动弹出 QQ音乐重新登录窗口', {
        connectionId: notice.connectionId || '',
        uin: notice.uin || '',
        manual: Boolean(options?.manual),
      })
    } catch (err) {
      standaloneReloginOpen = false
      ctx.log?.warn?.('[auth] 打开独立重新登录弹窗失败，回退通知宿主账号过期状态', {
        message: err instanceof Error ? err.message : String(err),
      })
      if (notice.connectionId && notice.credential) {
        await ctx.accounts
          .reportExpired(ACCOUNT_ID, notice.connectionId, notice.credential)
          .catch(() => false)
      }
      return false
    }

    stopStandaloneReloginPolling()
    standalonePollTimer = setInterval(() => {
      if (!standaloneReloginOpen || hostLoginActive || standalonePollBusy) return
      standalonePollBusy = true
      const pollOp = systemOperation()
      void (async () => {
        if (pendingCookieSession) {
          const verified = pendingCookieSession
          pendingCookieSession = null
          pendingCookieCredential = null
          await completeStandaloneRelogin(verified, pollOp)
          return
        }
        if (loginCustomState.channel === 'cookie' || !activeQrChallenge) return
        if (Date.now() > activeQrChallenge.expiresAt) {
          await publishLoginModalState({
            status: 'expired',
            message: '二维码已过期，请点击「刷新二维码」',
          })
          return
        }
        const res =
          activeQrChallenge.channel === 'qq'
            ? await authManager.pollQqQrChallenge(activeQrChallenge, pollOp)
            : await authManager.pollWxQrChallenge(activeQrChallenge, pollOp)

        if (res.status === 'expired') {
          await publishLoginModalState({
            status: 'expired',
            message: '二维码已过期，请点击「刷新二维码」',
          })
        } else if (res.status === 'scanned') {
          await publishLoginModalState({
            status: 'scanned',
            message: '已扫码，请在手机上确认登录',
          })
        } else if (res.status === 'done') {
          await completeStandaloneRelogin(res.session, pollOp)
        }
      })()
        .catch((err) => {
          ctx.log?.warn?.('[auth] 独立重新登录轮询异常', {
            message: err instanceof Error ? err.message : String(err),
          })
        })
        .finally(() => {
          standalonePollBusy = false
        })
    }, 1600)
    ;(standalonePollTimer as any).unref?.()
    return true
  }

  if (ctx.ui?.views && typeof ctx.ui.views.on === 'function') {
    ctx.effects.add(
      ctx.ui.views.on('mounted', ({ viewId }) => {
        if (
          (viewId === 'hub' || viewId === 'recommend') &&
          Date.now() - lastBackgroundMaintenanceAt >= 10 * 60_000
        ) {
          lastBackgroundMaintenanceAt = Date.now()
          void authManager.runBackgroundMaintenance(systemOperation(), 'focus').catch(() => {})
        }
      }),
    )
    ctx.effects.add(
      ctx.ui.views.on('unmounted', ({ viewId }) => {
        if (viewId === 'login' && standaloneReloginOpen) {
          standaloneReloginOpen = false
          stopStandaloneReloginPolling()
          ctx.log?.info?.('[auth] 用户关闭了独立重新登录窗口，保留待重新登录提醒入口')
        }
      }),
    )
  }

  authManager.setAuthLifecycleHooks({
    async onSessionRefreshed(refreshed) {
      ctx.log?.info?.('[auth] 会话自动续期完成，正在同步插件视图缓存', {
        uin: refreshed.uin,
        connectionId: refreshed.connectionId || '',
      })
      recommendService.invalidate()
      playlistApi.invalidatePlaylistCache()
      void refreshHubState(
        systemOperation(),
        { authExpired: false, authExpiredAccountName: undefined },
        { silent: true },
      ).catch(() => {})
      void refreshRecommendState(systemOperation(), false).catch(() => {})
      void publishSettingsViewState(systemOperation()).catch(() => {})
    },
    async onAuthExpired(notice) {
      recommendService.invalidate()
      playlistApi.invalidatePlaylistCache()
      profileCardDetailCache.clear()
      cachedUserPlaylists = []
      lastPlaylistsSyncAt = 0
      cachedListeningReport = undefined
      lastReportSyncAt = 0
      void radioController.stop(false).catch(() => {})
      void ctx.entries.invalidate().catch(() => {})

      const expiredName = notice.nickname || notice.uin || undefined
      hubState = {
        ...hubState,
        signedIn: false,
        authExpired: true,
        authExpiredAccountName: expiredName,
        account: undefined,
        qqPlaylists: [],
        listeningReport: undefined,
      }
      discoverState = {
        ...discoverState,
        signedIn: false,
        nickname: undefined,
        authExpired: true,
        authExpiredAccountName: expiredName,
        dailyTracks: [],
      }
      await Promise.all([
        ctx.ui.views.setState('hub', hubState as unknown as JsonObject).catch(() => {}),
        ctx.ui.views.setState('recommend', discoverState as unknown as JsonObject).catch(() => {}),
        publishSettingsViewState(systemOperation()).catch(() => {}),
      ])

      const now = Date.now()
      if (now - lastExpiryToastAt >= 15_000) {
        lastExpiryToastAt = now
        const label = expiredName ? `「${expiredName}」` : ''
        void ctx.ui
          .toast({
            level: 'warning',
            message: `QQ音乐账号${label}登录已过期且自动续期失败，请重新登录`,
          })
          .catch(() => {})
      }

      await openStandaloneReloginModal(notice)
    },
  })

  ctx.effects.add(
    ctx.accounts.register(ACCOUNT_ID, {
      async login(request, op) {
        stopStandaloneReloginPolling()
        standaloneReloginOpen = false
        standaloneReloginPending = null
        pendingCookieCredential = null
        pendingCookieSession = null
        activeQrChallenge = null
        await publishLoginModalState({ reason: '' })

        const credGrant = await ctx.permissions.query({ key: PERMISSION_KEYS.CREDENTIAL })
        if (credGrant.status === 'denied') {
          const msg = client.notifyPermissionMissing(
            PERMISSION_KEYS.CREDENTIAL,
            '登录并保存 QQ音乐账号凭据',
            { force: true },
          )
          if (request.method === 'form') {
            throw new QqApiError('PERMISSION_DENIED', msg)
          }
        }

        if (request.method === 'form') {
          const submitted = await request.auth.form({
            fields: [
              {
                key: 'cookie',
                type: 'password',
                label: 'QQ音乐 Cookie（需包含 uin 与 qm_keyst / qqmusic_key）或 JSON 凭据',
              },
            ],
          })
          if (!submitted) return null
          await client.ensurePermission(PERMISSION_KEYS.CREDENTIAL, op, {
            notifyOnDenied: true,
            contextLabel: '使用 Cookie 登录 QQ音乐',
            forceToast: true,
          })
          const parsed = parseUserCookieInput(submitted.cookie)
          const verified = await authManager.enrichProfileAndVip(parsed, null, op, {
            preLoginVerify: true,
          })
          const cookieString = authManager.stageLoginSession(verified)
          return {
            credential: cookieString,
            binding: {
              origin: 'https://u.y.qq.com',
              sendAs: 'cookie',
            },
          }
        }

        hostLoginActive = true
        op.signal.addEventListener(
          'abort',
          () => {
            hostLoginActive = false
          },
          { once: true },
        )

        // Default `qrcode` modal with `view: 'login'` (supports QQ QR, WeChat QR, and Cookie tabs!)
        let initialPng = createFallbackPngDataUrl()
        try {
          const qqChallenge = await initChallengeForChannel('qq', op, '')
          initialPng = qqChallenge.qrImage
        } catch {
          // Keep fallback PNG so custom LoginModal.vue still mounts allowing retry / WeChat / Cookie tab
        }

        try {
          return await request.auth.qrcode({
            image: initialPng,
            view: 'login',
            expiresInMs: 300_000,
            async poll(pollOp) {
              pollOp.signal.throwIfAborted()

              // Completed via Cookie tab inside `LoginModal.vue`
              if (pendingCookieCredential) {
                await client.ensurePermission(PERMISSION_KEYS.CREDENTIAL, pollOp, {
                  notifyOnDenied: true,
                  contextLabel: '保存 QQ音乐登录凭据',
                  forceToast: true,
                })
                const cred = pendingCookieCredential
                pendingCookieCredential = null
                pendingCookieSession = null
                await publishLoginModalState({
                  status: 'confirmed',
                  message: 'Cookie 验证通过，正在完成登录…',
                })
                return {
                  status: 'done',
                  credential: cred,
                  binding: {
                    origin: 'https://u.y.qq.com',
                    sendAs: 'cookie',
                  },
                }
              }

              if (loginCustomState.channel === 'cookie' || !activeQrChallenge) {
                return { status: 'waiting' }
              }

              if (Date.now() > activeQrChallenge.expiresAt) {
                await publishLoginModalState({
                  status: 'expired',
                  message: '二维码已过期，请点击「刷新二维码」',
                })
                return { status: 'waiting' }
              }

              try {
                const res =
                  activeQrChallenge.channel === 'qq'
                    ? await authManager.pollQqQrChallenge(activeQrChallenge, pollOp)
                    : await authManager.pollWxQrChallenge(activeQrChallenge, pollOp)

                if (res.status === 'expired') {
                  await publishLoginModalState({
                    status: 'expired',
                    message: '二维码已过期，请点击「刷新二维码」',
                  })
                  return { status: 'waiting' }
                }

                if (res.status === 'scanned') {
                  await publishLoginModalState({
                    status: 'scanned',
                    message: '已扫码，请在手机上确认登录',
                  })
                  return { status: 'scanned' }
                }

                if (res.status === 'done') {
                  await client.ensurePermission(PERMISSION_KEYS.CREDENTIAL, pollOp, {
                    notifyOnDenied: true,
                    contextLabel: '完成 QQ音乐扫码登录',
                    forceToast: true,
                  })
                  await publishLoginModalState({
                    status: 'confirmed',
                    message: '登录成功，正在同步账号资料…',
                  })
                  return {
                    status: 'done',
                    credential: res.cookieString,
                    binding: {
                      origin: 'https://u.y.qq.com',
                      sendAs: 'cookie',
                    },
                  }
                }

                return { status: 'waiting' }
              } catch (error) {
                pollOp.signal.throwIfAborted()
                const msg = error instanceof Error ? error.message : String(error)
                ctx.log.warn('[auth] 轮询 QQ/微信登录状态失败', { message: msg })
                if (error instanceof QqApiError && error.code === 'PERMISSION_DENIED') {
                  activeQrChallenge = null
                  await publishLoginModalState({
                    status: 'error',
                    message: msg,
                  })
                }
                return { status: 'waiting' }
              }
            },
          })
        } finally {
          hostLoginActive = false
        }
      },

      history: {
        async list(account, request, op) {
          const limit = Math.max(1, Math.min(100, Number(request?.limit) || 40))
          const items = await authManager.withAuthRetry(op, true, (auth) =>
            listeningService.readMergedHistory(
              { session: auth.session, credential: auth.credential ?? account.credential },
              op,
              limit,
              {
                accountScoped: true,
                connectionId: account.id,
              },
            ),
          )
          return {
            items,
            hasMore: false,
            total: items.length,
          }
        },
      },

      async profile(account, op) {
        const { profile } = await authManager.bindSessionToConnection(
          account.id,
          account.credential,
          op,
        )
        recommendService.invalidate()
        cachedUserPlaylists = []
        cachedListeningReport = undefined
        void ctx.entries.invalidate().catch(() => {})
        return profile
      },

      async validate(account, op) {
        return authManager.validateConnection(account.id, account.credential, op)
      },

      async logout(account, op) {
        stopStandaloneReloginPolling()
        standaloneReloginOpen = false
        standaloneReloginPending = null
        await authManager.removeConnection(account.id, account.credential, op)
        recommendService.invalidate()
        playlistApi.invalidatePlaylistCache()
        profileCardDetailCache.clear()
        cachedUserPlaylists = []
        lastPlaylistsSyncAt = 0
        cachedListeningReport = undefined
        lastReportSyncAt = 0
        void radioController.stop(false, op).catch(() => {})
        void ctx.entries.invalidate().catch(() => {})
      },
    }),
  )

  // ==================== 4. Register Playlist Importer & QRC Lyric Converter ====================

  ctx.effects.add(
    ctx.playlistImporters.register(IMPORTER_ID, {
      async getTracks(request, op) {
        const { hubTracks: _hubTracks, ...page } = await authManager.withAuthRetry(
          op,
          false,
          (auth) =>
            playlistApi.getPlaylistTracks(
              request.value,
              request.cursor,
              Math.max(1, Math.min(100, request.limit || 100)),
              auth,
              op,
            ),
        )
        return page
      },
    }),
  )

  ctx.effects.add(
    ctx.lyricConverters.register(LYRIC_CONVERTER_ID, {
      async parse(request, op) {
        op.signal.throwIfAborted()
        return buildQqCrLyric({
          track: request.track,
          lyricRaw: request.text,
          enableWordTiming: true,
        })
      },
      async export(request, op) {
        op.signal.throwIfAborted()
        if (request.format === 'yrc') {
          const yrcLines = request.document.lines.map((line) => {
            const endMs = line.endTimeMs ?? line.startTimeMs + 3000
            const durMs = Math.max(0, endMs - line.startTimeMs)
            if (line.words && line.words.length > 0) {
              const wordStr = line.words
                .map(
                  (w) =>
                    `(${w.startTimeMs},${Math.max(0, w.endTimeMs - w.startTimeMs)},0)${w.text}`,
                )
                .join('')
              return `[${line.startTimeMs},${durMs}]${wordStr}`
            }
            return `[${line.startTimeMs},${durMs}](${line.startTimeMs},${durMs},0)${line.text}`
          })
          return {
            format: 'yrc',
            text: yrcLines.join('\n'),
            mime: 'text/plain',
            extension: 'yrc',
          }
        }

        if (request.format === 'lrc' || request.format === 'enhanced-lrc') {
          const fmtTime = (ms: number) => {
            const clamped = Math.max(0, Math.round(ms))
            const mm = String(Math.floor(clamped / 60000)).padStart(2, '0')
            const ss = String(Math.floor((clamped % 60000) / 1000)).padStart(2, '0')
            const xxx = String(clamped % 1000).padStart(3, '0')
            return `${mm}:${ss}.${xxx}`
          }
          const lrcLines = request.document.lines.map((line) => {
            if (request.format === 'enhanced-lrc' && line.words && line.words.length > 0) {
              const words = line.words
                .map((w) => `<${fmtTime(w.startTimeMs)}>${w.text}`)
                .join('')
              return `[${fmtTime(line.startTimeMs)}]${words}`
            }
            return `[${fmtTime(line.startTimeMs)}]${line.text}`
          })
          return {
            format: request.format,
            text: lrcLines.join('\n'),
            mime: 'text/plain',
            extension: 'lrc',
          }
        }

        throw new Error(`Unsupported lyric export format: ${request.format}`)
      },
    }),
  )

  // ==================== 5. Register Heart Sync Hook & Event Watchers ====================

  if (ctx.hooks && typeof ctx.hooks.on === 'function') {
    try {
      ctx.effects.add(
        ctx.hooks.on('track.like', (op) => {
          if (!runtimeSettings.syncLikeOnHeart) return
          const ref = op?.input?.track?.ref as ResourceRef | undefined
          if (!ref || ref.providerId !== PROVIDER_ID || !ref.id) return
          void syncService
            .enqueueHeartSync(
              ref.id,
              ref.data as Record<string, any> | undefined,
              !!op.input.liked,
              systemOperation(),
            )
            .then(() => {
              playlistApi.invalidatePlaylistCache('dir:201')
              scheduleSilentPlaylistsRefresh(600)
            })
        }),
      )
    } catch (error) {
      ctx.log.warn('注册红心同步拦截 Hook 失败', {
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  ctx.effects.add(
    ctx.events.on('account.changed', (event: any) => {
      if (event?.accountId && event.accountId !== ACCOUNT_ID) return
      recommendService.invalidate()
      playlistApi.invalidatePlaylistCache()
      profileCardDetailCache.clear()
      cachedUserPlaylists = []
      lastPlaylistsSyncAt = 0
      cachedListeningReport = undefined
      lastReportSyncAt = 0
      void ctx.entries.invalidate().catch(() => {})
      void refreshHubState(systemOperation()).catch(() => {})
      void refreshRecommendState(systemOperation(), true).catch(() => {})
      void publishSettingsViewState(systemOperation()).catch(() => {})
    }),
  )

  ctx.effects.add(
    ctx.events.on('account.expired', (event: any) => {
      if (event?.accountId && event.accountId !== ACCOUNT_ID) return
      recommendService.invalidate()
      playlistApi.invalidatePlaylistCache()
      profileCardDetailCache.clear()
      cachedUserPlaylists = []
      lastPlaylistsSyncAt = 0
      cachedListeningReport = undefined
      lastReportSyncAt = 0
      void ctx.entries.invalidate().catch(() => {})
      void refreshHubState(systemOperation()).catch(() => {})
      void refreshRecommendState(systemOperation(), true).catch(() => {})
      void publishSettingsViewState(systemOperation()).catch(() => {})
    }),
  )

  if (ctx.events && typeof ctx.events.on === 'function') {
    try {
      ctx.effects.add(
        ctx.events.on('favorites.changed', (event: any) => {
          const track = event?.track
          const source = track?.ref?.providerId ?? track?.source
          if (!track || source === PROVIDER_ID) {
            playlistApi.invalidatePlaylistCache('dir:201')
            scheduleSilentPlaylistsRefresh(900)
          }
        }),
      )
      ctx.effects.add(
        ctx.events.on('library.changed', () => {
          scheduleSilentPlaylistsRefresh(800)
        }),
      )
    } catch {
      // Optional event subscription
    }
  }

  interface ActivePlaybackTrackSnapshot {
    songMid: string
    songId: number
    songType: number
    title: string
    artist: string
    durationMs: number
    singerId: number
    coSinger: string
    info?: NormalizedTrackInfo
  }

  interface LiveListeningSession {
    songMid: string
    title: string
    artist: string
    durationMs: number
    lastPositionMs: number
    lastSampleAt: number
    isPlaying: boolean
    accumulatedMs: number
    reportedSeconds: number
    countedTrack: boolean
    activeReportSent: boolean
    lastPauseReported: boolean
  }

  const recentPlaybackLookup = new Map<string, ActivePlaybackTrackSnapshot>()
  const snapshotByMid = new Map<string, ActivePlaybackTrackSnapshot>()
  let lastActiveTxPlayback: ActivePlaybackTrackSnapshot | null = null
  let liveSession: LiveListeningSession | null = null

  const makeTrackLabelKey = (title: unknown, artist: unknown): string =>
    `${String(title || '').trim().toLowerCase()}|${String(artist || '').trim().toLowerCase()}`

  function rememberActiveTxTrack(track: ContentEntity | MusicTrack | null | undefined): ActivePlaybackTrackSnapshot | null {
    if (!track || track.ref?.providerId !== PROVIDER_ID || !track.ref?.id) return null
    const songMid = String(track.ref.id).trim()
    if (!songMid) return null
    const refData = (track.ref.data || {}) as Record<string, any>
    const cached = catalogApi.getCachedTrack(songMid)
    const artists = track.metadata?.artists || cached?.artists.map((a) => a.name) || []
    const artistJoined = artists.join(' / ') || String(refData.artistName || '')
    const snap: ActivePlaybackTrackSnapshot = {
      songMid,
      songId: Number(cached?.songId || refData.songId || 0) || 0,
      songType: Number(cached?.songType ?? refData.songType ?? 0) || 0,
      title: String(track.title || cached?.title || songMid),
      artist: artistJoined,
      durationMs: Number(track.durationMs || track.metadata?.durationMs || cached?.durationMs || 0) || 0,
      singerId: Number(cached?.artists[0]?.id || 0) || 0,
      coSinger: String(artists[0] || refData.artistName || ''),
      ...(cached ? { info: cached } : {}),
    }
    lastActiveTxPlayback = snap
    if (snapshotByMid.size >= 128) {
      const oldestMid = snapshotByMid.keys().next().value
      if (oldestMid) snapshotByMid.delete(oldestMid)
    }
    snapshotByMid.set(songMid, snap)
    if (recentPlaybackLookup.size >= 128) {
      const oldest = recentPlaybackLookup.keys().next().value
      if (oldest) recentPlaybackLookup.delete(oldest)
    }
    recentPlaybackLookup.set(makeTrackLabelKey(snap.title, artists.join('、')), snap)
    recentPlaybackLookup.set(makeTrackLabelKey(snap.title, artists.join(' / ')), snap)
    recentPlaybackLookup.set(makeTrackLabelKey(snap.title, ''), snap)
    return snap
  }

  function matchPlaybackSnapshot(
    label: { title?: string; artist?: string } | undefined,
    explicitSongMid?: string,
  ): ActivePlaybackTrackSnapshot | null {
    if (explicitSongMid && snapshotByMid.has(explicitSongMid)) {
      return snapshotByMid.get(explicitSongMid)!
    }
    if (!label) return lastActiveTxPlayback
    const exact =
      recentPlaybackLookup.get(makeTrackLabelKey(label.title, label.artist)) ||
      recentPlaybackLookup.get(makeTrackLabelKey(label.title, ''))
    if (exact) return exact
    if (
      lastActiveTxPlayback &&
      (!label.title || lastActiveTxPlayback.title.trim() === String(label.title).trim())
    ) {
      return lastActiveTxPlayback
    }
    return null
  }

  async function resolveTrackInfoAndId(
    matched: ActivePlaybackTrackSnapshot,
    op: OperationContext,
  ): Promise<{ info: NormalizedTrackInfo | null; songId: number }> {
    let info = matched.info || catalogApi.getCachedTrack(matched.songMid) || null
    let songId = matched.songId || info?.songId || 0
    if (songId <= 0 || !info) {
      const detail = await authManager
        .withAuthRetry(op, false, (auth) => catalogApi.getSongDetail(matched.songMid, auth, op))
        .catch(() => null)
      if (detail) {
        info = detail
        songId = detail.songId
        matched.info = detail
        matched.songId = detail.songId
      }
    }
    return { info, songId }
  }

  async function syncActiveListeningToCloud(
    songMid: string,
    pauseFlag: boolean,
    positionMs: number,
    durationMs: number,
  ): Promise<void> {
    if (!runtimeSettings.syncListeningHistory || !songMid) return
    const matched = matchPlaybackSnapshot(undefined, songMid)
    if (!matched) return
    const op = systemOperation()
    const authCtx = await authManager.getAuthContext(op, { required: false }).catch(() => ({
      session: null,
      credential: null,
    }))
    if (!authCtx.session?.musickey) return

    const { info, songId } = await resolveTrackInfoAndId(matched, op)
    if (info && authCtx.session.uin) {
      listeningService.recordLocalRecentTrack(authCtx.session.uin, info)
      lastReportSyncAt = 0
      scheduleSilentReportRefresh(1200)
    }
    if (songId <= 0) return

    await authManager
      .withAuthRetry(op, false, (auth) =>
        listeningService.reportActiveListeningState(
          {
            songMid: matched.songMid,
            songId,
            songType: info?.songType ?? matched.songType,
            pauseFlag,
            durationMs: durationMs || info?.durationMs || matched.durationMs || 0,
            positionMs,
            trackInfo: info,
          },
          auth,
          op,
        ),
      )
      .catch(() => false)
  }

  async function handleTxTrackScrobble(
    label: { title?: string; artist?: string; source?: string } | undefined,
    playedMs: number,
    options?: { explicitSongMid?: string; countTrack?: boolean },
  ): Promise<boolean> {
    if (!runtimeSettings.syncListeningHistory) return false
    if (label?.source && label.source !== PROVIDER_ID) return false
    const playedSeconds = Math.round(Number(playedMs || 0) / 1000)
    if (playedSeconds < 5) return false

    const matched = matchPlaybackSnapshot(label, options?.explicitSongMid)
    if (!matched?.songMid) return false

    const op = systemOperation()
    const authCtx = await authManager.getAuthContext(op, { required: false }).catch(() => ({
      session: null,
      credential: null,
    }))
    if (!authCtx.session?.musickey) return false

    const { info, songId } = await resolveTrackInfoAndId(matched, op)
    if (songId <= 0) return false

    const ok = await authManager
      .withAuthRetry(op, false, (auth) =>
        listeningService.reportPlayDuration(
          {
            songMid: matched.songMid,
            songId,
            songType: info?.songType ?? matched.songType,
            playedSeconds,
            audioDurationMs: info?.durationMs || matched.durationMs || playedSeconds * 1000,
            vkey: playbackService.getPlaybackVkey(matched.songMid),
            singerId: info?.artists[0]?.id || matched.singerId,
            coSinger: info?.artists[0]?.name || matched.coSinger,
            trackInfo: info,
            countTrack: options?.countTrack !== false,
          },
          auth,
          op,
        ),
      )
      .catch(() => false)

    const scrobbleStatus = listeningService.getScrobbleStatus(runtimeSettings.syncListeningHistory)
    hubState = { ...hubState, scrobbleStatus }
    void ctx.ui.views.setState('hub', hubState as unknown as JsonObject).catch(() => {})
    void publishSettingsViewState(op).catch(() => {})

    if (ok) {
      lastReportSyncAt = 0
      scheduleSilentReportRefresh(1200)
    }
    return ok
  }

  async function flushSessionDuration(
    targetSession: LiveListeningSession,
    totalPlayedMsOverride?: number,
    minDeltaSeconds = 5,
  ): Promise<boolean> {
    if (!runtimeSettings.syncListeningHistory) return false
    const effectiveTotalMs = Math.max(
      targetSession.accumulatedMs,
      Number(totalPlayedMsOverride || 0),
    )
    const targetTotalSec = Math.round(effectiveTotalMs / 1000)
    const deltaSeconds = targetTotalSec - targetSession.reportedSeconds
    if (deltaSeconds < minDeltaSeconds) return false

    const countTrack = !targetSession.countedTrack
    targetSession.reportedSeconds += deltaSeconds
    targetSession.countedTrack = true

    const ok = await handleTxTrackScrobble(
      {
        title: targetSession.title,
        artist: targetSession.artist,
        source: PROVIDER_ID,
      },
      deltaSeconds * 1000,
      {
        explicitSongMid: targetSession.songMid,
        countTrack,
      },
    )

    if (!ok) {
      targetSession.reportedSeconds = Math.max(0, targetSession.reportedSeconds - deltaSeconds)
      if (countTrack && targetSession.reportedSeconds === 0) {
        targetSession.countedTrack = false
      }
    }
    return ok
  }

  function sampleLiveSessionPosition(posMs: number, durMs: number, now: number) {
    if (!liveSession || !Number.isFinite(posMs) || posMs < 0) return
    if (durMs > 0) liveSession.durationMs = durMs

    // Detect single-track repeat loop restart (`lastPositionMs > 30s` -> `posMs < 5s`)
    if (
      liveSession.lastPositionMs > 30_000 &&
      posMs < 5_000 &&
      liveSession.accumulatedMs >= 15_000
    ) {
      const completedLoopSnapshot: LiveListeningSession = { ...liveSession }
      liveSession.accumulatedMs = 0
      liveSession.reportedSeconds = 0
      liveSession.countedTrack = false
      liveSession.lastPositionMs = posMs
      liveSession.lastSampleAt = now
      void flushSessionDuration(completedLoopSnapshot, undefined, 5)
      return
    }

    if (liveSession.isPlaying) {
      const wallElapsed = Math.max(0, now - liveSession.lastSampleAt)
      const posAdvance = posMs - liveSession.lastPositionMs
      if (posAdvance > 0 && posAdvance <= wallElapsed * 1.6 + 2000) {
        liveSession.accumulatedMs += Math.min(posAdvance, wallElapsed + 1000)
      }
    }
    liveSession.lastPositionMs = posMs
    liveSession.lastSampleAt = now
  }

  async function flushActiveListeningCheckpoint(
    op: OperationContext,
    minDeltaSeconds = 10,
  ): Promise<void> {
    if (!liveSession || !runtimeSettings.syncListeningHistory) return
    const permStatus = (await ctx.permissions.query({ key: PERMISSION_KEYS.PLAYER_READ })).status
    if (permStatus === 'granted') {
      const st = await ctx.player
        .getState({ permissionKey: PERMISSION_KEYS.PLAYER_READ, operation: op })
        .catch(() => null)
      if (
        st?.track?.ref?.providerId === PROVIDER_ID &&
        st.track.ref.id === liveSession.songMid &&
        typeof st.positionMs === 'number'
      ) {
        sampleLiveSessionPosition(st.positionMs, Number(st.durationMs || 0), Date.now())
      }
    }
    await flushSessionDuration(liveSession, undefined, minDeltaSeconds)
  }

  if (ctx.events && typeof ctx.events.on === 'function') {
    try {
      ctx.effects.add(
        ctx.events.on('player.changed', (playerState: any) => {
          const track = playerState?.track
          const isTx = track?.ref?.providerId === PROVIDER_ID && Boolean(track?.ref?.id)
          const isPlaying =
            playerState?.status === 'playing' || playerState?.playing === true
          const posMs = Math.max(0, Number(playerState?.positionMs) || 0)
          const durMs = Math.max(
            0,
            Number(playerState?.durationMs || track?.durationMs || track?.metadata?.durationMs) || 0,
          )
          const now = Date.now()

          // If switching away from an active `tx` track before `track.finished` arrived (e.g. before `player.read` grant), flush it!
          if (liveSession && (!isTx || String(track.ref.id).trim() !== liveSession.songMid)) {
            const departing = liveSession
            liveSession = null
            if (departing.isPlaying) {
              const tailMs = Math.min(5500, Math.max(0, now - departing.lastSampleAt))
              const maxRemaining =
                departing.durationMs > departing.lastPositionMs
                  ? departing.durationMs - departing.lastPositionMs
                  : tailMs
              departing.accumulatedMs += Math.min(tailMs, maxRemaining)
            }
            void flushSessionDuration(departing, undefined, 5)
          }

          if (isTx) {
            const snap = rememberActiveTxTrack(track)
            const songMid = String(track.ref.id).trim()
            if (snap && (!liveSession || liveSession.songMid !== songMid)) {
              liveSession = {
                songMid,
                title: snap.title,
                artist: snap.artist,
                durationMs: durMs || snap.durationMs,
                lastPositionMs: posMs,
                lastSampleAt: now,
                isPlaying,
                accumulatedMs: 0,
                reportedSeconds: 0,
                countedTrack: false,
                activeReportSent: isPlaying,
                lastPauseReported: !isPlaying,
              }
              if (isPlaying && runtimeSettings.syncListeningHistory) {
                void syncActiveListeningToCloud(songMid, false, posMs, durMs || snap.durationMs)
              }
            } else if (liveSession && liveSession.songMid === songMid) {
              const wasPlaying = liveSession.isPlaying
              sampleLiveSessionPosition(posMs, durMs, now)
              liveSession.isPlaying = isPlaying

              if (wasPlaying && !isPlaying) {
                if (!liveSession.lastPauseReported && runtimeSettings.syncListeningHistory) {
                  liveSession.lastPauseReported = true
                  void syncActiveListeningToCloud(
                    songMid,
                    true,
                    posMs,
                    liveSession.durationMs,
                  )
                }
                // Checkpoint-flush unreported listening duration when user pauses after >= 15s
                void flushSessionDuration(liveSession, undefined, 15)
              } else if (!wasPlaying && isPlaying) {
                liveSession.lastPauseReported = false
                liveSession.activeReportSent = true
                if (runtimeSettings.syncListeningHistory) {
                  void syncActiveListeningToCloud(
                    songMid,
                    false,
                    posMs,
                    liveSession.durationMs,
                  )
                }
              }
            }
          }

          void radioController.onPlayerStateChanged(playerState, systemOperation())
          const nextPlaying = buildCurrentPlayingInfo(playerState?.track)
          if (nextPlaying?.songMid !== hubState.currentPlaying?.songMid) {
            hubState = { ...hubState, currentPlaying: nextPlaying }
            void ctx.ui.views.setState('hub', hubState as unknown as JsonObject).catch(() => {})
          }
        }),
      )
      ctx.effects.add(
        ctx.events.on('player.progress', (progress: any) => {
          if (!liveSession) return
          const posMs = Number(progress?.positionMs)
          const durMs = Number(progress?.durationMs || 0)
          if (Number.isFinite(posMs) && posMs >= 0) {
            sampleLiveSessionPosition(posMs, durMs, Date.now())
          }
        }),
      )
      ctx.effects.add(
        ctx.events.on('track.started', (event: any) => {
          if (!runtimeSettings.syncListeningHistory || event?.track?.source !== PROVIDER_ID) return
          const matched = matchPlaybackSnapshot(event?.track)
          if (!matched?.songMid) return
          if (liveSession && liveSession.songMid === matched.songMid && liveSession.activeReportSent) {
            return
          }
          if (liveSession && liveSession.songMid === matched.songMid) {
            liveSession.activeReportSent = true
          }
          void syncActiveListeningToCloud(matched.songMid, false, 0, matched.durationMs)
        }),
      )
      ctx.effects.add(
        ctx.events.on('track.finished', (event: any) => {
          if (event?.track?.source !== PROVIDER_ID) return
          const matched = matchPlaybackSnapshot(event?.track)
          if (liveSession && matched?.songMid === liveSession.songMid) {
            const finishing = liveSession
            liveSession = null
            void flushSessionDuration(finishing, Number(event?.playedMs || 0), 5)
            return
          }
          void handleTxTrackScrobble(event?.track, Number(event?.playedMs || 0))
        }),
      )
    } catch {
      // Optional if `player.read` is not yet granted
    }
  }

  // ==================== 6. Register Host Implicit Actions & UI Actions ====================

  function registerAction<TIn = any, TOut = any>(
    id: string,
    handler: (input: TIn, op: OperationContext) => Promise<TOut> | TOut,
  ) {
    ctx.effects.add(ctx.actions.register(id, handler as any))
  }

  async function replaceAndPlayRefs(
    rawRefs: ResourceRef[],
    selectedRef: ResourceRef | undefined,
    op: OperationContext,
  ) {
    const validRefs = rawRefs.filter(
      (r) => r && r.providerId === PROVIDER_ID && r.kind === 'track' && typeof r.id === 'string' && r.id,
    )
    if (!validRefs.length) {
      throw new Error('没有可播放的 QQ音乐歌曲')
    }

    await client.ensurePermission(PERMISSION_KEYS.PLAYER_CONTROL, op, true)
    const missingMids: string[] = []
    for (const r of validRefs) {
      if (!catalogApi.getCachedTrack(r.id)) missingMids.push(r.id)
    }
    if (missingMids.length > 0) {
      await authManager
        .withAuthRetry(op, false, (auth) =>
          catalogApi.hydrateTracksByIds(missingMids.slice(0, 100), auth, op),
        )
        .catch(() => [])
    }

    const entities: MusicTrack[] = []
    for (const r of validRefs) {
      const info = catalogApi.getCachedTrack(r.id)
      if (info) {
        entities.push(toMusicTrack(ctx.plugin.id, info))
      } else {
        const data = (r.data || {}) as Record<string, any>
        entities.push({
          ref: {
            pluginId: ctx.plugin.id,
            providerId: PROVIDER_ID,
            kind: 'track',
            id: r.id,
            scope: 'provider',
          },
          title: String(data.title || r.id),
          playable: true,
          capabilities: ['music.resolve@1', 'music.lyrics@1'],
          metadata: {
            artists: data.artistName ? [String(data.artistName)] : [],
          },
        })
      }
    }

    await radioController.stop(false, op)
    const controlCall = { permissionKey: PERMISSION_KEYS.PLAYER_CONTROL, operation: op }
    const target =
      selectedRef && entities.some((e) => e.ref.id === selectedRef.id)
        ? entities.find((e) => e.ref.id === selectedRef.id)!.ref
        : entities[0].ref
    await ctx.queue.replace(entities, controlCall)
    await ctx.player.play(target, controlCall)
    return { ok: true, count: entities.length }
  }

  // Host `musicSdk/service.ts` implicit action bridges:
  registerAction('search.tips', async (input, op) => {
    const query = String(input?.query || input?.keyword || '')
    return catalogApi.getSearchTips(query, op) as unknown as JsonValue
  })

  registerAction('search.hot', async (_input, op) => {
    return catalogApi.getHotSearch(op)
  })

  registerAction('artwork.get', async (input, op) => {
    const song = input?.song || input?.songInfo || input || {}
    const albumMid =
      extractValidQqMid(song?.albumMid) ||
      extractValidQqMid(song?.albummid) ||
      extractValidQqMid(song?.albumId) ||
      extractValidQqMid(song?.albumMeta?.id) ||
      extractValidQqMid(song?.pluginResource?.data?.albumMid) ||
      extractValidQqMid(song?.ref?.data?.albumMid) ||
      extractValidQqMid(song?.metadata?.album?.id)
    if (albumMid) {
      const direct = buildAlbumCoverUrl(albumMid, 500)
      if (direct) return direct
    }
    const songMid = String(
      song?.songmid || song?.pluginResource?.id || song?.ref?.id || song?.id || '',
    ).trim()
    if (!songMid) return ''
    const cached = catalogApi.getCachedTrack(songMid)
    if (cached?.artworkUrl) return cached.artworkUrl
    const detail = await authManager
      .withAuthRetry(op, false, (auth) => catalogApi.getSongDetail(songMid, auth, op))
      .catch(() => null)
    return detail?.artworkUrl || ''
  })

  registerAction('comments.hot', async (input, op) => {
    const song = input?.song || input?.songInfo || input
    return authManager.withAuthRetry(op, false, (auth) =>
      catalogApi.getSongComments(
        song,
        'hot',
        Number(input?.page) || 1,
        Number(input?.limit) || 20,
        auth,
        op,
      ),
    ) as unknown as JsonValue
  })

  registerAction('comments.get', async (input, op) => {
    const song = input?.song || input?.songInfo || input
    return authManager.withAuthRetry(op, false, (auth) =>
      catalogApi.getSongComments(
        song,
        'new',
        Number(input?.page) || 1,
        Number(input?.limit) || 20,
        auth,
        op,
      ),
    ) as unknown as JsonValue
  })

  registerAction('album.list', async (input, op) => {
    const song = input?.song || input?.songInfo || input || {}
    const albumMid = String(
      song?.albumMid ||
        song?.albummid ||
        song?.pluginResource?.data?.albumMid ||
        song?.ref?.data?.albumMid ||
        song?.metadata?.album?.id ||
        '',
    ).trim()
    let targetAlbumMid = albumMid
    if (!targetAlbumMid) {
      const songMid = String(
        song?.songmid || song?.pluginResource?.id || song?.ref?.id || song?.id || '',
      ).trim()
      if (songMid) {
        const detail = await authManager
          .withAuthRetry(op, false, (auth) => catalogApi.getSongDetail(songMid, auth, op))
          .catch(() => null)
        targetAlbumMid = detail?.albumMid || ''
      }
    }
    if (!targetAlbumMid) return { list: [], total: 0 }
    const albumData = await authManager.withAuthRetry(op, false, (auth) =>
      catalogApi.getAlbumDetail(
        targetAlbumMid,
        Number(input?.page) || 1,
        Number(input?.limit) || 50,
        auth,
        op,
      ),
    )
    if (!albumData) return { list: [], total: 0 }
    return {
      album: albumData.album,
      tracks: albumData.tracks.map((info) => toMusicTrack(ctx.plugin.id, info)),
      total: albumData.total,
    } as unknown as JsonValue
  })

  registerAction('playlist.parse', async (input, op) => {
    const rawUrl = String(input?.url || input?.value || '')
    return playlistApi.resolvePlaylistIdentifier(rawUrl, op)
  })

  registerAction('library.visible', async (_input, op) => {
    const auth = await authManager
      .getAuthContext(op, { required: false })
      .catch(() => ({ session: null, credential: null }))
    return Boolean(auth.session?.musickey)
  })

  // NativeViews (`render.recommend` legacy fallback & `render.library` on `playlist-section`):
  registerAction(
    'render.recommend',
    defineNativeView(async (_input, op) => {
      const bundle = await authManager.withAuthRetry(op, false, (auth) =>
        recommendService.getDiscoverBundle(auth, op, false),
      )

      const sections: NativeViewSection[] = []
      if (bundle.dailyTracks.length > 0) {
        sections.push({
          id: 'tx-daily-30',
          title: '今日私享 · 每日 30 首',
          layout: 'list',
          items: bundle.dailyTracks,
          onPlay: 'play',
        })
      }
      if (bundle.recommendedPlaylists.length > 0) {
        sections.push({
          id: 'tx-rec-playlists',
          title: bundle.signedIn ? '为你推荐歌单' : '热门精选歌单',
          layout: 'grid',
          items: bundle.recommendedPlaylists,
          onOpen: 'playlist.open',
          itemActions: [{ label: '导入到本地', action: 'playlist.import.card' }],
        })
      }
      if (bundle.radarTracks.length > 0) {
        sections.push({
          id: 'tx-radar',
          title: bundle.radarTitle || '听歌雷达',
          layout: 'list',
          items: bundle.radarTracks,
          onPlay: 'play',
        })
      }
      if (bundle.newTracks.length > 0) {
        sections.push({
          id: 'tx-new-songs',
          title: '新歌首发',
          layout: 'list',
          items: bundle.newTracks,
          onPlay: 'play',
        })
      }

      const primaryTracks = bundle.dailyTracks.length
        ? bundle.dailyTracks
        : bundle.radarTracks.length
          ? bundle.radarTracks
          : bundle.newTracks

      return {
        type: 'page',
        title: 'QQ音乐推荐',
        description: bundle.signedIn
          ? `为 ${bundle.nickname || '你'} 定制的今日私享、听歌雷达与私人漫游`
          : '当前为游客推荐（右上角账号菜单登录 QQ音乐后可解锁专属每日 30 首与 VIP 曲库）',
        actions: [
          ...(primaryTracks.length
            ? [
                {
                  label: bundle.dailyTracks.length ? '播放每日 30 首' : '播放推荐歌曲',
                  action: 'play',
                  input: { refs: primaryTracks.map((t) => t.ref) } as unknown as JsonValue,
                  primary: true,
                },
              ]
            : []),
          {
            label: radioController.snapshot().active ? '退出私人漫游' : '开启私人漫游电台',
            action: radioController.snapshot().active ? 'radio.stop' : 'radio.start',
          },
          { label: '雷达换一批', action: 'recommend.radarRefresh' },
          { label: '刷新全部', action: 'recommend.refresh' },
        ],
        sections,
      }
    }),
  )

  registerAction(
    'render.library',
    defineNativeView(async (_input, op) => {
      const auth = await authManager.getAuthContext(op, { required: false })
      if (!auth.session?.musickey) {
        return {
          type: 'page',
          title: '我的 QQ音乐歌单',
          description: '从右上角账号菜单登录 QQ音乐后，这里会展示你的「我喜欢」、自建歌单与收藏歌单，并支持双向同步。',
          actions: [
            { label: '打开我的 QQ音乐', action: 'hub.open', primary: true },
            { label: '粘贴链接导入歌单', action: 'playlist.import.open' },
          ],
          sections: [],
        }
      }

      const all = await authManager.withAuthRetry(op, true, (authCtx) =>
        libraryApi.listUserPlaylists(authCtx, op),
      )
      cachedUserPlaylists = all

      const ownedEntities = all
        .filter((p) => p.owned)
        .map((p) => toPlaylistEntity(ctx.plugin.id, p))
      const collectedEntities = all
        .filter((p) => !p.owned)
        .map((p) => toPlaylistEntity(ctx.plugin.id, p))

      const sections: NativeViewSection[] = []
      if (ownedEntities.length > 0) {
        sections.push({
          id: 'tx-owned-playlists',
          title: `我喜欢与自建歌单 (${ownedEntities.length})`,
          layout: 'grid',
          items: ownedEntities,
          onOpen: 'playlist.open',
          itemActions: [{ label: '导入到本地', action: 'playlist.import.card' }],
        })
      }
      if (collectedEntities.length > 0) {
        sections.push({
          id: 'tx-collected-playlists',
          title: `收藏的歌单 (${collectedEntities.length})`,
          layout: 'grid',
          items: collectedEntities,
          onOpen: 'playlist.open',
          itemActions: [{ label: '导入到本地', action: 'playlist.import.card' }],
        })
      }

      return {
        type: 'page',
        title: '我的 QQ音乐歌单',
        description: `${auth.session.nickname || auth.session.uin} · 共 ${all.length} 个歌单`,
        actions: [
          { label: '同步我喜欢到本地', action: 'library.syncFavorites', primary: true },
          { label: '管理歌单与同步', action: 'hub.open', input: { tab: 'library' } },
          { label: '刷新', action: 'library.refresh' },
        ],
        sections,
      }
    }),
  )

  registerAction('recommend.state', async (_input, op) => {
    const st = await refreshRecommendState(op, false)
    return st as unknown as JsonValue
  })

  registerAction('recommend.refresh', async (_input, op) => {
    recommendService.invalidate()
    const st = await refreshRecommendState(op, true)
    return st as unknown as JsonValue
  })

  registerAction('recommend.radarRefresh', async (_input, op) => {
    await authManager.withAuthRetry(op, false, (auth) =>
      recommendService.refreshRadarOnly(auth, op),
    )
    const st = await refreshRecommendState(op, false)
    void ctx.ui.toast({ level: 'success', message: '已换一批听歌雷达推荐' }).catch(() => {})
    return st as unknown as JsonValue
  })

  function buildPlaylistRefFromInput(input: any): {
    id: string
    targetRef: ResourceRef
    details: {
      title?: string
      author?: string
      cover?: string
      total?: number
      description?: string
    }
  } {
    const ref: ResourceRef | undefined = input?.ref
    const id = String(ref?.id || input?.id || '').trim()
    if (!id) throw new Error('歌单引用无效')
    const existingData =
      ref?.data && typeof ref.data === 'object' && !Array.isArray(ref.data)
        ? (ref.data as Record<string, any>)
        : {}
    const cover = String(
      input?.cover || input?.artworkUrl || existingData.artworkUrl || existingData.cover || '',
    ).trim()
    const title = String(input?.title || input?.name || existingData.name || existingData.title || '').trim()
    const author = String(input?.author || existingData.author || '').trim()
    const description = String(input?.description || existingData.description || '').trim()
    const trackCount =
      Number(input?.total ?? input?.trackCount ?? existingData.trackCount ?? existingData.total ?? 0) ||
      0

    const details = {
      ...(title ? { title } : {}),
      ...(author ? { author } : {}),
      ...(cover ? { cover } : {}),
      ...(trackCount > 0 ? { total: trackCount } : {}),
      ...(description ? { description } : {}),
    }

    const targetRef: ResourceRef = {
      pluginId: ctx.plugin.id,
      providerId: PROVIDER_ID,
      kind: 'playlist',
      id,
      ...(ref?.connectionId ? { connectionId: ref.connectionId } : {}),
      data: {
        ...existingData,
        id,
        ...(input?.dirId ? { dirId: Number(input.dirId) } : {}),
        ...(input?.isFavoriteDir !== undefined
          ? { isFavoriteDir: Boolean(input.isFavoriteDir) }
          : {}),
        ...(title ? { name: title, title } : {}),
        ...(cover ? { artworkUrl: cover, cover } : {}),
        ...(author ? { author } : {}),
        ...(description ? { description } : {}),
        ...(trackCount > 0 ? { trackCount, total: trackCount } : {}),
      },
    }

    return { id, targetRef, details }
  }

  registerAction('library.refresh', async (_input, op) => {
    playlistApi.invalidatePlaylistCache()
    cachedUserPlaylists = await authManager.withAuthRetry(op, true, (auth) =>
      libraryApi.listUserPlaylists(auth, op),
    )
    lastPlaylistsSyncAt = Date.now()
    await refreshHubState(op, { qqPlaylists: cachedUserPlaylists }).catch(() => {})
    return { count: cachedUserPlaylists.length }
  })

  registerAction('library.syncFavorites', async (input, op) => {
    const removeStale = Boolean(input?.removeStale)
    const result = await syncService.syncFavoritesToLocal({ removeStale }, op)
    playlistApi.invalidatePlaylistCache('dir:201')
    lastPlaylistsSyncAt = 0
    const msg = result.skippedRemoval
      ? `已同步 QQ「我喜欢」：新增 ${result.addedToLocal} 首（远端分页未完全拉取，已跳过删除以保护本地收藏）`
      : removeStale
        ? `已镜像同步 QQ「我喜欢」：新增 ${result.addedToLocal} 首，清理 ${result.removedFromLocal} 首`
        : `已增量同步 QQ「我喜欢」（共 ${result.remoteTotal} 首）：补入本地 ${result.addedToLocal} 首`
    void ctx.ui.toast({ level: 'success', message: msg }).catch(() => {})
    await refreshHubState(op, { lastSyncSummary: msg }, { forcePlaylists: true }).catch(() => {})
    return { ...result, message: msg }
  })

  registerAction('playlist.prefetch', async (input, op) => {
    try {
      const { targetRef } = buildPlaylistRefFromInput(input)
      await authManager
        .withAuthRetry(op, false, (auth) =>
          playlistApi.getPlaylistTracks(targetRef, undefined, 100, auth, op),
        )
        .catch(() => null)
      return { ok: true }
    } catch {
      return { ok: false }
    }
  })

  registerAction('playlist.play', async (input, op) => {
    const { targetRef } = buildPlaylistRefFromInput(input)
    const isFav = targetRef.id === 'dir:201' || Boolean(input?.isFavoriteDir)
    const page = await authManager.withAuthRetry(op, isFav, (auth) =>
      playlistApi.getPlaylistTracks(targetRef, undefined, 100, auth, op),
    )
    if (!page.items.length) {
      throw new Error('该歌单暂无可播放曲目')
    }
    await replaceAndPlayRefs(
      page.items.map((t) => t.ref),
      page.items[0]?.ref,
      op,
    )
    return { ok: true, count: page.items.length }
  })

  registerAction('playlist.open', async (input) => {
    const { targetRef, details } = buildPlaylistRefFromInput(input)
    // Start warming first-page cache before host switches to `list.vue` so `playlists.get` hits memory immediately!
    const prewarmOp = systemOperation()
    void authManager
      .withAuthRetry(prewarmOp, false, (auth) =>
        playlistApi.getPlaylistTracks(targetRef, undefined, 100, auth, prewarmOp),
      )
      .catch(() => null)
    await ctx.ui.navigation.open({
      page: 'playlist',
      ref: targetRef,
      ...details,
      details,
    } as any)
    return null
  })

  registerAction('track.likeQq', async (input, op) => {
    const songMid = String(input?.songMid || '').trim()
    if (!songMid) throw new Error('歌曲标识无效')
    const liked = input?.liked !== false
    await authManager.withAuthRetry(op, true, (auth) =>
      libraryApi.setTrackLiked(
        songMid,
        {
          ...(input?.songId ? { songId: Number(input.songId) } : {}),
          ...(input?.songType !== undefined ? { songType: Number(input.songType) } : {}),
        },
        liked,
        auth,
        op,
      ),
    )
    playlistApi.invalidatePlaylistCache('dir:201')
    scheduleSilentPlaylistsRefresh(400)
    const msg = liked ? '已收藏到 QQ音乐「我喜欢」' : '已从 QQ音乐「我喜欢」移除'
    void ctx.ui.toast({ level: 'success', message: msg }).catch(() => {})
    return { ok: true, liked, message: msg }
  })

  registerAction('playlist.import.open', async () => {
    await ctx.ui.playlistImport.open({
      importerId: IMPORTER_ID,
      title: '导入 QQ音乐歌单',
    })
    return null
  })

  registerAction('playlist.import.card', async (input, op) => {
    const ref: ResourceRef | undefined = input?.ref
    const id = String(ref?.id || input?.id || '').trim()
    if (!id) throw new Error('歌单 ID 无效')
    if (id === 'dir:201') {
      const res = await syncService.pullQqPlaylistToCeru('dir:201', undefined, 'QQ音乐我喜欢', op)
      if (!res.cancelled) {
        void ctx.ui
          .toast({ level: 'success', message: `已导入「我喜欢」${res.added} 首歌曲` })
          .catch(() => {})
      }
      return null
    }
    await ctx.ui.playlistImport.open({
      importerId: IMPORTER_ID,
      initialValue: id,
      title: '导入 QQ音乐歌单',
    })
    return null
  })

  registerAction('play', async (input, op) => {
    const refs: ResourceRef[] = Array.isArray(input?.refs)
      ? input.refs
      : input?.ref
        ? [input.ref]
        : []
    await replaceAndPlayRefs(refs, input?.ref, op)
    return null
  })

  registerAction('radio.start', async (input, op) => {
    const mode = input?.mode === 'current' ? 'current' : 'guess'
    const seedMid =
      typeof input?.seedMid === 'string' && input.seedMid.trim() ? input.seedMid.trim() : undefined
    const rawSongId = Number(input?.seedSongId)
    const seedSongId =
      Number.isSafeInteger(rawSongId) && rawSongId > 0 ? rawSongId : undefined
    const seedTitle =
      typeof input?.seedTitle === 'string' && input.seedTitle.trim()
        ? input.seedTitle.trim()
        : undefined
    return radioController.start(
      mode,
      op,
      seedMid || seedSongId ? { mid: seedMid, songId: seedSongId, title: seedTitle } : undefined,
    ) as unknown as JsonValue
  })

  registerAction('radio.stop', async (input, op) => {
    const restore = input?.restore !== false && input?.restoreQueue !== false
    const res = await radioController.stop(restore, op)
    void ctx.ui
      .toast({
        level: 'info',
        message: res.restored ? '已退出私人漫游，原播放列表已还原' : '已退出私人漫游电台',
      })
      .catch(() => {})
    return res as unknown as JsonValue
  })

  registerAction('radio.status', () => {
    return radioController.snapshot() as unknown as JsonValue
  })

  // LoginModal.vue actions:
  registerAction('login.state', async () => {
    await publishLoginModalState({})
    return loginCustomState as unknown as JsonValue
  })

  registerAction('login.switchChannel', async (input, op) => {
    const ch = input?.channel === 'wx' ? 'wx' : input?.channel === 'cookie' ? 'cookie' : 'qq'
    if (ch === 'cookie') {
      activeQrChallenge = null
      await publishLoginModalState({
        channel: 'cookie',
        status: 'waiting',
        message: '请粘贴 Cookie 或 JSON 凭据',
      })
      return { ok: true, channel: 'cookie' }
    }
    await initChallengeForChannel(ch, op)
    return { ok: true, channel: ch }
  })

  registerAction('login.refreshQr', async (_input, op) => {
    const ch = loginCustomState.channel === 'wx' ? 'wx' : 'qq'
    await initChallengeForChannel(ch, op)
    return { ok: true, channel: ch }
  })

  registerAction('login.submitCookie', async (input, op) => {
    await client.ensurePermission(PERMISSION_KEYS.CREDENTIAL, op, {
      notifyOnDenied: true,
      contextLabel: '使用 Cookie 登录 QQ音乐',
      forceToast: true,
    })
    const parsed = parseUserCookieInput(String(input?.cookie || ''))
    const verified = await authManager.enrichProfileAndVip(parsed, null, op, {
      preLoginVerify: true,
    })
    if (standaloneReloginOpen && !hostLoginActive) {
      await completeStandaloneRelogin(verified, op)
      return {
        ok: true,
        message: `验证成功：${verified.nickname || verified.uin}，已恢复登录状态`,
      }
    }
    pendingCookieSession = verified
    pendingCookieCredential = authManager.stageLoginSession(verified)
    return {
      ok: true,
      message: `验证成功：${verified.nickname || verified.uin}，正在写入账号保险箱…`,
    }
  })

  registerAction('ui.toast', async (input) => {
    const rawLevel = String(input?.level || 'info')
    const level: 'info' | 'success' | 'warning' | 'error' =
      rawLevel === 'success' || rawLevel === 'warning' || rawLevel === 'error' ? rawLevel : 'info'
    const message = String(input?.message || '').trim()
    if (!message) return { ok: false }
    await ctx.ui.toast({ level, message }).catch(() => {})
    return { ok: true }
  })

  registerAction('auth.openRelogin', async () => {
    const expired = await authManager.getExpiredActiveSession()
    const opened = await openStandaloneReloginModal(
      {
        connectionId: expired?.connectionId,
        uin: expired?.uin,
        nickname: expired?.nickname,
        hasRefreshKey: false,
        reason: '用户手动触发重新登录',
      },
      { manual: true },
    )
    return { ok: opened }
  })

  // MusicHubDrawer.vue & SettingsView.vue actions:
  registerAction('hub.open', async (input, op) => {
    const rawTab = input?.tab === 'sync' ? 'library' : input?.tab
    const tab: HubViewState['activeTab'] = ['explore', 'report', 'library', 'settings'].includes(rawTab)
      ? rawTab
      : hubState.activeTab
    const rawPending = input?.pendingExploreTarget
    const pendingExploreTarget: HubViewState['pendingExploreTarget'] =
      rawPending &&
      typeof rawPending === 'object' &&
      (rawPending.kind === 'artist' || rawPending.kind === 'album') &&
      typeof rawPending.mid === 'string' &&
      rawPending.mid.trim()
        ? {
            ...rawPending,
            mid: rawPending.mid.trim(),
            seq: Date.now(),
          }
        : undefined
    await refreshHubState(
      op,
      {
        activeTab: tab,
        openSeq: Date.now(),
        ...(pendingExploreTarget ? { pendingExploreTarget } : {}),
      },
      { interactive: true },
    )
    await ctx.ui.pages.open('hub')
    return null
  })

  registerAction('hub.openCurrentTrack', async (_input, op) => {
    const refreshed = await refreshHubState(
      op,
      { activeTab: 'explore', openSeq: Date.now() },
      { interactive: true },
    )
    const cur = refreshed.currentPlaying
    if (cur?.artistMid || cur?.artistName) {
      const artistKey = (cur.artistMid || cur.artistName.split('/')[0] || '').trim()
      const detail = artistKey
        ? await authManager
            .withAuthRetry(op, false, (auth) =>
              catalogApi.getArtistDetail(artistKey, 30, auth, op),
            )
            .catch(() => null)
        : null
      if (detail) {
        await refreshHubState(
          op,
          {
            activeTab: 'explore',
            openSeq: Date.now(),
            albumDetail: undefined,
            artistDetail: {
              artist: detail.artist,
              topTracks: detail.topTracks.map((t) => toSerializedHubTrack(ctx.plugin.id, t)),
              albums: detail.albums,
            },
          },
          { interactive: true },
        )
      }
    }
    await ctx.ui.pages.open('hub')
    return null
  })

  registerAction('hub.state', async (input, op) => {
    const patch: Partial<HubViewState> = {}
    if (['explore', 'report', 'library', 'settings'].includes(input?.activeTab)) {
      patch.activeTab = input.activeTab
    }
    if (input?.resetExplore) {
      patch.artistDetail = undefined
      patch.albumDetail = undefined
      patch.searchResults = undefined
      patch.pendingExploreTarget = undefined
    }
    const force = Boolean(input?.force)
    const effectiveTab = patch.activeTab ?? hubState.activeTab
    const st = await refreshHubState(op, patch, {
      interactive: true,
      ensureLibraryRead: Boolean(input?.ensureLibraryRead),
      forcePlaylists: force,
      forceReport: force && effectiveTab === 'report',
    })
    return st as unknown as JsonValue
  })

  registerAction('hub.poll', async (input, op) => {
    if (Date.now() - lastBackgroundMaintenanceAt >= 10 * 60_000) {
      lastBackgroundMaintenanceAt = Date.now()
      void authManager.runBackgroundMaintenance(systemOperation(), 'poll').catch(() => {})
    }
    const rawTab = input?.tab === 'sync' ? 'library' : input?.tab
    const targetTab: HubViewState['activeTab'] = ['explore', 'report', 'library', 'settings'].includes(
      rawTab,
    )
      ? rawTab
      : hubState.activeTab
    const st = await refreshHubState(
      op,
      { activeTab: targetTab },
      {
        forcePlaylists: targetTab === 'library',
        forceReport: targetTab === 'report',
        silent: true,
      },
    )
    return st as unknown as JsonValue
  })

  registerAction('hub.refreshReport', async (_input, op) => {
    await flushActiveListeningCheckpoint(op, 5).catch(() => {})
    const report = await syncListeningReportCached(op, true, true)
    const st = await refreshHubState(
      op,
      { activeTab: 'report', listeningReport: report },
      { interactive: true },
    )
    return st as unknown as JsonValue
  })

  registerAction('hub.loadProfileCard', async (input, op) => {
    if (input?.clear && cachedListeningReport) {
      cachedListeningReport = { ...cachedListeningReport, activeProfileDetail: undefined }
      await refreshHubState(op, { listeningReport: cachedListeningReport })
      return { ok: true }
    }
    const cardId = String(input?.cardId || '').trim()
    const card = cachedListeningReport?.profileCards.find((c) => c.id === cardId)
    if (!card) throw new Error('未找到对应的听歌排行卡片')
    const detail = await authManager.withAuthRetry(op, true, (auth) =>
      listeningService.fetchProfileCardDetail(card, auth, op),
    )
    if (cachedListeningReport) {
      cachedListeningReport = {
        ...cachedListeningReport,
        activeProfileDetail: detail,
      }
    }
    await refreshHubState(op, { activeTab: 'report', listeningReport: cachedListeningReport })
    return { ok: true, count: detail.tracks.length }
  })

  registerAction('hub.fetchProfileCard', async (input, op) => {
    const cardId = String(input?.cardId || input?.card?.id || '').trim()
    const card: QqListeningProfileCard | undefined =
      (input?.card && typeof input.card === 'object' && input.card.id ? input.card : undefined) ||
      cachedListeningReport?.profileCards.find((c) => c.id === cardId)
    if (!card) throw new Error('未找到对应的听歌排行卡片')
    const authCtx = await authManager.getAuthContext(op, { required: false }).catch(() => ({
      session: null,
      credential: null,
    }))
    const cleanUin = String(authCtx.session?.uin || 'guest').replace(/^o+/i, '').trim()
    const cacheKey = `${cleanUin}:${card.id}`
    const cached = profileCardDetailCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      return cached.detail as unknown as JsonValue
    }
    const detail = await authManager.withAuthRetry(op, true, (auth) =>
      listeningService.fetchProfileCardDetail(card, auth, op),
    )
    const payload = {
      cardId: detail.cardId,
      title: detail.title,
      subtitle: detail.subtitle,
      coverUrl: card.coverUrl || '',
      tracks: detail.tracks,
    }
    profileCardDetailCache.set(cacheKey, {
      detail: payload,
      expiresAt: Date.now() + 60_000,
    })
    return payload as unknown as JsonValue
  })

  registerAction('hub.fetchPlaylistTracks', async (input, op) => {
    const { id, targetRef } = buildPlaylistRefFromInput(input)
    const isFav = id === 'dir:201' || Boolean(input?.isFavoriteDir)
    const page = await authManager.withAuthRetry(op, isFav, (auth) =>
      playlistApi.getPlaylistTracks(
        targetRef,
        input?.cursor ? String(input.cursor) : undefined,
        100,
        auth,
        op,
      ),
    )
    return {
      id,
      title: page.name || String(input?.title || ''),
      cover: page.playlist?.artworkUrl || String(input?.cover || ''),
      author: page.playlist?.author || String(input?.author || ''),
      description: page.playlist?.description || String(input?.description || ''),
      trackCount:
        page.playlist?.trackCount || Number(input?.trackCount || 0) || page.items.length,
      tracks: page.hubTracks,
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
    } as unknown as JsonValue
  })

  registerAction('hub.searchArtistsAlbums', async (input, op) => {
    const keyword = String(input?.query || '').trim()
    if (!keyword) return null
    const res = await catalogApi.searchArtistsAndAlbums(keyword, op)
    await refreshHubState(op, {
      activeTab: 'explore',
      artistDetail: undefined,
      albumDetail: undefined,
      pendingExploreTarget: undefined,
      searchResults: {
        keyword,
        artists: res.artists,
        albums: res.albums,
      },
    })
    return { artists: res.artists.length, albums: res.albums.length }
  })

  registerAction('hub.exploreArtist', async (input, op) => {
    const key = String(input?.singerMid || '').trim()
    if (!key) throw new Error('歌手标识不能为空')
    const detail = await authManager.withAuthRetry(op, false, (auth) =>
      catalogApi.getArtistDetail(key, 30, auth, op),
    )
    if (!detail) throw new Error(`未找到歌手「${key}」的信息`)
    await refreshHubState(op, {
      activeTab: 'explore',
      albumDetail: undefined,
      artistDetail: {
        artist: detail.artist,
        topTracks: detail.topTracks.map((t) => toSerializedHubTrack(ctx.plugin.id, t)),
        albums: detail.albums,
      },
    })
    return { ok: true, name: detail.artist.name }
  })

  registerAction('hub.fetchArtistDetail', async (input, op) => {
    const key = String(input?.singerMid || '').trim()
    if (!key) throw new Error('歌手标识不能为空')
    const limit = Math.max(1, Math.min(50, Number(input?.limit) || 30))
    const detail = await authManager.withAuthRetry(op, false, (auth) =>
      catalogApi.getArtistDetail(key, limit, auth, op),
    )
    if (!detail) throw new Error(`未找到歌手「${key}」的信息`)
    return {
      artist: detail.artist,
      topTracks: detail.topTracks.map((t) => toSerializedHubTrack(ctx.plugin.id, t)),
      albums: detail.albums,
    } as unknown as JsonValue
  })

  registerAction('hub.exploreAlbum', async (input, op) => {
    const albumMid = String(input?.albumMid || '').trim()
    if (!albumMid) throw new Error('专辑标识不能为空')
    const detail = await authManager.withAuthRetry(op, false, (auth) =>
      catalogApi.getAlbumDetail(albumMid, 1, 100, auth, op),
    )
    if (!detail) throw new Error('未找到对应专辑详情')
    await refreshHubState(op, {
      activeTab: 'explore',
      albumDetail: {
        album: detail.album,
        tracks: detail.tracks.map((t) => toSerializedHubTrack(ctx.plugin.id, t)),
      },
    })
    return { ok: true, title: detail.album.title }
  })

  registerAction('hub.fetchAlbumDetail', async (input, op) => {
    const albumMid = String(input?.albumMid || '').trim()
    if (!albumMid) throw new Error('专辑标识不能为空')
    const detail = await authManager.withAuthRetry(op, false, (auth) =>
      catalogApi.getAlbumDetail(albumMid, 1, 100, auth, op),
    )
    if (!detail) throw new Error('未找到对应专辑详情')
    return {
      album: detail.album,
      tracks: detail.tracks.map((t) => toSerializedHubTrack(ctx.plugin.id, t)),
    } as unknown as JsonValue
  })

  registerAction('hub.playTracks', async (input, op) => {
    const refs: ResourceRef[] = Array.isArray(input?.refs) ? input.refs : []
    return replaceAndPlayRefs(refs, input?.selectedRef, op)
  })

  registerAction('hub.pullPlaylistToLocal', async (input, op) => {
    const playlistId = String(input?.playlistId || '').trim()
    const name = String(input?.name || '').trim()
    const res = await syncService.pullQqPlaylistToCeru(playlistId, undefined, name || undefined, op)
    if (res.cancelled) {
      return { cancelled: true, message: '已取消导入目标选择' }
    }
    const msg = `已同步「${res.playlistName}」到澜音歌单：新增 ${res.added} 首（跳过重复 ${res.skipped} 首）`
    await refreshHubState(op, { lastSyncSummary: msg })
    return { ...res, message: msg }
  })

  registerAction('hub.pushLocalToQq', async (input, op) => {
    const localPlaylistId = String(input?.localPlaylistId || '').trim()
    const localLocation: 'local' | 'cloud' = input?.localLocation === 'cloud' ? 'cloud' : 'local'
    if (!localPlaylistId) throw new Error('请选择要推送的澜音歌单')

    const res = await syncService.pushCeruPlaylistToQq(
      { id: localPlaylistId, location: localLocation },
      {
        dirId: input?.targetDirId ? Number(input.targetDirId) : undefined,
        tid: input?.targetTid ? Number(input.targetTid) : undefined,
        name: input?.targetName ? String(input.targetName) : undefined,
        createNewName: input?.createNewName ? String(input.createNewName) : undefined,
      },
      op,
    )
    if (input?.targetTid) {
      playlistApi.invalidatePlaylistCache(String(input.targetTid))
    } else {
      playlistApi.invalidatePlaylistCache()
    }
    cachedUserPlaylists = await authManager
      .withAuthRetry(op, true, (auth) => libraryApi.listUserPlaylists(auth, op))
      .catch(() => cachedUserPlaylists)
    lastPlaylistsSyncAt = Date.now()

    const msg =
      `已推送 ${res.pushedCount} 首 QQ音乐曲目至「${res.targetName}」` +
      (res.skippedNonTx > 0 ? `（已自动忽略 ${res.skippedNonTx} 首非 tx 音源歌曲）` : '')
    void ctx.ui.toast({ level: 'success', message: msg }).catch(() => {})
    await refreshHubState(op, { qqPlaylists: cachedUserPlaylists, lastSyncSummary: msg })
    return { ...res, message: msg }
  })

  registerAction('hub.createQqPlaylist', async (input, op) => {
    const name = String(input?.name || '').trim()
    const created = await authManager.withAuthRetry(op, true, (auth) =>
      libraryApi.createOwnedPlaylist(name, auth, op),
    )
    cachedUserPlaylists = await authManager
      .withAuthRetry(op, true, (auth) => libraryApi.listUserPlaylists(auth, op))
      .catch(() => [created, ...cachedUserPlaylists])
    lastPlaylistsSyncAt = Date.now()
    await refreshHubState(op, { qqPlaylists: cachedUserPlaylists })
    return { ok: true, playlist: created } as unknown as JsonValue
  })

  registerAction('hub.deleteQqPlaylist', async (input, op) => {
    const dirId = Number(input?.dirId || 0)
    const deleted = cachedUserPlaylists.find((p) => p.dirId === dirId)
    await authManager.withAuthRetry(op, true, (auth) =>
      libraryApi.deleteOwnedPlaylist(dirId, auth, op),
    )
    if (deleted?.id) {
      playlistApi.invalidatePlaylistCache(deleted.id)
    } else {
      playlistApi.invalidatePlaylistCache()
    }
    cachedUserPlaylists = await authManager
      .withAuthRetry(op, true, (auth) => libraryApi.listUserPlaylists(auth, op))
      .catch(() => cachedUserPlaylists.filter((p) => p.dirId !== dirId))
    lastPlaylistsSyncAt = Date.now()
    await refreshHubState(op, { qqPlaylists: cachedUserPlaylists })
    return { ok: true }
  })

  registerAction('hub.updateSettings', async (input, op) => {
    const next: PluginRuntimeSettings = { ...runtimeSettings }
    for (const key of [
      'syncLikeOnHeart',
      'syncListeningHistory',
      'allowTrialFallback',
      'preferEncryptedLossless',
      'enableQrcWordTiming',
      'enableTranslation',
      'enableRomanization',
    ] as const) {
      if (typeof input?.[key] === 'boolean') {
        next[key] = input[key]
      }
    }
    runtimeSettings = next
    await ctx.storage.set(STORAGE_SETTINGS_KEY, runtimeSettings as unknown as JsonValue)
    await refreshHubState(op)
    await publishSettingsViewState(op)
    return { ok: true, settings: runtimeSettings } as unknown as JsonValue
  })

  registerAction('settings.state', async (_input, op) => {
    const st = await publishSettingsViewState(op)
    return st as unknown as JsonValue
  })

  // ==================== 7. Register Host AI Agent Tools (`provides.aiTools`) ====================

  ctx.effects.add(
    ctx.aiTools.register<{ section?: 'all' | 'daily' | 'radar' | 'new' | 'hot'; limit?: number }>(
      'ai.daily',
      async (input, op): Promise<JsonValue> => {
        op.signal.throwIfAborted()
        const section = input.section || 'all'
        const limit = Math.max(1, Math.min(30, input.limit || 10))

        if (section === 'hot') {
          const hotKeywords = await catalogApi.getHotSearch(op)
          return {
            providerId: PROVIDER_ID,
            section: 'hot',
            hotKeywords: hotKeywords.slice(0, limit),
          } as unknown as JsonValue
        }

        const bundle = await authManager.withAuthRetry(op, false, (auth) =>
          recommendService.getDiscoverBundle(auth, op, false),
        )
        const summarizeTracks = (list: MusicTrack[]) =>
          list.slice(0, limit).map((t) => ({
            providerId: PROVIDER_ID,
            songMid: t.ref.id,
            title: t.title,
            artists: t.metadata.artists,
            album: t.metadata.album?.title || '',
          }))

        return {
          providerId: PROVIDER_ID,
          signedIn: bundle.signedIn,
          ...(section === 'all' || section === 'daily'
            ? { daily30: summarizeTracks(bundle.dailyTracks) }
            : {}),
          ...(section === 'all' || section === 'radar'
            ? { radarTitle: bundle.radarTitle, radar: summarizeTracks(bundle.radarTracks) }
            : {}),
          ...(section === 'all' || section === 'new'
            ? { newReleases: summarizeTracks(bundle.newTracks) }
            : {}),
        } as unknown as JsonValue
      },
    ),
  )

  ctx.effects.add(
    ctx.aiTools.register<{ action?: 'start' | 'stop' | 'status'; mode?: 'guess' | 'current' }>(
      'ai.radio',
      async (input, op): Promise<JsonValue> => {
        op.signal.throwIfAborted()
        const act = input.action || 'start'
        if (act === 'status') {
          return radioController.snapshot() as unknown as JsonValue
        }
        if (act === 'stop') {
          return (await radioController.stop(true, op)) as unknown as JsonValue
        }
        const snap = await radioController.start(
          input.mode === 'current' ? 'current' : 'guess',
          op,
        )
        return snap as unknown as JsonValue
      },
    ),
  )

  ctx.effects.add(
    ctx.aiTools.register<{ keyword: string; limit?: number }>(
      'ai.artist',
      async (input, op): Promise<JsonValue> => {
        op.signal.throwIfAborted()
        const limit = Math.max(1, Math.min(30, input.limit || 10))
        const detail = await authManager.withAuthRetry(op, false, (auth) =>
          catalogApi.getArtistDetail(input.keyword, limit, auth, op),
        )
        if (!detail) {
          return { found: false, keyword: input.keyword } as unknown as JsonValue
        }
        return {
          found: true,
          providerId: PROVIDER_ID,
          artist: {
            mid: detail.artist.mid,
            name: detail.artist.name,
            songCount: detail.artist.songCount || detail.topTracks.length,
            albumCount: detail.artist.albumCount || detail.albums.length,
            description: (detail.artist.description || '').slice(0, 400),
          },
          topTracks: detail.topTracks.slice(0, limit).map((t) => ({
            providerId: PROVIDER_ID,
            songMid: t.songMid,
            title: t.title,
            artists: t.artists.map((a: QqArtistSummary | { name: string }) => a.name),
            album: t.albumTitle,
          })),
          albums: detail.albums.slice(0, 10).map((a: QqAlbumSummary) => ({
            albumMid: a.mid,
            title: a.title,
            releaseDate: a.releaseDate || '',
          })),
        } as unknown as JsonValue
      },
    ),
  )

  ctx.effects.add(
    ctx.aiTools.register<{ removeStale?: boolean }>('ai.syncLikes', async (input, op) => {
      op.signal.throwIfAborted()
      const res = await syncService.syncFavoritesToLocal(
        { removeStale: Boolean(input.removeStale) },
        op,
      )
      return res as unknown as JsonValue
    }),
  )

  ctx.effects.add(
    ctx.aiTools.register<{ limit?: number }>('ai.listeningReport', async (input, op) => {
      op.signal.throwIfAborted()
      await flushActiveListeningCheckpoint(op, 5).catch(() => {})
      const limit = Math.max(1, Math.min(30, Number(input?.limit) || 10))
      const report = await authManager.withAuthRetry(op, true, (auth) =>
        listeningService.fetchListeningReport(auth, op),
      )
      cachedListeningReport = report
      const summarize = (list: HubSerializedTrack[]) =>
        list.slice(0, limit).map((t) => ({
          providerId: PROVIDER_ID,
          songMid: t.id,
          title: t.title,
          artist: t.artist,
          album: t.albumTitle,
        }))
      return {
        providerId: PROVIDER_ID,
        scrobbleSyncEnabled: runtimeSettings.syncListeningHistory,
        scrobbleStatus: listeningService.getScrobbleStatus(runtimeSettings.syncListeningHistory),
        todayListenMinutes: Math.round(report.todayListenSeconds / 60),
        todayListenSeconds: report.todayListenSeconds,
        lastReportDate: report.reportDate || null,
        lastReportListenMinutes: report.reportListenMinutes,
        levelName: report.levelName || null,
        consecutiveDays: report.consecutiveDays,
        totalDays: report.totalDays,
        personaName: report.personaName || null,
        musicAge: report.musicAge ?? null,
        musicMood: report.musicMood || null,
        tasteScore: report.tasteScore ?? null,
        topArtistName: report.topArtistName || null,
        recentTracks: summarize(report.recentTracks),
        dayTracks: summarize(report.dayTracks),
        weekTracks: summarize(report.weekTracks),
      } as unknown as JsonValue
    }),
  )

  // Periodic 30-minute Token Keeper so long-running desktop sessions renew `musickey` proactively before expiry
  const tokenKeeperTimer = setInterval(() => {
    lastBackgroundMaintenanceAt = Date.now()
    void authManager.runBackgroundMaintenance(systemOperation(), 'timer').catch(() => {})
  }, 30 * 60_000)
  ;(tokenKeeperTimer as any).unref?.()

  ctx.effects.add(() => {
    clearInterval(tokenKeeperTimer)
    stopStandaloneReloginPolling()
    if (silentPlaylistsTimer) {
      clearTimeout(silentPlaylistsTimer)
      silentPlaylistsTimer = null
    }
    if (silentReportTimer) {
      clearTimeout(silentReportTimer)
      silentReportTimer = null
    }
    void radioController.stop(false).catch(() => {})
  })
})
