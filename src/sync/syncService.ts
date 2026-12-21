import type {
  ContentEntity,
  MusicTrack,
  OperationContext,
  PlaylistReference,
  PlaylistTrackPage,
  PluginContext,
} from '@shiqianjiang/ceru-plugin-sdk'
import { PERMISSION_KEYS, PROVIDER_ID } from '../constants.js'
import type { QqAuthManager } from '../api/auth.js'
import type { QqCatalogApi } from '../api/catalog.js'
import { QqApiError, type QqMusicClient } from '../api/client.js'
import type { QqLibraryApi } from '../api/library.js'
import type { QqPlaylistAndChartApi } from '../api/playlist.js'

export interface FavoritesSyncResult {
  remoteTotal: number
  addedToLocal: number
  removedFromLocal: number
  skippedRemoval: boolean
  complete: boolean
}

export interface PushToQqResult {
  targetName: string
  targetDirId: number
  totalLocalTracks: number
  matchedTxTracks: number
  pushedCount: number
  skippedNonTx: number
}

const MAX_SYNC_PAGES = 50 // Up to 5,000 tracks per sync batch

export class QqSyncService {
  private activeFavoritesSync: Promise<FavoritesSyncResult> | null = null
  private likeSerialQueue: Promise<void> = Promise.resolve()
  private suppressHeartHookUntil = 0
  private readonly recentMirroredMids = new Map<string, number>()
  private lastHeartErrorToastAt = 0

  constructor(
    private readonly ctx: PluginContext,
    private readonly client: QqMusicClient,
    private readonly auth: QqAuthManager,
    private readonly catalog: QqCatalogApi,
    private readonly playlistApi: QqPlaylistAndChartApi,
    private readonly libraryApi: QqLibraryApi,
  ) {}

  isHeartEchoSuppressed(songMid: string): boolean {
    const now = Date.now()
    if (now < this.suppressHeartHookUntil) return true
    const exp = this.recentMirroredMids.get(songMid)
    if (exp && now < exp) return true
    if (exp) this.recentMirroredMids.delete(songMid)
    return false
  }

  private markMirroredMids(mids: string[]): void {
    const exp = Date.now() + 12_000
    this.suppressHeartHookUntil = Math.max(this.suppressHeartHookUntil, Date.now() + 6_000)
    for (const mid of mids) {
      if (mid) this.recentMirroredMids.set(mid, exp)
    }
    if (this.recentMirroredMids.size > 4000) {
      const now = Date.now()
      for (const [k, v] of this.recentMirroredMids) {
        if (v <= now) this.recentMirroredMids.delete(k)
      }
    }
  }

  /**
   * Queues a serialized heart/like write to QQ Music `"我喜欢"` (`dirId = 201`) triggered by `track.like` hook.
   */
  enqueueHeartSync(
    songMid: string,
    rawData: Record<string, any> | undefined,
    liked: boolean,
    operation: OperationContext,
  ): Promise<void> {
    if (this.isHeartEchoSuppressed(songMid)) {
      this.ctx.log?.debug?.('[sync] 忽略本地收藏镜像期间回弹的红心事件', { songMid, liked })
      return this.likeSerialQueue
    }
    this.likeSerialQueue = this.likeSerialQueue
      .then(async () => {
        if (this.isHeartEchoSuppressed(songMid)) return
        const current = await this.ctx.accounts.current('tx')
        if (!current || current.expired) return
        await this.auth.withAuthRetry(operation, true, (authCtx) =>
          this.libraryApi.setTrackLiked(songMid, rawData, liked, authCtx, operation),
        )
        this.ctx.log?.info?.('[sync] 红心状态已同步到 QQ音乐「我喜欢」', { songMid, liked })
        void this.ctx.ui
          .toast({
            level: 'success',
            message: liked ? '已同步收藏到 QQ音乐「我喜欢」' : '已从 QQ音乐「我喜欢」移除',
          })
          .catch(() => {})
      })
      .catch((error) => {
        const msg = error instanceof Error ? error.message : String(error)
        this.ctx.log.warn('[sync] 同步红心状态到 QQ音乐失败', {
          songMid,
          liked,
          code: error instanceof QqApiError ? error.code : 'UNKNOWN',
          message: msg,
        })
        const isPermDenied = error instanceof QqApiError && error.code === 'PERMISSION_DENIED'
        const isAuthExpired = error instanceof QqApiError && error.code === 'AUTH_EXPIRED'
        const now = Date.now()
        if (!isPermDenied && !isAuthExpired && now - this.lastHeartErrorToastAt >= 8_000) {
          this.lastHeartErrorToastAt = now
          void this.ctx.ui
            .toast({
              level: 'warning',
              message: `同步红心到 QQ音乐失败：${msg}`,
            })
            .catch(() => {})
        }
      })
    return this.likeSerialQueue
  }

  /**
   * Fetches all pages of a QQ Music playlist (`dir:201` or `disstid`) with completeness tracking.
   */
  async fetchAllQqPlaylistTracks(
    playlistIdOrDir: string,
    operation: OperationContext,
  ): Promise<{ name: string; tracks: MusicTrack[]; complete: boolean }> {
    const tracks: MusicTrack[] = []
    const seen = new Set<string>()
    let cursor: string | undefined = '1'
    let playlistName = ''
    let complete = true
    let pageCount = 0

    while (cursor && pageCount < MAX_SYNC_PAGES) {
      pageCount++
      try {
        const currentCursor: string = cursor
        const page: PlaylistTrackPage & { items: MusicTrack[] } = await this.auth.withAuthRetry(
          operation,
          playlistIdOrDir === 'dir:201',
          (authCtx) =>
            this.playlistApi.getPlaylistTracks(playlistIdOrDir, currentCursor, 100, authCtx, operation),
        )
        if (!playlistName && page.name) playlistName = page.name
        for (const item of page.items) {
          if (seen.has(item.ref.id)) continue
          seen.add(item.ref.id)
          tracks.push(item)
        }
        cursor = page.nextCursor
      } catch (error) {
        operation.signal.throwIfAborted()
        complete = false
        if (pageCount === 1) throw error
        break
      }
    }

    if (cursor) {
      // Hit page cap
      complete = false
    }

    return {
      name: playlistName || `QQ音乐歌单 ${playlistIdOrDir}`,
      tracks,
      complete,
    }
  }

  /**
   * Mirrors / aligns QQ Music `"我喜欢"` (`dir:201`) into CeruMusic's local `"我的喜欢"`.
   * Uses `ctx.favorites.*` on Host 2.8+ with fallback to `ctx.library.playlists.*`.
   */
  async syncFavoritesToLocal(
    options: { removeStale?: boolean },
    operation: OperationContext,
  ): Promise<FavoritesSyncResult> {
    if (this.activeFavoritesSync) return this.activeFavoritesSync

    const task = (async (): Promise<FavoritesSyncResult> => {
      await this.client.ensurePermission(PERMISSION_KEYS.LIBRARY_READ, operation, {
        notifyOnDenied: true,
        contextLabel: '读取本地收藏列表',
      })
      await this.client.ensurePermission(PERMISSION_KEYS.LIBRARY_WRITE, operation, {
        notifyOnDenied: true,
        contextLabel: '写入本地收藏列表',
      })

      const remote = await this.fetchAllQqPlaylistTracks('dir:201', operation)
      const remoteIds = new Set(remote.tracks.map((t) => t.ref.id))

      const favCap = await this.ctx.capabilities.get('favorites').catch(() => ({
        available: false,
        methods: [] as string[],
      }))
      const hasModernFavorites =
        Boolean(favCap?.available) &&
        (!favCap.methods ||
          ['list', 'add', 'remove'].every((m) => favCap.methods!.includes(m)))

      const readCall = { permissionKey: PERMISSION_KEYS.LIBRARY_READ, operation }
      const writeCall = { permissionKey: PERMISSION_KEYS.LIBRARY_WRITE, operation }

      if (hasModernFavorites && this.ctx.favorites) {
        const localTxTracks: ContentEntity[] = []
        const localTxIds = new Set<string>()
        // Pass '' instead of undefined on page 1 so JSON/IPC array serialization never turns `[undefined, call]` into `[null, call]`.
        let cursor = ''
        for (let guard = 0; guard < 100; guard++) {
          const page = await this.ctx.favorites.list(cursor, readCall)
          for (const item of page.items || []) {
            if (item?.ref?.providerId === PROVIDER_ID) {
              localTxTracks.push(item)
              localTxIds.add(item.ref.id)
            }
          }
          if (!page.nextCursor || page.nextCursor === cursor) break
          cursor = page.nextCursor
        }

        const toAdd = remote.tracks.filter((t) => !localTxIds.has(t.ref.id))
        const stale = localTxTracks.filter((t) => !remoteIds.has(t.ref.id))

        let addedToLocal = 0
        if (toAdd.length > 0) {
          this.markMirroredMids(toAdd.map((t) => t.ref.id))
          for (let i = 0; i < toAdd.length; i += 200) {
            await this.ctx.favorites.add(toAdd.slice(i, i + 200), writeCall)
          }
          addedToLocal = toAdd.length
        }

        let removedFromLocal = 0
        const skippedRemoval = !!options.removeStale && stale.length > 0 && !remote.complete
        if (options.removeStale && stale.length > 0 && remote.complete) {
          this.markMirroredMids(stale.map((t) => t.ref.id))
          for (let i = 0; i < stale.length; i += 200) {
            await this.ctx.favorites.remove(stale.slice(i, i + 200), writeCall)
          }
          removedFromLocal = stale.length
        }

        this.ctx.log?.info?.('[sync] QQ音乐「我喜欢」已同步至本地收藏', {
          remoteTotal: remote.tracks.length,
          addedToLocal,
          removedFromLocal,
          complete: remote.complete,
        })
        return {
          remoteTotal: remote.tracks.length,
          addedToLocal,
          removedFromLocal,
          skippedRemoval,
          complete: remote.complete,
        }
      }

      // Fallback via `ctx.library.playlists`
      const localPlaylists = await this.listCeruPlaylists(operation)
      const favPlaylist = localPlaylists.find(
        (p) => p.location === 'local' && (p.name === '我的喜欢' || p.name === '我喜欢的音乐'),
      )
      if (!favPlaylist) {
        throw new QqApiError('NOT_FOUND', '未找到澜音本地「我的喜欢」歌单，请先在歌单页点一次红心创建它')
      }

      const targetRef: PlaylistReference = { id: favPlaylist.id, location: 'local' }
      const existingTracks = await this.readAllCeruPlaylistTracks(targetRef, operation)
      const localTxIds = new Set<string>()
      const stale: ContentEntity[] = []

      for (const item of existingTracks) {
        if (item?.ref?.providerId === PROVIDER_ID) {
          localTxIds.add(item.ref.id)
          if (!remoteIds.has(item.ref.id)) stale.push(item)
        }
      }

      const missing = remote.tracks.filter((t) => !localTxIds.has(t.ref.id))
      let addedToLocal = 0
      if (missing.length > 0) {
        const res = await this.ctx.library.playlists.import({
          target: targetRef,
          suggestedName: favPlaylist.name,
          items: missing,
          requestId: `tx-fav-sync-${Date.now().toString(36)}`,
          permissionKey: PERMISSION_KEYS.LIBRARY_WRITE,
          operation,
        })
        if (res && !res.cancelled) {
          addedToLocal = Number(res.added || 0)
        }
      }

      let removedFromLocal = 0
      const skippedRemoval = !!options.removeStale && stale.length > 0 && !remote.complete
      if (options.removeStale && stale.length > 0 && remote.complete) {
        const canDelete = await this.client.ensurePermission(
          PERMISSION_KEYS.LIBRARY_DELETE,
          operation,
          false,
        )
        if (canDelete) {
          const delRes = await this.ctx.library.playlists.removeTracks({
            target: targetRef,
            items: stale,
            permissionKey: PERMISSION_KEYS.LIBRARY_DELETE,
            operation,
          })
          removedFromLocal = Number(delRes?.removed || 0)
        }
      }

      return {
        remoteTotal: remote.tracks.length,
        addedToLocal,
        removedFromLocal,
        skippedRemoval,
        complete: remote.complete,
      }
    })().finally(() => {
      this.activeFavoritesSync = null
    })

    this.activeFavoritesSync = task
    return task
  }

  async listCeruPlaylists(
    operation: OperationContext,
    options?: { interactive?: boolean },
  ): Promise<{ id: string; name: string; trackCount: number; location: 'local' | 'cloud' }[]> {
    const granted = await this.client.ensurePermission(
      PERMISSION_KEYS.LIBRARY_READ,
      operation,
      Boolean(options?.interactive),
    )
    if (!granted || !this.ctx.library?.playlists) return []

    const entries: {
      id: string
      name: string
      trackCount: number
      hasExplicitCount: boolean
      location: 'local' | 'cloud'
    }[] = []
    const seenKeys = new Set<string>()

    const collectLocation = async (location: 'local' | 'cloud') => {
      let cursor: string | undefined
      for (let guard = 0; guard < 20; guard++) {
        const page = await this.ctx.library.playlists.list({
          location,
          ...(cursor ? { cursor } : {}),
          permissionKey: PERMISSION_KEYS.LIBRARY_READ,
          operation,
        })
        for (const item of page.items || []) {
          const loc: 'local' | 'cloud' = item.ref.location === 'cloud' ? 'cloud' : 'local'
          const key = `${loc}:${item.ref.id}`
          if (seenKeys.has(key)) continue
          seenKeys.add(key)
          const hasExplicitCount =
            typeof item.trackCount === 'number' && Number.isFinite(item.trackCount)
          entries.push({
            id: item.ref.id,
            name: item.name,
            trackCount: hasExplicitCount ? Math.max(0, Math.floor(item.trackCount!)) : 0,
            hasExplicitCount,
            location: loc,
          })
        }
        if (!page.nextCursor || page.nextCursor === cursor) break
        cursor = page.nextCursor
      }
    }

    await collectLocation('local')
    await collectLocation('cloud').catch(() => {})

    // CeruMusic's `songListAPI.getAll()` returns `SongList` rows without `songCount`, so `item.trackCount`
    // is omitted in `library.playlists.list`. Probe `getTracks(cursor='0', limit=1)` to read `totalEstimate`!
    const missingCountEntries = entries.filter((e) => !e.hasExplicitCount)
    const CONCURRENCY = 6
    for (let i = 0; i < missingCountEntries.length; i += CONCURRENCY) {
      const batch = missingCountEntries.slice(i, i + CONCURRENCY)
      await Promise.all(
        batch.map(async (entry) => {
          try {
            const probe = await this.ctx.library.playlists.getTracks({
              target: { id: entry.id, location: entry.location },
              cursor: '0',
              limit: 1,
              permissionKey: PERMISSION_KEYS.LIBRARY_READ,
              operation,
            })
            const total =
              typeof probe?.totalEstimate === 'number' && Number.isFinite(probe.totalEstimate)
                ? probe.totalEstimate
                : Array.isArray(probe?.items)
                  ? probe.items.length
                  : 0
            entry.trackCount = Math.max(0, Math.floor(total))
          } catch {
            // Keep 0 if unreadable
          }
        }),
      )
    }

    return entries.map(({ id, name, trackCount, location }) => ({
      id,
      name,
      trackCount,
      location,
    }))
  }

  async readAllCeruPlaylistTracks(
    target: PlaylistReference,
    operation: OperationContext,
  ): Promise<ContentEntity[]> {
    await this.client.ensurePermission(PERMISSION_KEYS.LIBRARY_READ, operation, true)
    const out: ContentEntity[] = []
    let cursor: string | undefined
    for (let guard = 0; guard < 100; guard++) {
      const page = await this.ctx.library.playlists.getTracks({
        target,
        ...(cursor ? { cursor } : {}),
        limit: 100,
        permissionKey: PERMISSION_KEYS.LIBRARY_READ,
        operation,
      })
      for (const item of page.items || []) out.push(item)
      if (!page.nextCursor || page.nextCursor === cursor) break
      cursor = page.nextCursor
    }
    return out
  }

  /**
   * Pulls a QQ Music playlist (`disstid` or `dir:201`) into a CeruMusic local/cloud playlist
   * (or opens Host's native destination picker when `target` is omitted).
   */
  async pullQqPlaylistToCeru(
    qqPlaylistId: string,
    target: PlaylistReference | undefined,
    suggestedName: string | undefined,
    operation: OperationContext,
  ): Promise<{ cancelled: boolean; added: number; skipped: number; playlistName: string }> {
    await this.client.ensurePermission(PERMISSION_KEYS.LIBRARY_WRITE, operation, true)
    const remote = await this.fetchAllQqPlaylistTracks(qqPlaylistId, operation)
    if (!remote.tracks.length) {
      throw new QqApiError('NOT_FOUND', '该 QQ音乐歌单中没有可导入的歌曲')
    }

    const result = await this.ctx.library.playlists.import({
      ...(target ? { target } : {}),
      suggestedName: suggestedName || remote.name,
      items: remote.tracks,
      requestId: `tx-pull-${qqPlaylistId}-${Date.now().toString(36)}`,
      permissionKey: PERMISSION_KEYS.LIBRARY_WRITE,
      operation,
    })

    return {
      cancelled: !!result.cancelled,
      added: Number(result.added || 0),
      skipped: Number(result.skipped || 0),
      playlistName: remote.name,
    }
  }

  /**
   * Pushes all `tx` tracks from a CeruMusic local/cloud playlist into an existing or newly created QQ Music playlist!
   */
  async pushCeruPlaylistToQq(
    sourcePlaylist: PlaylistReference,
    destination: { dirId?: number; tid?: number; name?: string; createNewName?: string },
    operation: OperationContext,
  ): Promise<PushToQqResult> {
    const localTracks = await this.readAllCeruPlaylistTracks(sourcePlaylist, operation)
    const txRefs = localTracks.filter((item) => item?.ref?.providerId === PROVIDER_ID)

    if (!txRefs.length) {
      throw new QqApiError(
        'INVALID_INPUT',
        '所选澜音歌单中没有来自 QQ音乐 (tx) 的歌曲，无法直接写入 QQ音乐歌单',
      )
    }

    return this.auth.withAuthRetry(operation, true, async (authCtx) => {
      let targetDirId = Number(destination.dirId || 0)
      let targetTid = Number(destination.tid || 0)
      let targetName = String(destination.name || '').trim()

      if (destination.createNewName && destination.createNewName.trim()) {
        const created = await this.libraryApi.createOwnedPlaylist(
          destination.createNewName.trim(),
          authCtx,
          operation,
        )
        targetDirId = Number(created.dirId || 0)
        targetTid = /^\d+$/.test(created.id) ? Number(created.id) : 0
        targetName = created.name
      }

      if (!Number.isSafeInteger(targetDirId) || targetDirId <= 0) {
        throw new QqApiError('INVALID_INPUT', '请选择有效的目标 QQ音乐自建歌单或填写新建歌单名称')
      }

      // Resolve numeric `songId`s for all `tx` tracks (using batch `CgiGetTrackInfo` for MIDs lacking cached numeric IDs)
      const directSongs: { songId: number; songType?: number }[] = []
      const pendingMids: string[] = []

      for (const item of txRefs) {
        const refData = (item.ref.data || {}) as Record<string, any>
        const sid = Number(refData.songId || 0)
        if (Number.isSafeInteger(sid) && sid > 0) {
          directSongs.push({ songId: sid, songType: Number(refData.songType || 0) })
        } else if (/^\d+$/.test(item.ref.id)) {
          directSongs.push({ songId: Number(item.ref.id), songType: 0 })
        } else {
          const cached = this.catalog.getCachedTrack(item.ref.id)
          if (cached?.songId) {
            directSongs.push({ songId: cached.songId, songType: cached.songType })
          } else if (item.ref.id) {
            pendingMids.push(item.ref.id)
          }
        }
      }

      if (pendingMids.length > 0) {
        const hydrated = await this.catalog.hydrateTracksByIds(pendingMids, authCtx, operation)
        for (const info of hydrated) {
          if (info.songId > 0) {
            directSongs.push({ songId: info.songId, songType: info.songType })
          }
        }
      }

      // Deduplicate while preserving order
      const seenSongIds = new Set<number>()
      const uniqueSongs = directSongs.filter((s) => {
        if (seenSongIds.has(s.songId)) return false
        seenSongIds.add(s.songId)
        return true
      })

      if (!uniqueSongs.length) {
        throw new QqApiError('NOT_FOUND', '未能解析出可写入 QQ音乐的有效曲目 ID')
      }

      const writeRes = await this.libraryApi.mutateOwnedPlaylistTracks(
        targetDirId,
        targetTid,
        'add',
        uniqueSongs,
        authCtx,
        operation,
      )

      return {
        targetName: targetName || `目录 ${targetDirId}`,
        targetDirId,
        totalLocalTracks: localTracks.length,
        matchedTxTracks: txRefs.length,
        pushedCount: writeRes.processed,
        skippedNonTx: localTracks.length - txRefs.length,
      }
    })
  }
}
