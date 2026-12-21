import type { MusicPlaylist, MusicTrack, OperationContext } from '@shiqianjiang/ceru-plugin-sdk'
import { QQ_REFERER } from '../constants.js'
import { decodeHtmlEntities } from '../crypto/hash.js'
import type { NormalizedTrackInfo } from '../types.js'
import type { AuthCallContext, QqCatalogApi } from './catalog.js'
import { QqApiError, type QqMusicClient } from './client.js'
import {
  normalizeQqPlaylist,
  normalizeQqSong,
  toMusicTrack,
  toPlaylistEntity,
} from './normalizer.js'
import type { QqPlaylistAndChartApi } from './playlist.js'

export interface DiscoverBundle {
  signedIn: boolean
  nickname?: string
  dailyTracks: MusicTrack[]
  radarTitle: string
  radarTracks: MusicTrack[]
  recommendedPlaylists: MusicPlaylist[]
  newTracks: MusicTrack[]
  updatedAt: number
}

function asArray<T = any>(val: unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : []
}

function rethrowAuthFailureIfSignedIn(err: unknown, signedIn: boolean): void {
  if (
    signedIn &&
    err instanceof QqApiError &&
    (err.code === 'AUTH_EXPIRED' || err.code === 'PERMISSION_DENIED')
  ) {
    throw err
  }
}

export class QqRecommendService {
  private cachedBundle: { cacheKey: string; bundle: DiscoverBundle; expiresAt: number } | null = null
  private radarModuleId = ''
  private radarSeenSongIds = new Set<string>()

  constructor(
    private readonly client: QqMusicClient,
    private readonly catalog: QqCatalogApi,
    private readonly playlistApi: QqPlaylistAndChartApi,
    private readonly pluginId: string,
  ) {}

  invalidate(): void {
    this.cachedBundle = null
    this.radarSeenSongIds.clear()
    this.radarModuleId = ''
  }

  async getDiscoverBundle(
    auth: AuthCallContext,
    operation: OperationContext,
    forceRefresh = false,
  ): Promise<DiscoverBundle> {
    const uinKey = auth.session?.uin || 'guest'
    if (!forceRefresh && this.cachedBundle && this.cachedBundle.cacheKey === uinKey && this.cachedBundle.expiresAt > Date.now()) {
      return this.cachedBundle.bundle
    }

    const signedIn = !!auth.session?.musickey
    const [dailyTracks, radarResult, recommendedPlaylists, newTracks] = await Promise.all([
      signedIn
        ? this.fetchDaily30Tracks(auth, operation).catch((err) => {
            operation.signal.throwIfAborted()
            rethrowAuthFailureIfSignedIn(err, signedIn)
            return []
          })
        : Promise.resolve([]),
      this.fetchRadarTracks(auth, operation, false).catch((err) => {
        operation.signal.throwIfAborted()
        rethrowAuthFailureIfSignedIn(err, signedIn)
        return {
          title: '听歌雷达 · 猜你喜欢',
          tracks: [] as MusicTrack[],
        }
      }),
      this.fetchRecommendedPlaylists(auth, operation).catch((err) => {
        operation.signal.throwIfAborted()
        rethrowAuthFailureIfSignedIn(err, signedIn)
        return []
      }),
      this.fetchNewSongs(operation).catch((err) => {
        operation.signal.throwIfAborted()
        return []
      }),
    ])

    const bundle: DiscoverBundle = {
      signedIn,
      nickname: auth.session?.nickname,
      dailyTracks,
      radarTitle: radarResult.title,
      radarTracks: radarResult.tracks,
      recommendedPlaylists,
      newTracks,
      updatedAt: Date.now(),
    }

    this.client.log('debug', '[recommend] QQ音乐首页推荐数据加载完成', {
      signedIn,
      uin: uinKey,
      dailyCount: dailyTracks.length,
      radarCount: radarResult.tracks.length,
      playlistCount: recommendedPlaylists.length,
      newTrackCount: newTracks.length,
    })

    this.cachedBundle = {
      cacheKey: uinKey,
      bundle,
      expiresAt: Date.now() + 10 * 60 * 1000,
    }
    return bundle
  }

  async refreshRadarOnly(
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<{ title: string; tracks: MusicTrack[] }> {
    const fresh = await this.fetchRadarTracks(auth, operation, true)
    if (this.cachedBundle && fresh.tracks.length > 0) {
      this.cachedBundle.bundle = {
        ...this.cachedBundle.bundle,
        radarTitle: fresh.title,
        radarTracks: fresh.tracks,
        updatedAt: Date.now(),
      }
    }
    return fresh
  }

  /**
   * Resolves the account-specific "今日私享 (每日 30 首)" `data-rid` playlist ID and fetches its tracks.
   */
  async fetchDaily30Tracks(
    auth: AuthCallContext,
    operation: OperationContext,
    options?: { accountScoped?: boolean; connectionId?: string },
  ): Promise<MusicTrack[]> {
    if (!auth.session?.musickey) return []

    let dailyDissId = ''
    try {
      const html = await this.client.getText('https://c.y.qq.com/node/musicmac/v6/index.html', {
        headers: {
          'User-Agent': 'QQMusic/21',
          Referer: QQ_REFERER,
        },
        session: auth.session,
        operation,
        timeoutMs: 8000,
      })

      const labelIdx = html.indexOf('今日私享')
      if (labelIdx !== -1) {
        const windowStart = Math.max(0, labelIdx - 600)
        const windowEnd = Math.min(html.length, labelIdx + 600)
        const snippet = html.slice(windowStart, windowEnd)
        dailyDissId = /data-rid=["'](\d{5,20})["']/i.exec(snippet)?.[1] || ''
      }
      if (!dailyDissId) {
        dailyDissId = /data-rid=["'](\d{6,20})["'][^>]*>[\s\S]{0,200}?每日|今日私享/i.exec(html)?.[1] || ''
      }
    } catch {
      operation.signal.throwIfAborted()
    }

    if (dailyDissId) {
      const page = await this.playlistApi.getPlaylistTracks(
        dailyDissId,
        '1',
        50,
        auth,
        operation,
        {
          accountScopedTracks: options?.accountScoped,
          connectionId: options?.connectionId,
        },
      )
      if (page.items.length > 0) return page.items
    }

    // Fallback: Personal Radio Guess tracks when Mac index HTML didn't expose `data-rid`
    const radioInfos = await this.fetchRadioBatch('guess', [], 30, auth, operation)
    return radioInfos.map((info) =>
      toMusicTrack(this.pluginId, info, {
        accountScoped: options?.accountScoped,
        connectionId: options?.connectionId,
      }),
    )
  }

  async fetchRadarTracks(
    auth: AuthCallContext,
    operation: OperationContext,
    isRefresh: boolean,
  ): Promise<{ title: string; tracks: MusicTrack[] }> {
    const seenList = [...this.radarSeenSongIds].slice(-120)
    const useRefreshInfo = isRefresh && !!this.radarModuleId

    const param: Record<string, unknown> = useRefreshInfo
      ? {
          client_time: Math.floor(Date.now() / 1000),
          refresh_info: {
            ModuleID: this.radarModuleId,
            ShelfID: '207',
          },
          v_cache: [],
          v_uniq: seenList,
          ext: {
            bluetooth: '0',
            has_login: auth.session?.musickey ? '1' : '0',
          },
        }
      : {
          direction: 0,
          page: 1,
          s_num: 0,
          client_time: Math.floor(Date.now() / 1000),
          v_cache: [],
          v_uniq: seenList,
          ext: {
            bluetooth: '0',
            has_login: auth.session?.musickey ? '1' : '0',
          },
        }

    try {
      const data = await this.client.rpc<any>(
        {
          module: 'music.recommend.RecommendFeed',
          method: 'get_recommend_feed',
          param,
        },
        {
          platform: 'android',
          session: auth.session,
          operation,
        },
      )

      const shelves = asArray(data?.v_shelf)
      const radarShelf = shelves.find(
        (s: any) =>
          String(s?.shelf_id || s?.id || '') === '207' ||
          String(s?.module_id || '').startsWith('minister@'),
      )

      if (radarShelf) {
        if (radarShelf.module_id) this.radarModuleId = String(radarShelf.module_id)
        const rawTitle = decodeHtmlEntities(
          String(radarShelf.title_content || radarShelf.title || '听歌雷达 · 为你精选').trim(),
        )

        const songIds: number[] = []
        const inlineTracks: NormalizedTrackInfo[] = []
        for (const batch of asArray(radarShelf.v_niche)) {
          for (const card of asArray(batch?.v_card)) {
            const inline = normalizeQqSong(card?.track || card?.song)
            if (inline) {
              inlineTracks.push(inline)
              if (inline.songId) this.radarSeenSongIds.add(String(inline.songId))
            } else {
              const sid = Number(card?.id)
              if (Number.isSafeInteger(sid) && sid > 0) {
                songIds.push(sid)
                this.radarSeenSongIds.add(String(sid))
              }
            }
          }
        }
        for (const card of asArray(radarShelf.v_card)) {
          const sid = Number(card?.id)
          if (Number.isSafeInteger(sid) && sid > 0) {
            songIds.push(sid)
            this.radarSeenSongIds.add(String(sid))
          }
        }

        const hydrated = songIds.length
          ? await this.catalog.hydrateTracksByIds(songIds.slice(0, 36), auth, operation)
          : []
        const combined = [...inlineTracks, ...hydrated]
        if (combined.length > 0) {
          return {
            title: rawTitle || '听歌雷达',
            tracks: combined.map((info) => toMusicTrack(this.pluginId, info)),
          }
        }
      }
    } catch {
      operation.signal.throwIfAborted()
    }

    // Fallback to `MbTrackRadioSvr` personal radio tracks
    const fallbackInfos = await this.fetchRadioBatch('guess', [], 20, auth, operation)
    return {
      title: '猜你喜欢 · 漫游单曲',
      tracks: fallbackInfos.map((info) => toMusicTrack(this.pluginId, info)),
    }
  }

  async fetchRecommendedPlaylists(
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<MusicPlaylist[]> {
    const out: MusicPlaylist[] = []
    const seen = new Set<string>()

    if (auth.session?.musickey) {
      try {
        const feed = await this.client.rpc<any>(
          {
            module: 'music.recommend.RecommendFeed',
            method: 'get_recommend_feed',
            param: {
              direction: 0,
              page: 1,
              s_num: 0,
              v_cache: [],
            },
          },
          {
            platform: 'web',
            session: auth.session,
            credential: auth.credential,
            operation,
          },
        )

        for (const shelf of asArray(feed?.v_shelf)) {
          const shelfId = String(shelf?.shelf_id || shelf?.id || '')
          // Skip shelf 201 (function shortcuts) and 202 (user's own playlists)
          if (shelfId === '201' || shelfId === '202') continue
          const cards = [
            ...asArray(shelf?.v_card),
            ...asArray(shelf?.v_niche).flatMap((n: any) => asArray(n?.v_card)),
          ]
          for (const card of cards) {
            const tid = String(card?.id || card?.tid || '').trim()
            if (!/^\d{5,20}$/.test(tid) || seen.has(tid)) continue
            const summary = normalizeQqPlaylist({
              tid,
              title: card?.title,
              imgurl: card?.cover || card?.picurl,
              creator: { nick: card?.subtitle || card?.rcmdcontent || '' },
              play_cnt: card?.cnt,
            })
            if (summary) {
              seen.add(summary.id)
              out.push(toPlaylistEntity(this.pluginId, summary))
            }
          }
        }
      } catch {
        operation.signal.throwIfAborted()
      }
    }

    if (out.length < 12) {
      const square = await this.playlistApi.listByCategory(undefined, '1', operation).catch(() => ({
        items: [] as MusicPlaylist[],
      }))
      for (const item of square.items) {
        if (seen.has(item.ref.id)) continue
        seen.add(item.ref.id)
        out.push(item)
        if (out.length >= 12) break
      }
    }

    return out.slice(0, 12)
  }

  async fetchNewSongs(operation: OperationContext): Promise<MusicTrack[]> {
    const data = await this.client.rpc<any>(
      {
        module: 'newsong.NewSongServer',
        method: 'get_new_song_info',
        param: { type: 5 },
      },
      {
        platform: 'webAnon',
        operation,
      },
    )

    const items: MusicTrack[] = []
    const seen = new Set<string>()
    for (const raw of asArray(data?.songlist).slice(0, 24)) {
      const info = normalizeQqSong(raw)
      if (!info || seen.has(info.songMid)) continue
      seen.add(info.songMid)
      this.catalog.cacheTrack(info)
      items.push(toMusicTrack(this.pluginId, info))
    }
    return items
  }

  async fetchRadioBatch(
    mode: 'guess' | 'current',
    seedSongIds: number[],
    count: number,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<NormalizedTrackInfo[]> {
    const num = Math.max(1, Math.min(30, count || 15))
    const validSeeds = seedSongIds.filter((id) => Number.isSafeInteger(id) && id > 0)

    if (mode === 'current' && validSeeds.length > 0) {
      try {
        const radarData = await this.client.rpc<any>(
          {
            module: 'music.recommend.TrackRelationServer',
            method: 'GetRadarSong',
            param: {
              Page: 1,
              ReqType: 0,
              FavSongs: [],
              EntranceSongs: validSeeds.slice(0, 3),
            },
          },
          {
            platform: auth.session ? 'web' : 'android',
            session: auth.session,
            credential: auth.credential,
            operation,
          },
        )
        const tracks: NormalizedTrackInfo[] = []
        for (const row of asArray(radarData?.VecSongs)) {
          const info = normalizeQqSong(row?.Track || row)
          if (info) {
            this.catalog.cacheTrack(info)
            tracks.push(info)
          }
        }
        if (tracks.length > 0) return tracks.slice(0, num)
      } catch {
        operation.signal.throwIfAborted()
      }
    }

    // Guess You Like personal radio (`MbTrackRadioSvr/get_radio_track`, id = 99)
    try {
      const radioData = await this.client.rpc<any>(
        {
          module: 'music.radioProxy.MbTrackRadioSvr',
          method: 'get_radio_track',
          param: {
            id: 99,
            num,
            from: 0,
            scene: 0,
            song_ids: validSeeds.slice(0, 5),
          },
        },
        {
          platform: auth.session ? 'web' : 'android',
          session: auth.session,
          credential: auth.credential,
          operation,
        },
      )
      const tracks: NormalizedTrackInfo[] = []
      for (const raw of asArray(radioData?.tracks)) {
        const info = normalizeQqSong(raw)
        if (info) {
          this.catalog.cacheTrack(info)
          tracks.push(info)
        }
      }
      if (tracks.length > 0) return tracks
    } catch {
      operation.signal.throwIfAborted()
    }

    // Final guest fallback: latest new releases
    const newSongs = await this.fetchNewSongs(operation)
    return newSongs
      .map((t) => this.catalog.getCachedTrack(t.ref.id))
      .filter((x): x is NormalizedTrackInfo => !!x)
      .slice(0, num)
  }
}
