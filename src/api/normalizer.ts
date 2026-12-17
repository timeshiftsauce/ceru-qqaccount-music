import type { ContentEntity, MusicPlaylist, MusicTrack, ResourceRef } from '@shiqianjiang/ceru-plugin-sdk'
import { PROVIDER_ID, QUALITIES, type TxQuality } from '../constants.js'
import { decodeHtmlEntities, ensureHttpsUrl } from '../crypto/hash.js'
import type {
  HubSerializedTrack,
  NormalizedTrackInfo,
  QqAlbumSummary,
  QqArtistSummary,
  QqPlaylistSummary,
} from '../types.js'

const CLEAN_MID_RE = /^[A-Za-z0-9]{8,24}$/

export function normalizeMid(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim().replace(/_\d+$/, '')
  return CLEAN_MID_RE.test(trimmed) ? trimmed : trimmed
}

export function buildAlbumCoverUrl(albumMid: unknown, size: 150 | 300 | 500 | 800 = 500): string {
  const mid = normalizeMid(albumMid)
  if (!mid) return ''
  return `https://y.gtimg.cn/music/photo_new/T002R${size}x${size}M000${mid}.jpg?max_age=2592000`
}

export function buildSingerAvatarUrl(singerMid: unknown, size: 150 | 300 | 500 | 800 = 300): string {
  const mid = normalizeMid(singerMid)
  if (!mid) return ''
  return `https://y.gtimg.cn/music/photo_new/T001R${size}x${size}M000${mid}.jpg?max_age=2592000`
}

const VALID_ALPHA_MID_RE = /^(?=.*[A-Za-z])[A-Za-z0-9]{8,24}$/
const GTIMG_PHOTO_RE = /\/(T00[12])(?:R\d+x\d+)?M000([A-Za-z0-9]{8,24})\.(jpg|jpeg|png|webp)/i

export function extractValidQqMid(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const clean = normalizeMid(raw)
  return VALID_ALPHA_MID_RE.test(clean) ? clean : ''
}

export function extractQqPhotoIdentity(
  candidates: (unknown | undefined)[],
): { kind: 'T001' | 'T002'; mid: string } | null {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue
    const httpsUrl = ensureHttpsUrl(candidate)
    try {
      const parsed = new URL(httpsUrl)
      if (!parsed.hostname.endsWith('gtimg.cn')) continue
      const match = GTIMG_PHOTO_RE.exec(parsed.pathname)
      if (match) {
        const kind = match[1].toUpperCase() === 'T001' ? 'T001' : 'T002'
        return { kind, mid: match[2] }
      }
    } catch {
      // Ignore malformed candidate
    }
  }
  return null
}

/**
 * Builds ordered QQ Music Ultra-HD cover URL candidates for CeruMusic's `tracks.artworkHires` SMTC protocol:
 * - Unresized studio master `T002M000<mid>.jpg` (up to 3000×3000, ~1.5–2.8 MB)
 * - `T002R1500x1500M000<mid>.jpg` (1500×1500 Ultra-HD)
 * - `T002R1200x1200M000<mid>.jpg` (1200×1200 HD)
 * - `T002R800x800M000<mid>.jpg` (800×800 HD fallback; note `1000x1000` & `2000x2000` 404 on `y.gtimg.cn`)
 */
export function buildQqHiresCandidateUrls(
  candidates: (unknown | undefined)[],
  albumMidFallback?: unknown,
  targetSize?: number,
): string[] {
  const out: string[] = []
  const pushUnique = (url: string) => {
    if (url && !out.includes(url)) out.push(url)
  }

  const photo = extractQqPhotoIdentity(candidates)
  const fallbackMid = extractValidQqMid(albumMidFallback)
  const kind = photo?.kind || 'T002'
  const mid = photo?.mid || fallbackMid

  if (mid) {
    const requested = Number(targetSize)
    const tiers: ('orig' | 1500 | 1200 | 800)[] =
      Number.isFinite(requested) && requested > 0
        ? requested <= 800
          ? [800]
          : requested <= 1200
            ? [1200, 800]
            : requested <= 1500
              ? [1500, 1200, 800]
              : ['orig', 1500, 1200, 800]
        : ['orig', 1500, 1200, 800]

    for (const tier of tiers) {
      if (tier === 'orig') {
        pushUnique(`https://y.gtimg.cn/music/photo_new/${kind}M000${mid}.jpg?max_age=2592000`)
      } else {
        pushUnique(
          `https://y.gtimg.cn/music/photo_new/${kind}R${tier}x${tier}M000${mid}.jpg?max_age=2592000`,
        )
      }
    }
    return out
  }

  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue
    const httpsUrl = ensureHttpsUrl(candidate)
    try {
      const parsed = new URL(httpsUrl)
      if (parsed.hostname.endsWith('qpic.y.qq.com')) {
        if (/\/(?:150|300)$/.test(parsed.pathname)) {
          const u600 = new URL(parsed.href)
          u600.pathname = parsed.pathname.replace(/\/(?:150|300)$/, '/600')
          pushUnique(u600.href)
        }
        pushUnique(parsed.href)
      } else if (parsed.hostname.endsWith('music-file.y.qq.com')) {
        if (/\/w\/\d+\/h\/\d+/.test(parsed.search) || /\/w\/\d+\/h\/\d+/.test(parsed.href)) {
          pushUnique(parsed.href.replace(/\/w\/\d+\/h\/\d+/, '/w/1200/h/1200'))
          pushUnique(parsed.href.replace(/\/w\/\d+\/h\/\d+/, '/w/600/h/600'))
        }
        pushUnique(parsed.href)
      } else if (parsed.hostname.endsWith('gtimg.cn')) {
        pushUnique(parsed.href)
      }
    } catch {
      // Ignore malformed candidate
    }
  }

  return out
}

export function upgradeQqArtworkToHires(
  candidates: (unknown | undefined)[],
  albumMidFallback?: unknown,
  targetSize?: number,
): string | undefined {
  return buildQqHiresCandidateUrls(candidates, albumMidFallback, targetSize)[0]
}

/**
 * Maps catalog song `type` (`1` in search/diss responses) to wire `songType` (`0` for normal songs)
 * required by `music.musicasset.PlaylistDetailWrite` (`AddSonglist` / `DelSonglist`).
 */
export function normalizeWriteSongType(rawType: unknown): number {
  const n = Number(rawType ?? 0)
  if (!Number.isInteger(n) || n === 0 || n === 1) return 0
  if (n === 5 || n === 111 || n === 112 || n === 113) return n
  return 0
}

function posInt(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

export function extractTrackQualities(rawSong: any): {
  qualities: TxQuality[]
  qualitySizes: Partial<Record<TxQuality, number>>
} {
  const file = rawSong?.file || rawSong || {}
  const sizeNew: unknown[] = Array.isArray(file.size_new) ? file.size_new : []

  const sizeMap: Record<TxQuality, number> = {
    '128k': posInt(file.size_128mp3 ?? file.size128 ?? file.size_96aac ?? file.size_96ogg),
    '192k': posInt(file.size_192ogg ?? file.size_192aac ?? file.sizeogg),
    '320k': posInt(file.size_320mp3 ?? file.size320 ?? sizeNew[3]),
    flac: posInt(file.size_flac ?? file.sizeflac ?? sizeNew[5]),
    hires: posInt(file.size_hires ?? file.sizehires),
    atmos: posInt(sizeNew[1] ?? file.size_dolby),
    atmos_plus: posInt(sizeNew[2] ?? sizeNew[6]),
    master: posInt(sizeNew[0]),
  }

  const qualities: TxQuality[] = []
  const qualitySizes: Partial<Record<TxQuality, number>> = {}

  for (const q of QUALITIES) {
    const bytes = sizeMap[q]
    if (bytes > 0) {
      qualities.push(q)
      qualitySizes[q] = bytes
    }
  }

  if (qualities.length === 0) {
    qualities.push('128k')
  }

  return { qualities, qualitySizes }
}

/**
 * Normalizes a raw song object from any QQ Music endpoint (`item_song`, `CgiGetDiss`, `Toplist`, `CgiGetTrackInfo`, legacy `songlist`).
 */
export function normalizeQqSong(rawInput: any): NormalizedTrackInfo | null {
  const raw = rawInput?.songInfo || rawInput?.track_info || rawInput?.Track || rawInput
  if (!raw || typeof raw !== 'object') return null

  const songMid = String(raw.mid || raw.songmid || raw.strMediaMid || '').trim()
  const songId = posInt(raw.id ?? raw.songid)
  if (!songMid && !songId) return null

  const file = raw.file || {}
  const mediaMid = String(file.media_mid || file.strMediaMid || raw.strMediaMid || songMid).trim() || songMid
  const title = decodeHtmlEntities(String(raw.title || raw.name || raw.songname || '').trim())
  if (!title) return null

  const subtitle = decodeHtmlEntities(String(raw.subtitle || raw.albumdesc || '').trim())
  const rawSingers = Array.isArray(raw.singer) ? raw.singer : []
  const artists = rawSingers
    .map((s: any) => ({
      id: posInt(s?.id),
      mid: String(s?.mid || '').trim(),
      name: decodeHtmlEntities(String(s?.name || s?.title || '').trim()),
    }))
    .filter((s: { name: string }) => s.name.length > 0)

  const albumObj = raw.album || {}
  const albumMid = String(albumObj.mid || raw.albummid || '').trim()
  const albumId = posInt(albumObj.id ?? raw.albumid)
  const albumTitle = decodeHtmlEntities(
    String(albumObj.title || albumObj.name || raw.albumname || '').trim(),
  )

  const intervalSec = Number(raw.interval ?? 0)
  const durationMs =
    Number.isFinite(intervalSec) && intervalSec > 0 ? Math.round(intervalSec * 1000) : 0

  const artworkUrl =
    buildAlbumCoverUrl(albumMid, 500) ||
    (artists[0]?.mid ? buildSingerAvatarUrl(artists[0].mid, 300) : '')

  const pay = raw.pay || {}
  const payPlay = posInt(pay.pay_play ?? pay.payplay)
  const trySize = posInt(file.size_try ?? raw.size_try ?? raw.preview?.trysize)
  const { qualities, qualitySizes } = extractTrackQualities(raw)

  return {
    songId,
    songMid: songMid || String(songId),
    mediaMid: mediaMid || songMid || String(songId),
    songType: Number(raw.type ?? raw.songtype ?? 0) || 0,
    title,
    ...(subtitle ? { subtitle } : {}),
    artists,
    albumId,
    albumMid,
    albumTitle,
    durationMs,
    artworkUrl,
    payPlay,
    trySize,
    qualities,
    qualitySizes,
  }
}

export function toTrackRef(
  pluginId: string,
  info: NormalizedTrackInfo,
  options?: { accountScoped?: boolean; connectionId?: string },
): ResourceRef & { kind: 'track' } {
  const privateData = {
    songId: info.songId,
    songMid: info.songMid,
    mediaMid: info.mediaMid,
    songType: info.songType,
    albumMid: info.albumMid,
    albumTitle: info.albumTitle,
    artistMid: info.artists[0]?.mid || '',
    artistName: info.artists[0]?.name || '',
    payPlay: info.payPlay,
    trySize: info.trySize,
    qualitySizes: info.qualitySizes,
  }

  if (options?.accountScoped) {
    // `<AccountCollections>` strictly requires `ref.scope === undefined` and `ref.pluginId === pluginId`
    return {
      pluginId,
      providerId: PROVIDER_ID,
      kind: 'track',
      id: info.songMid,
      ...(options.connectionId ? { connectionId: options.connectionId } : {}),
      data: privateData,
    }
  }

  return {
    pluginId,
    providerId: PROVIDER_ID,
    kind: 'track',
    id: info.songMid,
    scope: 'provider',
    data: privateData,
  }
}

export function toMusicTrack(
  pluginId: string,
  info: NormalizedTrackInfo,
  options?: { accountScoped?: boolean; connectionId?: string },
): MusicTrack {
  const artistNames = info.artists.map((a) => a.name)
  const displaySubtitle = [
    artistNames.join(' / '),
    info.albumTitle || info.subtitle || '',
  ]
    .filter(Boolean)
    .join(' · ')

  return {
    ref: toTrackRef(pluginId, info, options),
    title: info.title,
    ...(displaySubtitle ? { subtitle: displaySubtitle } : {}),
    ...(info.durationMs > 0 ? { durationMs: info.durationMs } : {}),
    playable: true,
    capabilities: ['music.resolve@1', 'music.lyrics@1'],
    metadata: {
      artists: artistNames,
      ...(info.albumTitle || info.albumMid
        ? {
            album: {
              ...(info.albumMid ? { id: info.albumMid } : info.albumId ? { id: String(info.albumId) } : {}),
              title: info.albumTitle || info.title,
            },
          }
        : {}),
      ...(info.durationMs > 0 ? { durationMs: info.durationMs } : {}),
      ...(info.artworkUrl ? { artworkUrl: info.artworkUrl } : {}),
      qualities: [...info.qualities],
      ...(Object.keys(info.qualitySizes).length > 0
        ? { qualitySizes: info.qualitySizes as Record<string, number> }
        : {}),
    },
  }
}

export function toSerializedHubTrack(pluginId: string, info: NormalizedTrackInfo): HubSerializedTrack {
  return {
    id: info.songMid,
    songId: info.songId,
    title: info.title,
    artist: info.artists.map((a) => a.name).join(' / ') || '未知歌手',
    artists: info.artists.map((a) => ({ mid: a.mid, name: a.name })),
    albumTitle: info.albumTitle,
    albumMid: info.albumMid,
    durationMs: info.durationMs,
    artworkUrl: info.artworkUrl,
    vip: info.payPlay > 0,
    qualities: [...info.qualities],
    ref: toTrackRef(pluginId, info),
  }
}

export function normalizeQqPlaylist(raw: any): QqPlaylistSummary | null {
  if (!raw || typeof raw !== 'object') return null
  const basic = raw.Playlist?.basic || raw.basic || raw
  const idNum =
    basic.tid ??
    basic.dissid ??
    basic.disstid ??
    raw.tid ??
    raw.dissid ??
    raw.disstid ??
    raw.id
  const dirId = posInt(basic.dirid ?? basic.dirId ?? raw.dirid ?? raw.dirId)
  const idStr = String(idNum ?? '').trim()
  if ((!idStr || idStr === '0') && dirId !== 201) return null

  const name = decodeHtmlEntities(
    String(
      basic.title ||
        basic.dissname ||
        basic.dirName ||
        basic.name ||
        raw.dissname ||
        raw.title ||
        (dirId === 201 ? '我喜欢' : ''),
    ).trim(),
  )
  if (!name) return null

  const coverCandidate =
    basic.cover?.big_url ||
    basic.cover?.medium_url ||
    basic.cover?.default_url ||
    basic.imgurl ||
    basic.picurl ||
    basic.logo ||
    basic.dirPicUrl ||
    raw.imgurl ||
    raw.logo ||
    ''

  const creatorName = decodeHtmlEntities(
    String(
      basic.creator?.nick ||
        basic.creator?.name ||
        raw.creator?.name ||
        raw.creator?.nick ||
        raw.nickname ||
        '',
    ).trim(),
  )

  const description = decodeHtmlEntities(
    String(basic.desc || basic.introduction || raw.introduction || raw.desc || '').trim(),
  )
  const trackCount = posInt(
    basic.song_cnt ??
      basic.songnum ??
      basic.songNum ??
      basic.total_song_num ??
      raw.song_cnt ??
      raw.songnum ??
      raw.num,
  )
  const playCount = posInt(basic.play_cnt ?? basic.listennum ?? raw.listennum)

  return {
    id: idStr && idStr !== '0' ? idStr : 'dir:201',
    ...(dirId > 0 ? { dirId } : {}),
    name,
    author: creatorName,
    artworkUrl: ensureHttpsUrl(coverCandidate),
    description,
    trackCount,
    ...(playCount > 0 ? { playCount } : {}),
    ...(dirId === 201 ? { isFavoriteDir: true } : {}),
  }
}

export function toPlaylistEntity(
  pluginId: string,
  item: QqPlaylistSummary,
  options?: { connectionId?: string },
): MusicPlaylist {
  const subtitleParts = [
    item.author,
    item.trackCount > 0 ? `${item.trackCount} 首` : '',
  ].filter(Boolean)

  return {
    ref: {
      pluginId,
      providerId: PROVIDER_ID,
      kind: 'playlist',
      id: item.id,
      ...(options?.connectionId ? { connectionId: options.connectionId } : {}),
      data: {
        id: item.id,
        ...(item.dirId ? { dirId: item.dirId } : {}),
        name: item.name,
        title: item.name,
        author: item.author,
        artworkUrl: item.artworkUrl,
        cover: item.artworkUrl,
        description: item.description,
        trackCount: item.trackCount,
        total: item.trackCount,
        owned: item.owned === true,
        isFavoriteDir: item.isFavoriteDir === true,
      },
    },
    title: item.name,
    ...(item.subtitle || subtitleParts.length
      ? { subtitle: item.subtitle || subtitleParts.join(' · ') }
      : {}),
    capabilities: ['music.playlist.tracks@1'],
    playlist: {
      ...(item.trackCount > 0 ? { trackCount: item.trackCount } : {}),
      ...(item.artworkUrl ? { artworkUrl: item.artworkUrl } : {}),
      ...(item.author ? { author: item.author } : {}),
      ...(item.description ? { description: item.description } : {}),
    },
  }
}

export function normalizeArtistSummary(raw: any): QqArtistSummary | null {
  if (!raw || typeof raw !== 'object') return null
  const mid = String(raw.singerMID || raw.singer_mid || raw.mid || '').trim()
  const id = posInt(raw.singerID ?? raw.singer_id ?? raw.id)
  const name = decodeHtmlEntities(
    String(raw.singerName || raw.singer_name || raw.name || raw.title || '').trim(),
  )
  if (!mid && !id) return null
  if (!name) return null
  const pic =
    ensureHttpsUrl(raw.singerPic || raw.pic || '') || (mid ? buildSingerAvatarUrl(mid, 300) : '')
  return {
    id,
    mid,
    name,
    avatarUrl: pic,
    songCount: posInt(raw.songNum ?? raw.total_song),
    albumCount: posInt(raw.albumNum ?? raw.total_album),
    mvCount: posInt(raw.mvNum ?? raw.total_mv),
  }
}

export function normalizeAlbumSummary(raw: any): QqAlbumSummary | null {
  if (!raw || typeof raw !== 'object') return null
  const mid = String(raw.albumMID || raw.albumMid || raw.album_mid || raw.mid || '').trim()
  const id = posInt(raw.albumID ?? raw.albumId ?? raw.album_id ?? raw.id)
  const title = decodeHtmlEntities(
    String(raw.albumName || raw.album_name || raw.name || raw.title || '').trim(),
  )
  if (!mid && !id) return null
  if (!title) return null
  const singers = Array.isArray(raw.singer_list || raw.singer) ? raw.singer_list || raw.singer : []
  const artistName = decodeHtmlEntities(
    String(
      raw.singerName ||
        raw.singer_name ||
        singers.map((s: any) => s?.name || s?.title).filter(Boolean).join(' / ') ||
        '',
    ).trim(),
  )
  const artistMid = String(raw.singerMID || singers[0]?.mid || '').trim()
  return {
    id,
    mid,
    title,
    artistName,
    ...(artistMid ? { artistMid } : {}),
    artworkUrl: ensureHttpsUrl(raw.albumPic || '') || buildAlbumCoverUrl(mid, 500),
    releaseDate: String(raw.publicTime || raw.pub_time || raw.aDate || '').trim() || undefined,
    songCount: posInt(raw.song_count ?? raw.totalNum ?? raw.songNum),
  }
}

export function toCategoryEntity(
  pluginId: string,
  categoryId: string,
  title: string,
  group: string,
  hot = false,
): ContentEntity {
  return {
    ref: {
      pluginId,
      providerId: PROVIDER_ID,
      kind: 'playlist-category',
      id: categoryId,
    },
    title,
    subtitle: group,
    capabilities: [],
    extensions: {
      group,
      hot,
    },
  }
}
