import type { MusicTrack, OperationContext } from '@shiqianjiang/ceru-plugin-sdk'
import { FAVORITES_DIR_ID } from '../constants.js'
import { decodeHtmlEntities, ensureHttpsUrl } from '../crypto/hash.js'
import type { QqPlaylistSummary } from '../types.js'
import type { AuthCallContext, QqCatalogApi } from './catalog.js'
import { QqApiError, type QqMusicClient } from './client.js'
import {
  normalizeQqPlaylist,
  normalizeQqSong,
  normalizeWriteSongType,
  toMusicTrack,
} from './normalizer.js'

function asArray<T = any>(val: unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : []
}

function rethrowCriticalAuthError(err: unknown): void {
  if (
    err instanceof QqApiError &&
    (err.code === 'AUTH_EXPIRED' ||
      err.code === 'AUTH_REQUIRED' ||
      err.code === 'PERMISSION_DENIED')
  ) {
    throw err
  }
}

export class QqLibraryApi {
  constructor(
    private readonly client: QqMusicClient,
    private readonly catalog: QqCatalogApi,
    private readonly pluginId: string,
  ) {}

  private requireAuth(auth: AuthCallContext) {
    if (!auth.session?.musickey || !auth.session.uin) {
      throw new QqApiError('AUTH_REQUIRED', '请先登录 QQ音乐账号')
    }
    return auth.session
  }

  /**
   * Reads all user-owned playlists (including `dirId === 201` "我喜欢") and collected/subscribed playlists.
   */
  async listUserPlaylists(
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<QqPlaylistSummary[]> {
    const session = this.requireAuth(auth)
    let ownedErr: unknown = null
    let favErr: unknown = null

    const [ownedResp, favResp] = await Promise.all([
      this.client
        .rpc<any>(
          {
            module: 'music.musicasset.PlaylistBaseRead',
            method: 'GetPlaylistByUin',
            param: {
              uin: String(session.uin),
            },
          },
          {
            platform: 'web',
            session,
            credential: auth.credential,
            operation,
            permissionContext: '读取 QQ音乐个人歌单',
          },
        )
        .catch((err) => {
          operation.signal.throwIfAborted()
          rethrowCriticalAuthError(err)
          ownedErr = err
          return null
        }),
      this.client
        .rpc<any>(
          {
            module: 'music.musicasset.PlaylistFavRead',
            method: 'CgiGetPlaylistFavInfo',
            param: {
              // Note: `PlaylistFavRead` expects `encrypt_uin` (`euin`) when available
              uin: String(session.encryptUin || session.uin),
              offset: 0,
              size: 100,
            },
          },
          {
            platform: 'web',
            session,
            credential: auth.credential,
            operation,
            permissionContext: '读取 QQ音乐收藏歌单',
          },
        )
        .catch((err) => {
          operation.signal.throwIfAborted()
          if (err instanceof QqApiError && err.code === 'PERMISSION_DENIED') {
            throw err
          }
          favErr = err
          return null
        }),
    ])

    if (!ownedResp && favErr) {
      rethrowCriticalAuthError(favErr)
    }
    if (!ownedResp && !favResp && (ownedErr || favErr)) {
      throw (ownedErr || favErr) as Error
    }

    const favoritesEntry: QqPlaylistSummary[] = []
    const createdList: QqPlaylistSummary[] = []
    const collectedList: QqPlaylistSummary[] = []
    const seenIds = new Set<string>()

    for (const raw of asArray(ownedResp?.v_playlist)) {
      const dirId = Number(raw?.dirId ?? raw?.dirid ?? 0)
      const tidNum = Number(raw?.tid ?? raw?.dissid ?? 0)
      const isFav = dirId === FAVORITES_DIR_ID
      const idStr = tidNum > 0 ? String(tidNum) : isFav ? 'dir:201' : ''
      if (!idStr || seenIds.has(idStr)) continue
      seenIds.add(idStr)

      const name =
        decodeHtmlEntities(String(raw?.dirName || raw?.title || (isFav ? '我喜欢' : '')).trim()) ||
        (isFav ? '我喜欢' : `歌单 ${idStr}`)
      const trackCount = Math.max(0, Number(raw?.songNum ?? raw?.song_cnt ?? 0))
      const artworkUrl = ensureHttpsUrl(raw?.dirPicUrl || raw?.picUrl || raw?.cover?.big_url || '')
      const description = decodeHtmlEntities(String(raw?.desc || '').trim())

      const summary: QqPlaylistSummary = {
        id: idStr,
        ...(dirId > 0 ? { dirId } : {}),
        name: isFav ? '我喜欢' : name,
        subtitle: isFav
          ? `我喜欢的音乐 · ${trackCount} 首`
          : `自建歌单 · ${trackCount} 首`,
        author: session.nickname || session.uin,
        artworkUrl,
        description,
        trackCount,
        owned: true,
        isFavoriteDir: isFav,
      }

      if (isFav) favoritesEntry.push(summary)
      else createdList.push(summary)
    }

    // Ensure "我喜欢" (`dir:201`) is always surfaced even if `GetPlaylistByUin` omitted empty `dirId=201`
    if (favoritesEntry.length === 0) {
      favoritesEntry.push({
        id: 'dir:201',
        dirId: FAVORITES_DIR_ID,
        name: '我喜欢',
        subtitle: '我喜欢的音乐',
        author: session.nickname || session.uin,
        artworkUrl: '',
        description: 'QQ音乐「我喜欢」收藏曲库',
        trackCount: 0,
        owned: true,
        isFavoriteDir: true,
      })
    }

    for (const raw of asArray(favResp?.v_list)) {
      const parsed = normalizeQqPlaylist(raw)
      if (!parsed || seenIds.has(parsed.id)) continue
      seenIds.add(parsed.id)
      collectedList.push({
        ...parsed,
        subtitle: `收藏歌单 · ${parsed.author ? parsed.author + ' · ' : ''}${parsed.trackCount} 首`,
        owned: false,
        isFavoriteDir: false,
      })
    }

    return [...favoritesEntry, ...createdList, ...collectedList]
  }

  async getRecentHistoryTracks(
    limit: number,
    auth: AuthCallContext,
    operation: OperationContext,
    options?: { accountScoped?: boolean; connectionId?: string },
  ): Promise<MusicTrack[]> {
    const session = this.requireAuth(auth)
    const data = await this.client.rpc<any>(
      {
        module: 'music.musichallSong.RecentPlayList',
        method: 'GetRecentPlayList',
        param: {
          uin: String(session.uin),
          begin: 0,
          num: Math.max(1, Math.min(100, limit || 30)),
        },
      },
      {
        platform: 'web',
        session,
        credential: auth.credential,
        operation,
      },
    )

    const rawList = asArray(data?.songlist ?? data?.vecPlayRecord)
    const seen = new Set<string>()
    const items: MusicTrack[] = []
    for (const row of rawList) {
      const info = normalizeQqSong(row?.songInfo || row?.track || row)
      if (!info || seen.has(info.songMid)) continue
      seen.add(info.songMid)
      this.catalog.cacheTrack(info)
      items.push(
        toMusicTrack(this.pluginId, info, {
          accountScoped: options?.accountScoped,
          connectionId: options?.connectionId,
        }),
      )
    }
    return items
  }

  /**
   * Resolves a song reference / MID / numeric ID into `{ songId, songType }` required by `PlaylistDetailWrite`.
   */
  async resolveNumericSongIdentity(
    midOrId: string | number,
    rawData: Record<string, any> | undefined,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<{ songId: number; songType: number }> {
    const fromDataId = Number(rawData?.songId || 0)
    const fromDataType = rawData?.songType
    if (Number.isSafeInteger(fromDataId) && fromDataId > 0) {
      return {
        songId: fromDataId,
        songType: normalizeWriteSongType(fromDataType),
      }
    }

    const strVal = String(midOrId || '').trim()
    if (/^\d+$/.test(strVal)) {
      const n = Number(strVal)
      if (n > 0) return { songId: n, songType: 0 }
    }

    const cached = this.catalog.getCachedTrack(strVal)
    if (cached?.songId) {
      return {
        songId: cached.songId,
        songType: normalizeWriteSongType(cached.songType),
      }
    }

    const detail = await this.catalog.getSongDetail(strVal, auth, operation)
    if (!detail?.songId) {
      throw new QqApiError('NOT_FOUND', `无法解析歌曲数字 ID (${strVal})`)
    }
    return {
      songId: detail.songId,
      songType: normalizeWriteSongType(detail.songType),
    }
  }

  /**
   * Adds or removes tracks in an owned QQ Music directory (`dirId = 201` for "我喜欢", or custom playlist `dirId`).
   */
  async mutateOwnedPlaylistTracks(
    dirId: number,
    tid: number,
    mode: 'add' | 'remove',
    songs: { songId: number; songType?: number }[],
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<{ processed: number }> {
    const session = this.requireAuth(auth)
    const validSongs = songs.filter((s) => Number.isSafeInteger(s.songId) && s.songId > 0)
    if (!validSongs.length) return { processed: 0 }

    const method = mode === 'add' ? 'AddSonglist' : 'DelSonglist'
    let processed = 0

    for (let i = 0; i < validSongs.length; i += 80) {
      const batch = validSongs.slice(i, i + 80)
      const [sub] = await this.client.batchRpc(
        [
          {
            module: 'music.musicasset.PlaylistDetailWrite',
            method,
            param: {
              dirId: Math.floor(dirId),
              tid: Math.max(0, Math.floor(tid || 0)),
              bFmtUtf8: true,
              v_songInfo: batch.map((item) => ({
                songId: item.songId,
                songType: normalizeWriteSongType(item.songType),
              })),
            },
          },
        ],
        {
          platform: 'write',
          session,
          credential: auth.credential,
          preserveBool: true,
          operation,
        },
      )

      const code = Number(sub?.code ?? -1)
      const retCode = Number(sub?.data?.retCode ?? 0)
      // `80092` indicates idempotent no-op (track already in playlist or already absent)
      if ((code !== 0 && code !== 80092) || (retCode !== 0 && retCode !== 80092)) {
        throw new QqApiError(
          'NETWORK_ERROR',
          `QQ音乐歌单写入失败 (code=${code}, retCode=${retCode})`,
          code || retCode,
        )
      }
      processed += batch.length
    }

    return { processed }
  }

  async setTrackLiked(
    midOrId: string | number,
    rawData: Record<string, any> | undefined,
    liked: boolean,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<void> {
    const identity = await this.resolveNumericSongIdentity(midOrId, rawData, auth, operation)
    await this.mutateOwnedPlaylistTracks(
      FAVORITES_DIR_ID,
      0,
      liked ? 'add' : 'remove',
      [identity],
      auth,
      operation,
    )
  }

  async createOwnedPlaylist(
    name: string,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<QqPlaylistSummary> {
    const session = this.requireAuth(auth)
    const dirName = name.trim().slice(0, 120)
    if (!dirName) {
      throw new QqApiError('INVALID_INPUT', '请输入新歌单名称')
    }

    const data = await this.client.rpc<any>(
      {
        module: 'music.musicasset.PlaylistBaseWrite',
        method: 'AddPlaylist',
        param: { dirName },
      },
      {
        platform: 'write',
        session,
        credential: auth.credential,
        operation,
      },
    )

    const resultNode = data?.result || data?.playlist || data || {}
    const dirId = Number(resultNode?.dirId ?? resultNode?.dirid ?? data?.dirId ?? 0)
    const tid = Number(resultNode?.tid ?? resultNode?.dissid ?? data?.tid ?? 0)

    if (!dirId && !tid) {
      // Re-read user playlists to resolve newly created playlist ID reliably
      const refreshed = await this.listUserPlaylists(auth, operation)
      const matched = refreshed.find((p) => p.owned && !p.isFavoriteDir && p.name === dirName)
      if (matched) return matched
      throw new QqApiError('NETWORK_ERROR', 'QQ音乐未返回新建歌单 ID')
    }

    return {
      id: tid > 0 ? String(tid) : `dir:${dirId}`,
      ...(dirId > 0 ? { dirId } : {}),
      name: dirName,
      author: session.nickname || session.uin,
      artworkUrl: '',
      description: '',
      trackCount: 0,
      owned: true,
      isFavoriteDir: false,
    }
  }

  async deleteOwnedPlaylist(
    dirId: number,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<void> {
    const session = this.requireAuth(auth)
    if (!Number.isSafeInteger(dirId) || dirId <= 0 || dirId === FAVORITES_DIR_ID) {
      throw new QqApiError('INVALID_INPUT', '不能删除「我喜欢」或无效的自建歌单目录')
    }
    await this.client.rpc(
      {
        module: 'music.musicasset.PlaylistBaseWrite',
        method: 'DelPlaylist',
        param: { dirId },
      },
      {
        platform: 'write',
        session,
        credential: auth.credential,
        operation,
      },
    )
  }
}
