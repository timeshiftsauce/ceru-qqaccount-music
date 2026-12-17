export const PROVIDER_ID = 'tx' as const
export const ACCOUNT_ID = 'tx' as const
export const IMPORTER_ID = 'tx-playlist' as const
export const LYRIC_CONVERTER_ID = 'tx-qrc' as const
export const STREAM_TRANSFORM_ID = 'tx-qmc2' as const

export const PERMISSION_KEYS = {
  NETWORK: 'tx.network',
  CREDENTIAL: 'tx.credential',
  STREAM: 'tx.stream',
  PLAYER_CONTROL: 'tx.player.control',
  PLAYER_READ: 'tx.player.read',
  LIBRARY_READ: 'tx.library.read',
  LIBRARY_WRITE: 'tx.library.write',
  LIBRARY_DELETE: 'tx.library.delete',
  LIBRARY_INTERCEPT: 'tx.library.intercept',
} as const

export const QUALITIES = [
  '128k',
  '192k',
  '320k',
  'flac',
  'hires',
  'atmos',
  'atmos_plus',
  'master',
] as const

export type TxQuality = (typeof QUALITIES)[number]

export const QQ_REFERER = 'https://y.qq.com/'
export const QQ_ORIGIN = 'https://y.qq.com'
export const MUSICU_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
export const MUSICS_URL = 'https://u.y.qq.com/cgi-bin/musics.fcg'

export const WEB_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

export const FAVORITES_DIR_ID = 201

export const DEFAULT_CDN_BASE = 'https://isure.stream.qqmusic.qq.com/'

export const PLAY_REPORT_URL = 'https://stat6.y.qq.com/android/fcgi-bin/imusic_tj'
export const ANDROID_USER_AGENT = 'QQMusic 20090008(android 14)'

