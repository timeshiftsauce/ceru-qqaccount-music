import type {
  CredentialRef,
  MusicPlaylist,
  MusicTrack,
  OperationContext,
  Page,
  ResourceRef,
} from '@shiqianjiang/ceru-plugin-sdk'
import { PROVIDER_ID } from '../constants.js'
import { createSearchId, decodeHtmlEntities, ensureHttpsUrl } from '../crypto/hash.js'
import { buildQqCrLyric, type CrLyricWithSongwriters } from '../crypto/qrc.js'
import type {
  HostCommentItem,
  HostCommentPage,
  HostReplyItem,
  NormalizedTrackInfo,
  PluginRuntimeSettings,
  QqAlbumSummary,
  QqArtistSummary,
  QqSessionRecord,
} from '../types.js'
import type { QqMusicClient } from './client.js'
import {
  buildAlbumCoverUrl,
  buildSingerAvatarUrl,
  normalizeAlbumSummary,
  normalizeArtistSummary,
  normalizeQqPlaylist,
  normalizeQqSong,
  toMusicTrack,
  toPlaylistEntity,
} from './normalizer.js'

export interface AuthCallContext {
  session?: QqSessionRecord | null
  credential?: CredentialRef | null
}

function asArray<T = any>(val: unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : []
}

function formatCommentTime(unixSeconds: unknown): string {
  const sec = Number(unixSeconds)
  if (!Number.isFinite(sec) || sec <= 0) return ''
  const date = new Date(sec * 1000)
  const yyyy = date.getFullYear()
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const mi = String(date.getMinutes()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`
}

const CATALOG_DETAIL_TTL_MS = 5 * 60 * 1000
const MAX_CATALOG_DETAIL_CACHE = 48

export class QqCatalogApi {
  private readonly trackInfoCache = new Map<string, { info: NormalizedTrackInfo; expiresAt: number }>()
  private readonly artistDetailCache = new Map<
    string,
    {
      value: {
        artist: QqArtistSummary
        topTracks: NormalizedTrackInfo[]
        albums: QqAlbumSummary[]
      }
      expiresAt: number
    }
  >()
  private readonly inflightArtistDetail = new Map<
    string,
    Promise<{
      artist: QqArtistSummary
      topTracks: NormalizedTrackInfo[]
      albums: QqAlbumSummary[]
    } | null>
  >()
  private readonly albumDetailCache = new Map<
    string,
    {
      value: { album: QqAlbumSummary; tracks: NormalizedTrackInfo[]; total: number }
      expiresAt: number
    }
  >()
  private readonly inflightAlbumDetail = new Map<
    string,
    Promise<{ album: QqAlbumSummary; tracks: NormalizedTrackInfo[]; total: number } | null>
  >()

  constructor(
    private readonly client: QqMusicClient,
    private readonly pluginId: string,
  ) {}

  cacheTrack(info: NormalizedTrackInfo): void {
    this.trackInfoCache.set(info.songMid, {
      info,
      expiresAt: Date.now() + 15 * 60 * 1000,
    })
    if (this.trackInfoCache.size > 3000) {
      const first = this.trackInfoCache.keys().next().value
      if (first) this.trackInfoCache.delete(first)
    }
  }

  getCachedTrack(songMid: string): NormalizedTrackInfo | undefined {
    const entry = this.trackInfoCache.get(songMid)
    if (!entry) return undefined
    if (entry.expiresAt < Date.now()) {
      this.trackInfoCache.delete(songMid)
      return undefined
    }
    return entry.info
  }

  async searchTracks(
    query: string,
    page: number,
    limit: number,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<Page<MusicTrack>> {
    const keyword = query.trim()
    if (!keyword) return { items: [] }

    const pageNum = Math.max(1, page)
    const pageSize = Math.max(1, Math.min(60, limit || 30))

    let rawSongs: any[] = []
    let total = 0

    try {
      const data = await this.client.rpc<any>(
        {
          module: 'music.search.SearchCgiService',
          method: 'DoSearchForQQMusicMobile',
          param: {
            searchid: createSearchId(),
            query: keyword,
            search_type: 0,
            num_per_page: pageSize,
            page_num: pageNum,
            highlight: 0,
            grp: 1,
          },
        },
        {
          platform: 'android',
          session: auth.session,
          operation,
        },
      )
      rawSongs = asArray(data?.body?.item_song ?? data?.body?.song?.list)
      total = Number(data?.meta?.sum ?? data?.meta?.estimate_sum ?? data?.body?.song?.totalnum ?? 0)
    } catch (error) {
      operation.signal.throwIfAborted()
      // Reliable H5 search CGI fallback (`shc.y.qq.com/soso/fcgi-bin/search_for_qq_cp`) immune to anonymous 2001 throttling
      const fallback = await this.client.getJson<any>(
        'https://shc.y.qq.com/soso/fcgi-bin/search_for_qq_cp',
        {
          query: {
            _: Date.now(),
            g_tk: 5381,
            uin: 0,
            format: 'json',
            inCharset: 'utf-8',
            outCharset: 'utf-8',
            notice: 0,
            platform: 'h5',
            needNewCode: 1,
            w: keyword,
            zhidaqu: 1,
            catZhida: 1,
            t: 0,
            flag: 1,
            ie: 'utf-8',
            sem: 1,
            aggr: 0,
            perpage: pageSize,
            n: pageSize,
            p: pageNum,
            remoteplace: 'txt.mqq.all',
          },
          headers: {
            Referer: 'https://y.qq.com/m/index.html',
            Origin: 'https://y.qq.com',
            'User-Agent':
              'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
          },
          session: auth.session,
          operation,
        },
      )
      rawSongs = asArray(fallback?.data?.song?.list)
      total = Number(fallback?.data?.song?.totalnum ?? 0)
      if (!rawSongs.length && Number(fallback?.code ?? -1) !== 0 && error) throw error
    }

    const seen = new Set<string>()
    const items: MusicTrack[] = []
    for (const raw of rawSongs) {
      const info = normalizeQqSong(raw)
      if (!info || seen.has(info.songMid)) continue
      seen.add(info.songMid)
      this.cacheTrack(info)
      items.push(toMusicTrack(this.pluginId, info))
    }

    const hasMore =
      items.length > 0 && (total > 0 ? pageNum * pageSize < total : rawSongs.length >= pageSize)

    return {
      items,
      ...(total > 0 ? { totalEstimate: total } : {}),
      ...(hasMore ? { nextCursor: String(pageNum + 1) } : {}),
    }
  }

  async searchPlaylists(
    query: string,
    page: number,
    limit: number,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<Page<MusicPlaylist>> {
    const keyword = query.trim()
    if (!keyword) return { items: [] }
    const pageNum = Math.max(1, page)
    const pageSize = Math.max(1, Math.min(50, limit || 30))

    let rawLists: any[] = []
    let total = 0

    try {
      const data = await this.client.rpc<any>(
        {
          module: 'music.search.SearchCgiService',
          method: 'DoSearchForQQMusicMobile',
          param: {
            searchid: createSearchId(),
            query: keyword,
            search_type: 3,
            num_per_page: pageSize,
            page_num: pageNum,
            highlight: 0,
            grp: 1,
          },
        },
        {
          platform: 'android',
          session: auth.session,
          operation,
        },
      )
      rawLists = asArray(data?.body?.item_songlist ?? data?.body?.songlist?.list)
      total = Number(data?.meta?.sum ?? data?.meta?.estimate_sum ?? 0)
    } catch (error) {
      operation.signal.throwIfAborted()
      const fallback = await this.client.getJson<any>(
        'https://c.y.qq.com/soso/fcgi-bin/client_music_search_songlist',
        {
          query: {
            remoteplace: 'txt.yqq.playlist',
            page_no: pageNum - 1,
            num_per_page: pageSize,
            query: keyword,
            g_tk: 5381,
            loginUin: 0,
            hostUin: 0,
            format: 'json',
            inCharset: 'utf8',
            outCharset: 'utf-8',
            notice: 0,
            platform: 'yqq.json',
            needNewCode: 0,
          },
          headers: {
            Referer: 'https://y.qq.com/n/ryqq/search',
          },
          session: auth.session,
          operation,
        },
      )
      rawLists = asArray(fallback?.data?.list)
      total = Number(fallback?.data?.sum ?? 0)
      if (!rawLists.length && Number(fallback?.code ?? -1) !== 0 && error) throw error
    }

    const seen = new Set<string>()
    const items: MusicPlaylist[] = []

    for (const raw of rawLists) {
      const summary = normalizeQqPlaylist(raw)
      if (!summary || seen.has(summary.id)) continue
      seen.add(summary.id)
      items.push(toPlaylistEntity(this.pluginId, summary))
    }

    const hasMore =
      items.length > 0 && (total > 0 ? pageNum * pageSize < total : rawLists.length >= pageSize)

    return {
      items,
      ...(total > 0 ? { totalEstimate: total } : {}),
      ...(hasMore ? { nextCursor: String(pageNum + 1) } : {}),
    }
  }

  async searchArtistsAndAlbums(
    query: string,
    operation: OperationContext,
  ): Promise<{ artists: QqArtistSummary[]; albums: QqAlbumSummary[] }> {
    const keyword = query.trim()
    if (!keyword) return { artists: [], albums: [] }

    try {
      const [artistResp, albumResp] = await this.client.batchRpc(
        [
          {
            module: 'music.search.SearchCgiService',
            method: 'DoSearchForQQMusicMobile',
            param: {
              searchid: createSearchId(),
              query: keyword,
              search_type: 1,
              num_per_page: 12,
              page_num: 1,
              highlight: 0,
            },
          },
          {
            module: 'music.search.SearchCgiService',
            method: 'DoSearchForQQMusicMobile',
            param: {
              searchid: createSearchId(),
              query: keyword,
              search_type: 2,
              num_per_page: 12,
              page_num: 1,
              highlight: 0,
            },
          },
        ],
        {
          platform: 'android',
          operation,
        },
      )

      const rawSingers = asArray(
        artistResp?.data?.body?.singer?.list ??
          artistResp?.data?.body?.singer ??
          artistResp?.data?.body?.item_singer,
      )
      const rawAlbums = asArray(
        albumResp?.data?.body?.item_album ?? albumResp?.data?.body?.album?.list,
      )

      const artists = rawSingers
        .map(normalizeArtistSummary)
        .filter((x): x is QqArtistSummary => x !== null)
      const albums = rawAlbums
        .map(normalizeAlbumSummary)
        .filter((x): x is QqAlbumSummary => x !== null)

      if (artists.length > 0 || albums.length > 0) {
        return { artists, albums }
      }
    } catch {
      operation.signal.throwIfAborted()
    }

    // Fallback: `smartbox_new.fcg` categorizes singer + album hits reliably without 2001 rate-limiting
    const sb = await this.client
      .getJson<any>('https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg', {
        query: {
          is_xml: 0,
          format: 'json',
          key: keyword,
          g_tk: 5381,
          loginUin: 0,
          hostUin: 0,
          inCharset: 'utf8',
          outCharset: 'utf-8',
          notice: 0,
          platform: 'yqq.json',
          needNewCode: 0,
        },
        operation,
      })
      .catch(() => null)

    const artists = asArray(sb?.data?.singer?.itemlist)
      .map((s: any) =>
        normalizeArtistSummary({
          singerMID: s?.mid,
          singerName: s?.name,
          singerPic: s?.pic,
        }),
      )
      .filter((x): x is QqArtistSummary => x !== null)

    const albums = asArray(sb?.data?.album?.itemlist)
      .map((a: any) =>
        normalizeAlbumSummary({
          albumMID: a?.mid,
          albumName: a?.name,
          singerName: a?.singer,
          albumPic: a?.pic,
        }),
      )
      .filter((x): x is QqAlbumSummary => x !== null)

    return { artists, albums }
  }

  async getSearchTips(query: string, operation: OperationContext) {
    const keyword = query.trim()
    if (!keyword) return { order: [], songs: [], artists: [], albums: [], playlists: [] }

    try {
      const resp = await this.client.getJson<any>(
        'https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg',
        {
          query: {
            is_xml: 0,
            format: 'json',
            key: keyword,
            g_tk: 5381,
            loginUin: 0,
            hostUin: 0,
            inCharset: 'utf8',
            outCharset: 'utf-8',
            notice: 0,
            platform: 'yqq.json',
            needNewCode: 0,
          },
          operation,
          timeoutMs: 6000,
        },
      )

      const data = resp?.data || {}
      const songs = asArray(data.song?.itemlist)
        .slice(0, 8)
        .map((item: any) => ({
          name: decodeHtmlEntities(String(item?.name || '').trim()),
          artist: { name: decodeHtmlEntities(String(item?.singer || '').trim()) },
        }))
        .filter((x) => x.name)

      const artists = asArray(data.singer?.itemlist)
        .slice(0, 6)
        .map((item: any) => ({
          name: decodeHtmlEntities(String(item?.name || item?.singer || '').trim()),
        }))
        .filter((x) => x.name)

      const albums = asArray(data.album?.itemlist)
        .slice(0, 6)
        .map((item: any) => ({
          name: decodeHtmlEntities(String(item?.name || '').trim()),
          artist: { name: decodeHtmlEntities(String(item?.singer || '').trim()) },
        }))
        .filter((x) => x.name)

      const order = (['songs', 'artists', 'albums'] as const).filter((k) =>
        k === 'songs' ? songs.length > 0 : k === 'artists' ? artists.length > 0 : albums.length > 0,
      )

      return { order, songs, artists, albums, playlists: [] }
    } catch {
      operation.signal.throwIfAborted()
      return { order: [], songs: [], artists: [], albums: [], playlists: [] }
    }
  }

  async getHotSearch(operation: OperationContext): Promise<string[]> {
    try {
      const data = await this.client.rpc<any>(
        {
          module: 'music.musicsearch.HotkeyService',
          method: 'GetHotkeyForQQMusicMobile',
          param: { search_id: createSearchId() },
        },
        {
          platform: 'android',
          operation,
          timeoutMs: 6000,
        },
      )
      const list = asArray(data?.vec_hotkey)
      return list
        .map((item: any) => decodeHtmlEntities(String(item?.query || item?.title || '').trim()))
        .filter(Boolean)
        .slice(0, 20)
    } catch {
      operation.signal.throwIfAborted()
      return []
    }
  }

  async getSongDetail(
    midOrId: string | number,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<NormalizedTrackInfo | null> {
    if (typeof midOrId === 'string' && !/^\d+$/.test(midOrId)) {
      const cached = this.getCachedTrack(midOrId)
      if (cached) return cached
    }

    const isNumeric = typeof midOrId === 'number' || /^\d+$/.test(String(midOrId))
    const data = await this.client.rpc<any>(
      {
        module: 'music.pf_song_detail_svr',
        method: 'get_song_detail_yqq',
        param: isNumeric ? { song_id: Number(midOrId) } : { song_mid: String(midOrId).trim() },
      },
      {
        platform: auth.session ? 'web' : 'webAnon',
        session: auth.session,
        credential: auth.credential,
        operation,
      },
    )

    const info = normalizeQqSong(data?.track_info || data)
    if (info) this.cacheTrack(info)
    return info
  }

  async hydrateTracksByIds(
    idsOrMids: (number | string)[],
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<NormalizedTrackInfo[]> {
    if (!idsOrMids.length) return []
    const numericIds: number[] = []
    const mids: string[] = []
    for (const entry of idsOrMids) {
      if (typeof entry === 'number' || /^\d+$/.test(String(entry))) {
        const n = Number(entry)
        if (n > 0) numericIds.push(n)
      } else if (typeof entry === 'string' && entry.trim()) {
        mids.push(entry.trim())
      }
    }

    const out: NormalizedTrackInfo[] = []
    const chunks: { ids?: number[]; mids?: string[] }[] = []
    for (let i = 0; i < numericIds.length; i += 80) {
      chunks.push({ ids: numericIds.slice(i, i + 80) })
    }
    for (let i = 0; i < mids.length; i += 80) {
      chunks.push({ mids: mids.slice(i, i + 80) })
    }

    for (const chunk of chunks) {
      const count = (chunk.ids || chunk.mids || []).length
      const data = await this.client.rpc<any>(
        {
          module: 'music.trackInfo.UniformRuleCtrl',
          method: 'CgiGetTrackInfo',
          param: {
            ctx: 0,
            client: 1,
            types: new Array(count).fill(0),
            modify_stamp: new Array(count).fill(0),
            ...(chunk.ids ? { ids: chunk.ids } : { mids: chunk.mids }),
          },
        },
        {
          platform: 'android',
          session: auth.session,
          operation,
        },
      )
      for (const raw of asArray(data?.tracks)) {
        const info = normalizeQqSong(raw)
        if (info) {
          this.cacheTrack(info)
          out.push(info)
        }
      }
    }
    return out
  }

  async getLyrics(
    resource: ResourceRef,
    settings: PluginRuntimeSettings,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<CrLyricWithSongwriters> {
    const rawId = String(resource.id || '').trim()
    const privateData = (resource.data || {}) as Record<string, unknown>
    let songId = Number(privateData.songId || 0)
    let songMid = String(privateData.songMid || (!/^\d+$/.test(rawId) ? rawId : '')).trim()

    if (!songMid && /^\d+$/.test(rawId)) {
      songId = Number(rawId)
    }

    if (!songId && songMid) {
      const cached = this.getCachedTrack(songMid)
      if (cached?.songId) songId = cached.songId
    }

    try {
      const data = await this.client.rpc<any>(
        {
          module: 'music.musichallSong.PlayLyricInfo',
          method: 'GetPlayLyricInfo',
          param: {
            ...(songMid ? { songMID: songMid, songMid } : {}),
            ...(songId > 0 ? { songID: songId } : {}),
            qrc: settings.enableQrcWordTiming ? 1 : 0,
            qrc_t: 0,
            lrc_t: 0,
            trans: settings.enableTranslation ? 1 : 0,
            trans_t: 0,
            roma: settings.enableRomanization ? 1 : 0,
            roma_t: 0,
            needSingingAnnotations: false,
            type: 0,
          },
        },
        {
          platform: auth.session ? 'web' : 'webAnon',
          session: auth.session,
          credential: auth.credential,
          preserveBool: true,
          signed: false, // Must NOT use signed musics.fcg on GetPlayLyricInfo (avoids 24001)
          operation,
        },
      )

      const built = buildQqCrLyric({
        track: resource,
        lyricRaw: typeof data?.lyric === 'string' ? data.lyric : '',
        transRaw: typeof data?.trans === 'string' ? data.trans : '',
        romaRaw: typeof data?.roma === 'string' ? data.roma : '',
        enableWordTiming: settings.enableQrcWordTiming,
        enableTranslation: settings.enableTranslation,
        enableRomanization: settings.enableRomanization,
      })
      if (built.lines.length > 0 || built.plainText) {
        return built
      }
    } catch {
      operation.signal.throwIfAborted()
    }

    // Fallback: legacy Base64 LRC endpoint
    if (songMid) {
      try {
        const legacy = await this.client.getJson<any>(
          'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg',
          {
            query: {
              songmid: songMid,
              format: 'json',
              nobase64: 0,
              g_tk: 5381,
            },
            operation,
          },
        )
        return buildQqCrLyric({
          track: resource,
          lyricRaw: typeof legacy?.lyric === 'string' ? legacy.lyric : '',
          transRaw: typeof legacy?.trans === 'string' ? legacy.trans : '',
          enableWordTiming: false,
          enableTranslation: settings.enableTranslation,
          enableRomanization: false,
        })
      } catch {
        operation.signal.throwIfAborted()
      }
    }

    return {
      format: 'crlyric',
      version: 1,
      track: resource,
      offsetMs: 0,
      lines: [],
    }
  }

  async getArtistDetail(
    singerMidOrName: string,
    limit: number,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<{
    artist: QqArtistSummary
    topTracks: NormalizedTrackInfo[]
    albums: QqAlbumSummary[]
  } | null> {
    let singerMid = singerMidOrName.trim()
    let fallbackSummary: QqArtistSummary | undefined

    if (!/^[0-9A-Za-z]{12,16}$/.test(singerMid)) {
      const searched = await this.searchArtistsAndAlbums(singerMid, operation)
      if (!searched.artists.length) return null
      fallbackSummary = searched.artists[0]
      singerMid = fallbackSummary.mid
    }

    const cappedLimit = Math.max(1, Math.min(50, limit || 25))
    const cacheKey = `${singerMid}:${cappedLimit}`
    const cached = this.artistDetailCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      this.artistDetailCache.delete(cacheKey)
      this.artistDetailCache.set(cacheKey, cached)
      return cached.value
    }
    if (cached) {
      this.artistDetailCache.delete(cacheKey)
    }

    const existingInflight = this.inflightArtistDetail.get(cacheKey)
    if (existingInflight) {
      const res = await existingInflight
      operation.signal.throwIfAborted()
      return res
    }

    const fetchPromise = (async () => {
      const [detailResp, songsResp, albumsResp] = await this.client.batchRpc(
        [
          {
            module: 'music.musichallSinger.SingerInfoInter',
            method: 'GetSingerDetail',
            param: {
              singer_mids: [singerMid],
              group_singer: 1,
              wiki_singer: 1,
              ex_singer: 1,
              pic: 1,
              photos: 0,
            },
          },
          {
            module: 'musichall.song_list_server',
            method: 'GetSingerSongList',
            param: {
              singerMid,
              order: 1,
              number: cappedLimit,
              begin: 0,
            },
          },
          {
            module: 'music.musichallAlbum.AlbumListServer',
            method: 'GetAlbumList',
            param: {
              singerMid,
              order: 1,
              number: 18,
              begin: 0,
            },
          },
        ],
        {
          platform: auth.session ? 'web' : 'webAnon',
          session: auth.session,
          credential: auth.credential,
          operation,
        },
      )

      const singerNode = asArray(detailResp?.data?.singer_list)[0]
      const basic = singerNode?.basic_info || {}
      const ex = singerNode?.ex_info || {}

      const artist: QqArtistSummary = {
        id: Number(basic.singer_id || fallbackSummary?.id || 0),
        mid: singerMid,
        name:
          decodeHtmlEntities(String(basic.name || fallbackSummary?.name || singerMid).trim()) ||
          singerMid,
        avatarUrl:
          ensureHttpsUrl(singerNode?.pic?.pic || fallbackSummary?.avatarUrl || '') ||
          buildSingerAvatarUrl(singerMid, 500),
        songCount: Number(songsResp?.data?.totalNum || fallbackSummary?.songCount || 0),
        albumCount: Number(albumsResp?.data?.total || fallbackSummary?.albumCount || 0),
        description: decodeHtmlEntities(String(ex.desc || '').trim()) || undefined,
      }

      const topTracks: NormalizedTrackInfo[] = []
      for (const row of asArray(songsResp?.data?.songList)) {
        const info = normalizeQqSong(row?.songInfo || row)
        if (info) {
          this.cacheTrack(info)
          topTracks.push(info)
        }
      }

      const albums: QqAlbumSummary[] = asArray(albumsResp?.data?.albumList)
        .map(normalizeAlbumSummary)
        .filter((x): x is QqAlbumSummary => x !== null)

      const value = { artist, topTracks, albums }
      if (this.artistDetailCache.size >= MAX_CATALOG_DETAIL_CACHE) {
        const oldest = this.artistDetailCache.keys().next().value
        if (oldest) this.artistDetailCache.delete(oldest)
      }
      this.artistDetailCache.set(cacheKey, {
        value,
        expiresAt: Date.now() + CATALOG_DETAIL_TTL_MS,
      })
      return value
    })()

    this.inflightArtistDetail.set(cacheKey, fetchPromise)
    try {
      return await fetchPromise
    } finally {
      if (this.inflightArtistDetail.get(cacheKey) === fetchPromise) {
        this.inflightArtistDetail.delete(cacheKey)
      }
    }
  }

  async getAlbumDetail(
    albumMidOrId: string,
    page: number,
    limit: number,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<{ album: QqAlbumSummary; tracks: NormalizedTrackInfo[]; total: number } | null> {
    const clean = albumMidOrId.trim()
    if (!clean) return null
    const isNumeric = /^\d+$/.test(clean)
    const normalizedPage = Math.max(1, page)
    const num = Math.max(1, Math.min(100, limit || 50))
    const begin = Math.max(0, (normalizedPage - 1) * num)

    const cacheKey = `${clean}:${normalizedPage}:${num}`
    const cached = this.albumDetailCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      this.albumDetailCache.delete(cacheKey)
      this.albumDetailCache.set(cacheKey, cached)
      return cached.value
    }
    if (cached) {
      this.albumDetailCache.delete(cacheKey)
    }

    const existingInflight = this.inflightAlbumDetail.get(cacheKey)
    if (existingInflight) {
      const res = await existingInflight
      operation.signal.throwIfAborted()
      return res
    }

    const fetchPromise = (async () => {
      const [infoResp, songsResp] = await this.client.batchRpc(
        [
          {
            module: 'music.musichallAlbum.AlbumInfoServer',
            method: 'GetAlbumDetail',
            param: isNumeric ? { albumId: Number(clean) } : { albumMId: clean },
          },
          {
            module: 'music.musichallAlbum.AlbumSongList',
            method: 'GetAlbumSongList',
            param: {
              ...(isNumeric ? { albumId: Number(clean) } : { albumMid: clean }),
              begin,
              num,
            },
          },
        ],
        {
          platform: auth.session ? 'web' : 'webAnon',
          session: auth.session,
          credential: auth.credential,
          operation,
        },
      )

      const basic = infoResp?.data?.basicInfo || {}
      const singers = asArray(infoResp?.data?.singer?.singerList)
      const albumMid = String(basic.albumMid || (!isNumeric ? clean : '')).trim()
      const album: QqAlbumSummary = {
        id: Number(basic.albumID || (isNumeric ? clean : 0)),
        mid: albumMid,
        title: decodeHtmlEntities(String(basic.albumName || '未知专辑').trim()),
        artistName: decodeHtmlEntities(
          singers.map((s: any) => s?.name || s?.title).filter(Boolean).join(' / '),
        ),
        artistMid: String(singers[0]?.mid || '').trim() || undefined,
        artworkUrl: buildAlbumCoverUrl(albumMid, 500),
        releaseDate: String(basic.publishDate || '').trim() || undefined,
        company: decodeHtmlEntities(String(infoResp?.data?.company?.name || '').trim()) || undefined,
        description: decodeHtmlEntities(String(basic.desc || '').trim()) || undefined,
        songCount: Number(songsResp?.data?.totalNum || 0),
      }

      const tracks: NormalizedTrackInfo[] = []
      for (const row of asArray(songsResp?.data?.songList)) {
        const info = normalizeQqSong(row?.songInfo || row)
        if (info) {
          this.cacheTrack(info)
          tracks.push(info)
        }
      }

      const value = {
        album,
        tracks,
        total: Number(songsResp?.data?.totalNum || tracks.length),
      }
      if (this.albumDetailCache.size >= MAX_CATALOG_DETAIL_CACHE) {
        const oldest = this.albumDetailCache.keys().next().value
        if (oldest) this.albumDetailCache.delete(oldest)
      }
      this.albumDetailCache.set(cacheKey, {
        value,
        expiresAt: Date.now() + CATALOG_DETAIL_TTL_MS,
      })
      return value
    })()

    this.inflightAlbumDetail.set(cacheKey, fetchPromise)
    try {
      return await fetchPromise
    } finally {
      if (this.inflightAlbumDetail.get(cacheKey) === fetchPromise) {
        this.inflightAlbumDetail.delete(cacheKey)
      }
    }
  }

  async getSongComments(
    songInput: any,
    sort: 'hot' | 'new',
    page: number,
    limit: number,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<HostCommentPage> {
    const pageNum = Math.max(1, Number(page) || 1)
    const pageSize = Math.max(1, Math.min(50, Number(limit) || 20))
    const empty: HostCommentPage = {
      source: PROVIDER_ID,
      comments: [],
      total: 0,
      page: pageNum,
      limit: pageSize,
      maxPage: 0,
    }

    let numericSongId = Number(
      songInput?.pluginResource?.data?.songId ||
        songInput?.songId ||
        (/^\d+$/.test(String(songInput?.id || '')) ? songInput.id : 0),
    )

    const songMid = String(
      songInput?.songmid ||
        songInput?.pluginResource?.id ||
        songInput?.id ||
        '',
    ).trim()

    if ((!Number.isSafeInteger(numericSongId) || numericSongId <= 0) && songMid) {
      const detail = await this.getSongDetail(songMid, auth, operation).catch(() => null)
      if (detail?.songId) numericSongId = detail.songId
    }
    if (!Number.isSafeInteger(numericSongId) || numericSongId <= 0) {
      return empty
    }

    const bizId = String(numericSongId)
    const method = sort === 'hot' ? 'GetHotCommentList' : 'GetNewCommentList'
    const data = await this.client.rpc<any>(
      {
        module: 'music.globalComment.CommentRead',
        method,
        param: {
          BizType: 1,
          BizSubType: 2,
          BizId: bizId,
          PageSize: pageSize,
          PageNum: pageNum - 1, // 0-based upstream
          LastCommentSeqNo: '',
          PicEnable: 1,
          ...(sort === 'hot'
            ? { HotType: 1, WithAirborne: 0 }
            : { HashTagID: '', SelfSeeEnable: 1, AudioEnable: 1 }),
        },
      },
      {
        platform: 'webAnon',
        operation,
      },
    )

    const total = Math.max(0, Number(data?.CommentList?.Total ?? data?.TotalCmNum ?? 0))
    const rawComments = asArray(data?.CommentList?.Comments)

    const comments: HostCommentItem[] = rawComments.map((item: any) => {
      const inlineReplies: HostReplyItem[] = asArray(item?.RepliedComments ?? item?.SubComments).map(
        (sub: any, idx: number) => ({
          id: String(sub?.CmId || `${item?.CmId}_r_${idx}`),
          userId: String(sub?.EncryptUin || sub?.Uin || ''),
          userName: decodeHtmlEntities(String(sub?.Nick || 'QQ音乐用户').trim()),
          avatar: ensureHttpsUrl(sub?.Avatar || ''),
          text: decodeHtmlEntities(String(sub?.Content || '').trim()),
        }),
      )

      const pics = asArray(item?.PicList ?? item?.Pics)
        .map((p: any) => ensureHttpsUrl(p?.Url || p?.PicUrl || p))
        .filter(Boolean)

      return {
        id: String(item?.CmId || item?.SeqNo || Math.random()),
        userId: String(item?.EncryptUin || item?.Uin || ''),
        userName: decodeHtmlEntities(String(item?.Nick || 'QQ音乐用户').trim()),
        avatar: ensureHttpsUrl(item?.Avatar || ''),
        timeStr: formatCommentTime(item?.PubTime),
        text: decodeHtmlEntities(String(item?.Content || '').trim()),
        images: pics,
        likedCount: Math.max(0, Number(item?.PraiseNum ?? 0)),
        reply: inlineReplies,
      }
    })

    // Hydrate top 3 reply threads on page 1 when `ReplyCnt > 0` and inline replies weren't embedded
    if (pageNum === 1) {
      const replyTargets = rawComments
        .map((raw, index) => ({
          index,
          cmId: String(raw?.CmId || ''),
          replyCnt: Number(raw?.ReplyCnt ?? 0),
        }))
        .filter((t) => t.cmId && t.replyCnt > 0 && comments[t.index].reply.length === 0)
        .slice(0, 3)

      await Promise.all(
        replyTargets.map(async (target) => {
          try {
            const replyData = await this.client.rpc<any>(
              {
                module: 'music.globalComment.CommentReadServer',
                method: 'GetReplyCommentList',
                param: {
                  BizType: 1,
                  BizSubType: 2,
                  BizId: bizId,
                  RootCmId: target.cmId,
                  CmId: target.cmId,
                  PageSize: 10,
                  PageNum: 0,
                  LastCommentSeqNo: '',
                  PicEnable: 1,
                },
              },
              {
                platform: 'webAnon',
                operation,
                timeoutMs: 5000,
              },
            )
            const subList = asArray(replyData?.CommentList?.Comments)
            comments[target.index].reply = subList.map((sub: any, idx: number) => ({
              id: String(sub?.CmId || `${target.cmId}_${idx}`),
              userId: String(sub?.EncryptUin || sub?.Uin || ''),
              userName: decodeHtmlEntities(String(sub?.Nick || 'QQ音乐用户').trim()),
              avatar: ensureHttpsUrl(sub?.Avatar || ''),
              text: decodeHtmlEntities(String(sub?.Content || '').trim()),
            }))
          } catch {
            // Non-fatal: keep comment without sub-replies
          }
        }),
      )
    }

    const effectiveTotal = Math.max(total, comments.length ? (pageNum - 1) * pageSize + comments.length : 0)
    return {
      source: PROVIDER_ID,
      comments,
      total: effectiveTotal,
      page: pageNum,
      limit: pageSize,
      maxPage: effectiveTotal > 0 ? Math.ceil(effectiveTotal / pageSize) : 0,
    }
  }
}
