import type { ContentEntity, ResourceRef } from '@shiqianjiang/ceru-plugin-sdk'
import type { TxQuality } from './constants.js'

export interface PluginRuntimeSettings {
  syncLikeOnHeart: boolean
  syncListeningHistory: boolean
  allowTrialFallback: boolean
  preferEncryptedLossless: boolean
  enableQrcWordTiming: boolean
  enableTranslation: boolean
  enableRomanization: boolean
}

export interface QqScrobbleStatus {
  enabled: boolean
  sessionReportedCount: number
  sessionReportedSeconds: number
  lastTrackTitle?: string
  lastTrackSeconds?: number
  lastReportedAt?: number
  lastActiveReportAt?: number
  lastError?: string
}

export interface QqListeningChartBar {
  label: string
  value: number
  seconds?: number
}

export interface QqListeningProfileCard {
  id: string
  cmd: number
  tjReport: string
  title: string
  subtitle: string
  coverUrl: string
  trackCount: number
  ext?: Record<string, unknown>
}

export interface QqListeningReportState {
  loaded: boolean
  loading?: boolean
  updatedAt: number
  todayListenSeconds: number
  reportDate?: string
  reportListenSeconds?: number
  reportListenMinutes: number
  overviewListenSeconds: number
  overviewListenCount: number
  activeHour?: number
  consecutiveDays: number
  totalDays: number
  levelName?: string
  levelValue?: number
  nextLevelValue?: number
  medalCount?: number
  personaName?: string
  musicAge?: number
  musicMood?: string
  tasteScore?: number
  topArtistName?: string
  topArtistCover?: string
  durationChart: QqListeningChartBar[]
  monthlyChart: QqListeningChartBar[]
  recentTracks: HubSerializedTrack[]
  dayTracks: HubSerializedTrack[]
  weekTracks: HubSerializedTrack[]
  monthTracks: HubSerializedTrack[]
  yearTracks: HubSerializedTrack[]
  profileCards: QqListeningProfileCard[]
  activeProfileDetail?: {
    cardId: string
    title: string
    subtitle: string
    tracks: HubSerializedTrack[]
  }
}

export interface QqSessionRecord {
  connectionId?: string
  credentialId?: string
  boundPlatformId?: string
  uin: string
  encryptUin: string
  musickey: string
  loginType: 1 | 2 // 1 = WeChat, 2 = QQ
  refreshKey?: string
  refreshToken?: string
  accessToken?: string
  openid?: string
  unionid?: string
  expiredAt?: number // OAuth expired_at seconds from LoginServer
  needRefreshKeyIn?: number // proactive renewal interval seconds from LoginServer
  musickeyCreateTime: number // unix seconds
  keyExpiresIn: number // seconds
  nickname?: string
  avatarUrl?: string
  vipLevel?: 'FREE' | 'VIP' | 'SVIP'
  vipExpireAt?: number
  cookieOverridden?: boolean // true after in-place refresh_key renewal or standalone relogin
  authExpired?: boolean // true when both musickey and refresh_key failed and awaiting user re-login
  lastVerifiedAt?: number
  lastRefreshAt?: number
  updatedAt: number
}

export interface NormalizedTrackInfo {
  songId: number
  songMid: string
  mediaMid: string
  songType: number
  title: string
  subtitle?: string
  artists: { id: number; mid: string; name: string }[]
  albumId: number
  albumMid: string
  albumTitle: string
  durationMs: number
  artworkUrl: string
  payPlay: number
  trySize: number
  qualities: TxQuality[]
  qualitySizes: Partial<Record<TxQuality, number>>
}

export interface QqPlaylistSummary {
  id: string // disstid / tid string
  dirId?: number // owned directory ID (201 = 我喜欢)
  name: string
  subtitle?: string
  author: string
  artworkUrl: string
  description: string
  trackCount: number
  playCount?: number
  owned?: boolean
  isFavoriteDir?: boolean
}

export interface QqArtistSummary {
  id: number
  mid: string
  name: string
  avatarUrl: string
  albumCount?: number
  songCount?: number
  mvCount?: number
  description?: string
}

export interface QqAlbumSummary {
  id: number
  mid: string
  title: string
  artistName: string
  artistMid?: string
  artworkUrl: string
  releaseDate?: string
  songCount?: number
  company?: string
  description?: string
}

export interface HostReplyItem {
  id: string
  userId: string
  userName: string
  avatar: string
  text: string
}

export interface HostCommentItem {
  id: string
  userId: string
  userName: string
  avatar: string
  timeStr: string
  text: string
  images: string[]
  likedCount: number
  reply: HostReplyItem[]
}

export interface HostCommentPage {
  source: string
  comments: HostCommentItem[]
  total: number
  page: number
  limit: number
  maxPage: number
}

export interface RadioSnapshot {
  active: boolean
  mode: 'guess' | 'current'
  batchCount: number
  totalAppended: number
  seedTitle?: string
  canRestore: boolean
}

export interface LoginModalCustomState {
  channel: 'qq' | 'wx' | 'cookie'
  qrImage: string
  status: 'loading' | 'waiting' | 'scanned' | 'expired' | 'confirmed' | 'error'
  message: string
  expiresAt: number
  reason?: string
}

export interface HubSerializedTrack {
  id: string
  songId: number
  title: string
  artist: string
  artists: { mid: string; name: string }[]
  albumTitle: string
  albumMid: string
  durationMs: number
  artworkUrl: string
  vip: boolean
  qualities: string[]
  ref: ResourceRef
}

export interface HubViewState {
  signedIn: boolean
  authExpired?: boolean
  authExpiredAccountName?: string
  account?: {
    uin: string
    nickname: string
    avatarUrl: string
    vipLevel: 'FREE' | 'VIP' | 'SVIP'
    vipLabel: string
  }
  radio: RadioSnapshot
  settings: PluginRuntimeSettings
  scrobbleStatus: QqScrobbleStatus
  listeningReport?: QqListeningReportState
  currentPlaying?: {
    songMid: string
    title: string
    artistName: string
    artistMid?: string
    albumTitle?: string
    albumMid?: string
    artworkUrl?: string
  }
  activeTab: 'explore' | 'report' | 'library' | 'settings'
  openSeq?: number
  artistDetail?: {
    artist: QqArtistSummary
    topTracks: HubSerializedTrack[]
    albums: QqAlbumSummary[]
  }
  albumDetail?: {
    album: QqAlbumSummary
    tracks: HubSerializedTrack[]
  }
  searchResults?: {
    keyword: string
    artists: QqArtistSummary[]
    albums: QqAlbumSummary[]
  }
  qqPlaylists: QqPlaylistSummary[]
  localPlaylists: { id: string; name: string; trackCount: number; location: 'local' | 'cloud' }[]
  pendingExploreTarget?:
    | {
        kind: 'artist'
        mid: string
        name?: string
        avatarUrl?: string
        seq?: number
      }
    | {
        kind: 'album'
        mid: string
        title?: string
        artistName?: string
        artistMid?: string
        artworkUrl?: string
        releaseDate?: string
        seq?: number
      }
  busyMessage?: string
  lastSyncSummary?: string
}

export interface DiscoverSerializedPlaylist {
  id: string
  title: string
  subtitle: string
  author?: string
  description?: string
  artworkUrl: string
  trackCount?: number
  ref: ResourceRef
}

export interface DiscoverViewState {
  loaded: boolean
  signedIn: boolean
  authExpired?: boolean
  authExpiredAccountName?: string
  nickname?: string
  vipLevel?: 'FREE' | 'VIP' | 'SVIP'
  radio: RadioSnapshot
  radarTitle: string
  dailyTracks: HubSerializedTrack[]
  radarTracks: HubSerializedTrack[]
  newTracks: HubSerializedTrack[]
  playlists: DiscoverSerializedPlaylist[]
  updatedAt: number
}

export interface SettingsViewState {
  signedIn: boolean
  nickname?: string
  vipLabel?: string
  settings: PluginRuntimeSettings
  scrobbleStatus: QqScrobbleStatus
}

export type TrackEntityPair = {
  entity: ContentEntity
  info: NormalizedTrackInfo
}
