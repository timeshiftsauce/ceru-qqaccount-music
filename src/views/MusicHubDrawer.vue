<script setup lang="ts">
import '../styles/apple-shadcn.css'
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Check,
  ChevronRight,
  Clock3,
  Copy,
  Disc3,
  ExternalLink,
  Heart,
  Link2,
  ListPlus,
  Mic2,
  Music2,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  UserRound,
  X,
} from 'lucide-vue-next'
import { useAction, useView, useViewState } from '@shiqianjiang/ceru-plugin-sdk/vue'
import type { JsonObject } from '@shiqianjiang/ceru-plugin-sdk'
import type {
  HubSerializedTrack,
  HubViewState,
  PluginRuntimeSettings,
  QqAlbumSummary,
  QqArtistSummary,
  QqListeningProfileCard,
  QqPlaylistSummary,
} from '../types.js'
import UiTabs from '../components/ui/UiTabs.vue'
import UiButton from '../components/ui/UiButton.vue'
import UiSwitch from '../components/ui/UiSwitch.vue'
import UiModal from '../components/ui/UiModal.vue'
import UiContextMenu, {
  type UiContextMenuHeader,
  type UiContextMenuItem,
} from '../components/ui/UiContextMenu.vue'
import ArtworkCard from '../components/ui/ArtworkCard.vue'
import TrackRow from '../components/ui/TrackRow.vue'
import TrackListSkeleton from '../components/ui/TrackListSkeleton.vue'
import { toCompactTrackRef } from '../utils/plain.js'

interface LibraryPlaylistDetailState {
  id: string
  dirId?: number
  isFavoriteDir?: boolean
  owned?: boolean
  title: string
  cover: string
  author: string
  description: string
  trackCount: number
  tracks: HubSerializedTrack[]
  nextCursor?: string
  loading: boolean
  loadingMore: boolean
  loadMoreError?: string
  error?: string
}

interface ProfileCardViewState {
  cardId: string
  title: string
  subtitle: string
  coverUrl: string
  tracks: HubSerializedTrack[]
  loading: boolean
  error?: string
}

interface ClientArtistView {
  artist: QqArtistSummary
  topTracks: HubSerializedTrack[]
  albums: QqAlbumSummary[]
  loading: boolean
  error?: string
}

interface ClientAlbumView {
  album: QqAlbumSummary
  tracks: HubSerializedTrack[]
  loading: boolean
  error?: string
}

const CURATED_ARTISTS = [
  { name: '周杰伦', mid: '0025NhlN2yWrP4', tag: '华语流行' },
  { name: '王菲', mid: '000GDDuQ3sGQiT', tag: '时代天后' },
  { name: '林俊杰', mid: '001BLpXF2DyJe2', tag: '唱作金曲' },
  { name: '邓紫棋', mid: '001fNHEf1SFEFN', tag: '实力唱作' },
  { name: '陈奕迅', mid: '003Nz2So3XXYek', tag: '粤语经典' },
  { name: '陶喆', mid: '002cK0db3RFZN0', tag: 'R&B 教父' },
  { name: '薛之谦', mid: '002J4UUk29y8BY', tag: '深情情歌' },
  { name: '梁静茹', mid: '0027QFEw16b3qJ', tag: '温暖治愈' },
  { name: '李荣浩', mid: '000aHmbL2aPXWH', tag: '都市唱作' },
  { name: '毛不易', mid: '001BHDR33FZVZ0', tag: '叙事民谣' },
  { name: '蔡依林', mid: '002raUWw3PXdkT', tag: '流行舞曲' },
  { name: '孙燕姿', mid: '001pWERg3vFgg8', tag: '金曲女声' },
]

const theme = useView().theme
const state = useViewState<HubViewState & JsonObject>()

const loadHubState = useAction<{
  activeTab?: 'library' | 'report' | 'explore' | 'settings'
  resetExplore?: boolean
  ensureLibraryRead?: boolean
  force?: boolean
}>('hub.state')
const pollHubAction = useAction<{
  tab?: 'library' | 'report' | 'explore' | 'settings'
}>('hub.poll')
const refreshReportAction = useAction('hub.refreshReport')
const loadProfileCardAction = useAction<{ cardId?: string; clear?: boolean }>('hub.loadProfileCard')
const fetchProfileCardAction = useAction<{
  cardId: string
  card?: JsonObject
}>('hub.fetchProfileCard')
const fetchPlaylistTracksAction = useAction<{
  id: string
  dirId?: number
  isFavoriteDir?: boolean
  title?: string
  cover?: string
  author?: string
  description?: string
  trackCount?: number
  cursor?: string
}>('hub.fetchPlaylistTracks')
const fetchArtistDetailAction = useAction<{ singerMid: string; limit?: number }>(
  'hub.fetchArtistDetail',
)
const fetchAlbumDetailAction = useAction<{ albumMid: string }>('hub.fetchAlbumDetail')
const openPlaylistAction = useAction<{
  ref?: any
  id?: string
  title?: string
  cover?: string
  author?: string
  trackCount?: number
  description?: string
  dirId?: number
  isFavoriteDir?: boolean
}>('playlist.open')
const prefetchPlaylistAction = useAction<{
  ref?: any
  id?: string
  dirId?: number
  isFavoriteDir?: boolean
}>('playlist.prefetch')
const playPlaylistAction = useAction<{
  ref?: any
  id?: string
  dirId?: number
  isFavoriteDir?: boolean
}>('playlist.play')
const likeQqTrackAction = useAction<
  { songMid: string; liked?: boolean; songId?: number; songType?: number },
  { ok: boolean; liked: boolean; message: string }
>('track.likeQq')
const searchArtistsAlbums = useAction<{ query: string }>('hub.searchArtistsAlbums')
const playTracksAction = useAction<{ refs: any[]; selectedRef?: any }>('hub.playTracks')
const openImportDialog = useAction('playlist.import.open')
const syncFavoritesAction = useAction<{ removeStale: boolean }>('library.syncFavorites')
const pullPlaylistAction = useAction<{ playlistId: string; name: string }>('hub.pullPlaylistToLocal')
const pushPlaylistAction = useAction<{
  localPlaylistId: string
  localLocation: 'local' | 'cloud'
  targetDirId?: number
  targetTid?: number
  targetName?: string
  createNewName?: string
}>('hub.pushLocalToQq')
const createQqPlaylistAction = useAction<{ name: string }>('hub.createQqPlaylist')
const deleteQqPlaylistAction = useAction<{ dirId: number; name: string }>('hub.deleteQqPlaylist')
const startRadioAction = useAction<{
  mode: 'guess' | 'current'
  seedMid?: string
  seedSongId?: number
  seedTitle?: string
}>('radio.start')
const stopRadioAction = useAction<{ restore: boolean }>('radio.stop')
const updateSettingsAction = useAction<Partial<PluginRuntimeSettings>>('hub.updateSettings')
const toastAction = useAction<{ level?: 'info' | 'success' | 'warning' | 'error'; message: string }>(
  'ui.toast',
)
const openReloginAction = useAction('auth.openRelogin')

const viewportRef = ref<HTMLElement | null>(null)
const playlistLoadMoreRef = ref<HTMLElement | null>(null)
const currentTab = ref<'library' | 'report' | 'explore' | 'settings'>('library')
const tabTransitionName = ref<'am-fade-slide' | 'am-nav-push' | 'am-nav-pop'>('am-fade-slide')
const libraryTransitionName = ref<'am-nav-push' | 'am-nav-pop'>('am-nav-push')
const reportTransitionName = ref<'am-nav-push' | 'am-nav-pop'>('am-nav-push')
const exploreTransitionName = ref<'am-nav-push' | 'am-nav-pop'>('am-nav-push')

const libraryFilter = ref<'all' | 'owned' | 'collected'>('all')
const reportTrackSegment = ref<'recent' | 'day' | 'week' | 'month'>('recent')
const reportRefreshing = ref(false)
const searchQuery = ref('')
const playlistTrackFilter = ref('')
const bioExpanded = ref(false)
const busy = ref(false)
const syncingLikes = ref(false)
const reloginBusy = ref(false)
const playingPlaylistId = ref<string | null>(null)
const previousArtistMidBeforeAlbum = ref<string>('')

function notify(level: 'info' | 'success' | 'warning' | 'error', rawMsg: unknown) {
  const message = (rawMsg instanceof Error ? rawMsg.message : String(rawMsg || '')).trim()
  if (!message) return
  if (/^未开启「.+?」权限/.test(message) || /登录已过期且自动续期失败/.test(message)) return
  void toastAction({ level, message }).catch(() => {})
}

async function handleOpenRelogin() {
  if (reloginBusy.value) return
  reloginBusy.value = true
  try {
    await openReloginAction()
  } catch (err) {
    notify('error', err)
  } finally {
    reloginBusy.value = false
  }
}

// 0ms Optimistic Level-2 / Level-3 Sub-Page State & Client SWR Caches
const activeLibraryPlaylist = ref<LibraryPlaylistDetailState | null>(null)
const activeProfileView = ref<ProfileCardViewState | null>(null)
const clientArtistView = ref<ClientArtistView | null>(null)
const clientAlbumView = ref<ClientAlbumView | null>(null)
const exploreClientActive = ref(false)
const crossTabOrigin = ref<{
  tab: 'library' | 'report'
  label: string
  scrollTop: number
} | null>(null)

const playlistClientCache = new Map<
  string,
  {
    title: string
    author: string
    cover: string
    description: string
    trackCount: number
    tracks: HubSerializedTrack[]
    nextCursor?: string
    cachedAt: number
  }
>()
const profileClientCache = new Map<
  string,
  {
    title: string
    subtitle: string
    coverUrl: string
    tracks: HubSerializedTrack[]
    cachedAt: number
  }
>()
const artistClientCache = new Map<
  string,
  {
    artist: QqArtistSummary
    topTracks: HubSerializedTrack[]
    albums: QqAlbumSummary[]
    cachedAt: number
  }
>()
const albumClientCache = new Map<
  string,
  {
    album: QqAlbumSummary
    tracks: HubSerializedTrack[]
    cachedAt: number
  }
>()

let playlistFetchSeq = 0
let profileFetchSeq = 0
let exploreFetchSeq = 0
let lastHandledPendingSeq = 0

// Scroll Position Stack per Stage
const scrollPositions = new Map<string, number>()
const pendingScrollTop = ref(0)
let isTransitioningStage = false
let userScrolledDuringEnter = false
let isProgrammaticScroll = false

// Foreground + Active-Page Silent Poller & Responsive Container State
const containerWidth = ref(960)
const isMobileLayout = computed(() => containerWidth.value > 0 && containerWidth.value <= 680)
const isCompactMobile = computed(() => containerWidth.value > 0 && containerWidth.value <= 520)
const isPageVisible = ref(true)
const isAppForeground = ref(
  typeof document === 'undefined' ? true : document.visibilityState === 'visible',
)
const pollInflight = ref(false)
const lastPollAt = ref(0)
let pollTimer: ReturnType<typeof setTimeout> | null = null
let scrobblePollTimer: ReturnType<typeof setTimeout> | null = null
let viewportResizeObserver: ResizeObserver | null = null
let loadMoreObserver: IntersectionObserver | null = null

// Modals
const showPushModal = ref(false)
const showCreateModal = ref(false)
const showSyncLikesModal = ref(false)
const pendingDeletePlaylist = ref<QqPlaylistSummary | null>(null)

// Push modal state
const localFilterText = ref('')
const selectedLocalId = ref('')
const selectedQqTarget = ref<string>('__new__')
const newQqPlaylistName = ref('')
const standaloneQqPlaylistName = ref('')
const removeStaleLikes = ref(false)

// ShadowRoot-safe Right-Click / More Menu
const ctxMenu = ref<{
  open: boolean
  x: number
  y: number
  header?: UiContextMenuHeader
  items: UiContextMenuItem[]
  handlers: Record<string, () => void | Promise<void>>
}>({
  open: false,
  x: 0,
  y: 0,
  header: undefined,
  items: [],
  handlers: {},
})

const autoSyncActive = computed(() =>
  Boolean(
    state.value?.signedIn &&
      isPageVisible.value &&
      isAppForeground.value &&
      (currentTab.value === 'library' || currentTab.value === 'report'),
  ),
)

const displayAlbumDetail = computed<ClientAlbumView | null>(() => {
  if (exploreClientActive.value) return clientAlbumView.value
  const srv = state.value?.albumDetail
  return srv ? { album: srv.album, tracks: srv.tracks, loading: false } : null
})

const displayArtistDetail = computed<ClientArtistView | null>(() => {
  if (exploreClientActive.value) return clientArtistView.value
  const srv = state.value?.artistDetail
  return srv
    ? { artist: srv.artist, topTracks: srv.topTracks, albums: srv.albums, loading: false }
    : null
})

const filteredLibraryPlaylistTracks = computed<HubSerializedTrack[]>(() => {
  const pl = activeLibraryPlaylist.value
  if (!pl) return []
  const q = playlistTrackFilter.value.trim().toLowerCase()
  if (!q) return pl.tracks
  return pl.tracks.filter(
    (t) =>
      t.title.toLowerCase().includes(q) ||
      t.artist.toLowerCase().includes(q) ||
      t.albumTitle.toLowerCase().includes(q),
  )
})

const navTabs = computed(() => [
  {
    value: 'library',
    label: '我的曲库',
    badge: state.value?.qqPlaylists?.length || undefined,
  },
  { value: 'report', label: '听歌报告' },
  { value: 'explore', label: '歌手与专辑' },
  { value: 'settings', label: '偏好设置' },
])

const reportSegmentTabs = computed(() => {
  const rep = state.value?.listeningReport
  const tabs: { value: string; label: string; badge?: number }[] = [
    { value: 'recent', label: '最近播放', badge: rep?.recentTracks?.length || undefined },
  ]
  if (rep?.dayTracks?.length) {
    tabs.push({ value: 'day', label: '今日常听', badge: rep.dayTracks.length })
  }
  if (rep?.weekTracks?.length) {
    tabs.push({ value: 'week', label: '本周热播', badge: rep.weekTracks.length })
  }
  if ((rep?.monthTracks?.length || 0) + (rep?.yearTracks?.length || 0) > 0) {
    tabs.push({
      value: 'month',
      label: rep?.monthTracks?.length ? '本月挚爱' : '年度挚爱',
      badge: rep?.monthTracks?.length || rep?.yearTracks?.length,
    })
  }
  return tabs
})

const activeReportTracks = computed<HubSerializedTrack[]>(() => {
  const rep = state.value?.listeningReport
  if (!rep) return []
  if (reportTrackSegment.value === 'day' && rep.dayTracks.length) return rep.dayTracks
  if (reportTrackSegment.value === 'week' && rep.weekTracks.length) return rep.weekTracks
  if (reportTrackSegment.value === 'month') {
    return rep.monthTracks.length ? rep.monthTracks : rep.yearTracks
  }
  return rep.recentTracks
})

const activeChartBars = computed(() => {
  const rep = state.value?.listeningReport
  if (!rep) return []
  if (rep.durationChart?.length > 1) {
    return rep.durationChart.map((b) => ({
      label: b.label,
      value: b.value,
      seconds: b.seconds,
      unit: '分钟',
    }))
  }
  if (rep.monthlyChart?.length > 1) {
    return rep.monthlyChart.map((b) => ({
      label: b.label,
      value: b.value,
      seconds: undefined,
      unit: '首',
    }))
  }
  return []
})

const maxChartBarValue = computed(() => {
  const vals = activeChartBars.value.map((b) => b.value)
  return Math.max(1, ...vals)
})

function formatDurationSeconds(totalSeconds: number): string {
  const secs = Math.max(0, Math.round(Number(totalSeconds) || 0))
  if (secs === 0) return '0 分钟'
  if (secs < 60) return `${secs} 秒`
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins} 分钟`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  return remMins > 0 ? `${hours} 小时 ${remMins} 分` : `${hours} 小时`
}

function getTodayChinaYmd(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .format(new Date())
      .replace(/-/g, '')
  } catch {
    const d = new Date()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${d.getFullYear()}${m}${day}`
  }
}

function formatReportDateShort(ymd?: string): string {
  const clean = String(ymd || '').trim()
  if (/^\d{8}$/.test(clean)) {
    const m = Number.parseInt(clean.slice(4, 6), 10)
    const d = Number.parseInt(clean.slice(6, 8), 10)
    if (m > 0 && d > 0) return `${m}/${d}`
  }
  return clean
}

const todayListenDisplay = computed(() => {
  const rep = state.value?.listeningReport
  if (!rep) return '0 分钟'
  if ((rep.todayListenSeconds || 0) > 0) {
    return formatDurationSeconds(rep.todayListenSeconds)
  }
  if (
    rep.reportDate &&
    rep.reportDate === getTodayChinaYmd() &&
    (rep.reportListenSeconds || 0) > 0
  ) {
    return formatDurationSeconds(rep.reportListenSeconds!)
  }
  return '0 分钟'
})

const lastReportDaySummary = computed(() => {
  const rep = state.value?.listeningReport
  if (!rep || (rep.todayListenSeconds || 0) > 0) return ''
  if (!rep.reportListenSeconds || rep.reportDate === getTodayChinaYmd()) return ''
  const dateLabel = formatReportDateShort(rep.reportDate)
  return dateLabel
    ? `最近报告 (${dateLabel}) ${formatDurationSeconds(rep.reportListenSeconds)}`
    : `最近报告 ${formatDurationSeconds(rep.reportListenSeconds)}`
})

function buildSingerCover(mid: string): string {
  return `https://y.gtimg.cn/music/photo_new/T001R300x300M000${mid}.jpg`
}

function buildAlbumCover(mid: string): string {
  return `https://y.gtimg.cn/music/photo_new/T002R300x300M000${mid}.jpg`
}

function isQqMid(value: string): boolean {
  return /^[0-9A-Za-z]{10,20}$/.test(value.trim())
}

function playlistCacheKey(pl: { id: string; dirId?: number; isFavoriteDir?: boolean }): string {
  if (pl.isFavoriteDir) return `dir:${pl.dirId ?? 201}`
  return pl.id || (pl.dirId ? `dir:${pl.dirId}` : '')
}

function currentViewportScroll(): number {
  return viewportRef.value?.scrollTop || 0
}

const exploreStageKey = computed(() => {
  if (displayAlbumDetail.value) {
    return `album:${displayAlbumDetail.value.album.mid || displayAlbumDetail.value.album.title}`
  }
  if (displayArtistDetail.value) {
    return `artist:${displayArtistDetail.value.artist.mid || displayArtistDetail.value.artist.name}`
  }
  if (state.value?.searchResults) {
    return `search:${state.value.searchResults.keyword}`
  }
  return 'explore:home'
})

function getActiveStageScrollKey(tab = currentTab.value): string {
  if (tab === 'library') {
    return activeLibraryPlaylist.value
      ? `lib-playlist:${activeLibraryPlaylist.value.id}`
      : 'library:root'
  }
  if (tab === 'report') {
    return activeProfileView.value ? `profile:${activeProfileView.value.cardId}` : 'report:root'
  }
  if (tab === 'explore') {
    return exploreStageKey.value
  }
  return 'settings:root'
}

function saveCurrentStageScroll(key = getActiveStageScrollKey()) {
  const el = viewportRef.value
  if (!el || !isPageVisible.value || el.clientHeight <= 0) return
  scrollPositions.set(key, el.scrollTop)
}

function setViewportScrollInstant(top: number) {
  const el = viewportRef.value
  if (!el) return
  const target = Math.max(0, top)
  isProgrammaticScroll = true
  try {
    el.scrollTo({ top: target, behavior: 'instant' as ScrollBehavior })
  } catch {
    el.scrollTop = target
  }
  if (Math.abs(el.scrollTop - target) > 1) {
    el.scrollTop = target
  }
  queueMicrotask(() => {
    isProgrammaticScroll = false
  })
}

function checkAutoLoadMore() {
  const el = viewportRef.value
  const cur = activeLibraryPlaylist.value
  if (
    !el ||
    !isPageVisible.value ||
    el.clientHeight <= 0 ||
    currentTab.value !== 'library' ||
    !cur ||
    !cur.nextCursor ||
    cur.loading ||
    cur.loadingMore ||
    cur.loadMoreError ||
    Boolean(playlistTrackFilter.value.trim())
  ) {
    return
  }
  const remaining = el.scrollHeight - el.scrollTop - el.clientHeight
  if (remaining <= 360) {
    void loadMorePlaylistTracks()
  }
}

function handleViewportScroll() {
  closeCtxMenu()
  if (isProgrammaticScroll) return
  if (isTransitioningStage) {
    userScrolledDuringEnter = true
    return
  }
  const el = viewportRef.value
  if (!el || !isPageVisible.value || el.clientHeight <= 0) return
  scrollPositions.set(getActiveStageScrollKey(), el.scrollTop)
  checkAutoLoadMore()
}

function onStageBeforeLeave() {
  isTransitioningStage = true
}

function onStageEnter() {
  userScrolledDuringEnter = false
  setViewportScrollInstant(pendingScrollTop.value)
}

function onStageAfterEnter() {
  isTransitioningStage = false
  if (
    !userScrolledDuringEnter &&
    viewportRef.value &&
    Math.abs(viewportRef.value.scrollTop - pendingScrollTop.value) > 2
  ) {
    setViewportScrollInstant(pendingScrollTop.value)
  }
  checkAutoLoadMore()
}

const filteredQqPlaylists = computed(() => {
  const all = state.value?.qqPlaylists || []
  if (libraryFilter.value === 'owned') return all.filter((p) => p.owned)
  if (libraryFilter.value === 'collected') return all.filter((p) => !p.owned)
  return all
})

const ownedQqPlaylists = computed(() =>
  (state.value?.qqPlaylists || []).filter((p) => p.owned && p.dirId && !p.isFavoriteDir),
)

const filteredLocalPlaylists = computed(() => {
  const list = state.value?.localPlaylists || []
  const q = localFilterText.value.trim().toLowerCase()
  if (!q) return list
  return list.filter((item) => item.name.toLowerCase().includes(q))
})

async function runTask(
  fn: () => Promise<any>,
  okText?: string,
  opts?: { suppressResultToast?: boolean },
) {
  if (busy.value) return
  busy.value = true
  try {
    const res = await fn()
    if (okText) {
      notify('success', okText)
    } else if (!opts?.suppressResultToast && res?.message) {
      notify(res?.cancelled ? 'info' : 'success', String(res.message))
    }
  } catch (err) {
    notify('error', err)
  } finally {
    busy.value = false
  }
}

// =========================================================================
// Foreground + Active-Page Poller (Visibility & ResizeObserver Gated)
// =========================================================================

function hasOpenModal(): boolean {
  return Boolean(
    showPushModal.value ||
      showCreateModal.value ||
      showSyncLikesModal.value ||
      pendingDeletePlaylist.value ||
      ctxMenu.value.open,
  )
}

function getPollIntervalMs(tab = currentTab.value): number {
  if (tab === 'report') return 20_000
  if (tab === 'library') return 25_000
  if (tab === 'explore') return 35_000
  return 0
}

function clearPollTimers() {
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
  if (scrobblePollTimer) {
    clearTimeout(scrobblePollTimer)
    scrobblePollTimer = null
  }
}

function scheduleNextPoll() {
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
  const interval = getPollIntervalMs()
  if (!interval || !state.value?.signedIn || !isPageVisible.value || !isAppForeground.value) {
    return
  }
  pollTimer = setTimeout(() => {
    void triggerSilentPoll(false).finally(() => {
      scheduleNextPoll()
    })
  }, interval)
}

async function triggerSilentPoll(force = false) {
  if (
    !state.value?.signedIn ||
    !isPageVisible.value ||
    !isAppForeground.value ||
    pollInflight.value ||
    busy.value ||
    hasOpenModal() ||
    currentTab.value === 'settings'
  ) {
    return
  }
  if (!force && Date.now() - lastPollAt.value < 8_000) {
    return
  }
  pollInflight.value = true
  try {
    await pollHubAction({ tab: currentTab.value })
    lastPollAt.value = Date.now()
  } catch {
    // Silent background revalidation: ignore transient network hiccups
  } finally {
    pollInflight.value = false
  }
}

async function ensureReportLoaded(force = false) {
  if (!state.value?.signedIn || reportRefreshing.value) return
  if (!force && state.value?.listeningReport?.loaded) return
  reportRefreshing.value = true
  try {
    await refreshReportAction()
    lastPollAt.value = Date.now()
  } catch (err) {
    notify('error', err)
  } finally {
    reportRefreshing.value = false
  }
}

// =========================================================================
// Level-2 Library Playlist Detail (0ms Push + Prefill + SWR Cache)
// =========================================================================

async function fetchAndHydrateLibraryPlaylist(
  pl: {
    id: string
    dirId?: number
    isFavoriteDir?: boolean
    title: string
    cover: string
    author: string
    description: string
    trackCount: number
  },
  force = false,
) {
  const seq = ++playlistFetchSeq
  const cacheKey = playlistCacheKey(pl)
  const cached = !force ? playlistClientCache.get(cacheKey) : undefined
  if (cached && Date.now() - cached.cachedAt < 90_000) {
    if (activeLibraryPlaylist.value && playlistCacheKey(activeLibraryPlaylist.value) === cacheKey) {
      activeLibraryPlaylist.value = {
        ...activeLibraryPlaylist.value,
        title: cached.title || activeLibraryPlaylist.value.title,
        cover: cached.cover || activeLibraryPlaylist.value.cover,
        author: cached.author || activeLibraryPlaylist.value.author,
        description: cached.description || activeLibraryPlaylist.value.description,
        trackCount: Math.max(activeLibraryPlaylist.value.trackCount, cached.trackCount),
        tracks: cached.tracks,
        nextCursor: cached.nextCursor,
        loading: false,
        loadingMore: false,
        loadMoreError: undefined,
        error: undefined,
      }
      void nextTick(() => checkAutoLoadMore())
    }
    return
  }
  try {
    const res = (await fetchPlaylistTracksAction({
      id: pl.id,
      dirId: pl.dirId,
      isFavoriteDir: pl.isFavoriteDir,
      title: pl.title,
      cover: pl.cover,
      author: pl.author,
      description: pl.description,
      trackCount: pl.trackCount,
    })) as unknown as {
      id: string
      title: string
      cover: string
      author: string
      description: string
      trackCount: number
      tracks: HubSerializedTrack[]
      nextCursor?: string
    }
    const tracks = Array.isArray(res?.tracks) ? res.tracks : []
    playlistClientCache.set(cacheKey, {
      title: res?.title || pl.title,
      cover: res?.cover || pl.cover,
      author: res?.author || pl.author,
      description: res?.description || pl.description,
      trackCount: Number(res?.trackCount || pl.trackCount || tracks.length),
      tracks,
      nextCursor: res?.nextCursor,
      cachedAt: Date.now(),
    })
    if (
      seq !== playlistFetchSeq ||
      !activeLibraryPlaylist.value ||
      playlistCacheKey(activeLibraryPlaylist.value) !== cacheKey
    ) {
      return
    }
    activeLibraryPlaylist.value = {
      ...activeLibraryPlaylist.value,
      title: res?.title || activeLibraryPlaylist.value.title,
      cover: res?.cover || activeLibraryPlaylist.value.cover,
      author: res?.author || activeLibraryPlaylist.value.author,
      description: res?.description || activeLibraryPlaylist.value.description,
      trackCount:
        Number(res?.trackCount || 0) || activeLibraryPlaylist.value.trackCount || tracks.length,
      tracks,
      nextCursor: res?.nextCursor,
      loading: false,
      loadingMore: false,
      loadMoreError: undefined,
      error: undefined,
    }
    void nextTick(() => checkAutoLoadMore())
  } catch (err) {
    if (
      seq !== playlistFetchSeq ||
      !activeLibraryPlaylist.value ||
      playlistCacheKey(activeLibraryPlaylist.value) !== cacheKey
    ) {
      return
    }
    const errMsg = err instanceof Error ? err.message : String(err)
    notify('error', errMsg)
    activeLibraryPlaylist.value = {
      ...activeLibraryPlaylist.value,
      loading: false,
      loadingMore: false,
      error: errMsg,
    }
  }
}

function openPlaylistOptimistic(pl: QqPlaylistSummary, force = false) {
  saveCurrentStageScroll('library:root')
  libraryTransitionName.value = 'am-nav-push'
  pendingScrollTop.value = 0
  playlistTrackFilter.value = ''
  bioExpanded.value = false
  crossTabOrigin.value = null
  currentTab.value = 'library'

  const cacheKey = playlistCacheKey(pl)
  const cached = !force ? playlistClientCache.get(cacheKey) : undefined
  const cacheValid = Boolean(cached && Date.now() - cached.cachedAt < 90_000)

  activeLibraryPlaylist.value = {
    id: pl.id,
    dirId: pl.dirId,
    isFavoriteDir: pl.isFavoriteDir,
    owned: pl.owned,
    title: pl.name || cached?.title || 'QQ音乐歌单',
    cover: pl.artworkUrl || cached?.cover || '',
    author: pl.author || cached?.author || state.value?.account?.nickname || 'QQ音乐',
    description: pl.description || cached?.description || '',
    trackCount: pl.trackCount || cached?.trackCount || 0,
    tracks: cacheValid && cached ? cached.tracks : [],
    nextCursor: cacheValid && cached ? cached.nextCursor : undefined,
    loading: !cacheValid,
    loadingMore: false,
    loadMoreError: undefined,
  }

  if (!cacheValid) {
    void fetchAndHydrateLibraryPlaylist(
      {
        id: pl.id,
        dirId: pl.dirId,
        isFavoriteDir: pl.isFavoriteDir,
        title: pl.name,
        cover: pl.artworkUrl,
        author: pl.author,
        description: pl.description,
        trackCount: pl.trackCount,
      },
      force,
    )
  } else {
    void nextTick(() => checkAutoLoadMore())
  }
}

function closeLibraryPlaylistDetail() {
  if (!activeLibraryPlaylist.value) return
  playlistFetchSeq += 1
  libraryTransitionName.value = 'am-nav-pop'
  pendingScrollTop.value = scrollPositions.get('library:root') ?? 0
  activeLibraryPlaylist.value = null
  playlistTrackFilter.value = ''
  bioExpanded.value = false
}

function retryActiveLibraryPlaylist() {
  const cur = activeLibraryPlaylist.value
  if (!cur) return
  cur.loading = true
  cur.error = undefined
  cur.loadMoreError = undefined
  void fetchAndHydrateLibraryPlaylist(cur, true)
}

async function loadMorePlaylistTracks(manual = false) {
  const cur = activeLibraryPlaylist.value
  if (!cur || !cur.nextCursor || cur.loadingMore) return
  if (!manual && cur.loadMoreError) return
  const cacheKey = playlistCacheKey(cur)
  const cursor = cur.nextCursor
  cur.loadingMore = true
  cur.loadMoreError = undefined
  try {
    const res = (await fetchPlaylistTracksAction({
      id: cur.id,
      dirId: cur.dirId,
      isFavoriteDir: cur.isFavoriteDir,
      title: cur.title,
      cover: cur.cover,
      author: cur.author,
      description: cur.description,
      trackCount: cur.trackCount,
      cursor,
    })) as unknown as {
      tracks: HubSerializedTrack[]
      nextCursor?: string
    }
    if (!activeLibraryPlaylist.value || playlistCacheKey(activeLibraryPlaylist.value) !== cacheKey) {
      return
    }
    const existingIds = new Set(activeLibraryPlaylist.value.tracks.map((t) => t.id))
    const appended = (Array.isArray(res?.tracks) ? res.tracks : []).filter(
      (t) => t?.id && !existingIds.has(t.id),
    )
    activeLibraryPlaylist.value.tracks = [...activeLibraryPlaylist.value.tracks, ...appended]
    activeLibraryPlaylist.value.nextCursor = res?.nextCursor
    activeLibraryPlaylist.value.loadMoreError = undefined
    const cached = playlistClientCache.get(cacheKey)
    if (cached) {
      playlistClientCache.set(cacheKey, {
        ...cached,
        tracks: activeLibraryPlaylist.value.tracks,
        nextCursor: res?.nextCursor,
        cachedAt: Date.now(),
      })
    }
    void nextTick(() => checkAutoLoadMore())
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (activeLibraryPlaylist.value && playlistCacheKey(activeLibraryPlaylist.value) === cacheKey) {
      activeLibraryPlaylist.value.loadMoreError = msg
    }
    notify('error', msg)
  } finally {
    if (activeLibraryPlaylist.value && playlistCacheKey(activeLibraryPlaylist.value) === cacheKey) {
      activeLibraryPlaylist.value.loadingMore = false
    }
  }
}

function playActivePlaylistAll() {
  const cur = activeLibraryPlaylist.value
  if (!cur) return
  if (cur.tracks.length) {
    playTrackFromList(cur.tracks)
    return
  }
  void handleDirectPlayPlaylist({
    id: cur.id,
    dirId: cur.dirId,
    isFavoriteDir: cur.isFavoriteDir,
    name: cur.title,
    author: cur.author,
    artworkUrl: cur.cover,
    description: cur.description,
    trackCount: cur.trackCount,
  })
}

function openActivePlaylistInHost() {
  const cur = activeLibraryPlaylist.value
  if (!cur) return
  openQqPlaylistInHost({
    id: cur.id,
    dirId: cur.dirId,
    isFavoriteDir: cur.isFavoriteDir,
    name: cur.title,
    author: cur.author,
    artworkUrl: cur.cover,
    description: cur.description,
    trackCount: cur.trackCount,
    owned: cur.owned,
  })
}

function openPushToPlaylist(dirId: number) {
  selectedQqTarget.value = String(dirId)
  void openPushModalDialog(dirId)
}

function handlePrefetchPlaylist(pl: QqPlaylistSummary) {
  void prefetchPlaylistAction({
    id: pl.id,
    dirId: pl.dirId,
    isFavoriteDir: pl.isFavoriteDir,
  }).catch(() => undefined)
}

async function handleDirectPlayPlaylist(pl: QqPlaylistSummary) {
  if (playingPlaylistId.value) return
  playingPlaylistId.value = pl.id
  try {
    const res = (await playPlaylistAction({
      id: pl.id,
      dirId: pl.dirId,
      isFavoriteDir: pl.isFavoriteDir,
    })) as { ok?: boolean; count?: number } | null
    notify(
      'success',
      res?.count ? `已开始播放「${pl.name}」(${res.count} 首)` : `已开始播放「${pl.name}」`,
    )
  } catch (err) {
    notify('error', err)
  } finally {
    if (playingPlaylistId.value === pl.id) {
      playingPlaylistId.value = null
    }
  }
}

// =========================================================================
// Level-2 Report Profile Card Detail (0ms Push + Prefill + SWR Cache)
// =========================================================================

async function fetchAndHydrateProfileCard(card: QqListeningProfileCard, force = false) {
  const seq = ++profileFetchSeq
  const cached = !force ? profileClientCache.get(card.id) : undefined
  if (cached && Date.now() - cached.cachedAt < 60_000) {
    if (activeProfileView.value?.cardId === card.id) {
      activeProfileView.value = {
        ...activeProfileView.value,
        title: cached.title || activeProfileView.value.title,
        subtitle: cached.subtitle || activeProfileView.value.subtitle,
        coverUrl: cached.coverUrl || activeProfileView.value.coverUrl,
        tracks: cached.tracks,
        loading: false,
        error: undefined,
      }
    }
    return
  }
  try {
    const res = (await fetchProfileCardAction({
      cardId: card.id,
      card: card as unknown as JsonObject,
    })) as unknown as {
      cardId: string
      title: string
      subtitle: string
      coverUrl: string
      tracks: HubSerializedTrack[]
    }
    const tracks = Array.isArray(res?.tracks) ? res.tracks : []
    profileClientCache.set(card.id, {
      title: res?.title || card.title,
      subtitle: res?.subtitle || card.subtitle,
      coverUrl: res?.coverUrl || card.coverUrl || '',
      tracks,
      cachedAt: Date.now(),
    })
    if (seq !== profileFetchSeq || activeProfileView.value?.cardId !== card.id) {
      return
    }
    activeProfileView.value = {
      ...activeProfileView.value,
      title: res?.title || activeProfileView.value.title,
      subtitle: res?.subtitle || activeProfileView.value.subtitle,
      coverUrl: res?.coverUrl || activeProfileView.value.coverUrl,
      tracks,
      loading: false,
      error: undefined,
    }
  } catch (err) {
    if (seq !== profileFetchSeq || activeProfileView.value?.cardId !== card.id) {
      return
    }
    const errMsg = err instanceof Error ? err.message : String(err)
    notify('error', errMsg)
    activeProfileView.value = {
      ...activeProfileView.value,
      loading: false,
      error: errMsg,
    }
  }
}

function openProfileCardOptimistic(card: QqListeningProfileCard, force = false) {
  saveCurrentStageScroll('report:root')
  reportTransitionName.value = 'am-nav-push'
  pendingScrollTop.value = 0
  crossTabOrigin.value = null
  currentTab.value = 'report'

  const cached = !force ? profileClientCache.get(card.id) : undefined
  const cacheValid = Boolean(cached && Date.now() - cached.cachedAt < 60_000)

  activeProfileView.value = {
    cardId: card.id,
    title: card.title || cached?.title || '专属听歌档案',
    subtitle: card.subtitle || cached?.subtitle || '',
    coverUrl: card.coverUrl || cached?.coverUrl || '',
    tracks: cacheValid && cached ? cached.tracks : [],
    loading: !cacheValid,
  }

  if (!cacheValid) {
    void fetchAndHydrateProfileCard(card, force)
  }
}

function closeProfileCardDetail() {
  if (!activeProfileView.value) return
  profileFetchSeq += 1
  reportTransitionName.value = 'am-nav-pop'
  pendingScrollTop.value = scrollPositions.get('report:root') ?? 0
  activeProfileView.value = null
  if (state.value?.listeningReport?.activeProfileDetail) {
    void loadProfileCardAction({ clear: true }).catch(() => undefined)
  }
}

function retryActiveProfileCard() {
  const cur = activeProfileView.value
  if (!cur) return
  cur.loading = true
  cur.error = undefined
  const card: QqListeningProfileCard =
    state.value?.listeningReport?.profileCards?.find((c) => c.id === cur.cardId) || {
      id: cur.cardId,
      cmd: 0,
      tjReport: '',
      title: cur.title,
      subtitle: cur.subtitle,
      coverUrl: cur.coverUrl,
      trackCount: cur.tracks.length,
    }
  void fetchAndHydrateProfileCard(card, true)
}

// =========================================================================
// Level-2 / Level-3 Explore Artist & Album (0ms Push + Prefill + Stack)
// =========================================================================

async function fetchAndHydrateArtist(key: string, force = false) {
  const seq = ++exploreFetchSeq
  const cached = !force ? artistClientCache.get(key) : undefined
  if (cached && Date.now() - cached.cachedAt < 300_000) {
    if (clientArtistView.value?.artist.mid === key) {
      clientArtistView.value = {
        artist: cached.artist,
        topTracks: cached.topTracks,
        albums: cached.albums,
        loading: false,
      }
    }
    return
  }
  try {
    const res = (await fetchArtistDetailAction({
      singerMid: key,
      limit: 30,
    })) as unknown as {
      artist: QqArtistSummary
      topTracks: HubSerializedTrack[]
      albums: QqAlbumSummary[]
    }
    if (!res?.artist) throw new Error('未找到对应歌手详情')
    artistClientCache.set(res.artist.mid || key, {
      artist: res.artist,
      topTracks: res.topTracks || [],
      albums: res.albums || [],
      cachedAt: Date.now(),
    })
    artistClientCache.set(key, {
      artist: res.artist,
      topTracks: res.topTracks || [],
      albums: res.albums || [],
      cachedAt: Date.now(),
    })
    if (seq !== exploreFetchSeq || !clientArtistView.value) return
    clientArtistView.value = {
      artist: res.artist,
      topTracks: res.topTracks || [],
      albums: res.albums || [],
      loading: false,
    }
  } catch (err) {
    if (seq !== exploreFetchSeq || !clientArtistView.value) return
    const errMsg = err instanceof Error ? err.message : String(err)
    notify('error', errMsg)
    clientArtistView.value = {
      ...clientArtistView.value,
      loading: false,
      error: errMsg,
    }
  }
}

async function fetchAndHydrateAlbum(key: string, force = false) {
  const seq = ++exploreFetchSeq
  const cached = !force ? albumClientCache.get(key) : undefined
  if (cached && Date.now() - cached.cachedAt < 300_000) {
    if (clientAlbumView.value?.album.mid === key) {
      clientAlbumView.value = {
        album: cached.album,
        tracks: cached.tracks,
        loading: false,
      }
    }
    return
  }
  try {
    const res = (await fetchAlbumDetailAction({ albumMid: key })) as unknown as {
      album: QqAlbumSummary
      tracks: HubSerializedTrack[]
    }
    if (!res?.album) throw new Error('未找到对应专辑详情')
    albumClientCache.set(res.album.mid || key, {
      album: res.album,
      tracks: res.tracks || [],
      cachedAt: Date.now(),
    })
    albumClientCache.set(key, {
      album: res.album,
      tracks: res.tracks || [],
      cachedAt: Date.now(),
    })
    if (seq !== exploreFetchSeq || !clientAlbumView.value) return
    clientAlbumView.value = {
      album: res.album,
      tracks: res.tracks || [],
      loading: false,
    }
  } catch (err) {
    if (seq !== exploreFetchSeq || !clientAlbumView.value) return
    const errMsg = err instanceof Error ? err.message : String(err)
    notify('error', errMsg)
    clientAlbumView.value = {
      ...clientAlbumView.value,
      loading: false,
      error: errMsg,
    }
  }
}

function recordCrossTabOriginIfNeeded() {
  if (currentTab.value === 'library' || currentTab.value === 'report') {
    const label =
      currentTab.value === 'library'
        ? activeLibraryPlaylist.value
          ? activeLibraryPlaylist.value.title
          : '我的曲库'
        : activeProfileView.value
          ? activeProfileView.value.title
          : '听歌报告'
    const top = currentViewportScroll()
    saveCurrentStageScroll()
    crossTabOrigin.value = {
      tab: currentTab.value,
      label,
      scrollTop: top,
    }
  } else {
    saveCurrentStageScroll()
  }
}

function openArtist(
  singerMidOrName: string,
  opts?: {
    name?: string
    avatarUrl?: string
    direction?: 'push' | 'pop'
    force?: boolean
  },
) {
  const key = String(singerMidOrName || '').trim()
  if (!key) return

  if (opts?.direction !== 'pop') {
    recordCrossTabOriginIfNeeded()
    pendingScrollTop.value = 0
  } else {
    pendingScrollTop.value = scrollPositions.get(`artist:${key}`) ?? 0
  }

  exploreTransitionName.value = opts?.direction === 'pop' ? 'am-nav-pop' : 'am-nav-push'
  bioExpanded.value = false
  if (currentTab.value !== 'explore') {
    tabTransitionName.value = 'am-nav-push'
  }
  currentTab.value = 'explore'
  exploreClientActive.value = true
  previousArtistMidBeforeAlbum.value = ''
  clientAlbumView.value = null

  const curated = CURATED_ARTISTS.find((a) => a.mid === key || a.name === key)
  const cached = !opts?.force ? artistClientCache.get(key) : undefined
  const cacheValid = Boolean(cached && Date.now() - cached.cachedAt < 300_000)

  if (cacheValid && cached) {
    exploreFetchSeq += 1
    clientArtistView.value = {
      artist: cached.artist,
      topTracks: cached.topTracks,
      albums: cached.albums,
      loading: false,
    }
    return
  }

  clientArtistView.value = {
    artist: {
      id: 0,
      mid: key,
      name: opts?.name || curated?.name || (isQqMid(key) ? '正在加载歌手主页…' : key),
      avatarUrl: opts?.avatarUrl || (isQqMid(key) ? buildSingerCover(key) : ''),
    },
    topTracks: [],
    albums: [],
    loading: true,
  }
  void fetchAndHydrateArtist(key, Boolean(opts?.force))
}

function openAlbum(
  albumMid: string,
  opts?: {
    title?: string
    artistName?: string
    artistMid?: string
    artworkUrl?: string
    releaseDate?: string
    fromArtistMid?: string
    direction?: 'push' | 'pop'
    force?: boolean
  },
) {
  const key = String(albumMid || '').trim()
  if (!key) return

  recordCrossTabOriginIfNeeded()
  previousArtistMidBeforeAlbum.value =
    opts?.fromArtistMid || displayArtistDetail.value?.artist?.mid || ''
  exploreTransitionName.value = opts?.direction === 'pop' ? 'am-nav-pop' : 'am-nav-push'
  pendingScrollTop.value = 0
  bioExpanded.value = false
  if (currentTab.value !== 'explore') {
    tabTransitionName.value = 'am-nav-push'
  }
  currentTab.value = 'explore'
  exploreClientActive.value = true
  clientArtistView.value = null

  const cached = !opts?.force ? albumClientCache.get(key) : undefined
  const cacheValid = Boolean(cached && Date.now() - cached.cachedAt < 300_000)

  if (cacheValid && cached) {
    exploreFetchSeq += 1
    clientAlbumView.value = {
      album: cached.album,
      tracks: cached.tracks,
      loading: false,
    }
    return
  }

  clientAlbumView.value = {
    album: {
      id: 0,
      mid: key,
      title: opts?.title || '正在加载专辑详情…',
      artistName: opts?.artistName || '',
      artistMid: opts?.artistMid || previousArtistMidBeforeAlbum.value || undefined,
      artworkUrl: opts?.artworkUrl || (isQqMid(key) ? buildAlbumCover(key) : ''),
      releaseDate: opts?.releaseDate,
    },
    tracks: [],
    loading: true,
  }
  void fetchAndHydrateAlbum(key, Boolean(opts?.force))
}

function backFromArtist() {
  exploreFetchSeq += 1
  if (crossTabOrigin.value) {
    const origin = crossTabOrigin.value
    crossTabOrigin.value = null
    clientArtistView.value = null
    clientAlbumView.value = null
    previousArtistMidBeforeAlbum.value = ''
    tabTransitionName.value = 'am-nav-pop'
    pendingScrollTop.value = origin.scrollTop
    currentTab.value = origin.tab
    return
  }
  exploreTransitionName.value = 'am-nav-pop'
  clientArtistView.value = null
  clientAlbumView.value = null
  previousArtistMidBeforeAlbum.value = ''
  exploreClientActive.value = true
  const rootKey = state.value?.searchResults
    ? `search:${state.value.searchResults.keyword}`
    : 'explore:home'
  pendingScrollTop.value = scrollPositions.get(rootKey) ?? 0
}

function backFromAlbum() {
  const targetArtist =
    previousArtistMidBeforeAlbum.value || displayAlbumDetail.value?.album?.artistMid || ''
  if (targetArtist) {
    openArtist(targetArtist, {
      name: displayAlbumDetail.value?.album?.artistName,
      direction: 'pop',
    })
  } else {
    backFromArtist()
  }
}

function resetExploreToHome() {
  exploreFetchSeq += 1
  exploreTransitionName.value = 'am-nav-pop'
  searchQuery.value = ''
  bioExpanded.value = false
  previousArtistMidBeforeAlbum.value = ''
  crossTabOrigin.value = null
  clientArtistView.value = null
  clientAlbumView.value = null
  exploreClientActive.value = true
  scrollPositions.set('explore:home', 0)
  pendingScrollTop.value = 0
  if (state.value?.searchResults || state.value?.artistDetail || state.value?.albumDetail) {
    void loadHubState({ activeTab: 'explore', resetExplore: true }).catch(() => undefined)
  }
}

function handleTabSelect(nextTab: string) {
  if (!['library', 'report', 'explore', 'settings'].includes(nextTab)) return
  const target = nextTab as 'library' | 'report' | 'explore' | 'settings'
  if (currentTab.value === target) {
    if (target === 'library' && activeLibraryPlaylist.value) {
      closeLibraryPlaylistDetail()
    } else if (target === 'report' && activeProfileView.value) {
      closeProfileCardDetail()
    } else if (target === 'explore' && (displayArtistDetail.value || displayAlbumDetail.value)) {
      resetExploreToHome()
    }
    return
  }
  saveCurrentStageScroll()
  crossTabOrigin.value = null
  tabTransitionName.value = 'am-fade-slide'
  currentTab.value = target
  pendingScrollTop.value = scrollPositions.get(getActiveStageScrollKey(target)) ?? 0
  if (target === 'report') {
    void ensureReportLoaded(false)
  }
  scheduleNextPoll()
}

async function forceRefreshCurrentView() {
  if (currentTab.value === 'library' && activeLibraryPlaylist.value) {
    await Promise.all([
      loadHubState({ activeTab: 'library', force: true }),
      fetchAndHydrateLibraryPlaylist(activeLibraryPlaylist.value, true),
    ])
    lastPollAt.value = Date.now()
    return
  }
  if (currentTab.value === 'report') {
    if (activeProfileView.value) {
      retryActiveProfileCard()
    }
    await ensureReportLoaded(true)
    return
  }
  if (currentTab.value === 'explore') {
    if (displayAlbumDetail.value?.album?.mid) {
      await fetchAndHydrateAlbum(displayAlbumDetail.value.album.mid, true)
      return
    }
    if (displayArtistDetail.value?.artist?.mid) {
      await fetchAndHydrateArtist(displayArtistDetail.value.artist.mid, true)
      return
    }
  }
  await runTask(() => loadHubState({ activeTab: currentTab.value, force: true }))
  lastPollAt.value = Date.now()
}

function handleSearchSubmit() {
  const q = searchQuery.value.trim()
  if (!q) return
  saveCurrentStageScroll()
  exploreTransitionName.value = 'am-nav-push'
  previousArtistMidBeforeAlbum.value = ''
  crossTabOrigin.value = null
  clientArtistView.value = null
  clientAlbumView.value = null
  exploreClientActive.value = false
  pendingScrollTop.value = 0
  bioExpanded.value = false
  void runTask(() => searchArtistsAlbums({ query: q }))
}

function playTrackFromList(list: HubSerializedTrack[], selected?: HubSerializedTrack) {
  if (!list.length) return
  const target = selected || list[0]
  void runTask(() =>
    playTracksAction({
      refs: list.map((t) => toCompactTrackRef(t.ref, t.title, t.artist)),
      selectedRef: toCompactTrackRef(target.ref, target.title, target.artist),
    }),
  )
}

function openQqPlaylistInHost(pl: QqPlaylistSummary) {
  void openPlaylistAction({
    id: pl.id,
    title: pl.name,
    cover: pl.artworkUrl,
    author: pl.author,
    trackCount: pl.trackCount,
    description: pl.description,
    dirId: pl.dirId,
    isFavoriteDir: pl.isFavoriteDir,
  }).catch((err) => notify('error', err))
}

// =========================================================================
// Context Menu Builders (ShadowRoot-safe, Close on Scroll)
// =========================================================================

function closeCtxMenu() {
  ctxMenu.value.open = false
}

function handleCtxMenuSelect(id: string) {
  const fn = ctxMenu.value.handlers[id]
  if (fn) void fn()
}

async function copyTextSafe(text: string, label: string) {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      notify('success', `已复制${label}`)
      return
    }
  } catch {
    // Fallback below
  }
  notify('info', `${label}：${text}`)
}

function openLibraryPlaylistMenu(e: MouseEvent, pl: QqPlaylistSummary) {
  const shareId = String(pl.id || '').replace(/^dir:/, '')
  const shareUrl = pl.isFavoriteDir
    ? 'https://y.qq.com/n/ryqq/profile/like/song'
    : `https://y.qq.com/n/ryqq/playlist/${encodeURIComponent(shareId)}`
  const canDelete = Boolean(pl.owned && !pl.isFavoriteDir && pl.dirId)
  const canPushHere = Boolean(pl.owned && !pl.isFavoriteDir && pl.dirId)

  const items: UiContextMenuItem[] = [
    { id: 'play', label: '立即播放歌单', icon: markRaw(Play) },
    { id: 'open-inner', label: '查看歌单曲目', icon: markRaw(Music2) },
    { id: 'open-host', label: '在澜音歌单页中打开', icon: markRaw(ExternalLink) },
    { id: 'pull', label: '同步 / 导入到本地歌单', icon: markRaw(ListPlus), dividerBefore: true },
  ]
  if (canPushHere) {
    items.push({ id: 'push-here', label: '推送本地歌单到此歌单', icon: markRaw(Upload) })
  }
  items.push(
    { id: 'copy', label: '复制歌单链接', icon: markRaw(Copy), dividerBefore: true },
    { id: 'refresh', label: '刷新曲库列表', icon: markRaw(RefreshCw) },
  )
  if (canDelete) {
    items.push({
      id: 'delete',
      label: '删除自建歌单',
      icon: markRaw(Trash2),
      danger: true,
      dividerBefore: true,
    })
  }

  ctxMenu.value = {
    open: true,
    x: e.clientX,
    y: e.clientY,
    header: {
      title: pl.name,
      subtitle: `${pl.trackCount} 首 · ${pl.isFavoriteDir ? '红心收藏' : pl.owned ? '自建歌单' : pl.author || '收藏歌单'}`,
      coverUrl: pl.artworkUrl || undefined,
      favorite: pl.isFavoriteDir,
    },
    items,
    handlers: {
      play: () => handleDirectPlayPlaylist(pl),
      'open-inner': () => openPlaylistOptimistic(pl),
      'open-host': () => openQqPlaylistInHost(pl),
      pull: () => runTask(() => pullPlaylistAction({ playlistId: pl.id, name: pl.name })),
      'push-here': () => {
        if (pl.dirId) openPushToPlaylist(pl.dirId)
      },
      copy: () => copyTextSafe(shareUrl, '歌单链接'),
      refresh: () => forceRefreshCurrentView(),
      delete: () => {
        pendingDeletePlaylist.value = pl
      },
    },
  }
}

function openAlbumCardMenu(e: MouseEvent, alb: QqAlbumSummary) {
  const shareUrl = `https://y.qq.com/n/ryqq/albumDetail/${encodeURIComponent(alb.mid)}`
  const items: UiContextMenuItem[] = [{ id: 'open-album', label: '查看专辑曲目', icon: markRaw(Disc3) }]
  if (alb.artistMid) {
    items.push({
      id: 'open-artist',
      label: alb.artistName ? `查看歌手主页 · ${alb.artistName}` : '查看歌手主页',
      icon: markRaw(UserRound),
    })
  }
  items.push({ id: 'copy', label: '复制专辑链接', icon: markRaw(Copy), dividerBefore: true })

  ctxMenu.value = {
    open: true,
    x: e.clientX,
    y: e.clientY,
    header: {
      title: alb.title,
      subtitle: [alb.artistName, alb.releaseDate].filter(Boolean).join(' · ') || 'QQ音乐专辑',
      coverUrl: alb.artworkUrl || undefined,
    },
    items,
    handlers: {
      'open-album': () =>
        openAlbum(alb.mid, {
          title: alb.title,
          artistName: alb.artistName,
          artistMid: alb.artistMid,
          artworkUrl: alb.artworkUrl,
          releaseDate: alb.releaseDate,
          fromArtistMid: displayArtistDetail.value?.artist?.mid,
        }),
      'open-artist': () => {
        if (alb.artistMid) {
          openArtist(alb.artistMid, { name: alb.artistName, direction: 'push' })
        }
      },
      copy: () => copyTextSafe(shareUrl, '专辑链接'),
    },
  }
}

function openTrackMenu(e: MouseEvent, track: HubSerializedTrack, list: HubSerializedTrack[]) {
  const primaryArtist = track.artists?.[0]
  const shareUrl = `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(track.id)}`
  ctxMenu.value = {
    open: true,
    x: e.clientX,
    y: e.clientY,
    header: {
      title: track.title,
      subtitle: track.artist || track.albumTitle,
      coverUrl: track.artworkUrl || undefined,
    },
    items: [
      { id: 'play', label: '立即播放', icon: markRaw(Play) },
      { id: 'radio', label: '以此曲开启相似漫游', icon: markRaw(Radio) },
      {
        id: 'like',
        label: '收藏到 QQ音乐「我喜欢」',
        icon: markRaw(Heart),
        disabled: !state.value?.signedIn,
        dividerBefore: true,
      },
      {
        id: 'artist',
        label: primaryArtist?.name ? `查看歌手 · ${primaryArtist.name}` : '查看歌手',
        icon: markRaw(UserRound),
        disabled: !primaryArtist?.mid,
        dividerBefore: true,
      },
      {
        id: 'album',
        label: track.albumTitle ? `查看专辑 · ${track.albumTitle}` : '查看专辑',
        icon: markRaw(Disc3),
        disabled: !track.albumMid,
      },
      { id: 'copy', label: '复制歌曲链接', icon: markRaw(Copy), dividerBefore: true },
    ],
    handlers: {
      play: () => playTrackFromList(list, track),
      radio: () =>
        runTask(async () => {
          const snap = (await startRadioAction({
            mode: 'current',
            seedMid: String(track.id || ''),
            ...(typeof track.songId === 'number' && track.songId > 0
              ? { seedSongId: track.songId }
              : {}),
            seedTitle: String(track.title || ''),
          })) as { seedTitle?: string } | null
          return { message: `已围绕「${snap?.seedTitle || track.title}」开启相似漫游` }
        }),
      like: () =>
        runTask(
          async () => {
            const res = await likeQqTrackAction({
              songMid: track.id,
              liked: true,
              songId: track.songId,
            })
            playlistClientCache.delete('dir:201')
            if (activeLibraryPlaylist.value?.isFavoriteDir) {
              void fetchAndHydrateLibraryPlaylist(activeLibraryPlaylist.value, true)
            }
            return res
          },
          undefined,
          { suppressResultToast: true },
        ),
      artist: () => {
        if (primaryArtist?.mid) {
          openArtist(primaryArtist.mid, { name: primaryArtist.name, direction: 'push' })
        }
      },
      album: () => {
        if (track.albumMid) {
          openAlbum(track.albumMid, {
            title: track.albumTitle,
            artworkUrl: track.artworkUrl,
            artistName: track.artist,
          })
        }
      },
      copy: () => copyTextSafe(shareUrl, '歌曲链接'),
    },
  }
}

// =========================================================================
// Modals & Settings Actions
// =========================================================================

async function openPushModalDialog(prefillDirId?: number) {
  if (typeof prefillDirId === 'number' && prefillDirId > 0) {
    selectedQqTarget.value = String(prefillDirId)
  }
  showPushModal.value = true
  let locals = state.value?.localPlaylists || []
  if (!locals.length || locals.every((p) => !p.trackCount)) {
    try {
      const refreshed: any = await loadHubState({
        activeTab: currentTab.value,
        ensureLibraryRead: true,
      })
      if (Array.isArray(refreshed?.localPlaylists)) {
        locals = refreshed.localPlaylists
      }
    } catch {
      // Optional library.read permission may be declined
    }
  }
  if (
    (!selectedLocalId.value || !locals.some((p) => p.id === selectedLocalId.value)) &&
    locals.length > 0
  ) {
    selectedLocalId.value = locals[0].id
  }
}

async function handleConfirmSyncLikes() {
  if (syncingLikes.value) return
  syncingLikes.value = true
  try {
    await syncFavoritesAction({ removeStale: removeStaleLikes.value })
    showSyncLikesModal.value = false
    playlistClientCache.delete('dir:201')
  } catch (err) {
    notify('error', err)
  } finally {
    syncingLikes.value = false
  }
}

async function handleConfirmPushToQq() {
  const localItem = (state.value?.localPlaylists || []).find(
    (p) => p.id === selectedLocalId.value,
  )
  if (!localItem) {
    notify('warning', '请先在左侧选择一个要推送的澜音歌单')
    return
  }

  await runTask(
    async () => {
      if (selectedQqTarget.value === '__new__') {
        const targetName = (newQqPlaylistName.value.trim() || localItem.name).trim()
        const res = await pushPlaylistAction({
          localPlaylistId: localItem.id,
          localLocation: localItem.location,
          createNewName: targetName,
        })
        showPushModal.value = false
        newQqPlaylistName.value = ''
        return res
      }
      const owned = ownedQqPlaylists.value.find((p) => String(p.dirId) === selectedQqTarget.value)
      if (!owned?.dirId) {
        throw new Error('请选择有效的目标 QQ音乐自建歌单')
      }
      const res = await pushPlaylistAction({
        localPlaylistId: localItem.id,
        localLocation: localItem.location,
        targetDirId: owned.dirId,
        targetTid: /^\d+$/.test(owned.id) ? Number(owned.id) : 0,
        targetName: owned.name,
      })
      playlistClientCache.delete(playlistCacheKey(owned))
      if (activeLibraryPlaylist.value && activeLibraryPlaylist.value.dirId === owned.dirId) {
        void fetchAndHydrateLibraryPlaylist(activeLibraryPlaylist.value, true)
      }
      showPushModal.value = false
      return res
    },
    undefined,
    { suppressResultToast: true },
  )
}

async function handleConfirmCreatePlaylist() {
  const name = standaloneQqPlaylistName.value.trim()
  if (!name) return
  await runTask(async () => {
    const res = await createQqPlaylistAction({ name })
    standaloneQqPlaylistName.value = ''
    showCreateModal.value = false
    return res
  }, `已在 QQ音乐新建歌单「${name}」`)
}

async function handleConfirmDeletePlaylist() {
  const target = pendingDeletePlaylist.value
  if (!target?.dirId) return
  await runTask(async () => {
    const res = await deleteQqPlaylistAction({ dirId: target.dirId!, name: target.name })
    playlistClientCache.delete(playlistCacheKey(target))
    if (activeLibraryPlaylist.value?.dirId === target.dirId) {
      closeLibraryPlaylistDetail()
    }
    pendingDeletePlaylist.value = null
    return res
  }, `已删除歌单「${target.name}」`)
}

function toggleSetting(patch: Partial<PluginRuntimeSettings>) {
  void runTask(() => updateSettingsAction(patch))
}

// =========================================================================
// Watchers & Lifecycle
// =========================================================================

watch(playlistLoadMoreRef, (sentinel) => {
  if (loadMoreObserver) {
    loadMoreObserver.disconnect()
    loadMoreObserver = null
  }
  if (!sentinel || typeof IntersectionObserver === 'undefined') return
  loadMoreObserver = new IntersectionObserver(
    (entries) => {
      const hit = entries.some((entry) => entry.isIntersecting)
      if (hit && !activeLibraryPlaylist.value?.loadMoreError) {
        void loadMorePlaylistTracks(false)
      }
    },
    {
      root: viewportRef.value,
      rootMargin: '0px 0px 320px 0px',
      threshold: 0,
    },
  )
  loadMoreObserver.observe(sentinel)
})

watch(playlistTrackFilter, (q) => {
  if (!q.trim()) {
    void nextTick(() => checkAutoLoadMore())
  }
})

function consumePendingExploreTarget(target = state.value?.pendingExploreTarget) {
  if (!target?.seq || target.seq <= lastHandledPendingSeq) return
  lastHandledPendingSeq = target.seq
  crossTabOrigin.value = null
  if (target.kind === 'artist') {
    openArtist(target.mid, {
      name: target.name,
      avatarUrl: target.avatarUrl,
      direction: 'push',
    })
  } else if (target.kind === 'album') {
    openAlbum(target.mid, {
      title: target.title,
      artistName: target.artistName,
      artistMid: target.artistMid,
      artworkUrl: target.artworkUrl,
      releaseDate: target.releaseDate,
      direction: 'push',
    })
  }
}

watch(
  () => state.value?.pendingExploreTarget?.seq,
  (seq) => {
    if (seq) {
      consumePendingExploreTarget(state.value?.pendingExploreTarget)
    }
  },
  { immediate: true },
)

watch(
  () => state.value?.openSeq,
  (seq) => {
    if (!seq) return
    const nextTab = state.value?.activeTab
    if (nextTab && ['library', 'report', 'explore', 'settings'].includes(nextTab)) {
      saveCurrentStageScroll()
      crossTabOrigin.value = null
      tabTransitionName.value = 'am-fade-slide'
      currentTab.value = nextTab
      const pending = state.value?.pendingExploreTarget
      if (pending?.seq && pending.seq > lastHandledPendingSeq) {
        consumePendingExploreTarget(pending)
        return
      }
      if (nextTab === 'explore' && (state.value?.artistDetail || state.value?.albumDetail)) {
        exploreClientActive.value = false
      }
      pendingScrollTop.value = scrollPositions.get(getActiveStageScrollKey(nextTab)) ?? 0
      void nextTick(() => setViewportScrollInstant(pendingScrollTop.value))
      if (nextTab === 'report') {
        void ensureReportLoaded(false)
      }
      scheduleNextPoll()
    }
  },
)

watch(
  () => state.value?.signedIn,
  (signedIn) => {
    if (!signedIn) {
      playlistClientCache.clear()
      profileClientCache.clear()
      activeLibraryPlaylist.value = null
      activeProfileView.value = null
      clearPollTimers()
    } else {
      scheduleNextPoll()
    }
  },
)

watch(
  () => state.value?.qqPlaylists,
  (list) => {
    const cur = activeLibraryPlaylist.value
    if (!cur || !Array.isArray(list)) return
    const matched = list.find(
      (p) =>
        p.id === cur.id ||
        (cur.dirId && p.dirId === cur.dirId) ||
        (cur.isFavoriteDir && p.isFavoriteDir),
    )
    if (!matched) return
    const prevCount = cur.trackCount
    cur.title = matched.name || cur.title
    cur.cover = matched.artworkUrl || cur.cover
    cur.description = matched.description || cur.description
    cur.trackCount = matched.trackCount ?? cur.trackCount
    if (prevCount && matched.trackCount !== prevCount) {
      playlistClientCache.delete(playlistCacheKey(cur))
      void fetchAndHydrateLibraryPlaylist(cur, true)
    }
  },
)

watch(
  () => state.value?.listeningReport?.activeProfileDetail,
  (srvDetail) => {
    if (!srvDetail || activeProfileView.value) return
    const card = state.value?.listeningReport?.profileCards?.find((c) => c.id === srvDetail.cardId)
    activeProfileView.value = {
      cardId: srvDetail.cardId,
      title: srvDetail.title,
      subtitle: srvDetail.subtitle,
      coverUrl: card?.coverUrl || '',
      tracks: srvDetail.tracks || [],
      loading: false,
    }
  },
)

watch(
  () => state.value?.scrobbleStatus?.lastReportedAt,
  (nextTs, prevTs) => {
    if (!nextTs || nextTs === prevTs) return
    if (!autoSyncActive.value || currentTab.value !== 'report') return
    if (scrobblePollTimer) clearTimeout(scrobblePollTimer)
    scrobblePollTimer = setTimeout(() => {
      void triggerSilentPoll(true)
    }, 1_200)
  },
)

watch(autoSyncActive, (active) => {
  if (active) {
    if (Date.now() - lastPollAt.value > 8_000) {
      void triggerSilentPoll(false)
    }
    scheduleNextPoll()
  } else {
    clearPollTimers()
  }
})

function handleVisibilityOrFocusChange() {
  if (typeof document !== 'undefined') {
    isAppForeground.value = document.visibilityState === 'visible'
  }
}

onMounted(async () => {
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityOrFocusChange)
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', handleVisibilityOrFocusChange)
    window.addEventListener('blur', () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        isAppForeground.value = false
      }
    })
  }
  if (viewportRef.value && viewportRef.value.clientWidth > 0) {
    containerWidth.value = viewportRef.value.clientWidth
  }
  if (typeof ResizeObserver !== 'undefined' && viewportRef.value) {
    viewportResizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect && rect.width > 0) {
        containerWidth.value = rect.width
      }
      const nowVisible = Boolean(rect && rect.width > 0 && rect.height > 0)
      const wasVisible = isPageVisible.value
      isPageVisible.value = nowVisible
      if (!wasVisible && nowVisible && !isTransitioningStage) {
        const savedTop = scrollPositions.get(getActiveStageScrollKey()) ?? pendingScrollTop.value
        if (savedTop > 0) {
          setViewportScrollInstant(savedTop)
        }
      }
      if (nowVisible) {
        checkAutoLoadMore()
      }
    })
    viewportResizeObserver.observe(viewportRef.value)
  }

  try {
    const res: any = await loadHubState()
    lastPollAt.value = Date.now()
    if (res?.activeTab && ['library', 'report', 'explore', 'settings'].includes(res.activeTab)) {
      currentTab.value = res.activeTab
      if (res.activeTab === 'report') {
        void ensureReportLoaded(false)
      }
    } else if (!res?.signedIn) {
      currentTab.value = 'explore'
    }
    consumePendingExploreTarget(res?.pendingExploreTarget || state.value?.pendingExploreTarget)
  } catch (err) {
    notify('error', err)
  } finally {
    scheduleNextPoll()
  }
})

onBeforeUnmount(() => {
  clearPollTimers()
  if (loadMoreObserver) {
    loadMoreObserver.disconnect()
    loadMoreObserver = null
  }
  if (viewportResizeObserver) {
    viewportResizeObserver.disconnect()
    viewportResizeObserver = null
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityOrFocusChange)
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('focus', handleVisibilityOrFocusChange)
  }
})
</script>

<template>
  <div
    ref="viewportRef"
    class="am-viewport"
    :class="{ 'is-mobile': isMobileLayout, 'is-xs': isCompactMobile }"
    :data-theme="theme"
    @scroll="handleViewportScroll"
  >
    <!-- Frosted Glass Sticky Header -->
    <header class="am-hub-sticky">
      <div class="am-hub-sticky-inner">
        <div class="am-hub-top-row">
          <div class="am-profile-chip">
            <img
              v-if="state.account?.avatarUrl"
              :src="state.account.avatarUrl"
              class="am-profile-avatar"
              alt=""
            />
            <div v-else class="am-profile-avatar fallback">
              <UserRound :size="18" />
            </div>
            <div class="am-profile-meta">
              <div class="am-profile-name-row">
                <span class="am-profile-name">
                  {{
                    state.signedIn
                      ? state.account?.nickname
                      : state.authExpired && state.authExpiredAccountName
                        ? state.authExpiredAccountName
                        : 'QQ音乐'
                  }}
                </span>
                <span
                  v-if="state.signedIn && state.account?.vipLevel === 'SVIP'"
                  class="am-badge gold"
                >
                  SVIP
                </span>
                <span
                  v-else-if="state.signedIn && state.account?.vipLevel === 'VIP'"
                  class="am-badge accent"
                >
                  绿钻
                </span>
                <span v-else-if="state.authExpired && !state.signedIn" class="am-badge gold">
                  登录已过期
                </span>
              </div>
              <span class="am-profile-sub">
                {{
                  state.signedIn
                    ? `音乐号 ${state.account?.uin}`
                    : state.authExpired
                      ? '登录凭据已失效，请点击右侧按钮重新扫码或输入 Cookie 登录'
                      : '右上角账号菜单登录可同步歌单与会员曲库'
                }}
              </span>
            </div>
          </div>

          <div class="am-hub-mobile-actions">
            <UiButton
              v-if="state.authExpired && !state.signedIn"
              variant="primary"
              size="sm"
              pill
              :loading="reloginBusy"
              @click="handleOpenRelogin"
            >
              <span>重新登录</span>
            </UiButton>

            <button
              v-if="state.radio?.active"
              type="button"
              class="am-live-radio-pill compact"
              title="点击退出漫游并还原原队列"
              @click="runTask(() => stopRadioAction({ restore: true }), undefined, { suppressResultToast: true })"
            >
              <span class="am-eq"><span /><span /><span /><span /></span>
              <span>漫游</span>
              <RotateCcw :size="11.5" />
            </button>

            <UiButton
              variant="ghost"
              size="icon"
              :loading="busy"
              title="刷新当前视图"
              @click="forceRefreshCurrentView()"
            >
              <RefreshCw v-if="!busy" :size="14.5" />
            </UiButton>
          </div>
        </div>

        <div class="am-hub-nav-right">
          <UiButton
            v-if="state.authExpired && !state.signedIn"
            class="am-desktop-only-action"
            variant="primary"
            size="sm"
            pill
            :loading="reloginBusy"
            @click="handleOpenRelogin"
          >
            <span>重新登录</span>
          </UiButton>

          <button
            v-if="state.radio?.active"
            type="button"
            class="am-live-radio-pill am-desktop-only-action"
            title="点击退出漫游并还原原队列"
            @click="runTask(() => stopRadioAction({ restore: true }), undefined, { suppressResultToast: true })"
          >
            <span class="am-eq"><span /><span /><span /><span /></span>
            <span>漫游中 · 退出还原</span>
            <RotateCcw :size="12" />
          </button>

          <UiTabs
            class="am-hub-main-tabs"
            :model-value="currentTab"
            :options="navTabs"
            :block="isMobileLayout"
            @update:model-value="handleTabSelect"
          />

          <UiButton
            class="am-desktop-only-action"
            variant="ghost"
            size="icon"
            :loading="busy"
            title="刷新当前视图"
            @click="forceRefreshCurrentView()"
          >
            <RefreshCw v-if="!busy" :size="14.5" />
          </UiButton>
        </div>
      </div>
    </header>

    <div class="am-page-inner">
      <Transition
        :name="tabTransitionName"
        mode="out-in"
        @before-leave="onStageBeforeLeave"
        @enter="onStageEnter"
        @after-enter="onStageAfterEnter"
        @enter-cancelled="onStageAfterEnter"
      >
        <!-- ================================================================
             TAB 1: 我的曲库 (Visual Apple Music Playlist Library + Clean Actions)
             ================================================================ -->
        <section v-if="currentTab === 'library'" key="library" class="am-tab-body">
          <Transition
            :name="libraryTransitionName"
            mode="out-in"
            @before-leave="onStageBeforeLeave"
            @enter="onStageEnter"
            @after-enter="onStageAfterEnter"
            @enter-cancelled="onStageAfterEnter"
          >
            <!-- LEVEL 2: Instant 0ms Editorial Playlist Detail View (Prefilled Hero + Skeleton) -->
            <div
              v-if="activeLibraryPlaylist"
              :key="`lib-playlist:${activeLibraryPlaylist.id}`"
              class="am-detail-page"
            >
              <nav class="am-breadcrumb-bar">
                <button type="button" class="am-back-pill" @click="closeLibraryPlaylistDetail">
                  <ArrowLeft :size="14.5" />
                  <span>我的曲库</span>
                </button>
              </nav>

              <div class="am-editorial-hero">
                <div
                  v-if="activeLibraryPlaylist.cover"
                  class="am-editorial-glow"
                  :style="{ backgroundImage: `url(${activeLibraryPlaylist.cover})` }"
                />
                <img
                  v-if="activeLibraryPlaylist.cover"
                  :src="activeLibraryPlaylist.cover"
                  class="am-editorial-art album"
                  alt=""
                />
                <div
                  v-else-if="activeLibraryPlaylist.isFavoriteDir"
                  class="am-editorial-art album fallback favorite-hero"
                >
                  <Heart :size="40" fill="currentColor" />
                </div>
                <div v-else class="am-editorial-art album fallback">
                  <Music2 :size="36" />
                </div>

                <div class="am-editorial-copy">
                  <span class="am-editorial-eyebrow">
                    {{
                      activeLibraryPlaylist.isFavoriteDir
                        ? 'FAVORITES · 红心曲库'
                        : activeLibraryPlaylist.owned
                          ? 'PLAYLIST · 自建歌单'
                          : 'COLLECTION · 收藏歌单'
                    }}
                  </span>
                  <h1 class="am-editorial-title">{{ activeLibraryPlaylist.title }}</h1>
                  <div class="am-editorial-meta">
                    <span>{{ activeLibraryPlaylist.author || state.account?.nickname || 'QQ音乐' }}</span>
                    <span>
                      ·
                      {{
                        activeLibraryPlaylist.loading &&
                        !activeLibraryPlaylist.tracks.length &&
                        !activeLibraryPlaylist.trackCount
                          ? '正在读取曲目…'
                          : `${activeLibraryPlaylist.trackCount || activeLibraryPlaylist.tracks.length} 首歌曲`
                      }}
                    </span>
                  </div>
                  <p
                    v-if="activeLibraryPlaylist.description"
                    class="am-editorial-bio"
                    :class="{ expanded: bioExpanded }"
                    title="点击展开或收起简介"
                    @click="bioExpanded = !bioExpanded"
                  >
                    {{ activeLibraryPlaylist.description }}
                  </p>
                  <div class="am-editorial-actions">
                    <UiButton
                      variant="primary"
                      size="md"
                      pill
                      :loading="playingPlaylistId === activeLibraryPlaylist.id"
                      :disabled="activeLibraryPlaylist.loading && !activeLibraryPlaylist.tracks.length"
                      @click="playActivePlaylistAll"
                    >
                      <Play :size="14" fill="currentColor" />
                      <span>播放全部</span>
                    </UiButton>
                    <UiButton
                      variant="secondary"
                      size="md"
                      pill
                      :loading="busy"
                      @click="
                        runTask(() =>
                          pullPlaylistAction({
                            playlistId: activeLibraryPlaylist!.id,
                            name: activeLibraryPlaylist!.title,
                          }),
                        )
                      "
                    >
                      <ListPlus :size="14" />
                      <span>同步到本地</span>
                    </UiButton>
                    <UiButton
                      v-if="
                        activeLibraryPlaylist.owned &&
                        activeLibraryPlaylist.dirId &&
                        !activeLibraryPlaylist.isFavoriteDir
                      "
                      variant="secondary"
                      size="md"
                      pill
                      @click="openPushToPlaylist(activeLibraryPlaylist.dirId!)"
                    >
                      <Upload :size="14" />
                      <span>推送本地到此</span>
                    </UiButton>
                    <UiButton
                      variant="outline"
                      size="md"
                      pill
                      @click="openActivePlaylistInHost"
                    >
                      <ExternalLink :size="13.5" />
                      <span>在澜音歌单页中打开</span>
                    </UiButton>
                  </div>
                </div>
              </div>

              <div v-if="activeLibraryPlaylist.tracks.length" class="am-playlist-toolbar-row">
                <div class="am-playlist-filter-box">
                  <Search :size="13.5" class="am-playlist-filter-icon" />
                  <input
                    v-model="playlistTrackFilter"
                    type="text"
                    class="am-playlist-filter-input"
                    placeholder="在当前歌单筛选歌曲、歌手或专辑…"
                  />
                  <button
                    v-if="playlistTrackFilter"
                    type="button"
                    class="am-playlist-filter-clear"
                    title="清除筛选"
                    @click="playlistTrackFilter = ''"
                  >
                    <X :size="11.5" />
                  </button>
                </div>
                <span class="am-section-sub">
                  已加载 {{ filteredLibraryPlaylistTracks.length }}
                  <template v-if="playlistTrackFilter.trim()">
                    / {{ activeLibraryPlaylist.tracks.length }}
                  </template>
                  首
                </span>
              </div>

              <TrackListSkeleton
                v-if="activeLibraryPlaylist.loading && !activeLibraryPlaylist.tracks.length"
                :count="8"
              />

              <div
                v-else-if="activeLibraryPlaylist.error && !activeLibraryPlaylist.tracks.length"
                class="am-empty-box"
              >
                <Music2 :size="32" />
                <h3>读取歌单曲目失败</h3>
                <p>{{ activeLibraryPlaylist.error }}</p>
                <UiButton
                  variant="secondary"
                  size="sm"
                  pill
                  @click="retryActiveLibraryPlaylist"
                >
                  <RefreshCw :size="13" />
                  <span>重试加载</span>
                </UiButton>
              </div>

              <div v-else-if="filteredLibraryPlaylistTracks.length" class="am-track-list">
                <TrackRow
                  v-for="(track, idx) in filteredLibraryPlaylistTracks"
                  :key="track.id"
                  :track="track"
                  :index="idx"
                  @play="(t) => playTrackFromList(filteredLibraryPlaylistTracks, t)"
                  @open-artist="(mid, name) => openArtist(mid, { name, direction: 'push' })"
                  @open-album="
                    (mid, title, artworkUrl, artist) =>
                      openAlbum(mid, { title, artworkUrl, artistName: artist })
                  "
                  @contextmenu="(e, t) => openTrackMenu(e, t, filteredLibraryPlaylistTracks)"
                />
              </div>

              <div v-else class="am-empty-inline" style="margin-top: 14px">
                {{
                  playlistTrackFilter.trim()
                    ? '当前筛选条件下没有匹配的歌曲'
                    : '该歌单暂时还没有曲目'
                }}
              </div>

              <div
                v-if="activeLibraryPlaylist.nextCursor && !playlistTrackFilter.trim()"
                ref="playlistLoadMoreRef"
                class="am-playlist-load-more"
              >
                <div v-if="activeLibraryPlaylist.loadingMore" class="am-load-more-status">
                  <RefreshCw :size="13.5" class="am-spin" />
                  <span>正在自动加载更多曲目…</span>
                </div>
                <UiButton
                  v-else
                  variant="secondary"
                  size="sm"
                  pill
                  @click="loadMorePlaylistTracks(true)"
                >
                  <span>
                    {{ activeLibraryPlaylist.loadMoreError ? '加载失败，点击重试' : '继续加载更多曲目' }}
                  </span>
                </UiButton>
              </div>
            </div>

            <!-- LEVEL 1: QQ Music Playlists Grid -->
            <div v-else key="library:root">
              <div class="am-library-toolbar">
                <div class="am-filter-pills">
                  <button
                    type="button"
                    class="am-pill"
                    :class="{ active: libraryFilter === 'all' }"
                    @click="libraryFilter = 'all'"
                  >
                    全部歌单
                  </button>
                  <button
                    type="button"
                    class="am-pill"
                    :class="{ active: libraryFilter === 'owned' }"
                    @click="libraryFilter = 'owned'"
                  >
                    我创建的
                  </button>
                  <button
                    type="button"
                    class="am-pill"
                    :class="{ active: libraryFilter === 'collected' }"
                    @click="libraryFilter = 'collected'"
                  >
                    我收藏的
                  </button>
                  <span v-if="autoSyncActive" class="am-sync-chip">
                    <span class="am-sync-chip-dot" />
                    <span>自动同步</span>
                  </span>
                </div>

                <div class="am-library-actions">
                  <UiButton
                    v-if="state.signedIn"
                    variant="secondary"
                    size="sm"
                    @click="showSyncLikesModal = true"
                  >
                    <Heart :size="13" />
                    <span>同步「我喜欢」</span>
                  </UiButton>
                  <UiButton
                    v-if="state.signedIn"
                    variant="secondary"
                    size="sm"
                    @click="openPushModalDialog()"
                  >
                    <Upload :size="13" />
                    <span>推送本地歌单</span>
                  </UiButton>
                  <UiButton
                    v-if="state.signedIn"
                    variant="secondary"
                    size="sm"
                    @click="showCreateModal = true"
                  >
                    <Plus :size="13.5" />
                    <span>新建歌单</span>
                  </UiButton>
                  <UiButton variant="outline" size="sm" @click="openImportDialog()">
                    <Link2 :size="13" />
                    <span>链接导入</span>
                  </UiButton>
                </div>
              </div>

              <div v-if="state.signedIn && filteredQqPlaylists.length" class="am-cover-grid">
                <ArtworkCard
                  v-for="pl in filteredQqPlaylists"
                  :key="pl.id"
                  :title="pl.name"
                  :subtitle="`${pl.trackCount} 首 · ${pl.isFavoriteDir ? '红心收藏' : pl.owned ? '自建歌单' : pl.author || '收藏歌单'}`"
                  :artwork-url="pl.artworkUrl"
                  :favorite-card="pl.isFavoriteDir"
                  :badge="pl.isFavoriteDir ? '我喜欢' : pl.owned ? '自建' : undefined"
                  separate-play-action
                  :play-loading="playingPlaylistId === pl.id"
                  show-menu-button
                  @open="openPlaylistOptimistic(pl)"
                  @play="handleDirectPlayPlaylist(pl)"
                  @prefetch="handlePrefetchPlaylist(pl)"
                  @contextmenu="(e) => openLibraryPlaylistMenu(e, pl)"
                />
              </div>

              <div v-else-if="state.signedIn" class="am-empty-box">
                <Music2 :size="36" />
                <h3>暂无匹配的歌单</h3>
                <p>你可以新建一个 QQ音乐自建歌单，或通过歌单链接一键导入</p>
                <div style="display: flex; gap: 10px; margin-top: 6px; flex-wrap: wrap; justify-content: center">
                  <UiButton variant="primary" size="md" pill @click="showCreateModal = true">
                    <Plus :size="14" />
                    <span>新建歌单</span>
                  </UiButton>
                  <UiButton variant="secondary" size="md" pill @click="openImportDialog()">
                    <Link2 :size="14" />
                    <span>粘贴链接导入</span>
                  </UiButton>
                </div>
              </div>

              <div v-else class="am-empty-box">
                <Heart :size="36" />
                <h3>
                  {{
                    state.authExpired
                      ? `QQ音乐账号${state.authExpiredAccountName ? `「${state.authExpiredAccountName}」` : ''}登录已过期`
                      : '连接你的 QQ音乐个人曲库'
                  }}
                </h3>
                <p>
                  {{
                    state.authExpired
                      ? '当前登录及自动续期令牌已过期。点击下方「立即重新登录」即可扫码或粘贴 Cookie 原地恢复你的「我喜欢」与全部个人歌单。'
                      : '点击澜音右上角账号菜单添加「QQ音乐账号」（支持手机 QQ、微信扫码及 Cookie），即可在此浏览并双向同步你的「我喜欢」与全部歌单。'
                  }}
                </p>
                <div style="display: flex; gap: 10px; margin-top: 6px; flex-wrap: wrap; justify-content: center">
                  <UiButton
                    v-if="state.authExpired"
                    variant="primary"
                    size="md"
                    pill
                    :loading="reloginBusy"
                    @click="handleOpenRelogin"
                  >
                    <RefreshCw v-if="!reloginBusy" :size="14" />
                    <span>立即重新登录</span>
                  </UiButton>
                  <UiButton
                    :variant="state.authExpired ? 'secondary' : 'primary'"
                    size="md"
                    pill
                    @click="openImportDialog()"
                  >
                    <Link2 :size="14" />
                    <span>免登录导入公开歌单链接</span>
                  </UiButton>
                  <UiButton variant="secondary" size="md" pill @click="handleTabSelect('explore')">
                    <Mic2 :size="14" />
                    <span>浏览热门歌手与专辑</span>
                  </UiButton>
                </div>
              </div>
            </div>
          </Transition>
        </section>

        <!-- ================================================================
             TAB 2: 歌手与专辑 (True Level-1 Explore -> Level-2 Artist -> Level-3 Album
             with Directional Push/Pop Animation & Guaranteed Top-of-Page Scroll Reset!)
             ================================================================ -->
        <section v-else-if="currentTab === 'explore'" key="explore" class="am-tab-body">
          <Transition
            :name="exploreTransitionName"
            mode="out-in"
            @before-leave="onStageBeforeLeave"
            @enter="onStageEnter"
            @after-enter="onStageAfterEnter"
            @enter-cancelled="onStageAfterEnter"
          >
            <!-- LEVEL 3 / 2B: Dedicated Album Detail Secondary Page (0ms Push + Skeleton) -->
            <div
              v-if="displayAlbumDetail"
              :key="exploreStageKey"
              class="am-detail-page"
            >
              <nav class="am-breadcrumb-bar">
                <button type="button" class="am-back-pill" @click="backFromAlbum">
                  <ArrowLeft :size="14.5" />
                  <span>
                    {{
                      previousArtistMidBeforeAlbum || displayAlbumDetail.album.artistMid
                        ? displayAlbumDetail.album.artistName || '歌手主页'
                        : crossTabOrigin
                          ? crossTabOrigin.label
                          : state.searchResults
                            ? `搜索「${state.searchResults.keyword}」`
                            : '歌手与专辑'
                    }}
                  </span>
                </button>
                <button
                  v-if="
                    previousArtistMidBeforeAlbum ||
                    displayAlbumDetail.album.artistMid ||
                    crossTabOrigin ||
                    state.searchResults
                  "
                  type="button"
                  class="am-crumb-root"
                  @click="resetExploreToHome"
                >
                  歌手与专辑
                </button>
              </nav>

              <div class="am-editorial-hero">
                <div
                  v-if="displayAlbumDetail.album.artworkUrl"
                  class="am-editorial-glow"
                  :style="{ backgroundImage: `url(${displayAlbumDetail.album.artworkUrl})` }"
                />
                <img
                  v-if="displayAlbumDetail.album.artworkUrl"
                  :src="displayAlbumDetail.album.artworkUrl"
                  class="am-editorial-art album"
                  alt=""
                />
                <div v-else class="am-editorial-art album fallback">
                  <Disc3 :size="36" />
                </div>
                <div class="am-editorial-copy">
                  <span class="am-editorial-eyebrow">ALBUM · 专辑</span>
                  <h1 class="am-editorial-title">{{ displayAlbumDetail.album.title }}</h1>
                  <div class="am-editorial-meta">
                    <button
                      v-if="displayAlbumDetail.album.artistMid"
                      type="button"
                      class="am-author-link"
                      @click="
                        openArtist(displayAlbumDetail.album.artistMid!, {
                          name: displayAlbumDetail.album.artistName,
                          direction: 'pop',
                        })
                      "
                    >
                      {{ displayAlbumDetail.album.artistName || '查看歌手' }}
                    </button>
                    <span v-else-if="displayAlbumDetail.album.artistName">
                      {{ displayAlbumDetail.album.artistName }}
                    </span>
                    <span v-if="displayAlbumDetail.album.releaseDate">
                      <template v-if="displayAlbumDetail.album.artistName || displayAlbumDetail.album.artistMid">
                        ·
                      </template>
                      {{ displayAlbumDetail.album.releaseDate }}
                    </span>
                    <span>
                      <template
                        v-if="
                          displayAlbumDetail.album.artistName ||
                          displayAlbumDetail.album.artistMid ||
                          displayAlbumDetail.album.releaseDate
                        "
                      >
                        ·
                      </template>
                      {{
                        displayAlbumDetail.loading && !displayAlbumDetail.tracks.length
                          ? '正在读取曲目…'
                          : `${displayAlbumDetail.tracks.length} 首歌曲`
                      }}
                    </span>
                  </div>
                  <p
                    v-if="displayAlbumDetail.album.description"
                    class="am-editorial-bio"
                    :class="{ expanded: bioExpanded }"
                    @click="bioExpanded = !bioExpanded"
                  >
                    {{ displayAlbumDetail.album.description }}
                  </p>
                  <div class="am-editorial-actions">
                    <UiButton
                      variant="primary"
                      size="md"
                      pill
                      :disabled="!displayAlbumDetail.tracks.length"
                      @click="playTrackFromList(displayAlbumDetail.tracks)"
                    >
                      <Play :size="14" fill="currentColor" />
                      <span>播放整张专辑</span>
                    </UiButton>
                  </div>
                </div>
              </div>

              <TrackListSkeleton
                v-if="displayAlbumDetail.loading && !displayAlbumDetail.tracks.length"
                :show-cover="false"
                :count="8"
              />

              <div
                v-else-if="displayAlbumDetail.error && !displayAlbumDetail.tracks.length"
                class="am-empty-box"
              >
                <Disc3 :size="32" />
                <h3>读取专辑信息失败</h3>
                <p>{{ displayAlbumDetail.error }}</p>
                <UiButton
                  variant="secondary"
                  size="sm"
                  pill
                  @click="
                    openAlbum(displayAlbumDetail.album.mid, {
                      title: displayAlbumDetail.album.title,
                      artistName: displayAlbumDetail.album.artistName,
                      artistMid: displayAlbumDetail.album.artistMid,
                      artworkUrl: displayAlbumDetail.album.artworkUrl,
                      releaseDate: displayAlbumDetail.album.releaseDate,
                      fromArtistMid: previousArtistMidBeforeAlbum || undefined,
                      force: true,
                    })
                  "
                >
                  <RefreshCw :size="13" />
                  <span>重试加载</span>
                </UiButton>
              </div>

              <div v-else class="am-album-tracklist">
                <TrackRow
                  v-for="(track, idx) in displayAlbumDetail.tracks"
                  :key="track.id"
                  :track="track"
                  :index="idx"
                  :show-cover="false"
                  @play="(t) => playTrackFromList(displayAlbumDetail!.tracks, t)"
                  @open-artist="(mid, name) => openArtist(mid, { name, direction: 'push' })"
                  @contextmenu="(e, t) => openTrackMenu(e, t, displayAlbumDetail!.tracks)"
                />
              </div>
            </div>

            <!-- LEVEL 2A: Dedicated Artist Detail Secondary Page (0ms Push + Skeleton) -->
            <div
              v-else-if="displayArtistDetail"
              :key="exploreStageKey"
              class="am-detail-page"
            >
              <nav class="am-breadcrumb-bar">
                <button type="button" class="am-back-pill" @click="backFromArtist">
                  <ArrowLeft :size="14.5" />
                  <span>
                    {{
                      crossTabOrigin
                        ? crossTabOrigin.label
                        : state.searchResults
                          ? `搜索「${state.searchResults.keyword}」`
                          : '歌手与专辑'
                    }}
                  </span>
                </button>
                <button
                  v-if="crossTabOrigin || state.searchResults"
                  type="button"
                  class="am-crumb-root"
                  @click="resetExploreToHome"
                >
                  歌手与专辑
                </button>
              </nav>

              <div class="am-editorial-hero">
                <div
                  v-if="displayArtistDetail.artist.avatarUrl"
                  class="am-editorial-glow"
                  :style="{ backgroundImage: `url(${displayArtistDetail.artist.avatarUrl})` }"
                />
                <img
                  v-if="displayArtistDetail.artist.avatarUrl"
                  :src="displayArtistDetail.artist.avatarUrl"
                  class="am-editorial-art artist"
                  alt=""
                />
                <div v-else class="am-editorial-art artist fallback">
                  <Mic2 :size="36" />
                </div>
                <div class="am-editorial-copy">
                  <span class="am-editorial-eyebrow">ARTIST · 歌手</span>
                  <h1 class="am-editorial-title">{{ displayArtistDetail.artist.name }}</h1>
                  <div class="am-editorial-meta">
                    <span v-if="displayArtistDetail.loading && !displayArtistDetail.topTracks.length">
                      正在读取单曲与代表专辑…
                    </span>
                    <template v-else>
                      <span>
                        {{
                          displayArtistDetail.artist.songCount ||
                          displayArtistDetail.topTracks.length
                        }}
                        首单曲
                      </span>
                      <span v-if="displayArtistDetail.artist.albumCount">
                        · {{ displayArtistDetail.artist.albumCount }} 张专辑
                      </span>
                    </template>
                  </div>
                  <p
                    v-if="displayArtistDetail.artist.description"
                    class="am-editorial-bio"
                    :class="{ expanded: bioExpanded }"
                    title="点击展开或收起简介"
                    @click="bioExpanded = !bioExpanded"
                  >
                    {{ displayArtistDetail.artist.description }}
                  </p>
                  <div class="am-editorial-actions">
                    <UiButton
                      variant="primary"
                      size="md"
                      pill
                      :disabled="!displayArtistDetail.topTracks.length"
                      @click="playTrackFromList(displayArtistDetail.topTracks)"
                    >
                      <Play :size="14" fill="currentColor" />
                      <span>播放热门单曲</span>
                    </UiButton>
                  </div>
                </div>
              </div>

              <TrackListSkeleton
                v-if="displayArtistDetail.loading && !displayArtistDetail.topTracks.length"
                :count="8"
                two-col
              />

              <div
                v-else-if="displayArtistDetail.error && !displayArtistDetail.topTracks.length"
                class="am-empty-box"
              >
                <Mic2 :size="32" />
                <h3>读取歌手主页失败</h3>
                <p>{{ displayArtistDetail.error }}</p>
                <UiButton
                  variant="secondary"
                  size="sm"
                  pill
                  @click="
                    openArtist(displayArtistDetail.artist.mid, {
                      name: displayArtistDetail.artist.name,
                      avatarUrl: displayArtistDetail.artist.avatarUrl,
                      force: true,
                    })
                  "
                >
                  <RefreshCw :size="13" />
                  <span>重试加载</span>
                </UiButton>
              </div>

              <template v-else>
                <!-- Artist Top Songs (2-Column Apple Music Grid) -->
                <div v-if="displayArtistDetail.topTracks.length" class="am-section">
                  <div class="am-section-head">
                    <h3 class="am-section-title">热门单曲</h3>
                  </div>
                  <div class="am-tracks-two-col">
                    <TrackRow
                      v-for="(track, idx) in displayArtistDetail.topTracks.slice(0, 16)"
                      :key="track.id"
                      :track="track"
                      :index="idx"
                      @play="(t) => playTrackFromList(displayArtistDetail!.topTracks, t)"
                      @open-album="
                        (albMid, albTitle, albArt, albArtist) =>
                          openAlbum(albMid, {
                            title: albTitle,
                            artworkUrl: albArt,
                            artistName: albArtist || displayArtistDetail!.artist.name,
                            artistMid: displayArtistDetail!.artist.mid,
                            fromArtistMid: displayArtistDetail!.artist.mid,
                          })
                      "
                      @contextmenu="(e, t) => openTrackMenu(e, t, displayArtistDetail!.topTracks)"
                    />
                  </div>
                </div>

                <!-- Artist Albums Shelf -->
                <div v-if="displayArtistDetail.albums?.length" class="am-section">
                  <div class="am-section-head">
                    <h3 class="am-section-title">代表专辑</h3>
                  </div>
                  <div class="am-cover-grid">
                    <ArtworkCard
                      v-for="alb in displayArtistDetail.albums"
                      :key="alb.mid"
                      :title="alb.title"
                      :subtitle="alb.releaseDate || displayArtistDetail.artist.name"
                      :artwork-url="alb.artworkUrl"
                      show-menu-button
                      @open="
                        openAlbum(alb.mid, {
                          title: alb.title,
                          artistName: alb.artistName || displayArtistDetail!.artist.name,
                          artistMid: alb.artistMid || displayArtistDetail!.artist.mid,
                          artworkUrl: alb.artworkUrl,
                          releaseDate: alb.releaseDate,
                          fromArtistMid: displayArtistDetail!.artist.mid,
                        })
                      "
                      @contextmenu="(e) => openAlbumCardMenu(e, alb)"
                    />
                  </div>
                </div>
              </template>
            </div>

            <!-- LEVEL 1: Explore Home & Search Results -->
            <div v-else :key="exploreStageKey" class="am-explore-home">
              <!-- Unified Apple Music Spotlight Search Capsule -->
              <div class="am-spotlight-header">
                <form class="am-spotlight-capsule" @submit.prevent="handleSearchSubmit">
                  <Search :size="15.5" class="am-spotlight-icon" />
                  <input
                    v-model="searchQuery"
                    type="text"
                    class="am-spotlight-input"
                    placeholder="搜索 QQ音乐歌手或专辑（回车直达）…"
                  />
                  <button
                    v-if="searchQuery || state.searchResults"
                    type="button"
                    class="am-spotlight-clear"
                    title="清除搜索"
                    @click="resetExploreToHome"
                  >
                    <X :size="13.5" />
                  </button>
                  <button
                    type="submit"
                    class="am-spotlight-submit"
                    :disabled="busy || !searchQuery.trim()"
                  >
                    搜索
                  </button>
                </form>
              </div>

              <!-- Search Results Stage -->
              <div v-if="state.searchResults" class="am-search-results">
                <div class="am-search-summary-bar">
                  <span class="am-section-sub">
                    「{{ state.searchResults.keyword }}」的搜索结果
                  </span>
                  <button type="button" class="am-text-btn" @click="resetExploreToHome">
                    返回热门歌手
                  </button>
                </div>

                <div v-if="state.searchResults.artists.length" class="am-section" style="margin-top: 14px">
                  <div class="am-section-head">
                    <h3 class="am-section-title">歌手</h3>
                  </div>
                  <div class="am-artist-grid">
                    <button
                      v-for="ar in state.searchResults.artists"
                      :key="ar.mid"
                      type="button"
                      class="am-artist-circle-card"
                      @click="
                        openArtist(ar.mid, {
                          name: ar.name,
                          avatarUrl: ar.avatarUrl || buildSingerCover(ar.mid),
                          direction: 'push',
                        })
                      "
                    >
                      <img :src="ar.avatarUrl || buildSingerCover(ar.mid)" :alt="ar.name" loading="lazy" />
                      <span class="am-artist-cname">{{ ar.name }}</span>
                      <span v-if="ar.songCount" class="am-artist-csub">{{ ar.songCount }} 首单曲</span>
                    </button>
                  </div>
                </div>

                <div v-if="state.searchResults.albums.length" class="am-section">
                  <div class="am-section-head">
                    <h3 class="am-section-title">专辑</h3>
                  </div>
                  <div class="am-cover-grid">
                    <ArtworkCard
                      v-for="al in state.searchResults.albums"
                      :key="al.mid"
                      :title="al.title"
                      :subtitle="[al.artistName, al.releaseDate].filter(Boolean).join(' · ')"
                      :artwork-url="al.artworkUrl"
                      show-menu-button
                      @open="
                        openAlbum(al.mid, {
                          title: al.title,
                          artistName: al.artistName,
                          artistMid: al.artistMid,
                          artworkUrl: al.artworkUrl,
                          releaseDate: al.releaseDate,
                        })
                      "
                      @contextmenu="(e) => openAlbumCardMenu(e, al)"
                    />
                  </div>
                </div>

                <div
                  v-if="!state.searchResults.artists.length && !state.searchResults.albums.length"
                  class="am-empty-box"
                >
                  <Search :size="32" />
                  <h3>未找到匹配的歌手或专辑</h3>
                  <p>换个关键词试试，或直接从下方热门歌手浏览</p>
                </div>
              </div>

              <!-- Default Discovery Stage: Now Playing Context Card + Popular Artists Gallery -->
              <template v-else>
                <!-- Live Now Playing Context Spotlight Card -->
                <div v-if="state.currentPlaying" class="am-nowplaying-card">
                  <div class="am-nowplaying-left">
                    <img
                      v-if="state.currentPlaying.artworkUrl"
                      :src="state.currentPlaying.artworkUrl"
                      class="am-nowplaying-art"
                      alt=""
                    />
                    <div v-else class="am-nowplaying-art fallback">
                      <Disc3 :size="22" />
                    </div>
                    <div class="am-nowplaying-meta">
                      <div class="am-nowplaying-eyebrow">
                        <span class="am-eq"><span /><span /><span /><span /></span>
                        <span>正在播放关联</span>
                      </div>
                      <div class="am-nowplaying-title">{{ state.currentPlaying.title }}</div>
                      <div class="am-nowplaying-sub">
                        {{ state.currentPlaying.artistName || '未知歌手' }}
                        <template v-if="state.currentPlaying.albumTitle">
                          · 《{{ state.currentPlaying.albumTitle }}》
                        </template>
                      </div>
                    </div>
                  </div>

                  <div class="am-nowplaying-actions">
                    <UiButton
                      v-if="state.currentPlaying.artistMid || state.currentPlaying.artistName"
                      variant="secondary"
                      size="sm"
                      pill
                      @click="
                        openArtist(
                          state.currentPlaying.artistMid ||
                            state.currentPlaying.artistName.split('/')[0],
                          { name: state.currentPlaying.artistName, direction: 'push' },
                        )
                      "
                    >
                      <span>歌手主页</span>
                      <ChevronRight :size="13.5" />
                    </UiButton>
                    <UiButton
                      v-if="state.currentPlaying.albumMid"
                      variant="outline"
                      size="sm"
                      pill
                      @click="
                        openAlbum(state.currentPlaying.albumMid, {
                          title: state.currentPlaying.albumTitle,
                          artistName: state.currentPlaying.artistName,
                          artistMid: state.currentPlaying.artistMid,
                          artworkUrl: state.currentPlaying.artworkUrl,
                        })
                      "
                    >
                      <span>所属专辑</span>
                      <ChevronRight :size="13.5" />
                    </UiButton>
                  </div>
                </div>

                <!-- Curated Popular Artists Gallery -->
                <div class="am-section" :style="{ marginTop: state.currentPlaying ? '26px' : '18px' }">
                  <div class="am-section-head">
                    <h3 class="am-section-title">热门歌手</h3>
                    <span class="am-section-sub">点击任一歌手浏览代表单曲与完整专辑</span>
                  </div>
                  <div class="am-artist-grid">
                    <button
                      v-for="ar in CURATED_ARTISTS"
                      :key="ar.mid"
                      type="button"
                      class="am-artist-circle-card"
                      @click="
                        openArtist(ar.mid, {
                          name: ar.name,
                          avatarUrl: buildSingerCover(ar.mid),
                          direction: 'push',
                        })
                      "
                    >
                      <img :src="buildSingerCover(ar.mid)" :alt="ar.name" loading="lazy" />
                      <span class="am-artist-cname">{{ ar.name }}</span>
                      <span class="am-artist-csub">{{ ar.tag }}</span>
                    </button>
                  </div>
                </div>
              </template>
            </div>
          </Transition>
        </section>

        <!-- ================================================================
             TAB 2.5: 听歌报告与时长 (Apple Music Replay × Shadcn Footprint)
             ================================================================ -->
        <section v-else-if="currentTab === 'report'" key="report" class="am-tab-body">
          <Transition
            :name="reportTransitionName"
            mode="out-in"
            @before-leave="onStageBeforeLeave"
            @enter="onStageEnter"
            @after-enter="onStageAfterEnter"
            @enter-cancelled="onStageAfterEnter"
          >
            <!-- LEVEL 2: Dedicated Profile Archive Detail View (0ms Push + Skeleton) -->
            <div
              v-if="activeProfileView"
              :key="`profile:${activeProfileView.cardId}`"
              class="am-detail-page"
            >
              <nav class="am-breadcrumb-bar">
                <button type="button" class="am-back-pill" @click="closeProfileCardDetail">
                  <ArrowLeft :size="14.5" />
                  <span>听歌报告</span>
                </button>
              </nav>

              <div class="am-editorial-hero">
                <div
                  v-if="activeProfileView.coverUrl"
                  class="am-editorial-glow"
                  :style="{ backgroundImage: `url(${activeProfileView.coverUrl})` }"
                />
                <img
                  v-if="activeProfileView.coverUrl"
                  :src="activeProfileView.coverUrl"
                  class="am-editorial-art album"
                  alt=""
                />
                <div v-else class="am-editorial-art album fallback">
                  <Sparkles :size="36" />
                </div>
                <div class="am-editorial-copy">
                  <span class="am-editorial-eyebrow">ARCHIVE · 专属听歌档案</span>
                  <h1 class="am-editorial-title">{{ activeProfileView.title }}</h1>
                  <div class="am-editorial-meta">
                    <span v-if="activeProfileView.subtitle">{{ activeProfileView.subtitle }}</span>
                    <span>
                      <template v-if="activeProfileView.subtitle">· </template>
                      {{
                        activeProfileView.loading && !activeProfileView.tracks.length
                          ? '正在读取榜单曲目…'
                          : `${activeProfileView.tracks.length} 首歌曲`
                      }}
                    </span>
                  </div>
                  <div class="am-editorial-actions">
                    <UiButton
                      variant="primary"
                      size="md"
                      pill
                      :disabled="!activeProfileView.tracks.length"
                      @click="playTrackFromList(activeProfileView.tracks)"
                    >
                      <Play :size="14" fill="currentColor" />
                      <span>播放全部</span>
                    </UiButton>
                  </div>
                </div>
              </div>

              <TrackListSkeleton
                v-if="activeProfileView.loading && !activeProfileView.tracks.length"
                :count="8"
              />

              <div v-else-if="activeProfileView.error && !activeProfileView.tracks.length" class="am-empty-box">
                <Sparkles :size="32" />
                <h3>读取档案曲目失败</h3>
                <p>{{ activeProfileView.error }}</p>
                <UiButton
                  variant="secondary"
                  size="sm"
                  pill
                  @click="retryActiveProfileCard"
                >
                  <RefreshCw :size="13" />
                  <span>重试加载</span>
                </UiButton>
              </div>

              <div
                v-else-if="activeProfileView.tracks.length"
                class="am-track-list"
                style="margin-top: 8px"
              >
                <TrackRow
                  v-for="(track, idx) in activeProfileView.tracks"
                  :key="track.id"
                  :track="track"
                  :index="idx"
                  @play="(t) => playTrackFromList(activeProfileView!.tracks, t)"
                  @open-artist="(mid, name) => openArtist(mid, { name })"
                  @open-album="
                    (mid, title, artworkUrl, artist) =>
                      openAlbum(mid, { title, artworkUrl, artistName: artist })
                  "
                  @contextmenu="(e, t) => openTrackMenu(e, t, activeProfileView!.tracks)"
                />
              </div>

              <div v-else class="am-empty-inline" style="margin-top: 14px">
                该听歌档案暂未收录可展示的曲目
              </div>
            </div>

            <!-- LEVEL 1: Listening Report Dashboard -->
            <div v-else key="report:root">
              <!-- Live Scrobble Sync Strip -->
              <div class="am-scrobble-strip">
                <div class="am-scrobble-left">
                  <span
                    class="am-scrobble-dot"
                    :class="{ active: state.settings?.syncListeningHistory ?? true }"
                  />
                  <div class="am-scrobble-copy">
                    <div class="am-scrobble-title" style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
                      <span>
                        {{
                          (state.settings?.syncListeningHistory ?? true)
                            ? '听歌记录与时长实时回传已开启'
                            : '听歌记录与时长回传已暂停'
                        }}
                      </span>
                      <span v-if="autoSyncActive" class="am-sync-chip">
                        <span class="am-sync-chip-dot" />
                        <span>前台自动同步</span>
                      </span>
                    </div>
                    <div class="am-scrobble-sub">
                      <template v-if="state.scrobbleStatus?.lastError">
                        最近一次上报提示：{{ state.scrobbleStatus.lastError }}（点击右侧「刷新」重试）
                      </template>
                      <template v-else-if="state.scrobbleStatus?.sessionReportedCount">
                        本次已向 QQ音乐云端同步 {{ state.scrobbleStatus.sessionReportedCount }} 首（累计
                        {{ formatDurationSeconds(state.scrobbleStatus.sessionReportedSeconds) }}）
                        <template v-if="state.scrobbleStatus.lastTrackTitle">
                          · 最近「{{ state.scrobbleStatus.lastTrackTitle }}」
                        </template>
                      </template>
                      <template v-else>
                        播放、暂停或切歌时自动向 QQ音乐云端同步听歌状态与有效时长（页面在前台时自动静默刷新）
                      </template>
                    </div>
                  </div>
                </div>

                <div class="am-scrobble-right">
                  <UiSwitch
                    :model-value="state.settings?.syncListeningHistory ?? true"
                    @change="(v) => toggleSetting({ syncListeningHistory: v })"
                  />
                  <UiButton
                    v-if="state.signedIn"
                    variant="outline"
                    size="sm"
                    pill
                    :loading="reportRefreshing"
                    @click="ensureReportLoaded(true)"
                  >
                    <RefreshCw :size="13" />
                    <span>刷新</span>
                  </UiButton>
                </div>
              </div>

              <!-- Not Signed In Empty State -->
              <div v-if="!state.signedIn" class="am-empty-box" style="margin-top: 18px">
                <BarChart3 :size="34" />
                <h3>
                  {{
                    state.authExpired
                      ? `QQ音乐账号${state.authExpiredAccountName ? `「${state.authExpiredAccountName}」` : ''}登录已过期`
                      : '登录 QQ音乐查看听歌报告与时长'
                  }}
                </h3>
                <p>
                  {{
                    state.authExpired
                      ? '自动续期令牌已过期，重新登录后即可继续实时同步听歌时长、音力值与专属听歌报告。'
                      : '请从澜音右上角账号菜单登录 QQ音乐账号，即可实时同步听歌时长、浏览音力值与专属听歌报告。'
                  }}
                </p>
                <UiButton
                  v-if="state.authExpired"
                  variant="primary"
                  size="md"
                  pill
                  :loading="reloginBusy"
                  style="margin-top: 6px"
                  @click="handleOpenRelogin"
                >
                  <RefreshCw v-if="!reloginBusy" :size="14" />
                  <span>立即重新登录</span>
                </UiButton>
              </div>

              <template v-else>
                <!-- Apple Music Replay 3-Card Bento Metrics -->
                <div class="am-replay-bento">
                  <div class="am-replay-card highlight">
                    <div class="am-replay-card-head">
                      <Clock3 :size="15" />
                      <span>今日有效听歌</span>
                    </div>
                    <div class="am-replay-value">{{ todayListenDisplay }}</div>
                    <div class="am-replay-meta">
                      <template v-if="state.listeningReport?.totalDays">
                        累计活跃 {{ state.listeningReport.totalDays }} 天 · 连续
                        {{ state.listeningReport.consecutiveDays }} 天
                        <template v-if="lastReportDaySummary"> · {{ lastReportDaySummary }}</template>
                      </template>
                      <template v-else-if="lastReportDaySummary">
                        {{ lastReportDaySummary }}
                      </template>
                      <template v-else-if="state.listeningReport?.overviewListenCount">
                        近期累计聆听 {{ state.listeningReport.overviewListenCount }} 首
                      </template>
                      <template v-else>在澜音听歌将自动计入今日时长</template>
                    </div>
                  </div>

                  <div class="am-replay-card">
                    <div class="am-replay-card-head">
                      <Activity :size="15" />
                      <span>音力值与活跃度</span>
                    </div>
                    <div class="am-replay-value">
                      {{ state.listeningReport?.levelName || '音力成长中' }}
                    </div>
                    <div class="am-replay-meta">
                      <template v-if="state.listeningReport?.levelValue">
                        音力 {{ state.listeningReport.levelValue }}
                        <template v-if="state.listeningReport?.nextLevelValue">
                          / {{ state.listeningReport.nextLevelValue }}
                        </template>
                      </template>
                      <template v-if="state.listeningReport?.medalCount">
                        · {{ state.listeningReport.medalCount }} 枚勋章
                      </template>
                      <template
                        v-else-if="state.listeningReport?.activeHour !== undefined"
                      >
                        · 常在 {{ state.listeningReport.activeHour }}:00 聆听
                      </template>
                      <template v-else-if="!state.listeningReport?.levelValue">
                        持续听歌解锁音力等级与勋章
                      </template>
                    </div>
                  </div>

                  <div class="am-replay-card">
                    <div class="am-replay-card-head">
                      <Sparkles :size="15" />
                      <span>听歌报告画像</span>
                    </div>
                    <div class="am-replay-value">
                      {{
                        state.listeningReport?.personaName ||
                          (state.listeningReport?.musicAge
                            ? `${state.listeningReport.musicAge} 岁`
                            : state.listeningReport?.topArtistName || '专属画像')
                      }}
                    </div>
                    <div class="am-replay-meta">
                      <template v-if="state.listeningReport?.musicAge">
                        音乐年龄 {{ state.listeningReport.musicAge }} 岁
                      </template>
                      <template v-if="state.listeningReport?.tasteScore">
                        · 多样性 {{ state.listeningReport.tasteScore }} 分
                      </template>
                      <template v-else-if="state.listeningReport?.musicMood">
                        · {{ state.listeningReport.musicMood }}
                      </template>
                      <template v-else-if="state.listeningReport?.topArtistName">
                        · 偏爱 {{ state.listeningReport.topArtistName }}
                      </template>
                      <template v-else>由 QQ音乐官方听歌报告实时生成</template>
                    </div>
                  </div>
                </div>

                <!-- Compact Listening Trend Bar Chart -->
                <div v-if="activeChartBars.length > 1" class="am-replay-chart-card">
                  <div class="am-replay-chart-head">
                    <span class="am-replay-chart-title">
                      {{
                        state.listeningReport?.durationChart?.length
                          ? '近期每日听歌时长趋势'
                          : '月度听歌数量趋势'
                      }}
                    </span>
                    <span class="am-replay-chart-unit">
                      单位：{{ activeChartBars[0]?.unit }}
                    </span>
                  </div>
                  <div class="am-replay-bars">
                    <div
                      v-for="bar in activeChartBars"
                      :key="bar.label"
                      class="am-replay-bar-col"
                      :title="
                        bar.seconds
                          ? `${bar.label}: ${formatDurationSeconds(bar.seconds)} (${bar.value} ${bar.unit})`
                          : `${bar.label}: ${bar.value} ${bar.unit}`
                      "
                    >
                      <span class="am-replay-bar-num">{{ bar.value }}</span>
                      <div class="am-replay-bar-track">
                        <div
                          class="am-replay-bar-fill"
                          :style="{
                            height: `${Math.max(10, Math.round((bar.value / maxChartBarValue) * 100))}%`,
                          }"
                        />
                      </div>
                      <span class="am-replay-bar-label">{{ bar.label }}</span>
                    </div>
                  </div>
                </div>

                <!-- Official Expandable Listening Archive Cards -->
                <div
                  v-if="state.listeningReport?.profileCards?.length"
                  class="am-section"
                  style="margin-top: 20px"
                >
                  <div class="am-section-head">
                    <h3 class="am-section-title">专属听歌档案</h3>
                    <span class="am-section-sub">点击查看完整榜单曲目</span>
                  </div>
                  <div class="am-profile-cards-grid">
                    <button
                      v-for="card in state.listeningReport.profileCards"
                      :key="card.id"
                      type="button"
                      class="am-profile-archive-card"
                      @click="openProfileCardOptimistic(card)"
                    >
                      <img
                        v-if="card.coverUrl"
                        :src="card.coverUrl"
                        class="am-profile-archive-cover"
                        alt=""
                        loading="lazy"
                      />
                      <div v-else class="am-profile-archive-cover fallback">
                        <Disc3 :size="20" />
                      </div>
                      <div class="am-profile-archive-info">
                        <div class="am-profile-archive-title">{{ card.title }}</div>
                        <div class="am-profile-archive-sub">{{ card.subtitle }}</div>
                      </div>
                      <ChevronRight :size="15" class="am-profile-archive-arrow" />
                    </button>
                  </div>
                </div>

                <!-- Cloud Footprint & Top Tracks -->
                <div class="am-section" style="margin-top: 22px">
                  <div class="am-report-list-toolbar">
                    <UiTabs
                      :model-value="reportTrackSegment"
                      :options="reportSegmentTabs"
                      :block="isCompactMobile"
                      size="sm"
                      @update:model-value="(v) => (reportTrackSegment = v as any)"
                    />
                    <UiButton
                      v-if="activeReportTracks.length"
                      variant="primary"
                      size="sm"
                      pill
                      @click="playTrackFromList(activeReportTracks)"
                    >
                      <Play :size="13" fill="currentColor" />
                      <span>播放全部</span>
                    </UiButton>
                  </div>

                  <div v-if="activeReportTracks.length" class="am-track-list" style="margin-top: 12px">
                    <TrackRow
                      v-for="(track, idx) in activeReportTracks"
                      :key="track.id"
                      :track="track"
                      :index="idx"
                      @play="(t) => playTrackFromList(activeReportTracks, t)"
                      @open-artist="(mid, name) => openArtist(mid, { name })"
                      @open-album="
                        (mid, title, artworkUrl, artist) =>
                          openAlbum(mid, { title, artworkUrl, artistName: artist })
                      "
                      @contextmenu="(e, t) => openTrackMenu(e, t, activeReportTracks)"
                    />
                  </div>
                  <div v-else class="am-empty-inline" style="margin-top: 14px">
                    {{
                      reportRefreshing
                        ? '正在从 QQ音乐同步听歌报告与云端播放足迹…'
                        : '暂无云端听歌记录，播放任意 QQ音乐曲目后将自动同步并在此展示'
                    }}
                  </div>
                </div>
              </template>
            </div>
          </Transition>
        </section>

        <!-- ================================================================
             TAB 3: 偏好设置 (Clean macOS / Shadcn Grouped Card)
             ================================================================ -->
        <section v-else key="settings" class="am-tab-body">
          <div class="am-settings-panel">
            <div class="am-setting-row">
              <div>
                <div class="am-setting-title">红心实时同步</div>
                <div class="am-setting-desc">在播放器或列表中点亮红心时，自动同步到已登录的 QQ音乐「我喜欢」</div>
              </div>
              <UiSwitch
                :model-value="state.settings?.syncLikeOnHeart ?? true"
                @change="(v) => toggleSetting({ syncLikeOnHeart: v })"
              />
            </div>

            <div class="am-setting-row">
              <div>
                <div class="am-setting-title">听歌记录与时长同步回 QQ音乐</div>
                <div class="am-setting-desc">播放达有效时长后自动上报官方流水网关，同步累积最近播放、今日听歌时长、音力值与听歌报告</div>
              </div>
              <UiSwitch
                :model-value="state.settings?.syncListeningHistory ?? true"
                @change="(v) => toggleSetting({ syncListeningHistory: v })"
              />
            </div>

            <div class="am-setting-row">
              <div>
                <div class="am-setting-title">臻品母带与高解析无损流解密</div>
                <div class="am-setting-desc">点播会员臻品母带或加密无损音质时，自动执行实时流解密并支持无缝拖动进度</div>
              </div>
              <UiSwitch
                :model-value="state.settings?.preferEncryptedLossless ?? true"
                @change="(v) => toggleSetting({ preferEncryptedLossless: v })"
              />
            </div>

            <div class="am-setting-row">
              <div>
                <div class="am-setting-title">逐字卡拉 OK 歌词</div>
                <div class="am-setting-desc">启用 QRC 逐字时间轴，驱动全屏播放器逐字高亮跳动</div>
              </div>
              <UiSwitch
                :model-value="state.settings?.enableQrcWordTiming ?? true"
                @change="(v) => toggleSetting({ enableQrcWordTiming: v })"
              />
            </div>

            <div class="am-setting-row">
              <div>
                <div class="am-setting-title">外语歌词翻译与罗马音</div>
                <div class="am-setting-desc">自动加载并对齐外语歌曲的中文翻译及逐字罗马音注音</div>
              </div>
              <UiSwitch
                :model-value="state.settings?.enableTranslation ?? true"
                @change="(v) => toggleSetting({ enableTranslation: v, enableRomanization: v })"
              />
            </div>

            <div class="am-setting-row last">
              <div>
                <div class="am-setting-title">无会员权限曲目播放试听片段</div>
                <div class="am-setting-desc">默认关闭以便触发跨源自动换源；开启后在无权限时回退播放官方试听片段</div>
              </div>
              <UiSwitch
                :model-value="state.settings?.allowTrialFallback ?? false"
                @change="(v) => toggleSetting({ allowTrialFallback: v })"
              />
            </div>
          </div>

          <div class="am-hub-disclaimer">
            <div class="am-hub-disclaimer-title">免责声明</div>
            <p class="am-hub-disclaimer-intro">
              本插件仅用于访问、处理与播放你本人合法获取或拥有合法授权的音频与个人曲库（如本人账号购买、订阅或合法下载的音乐），目的是让这些内容能在你自己的设备上正常聆听与管理。
            </p>
            <ul class="am-hub-disclaimer-list">
              <li>请勿用于绕过付费、批量抓取、传播他人作品或任何侵犯版权的用途。</li>
              <li>实时流解密或处理的音频与歌词内容仍受原始版权及平台协议约束，不因传输或格式处理而改变。</li>
              <li>使用者需自行承担合规使用责任；项目作者不对任何违规或滥用行为负责。</li>
            </ul>
          </div>
        </section>
      </Transition>
    </div>

    <!-- ====================================================================
         MODALS (On-Demand Clean Dialogs — Zero Form Clutter on Main Screen!)
         ==================================================================== -->

    <!-- Modal 1: Sync QQ Favorites -> Local "我的喜欢" -->
    <UiModal
      :open="showSyncLikesModal"
      title="同步 QQ音乐「我喜欢」"
      description="将你 QQ音乐账号中的红心收藏曲目同步至澜音本地「我的喜欢」歌单。"
      max-width="430px"
      @close="showSyncLikesModal = false"
    >
      <label class="am-modal-option-row">
        <div>
          <div class="am-setting-title">严格镜像对齐</div>
          <div class="am-setting-desc">同时清理本地「我的喜欢」中已在 QQ音乐取消收藏的曲目（默认仅安全增量补齐）</div>
        </div>
        <UiSwitch v-model="removeStaleLikes" />
      </label>

      <template #footer>
        <UiButton variant="ghost" size="md" @click="showSyncLikesModal = false">取消</UiButton>
        <UiButton
          variant="primary"
          size="md"
          :loading="syncingLikes"
          @click="handleConfirmSyncLikes"
        >
          立即同步
        </UiButton>
      </template>
    </UiModal>

    <!-- Modal 2: Push CeruMusic Playlist -> QQ Music (Interactive Visual Two-Column Picker!) -->
    <UiModal
      :open="showPushModal"
      title="推送本地歌单到 QQ音乐"
      description="自动筛选所选歌单中的 QQ音乐曲目，批量写入 QQ音乐自建歌单。"
      max-width="620px"
      @close="showPushModal = false"
    >
      <div class="am-push-studio">
        <!-- Left Column: Pick Source Ceru Playlist -->
        <div class="am-push-col">
          <div class="am-push-col-title">1. 选择澜音歌单</div>
          <input
            v-model="localFilterText"
            type="text"
            class="am-input"
            placeholder="筛选歌单名称…"
            style="height: 32px; margin-bottom: 8px"
          />
          <div class="am-pick-list">
            <button
              v-for="lp in filteredLocalPlaylists"
              :key="`${lp.location}:${lp.id}`"
              type="button"
              class="am-pick-item"
              :class="{ selected: selectedLocalId === lp.id }"
              @click="selectedLocalId = lp.id"
            >
              <div class="am-pick-main">
                <span class="am-pick-name">{{ lp.name }}</span>
                <span class="am-pick-sub">
                  {{ lp.location === 'cloud' ? '云歌单' : '本地' }} · {{ lp.trackCount }} 首
                </span>
              </div>
              <Check v-if="selectedLocalId === lp.id" :size="15" class="am-pick-check" />
            </button>
            <div v-if="!filteredLocalPlaylists.length" class="am-pick-empty">
              暂无可用的澜音歌单
            </div>
          </div>
        </div>

        <div class="am-push-arrow">
          <ArrowRight :size="18" />
        </div>

        <!-- Right Column: Pick Target QQ Owned Playlist -->
        <div class="am-push-col">
          <div class="am-push-col-title">2. 选择目标 QQ音乐歌单</div>
          <div class="am-pick-list">
            <button
              type="button"
              class="am-pick-item"
              :class="{ selected: selectedQqTarget === '__new__' }"
              @click="selectedQqTarget = '__new__'"
            >
              <div class="am-pick-main">
                <span class="am-pick-name">+ 自动新建同名/自定义歌单</span>
                <span class="am-pick-sub">在 QQ音乐创建新歌单并写入</span>
              </div>
              <Check v-if="selectedQqTarget === '__new__'" :size="15" class="am-pick-check" />
            </button>

            <button
              v-for="qp in ownedQqPlaylists"
              :key="qp.id"
              type="button"
              class="am-pick-item"
              :class="{ selected: selectedQqTarget === String(qp.dirId) }"
              @click="selectedQqTarget = String(qp.dirId)"
            >
              <div class="am-pick-main">
                <span class="am-pick-name">{{ qp.name }}</span>
                <span class="am-pick-sub">已有 {{ qp.trackCount }} 首</span>
              </div>
              <Check
                v-if="selectedQqTarget === String(qp.dirId)"
                :size="15"
                class="am-pick-check"
              />
            </button>
          </div>

          <input
            v-if="selectedQqTarget === '__new__'"
            v-model="newQqPlaylistName"
            type="text"
            class="am-input"
            placeholder="自定义新歌单名（留空则沿用原歌单名）"
            style="height: 33px; margin-top: 8px"
          />
        </div>
      </div>

      <template #footer>
        <UiButton variant="ghost" size="md" @click="showPushModal = false">取消</UiButton>
        <UiButton
          variant="primary"
          size="md"
          :loading="busy"
          :disabled="!selectedLocalId"
          @click="handleConfirmPushToQq"
        >
          开始推送
        </UiButton>
      </template>
    </UiModal>

    <!-- Modal 3: Create New QQ Playlist -->
    <UiModal
      :open="showCreateModal"
      title="新建 QQ音乐歌单"
      description="在当前登录的 QQ音乐账号下创建一个新的自建歌单。"
      max-width="400px"
      @close="showCreateModal = false"
    >
      <form @submit.prevent="handleConfirmCreatePlaylist">
        <input
          v-model="standaloneQqPlaylistName"
          type="text"
          class="am-input"
          placeholder="输入新歌单名称…"
          autofocus
        />
      </form>
      <template #footer>
        <UiButton variant="ghost" size="md" @click="showCreateModal = false">取消</UiButton>
        <UiButton
          variant="primary"
          size="md"
          :loading="busy"
          :disabled="!standaloneQqPlaylistName.trim()"
          @click="handleConfirmCreatePlaylist"
        >
          创建
        </UiButton>
      </template>
    </UiModal>

    <!-- Modal 4: Confirm Delete Owned QQ Playlist -->
    <UiModal
      :open="!!pendingDeletePlaylist"
      title="删除自建歌单"
      :description="`确定要在 QQ音乐中永久删除自建歌单「${pendingDeletePlaylist?.name || ''}」吗？此操作不可撤销。`"
      max-width="400px"
      @close="pendingDeletePlaylist = null"
    >
      <template #footer>
        <UiButton variant="ghost" size="md" @click="pendingDeletePlaylist = null">取消</UiButton>
        <UiButton
          variant="destructive"
          size="md"
          :loading="busy"
          @click="handleConfirmDeletePlaylist"
        >
          确认删除
        </UiButton>
      </template>
    </UiModal>

    <UiContextMenu
      :open="ctxMenu.open"
      :x="ctxMenu.x"
      :y="ctxMenu.y"
      :header="ctxMenu.header"
      :items="ctxMenu.items"
      @close="closeCtxMenu"
      @select="handleCtxMenuSelect"
    />
  </div>
</template>

<style scoped>
/* Sticky Frosted Top Bar */
.am-hub-sticky {
  position: sticky;
  top: 0;
  z-index: 20;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
  background: var(--am-header-glass);
  backdrop-filter: blur(22px) saturate(180%);
  -webkit-backdrop-filter: blur(22px) saturate(180%);
  border-bottom: 1px solid var(--am-hairline);
}

.am-hub-sticky-inner {
  width: 100%;
  min-width: 0;
  padding: 13px 2rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

@media (max-width: 780px) {
  .am-hub-sticky-inner {
    padding: 11px 16px;
  }
}

.am-hub-top-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

.am-hub-mobile-actions {
  display: none;
}

.am-profile-chip {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}

.am-profile-avatar {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  object-fit: cover;
  flex-shrink: 0;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.16);
}

.am-profile-avatar.fallback {
  background: var(--am-accent-soft);
  color: var(--am-accent);
  display: flex;
  align-items: center;
  justify-content: center;
}

.am-profile-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.am-profile-name-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.am-profile-name {
  font-size: 14.5px;
  font-weight: 670;
  letter-spacing: -0.01em;
  color: var(--am-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.am-profile-sub {
  font-size: 11.5px;
  color: var(--am-fg-secondary);
  margin-top: 1px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.am-hub-nav-right {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  max-width: 100%;
  flex-wrap: wrap;
}

.am-live-radio-pill {
  height: 30px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid var(--am-danger-soft);
  background: var(--am-danger-soft);
  color: var(--am-danger);
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  cursor: pointer;
  transition: transform 140ms var(--am-spring);
}

.am-live-radio-pill.compact {
  height: 28px;
  padding: 0 9px;
  gap: 4px;
}

.am-live-radio-pill:hover {
  transform: scale(1.02);
}

/* Mobile & Narrow Container Compact 2-Row Sticky Header */
@media (max-width: 680px) {
  .am-hub-sticky-inner {
    padding: 8px 12px 8px;
    flex-direction: column;
    align-items: stretch;
    gap: 7px;
  }
  .am-hub-top-row {
    width: 100%;
  }
  .am-profile-chip {
    flex: 1 1 0%;
    gap: 9px;
  }
  .am-profile-avatar {
    width: 32px;
    height: 32px;
  }
  .am-profile-name-row {
    flex-wrap: nowrap;
    gap: 6px;
  }
  .am-profile-name {
    font-size: 13.5px;
  }
  .am-profile-sub {
    display: none;
  }
  .am-hub-mobile-actions {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
  }
  .am-desktop-only-action {
    display: none !important;
  }
  .am-hub-nav-right {
    width: 100%;
  }
  .am-hub-main-tabs {
    display: flex !important;
    width: 100%;
  }
}

.am-viewport.is-mobile .am-hub-sticky-inner {
  padding: 8px 12px 8px;
  flex-direction: column;
  align-items: stretch;
  gap: 7px;
}
.am-viewport.is-mobile .am-hub-top-row {
  width: 100%;
}
.am-viewport.is-mobile .am-profile-chip {
  flex: 1 1 0%;
  gap: 9px;
}
.am-viewport.is-mobile .am-profile-avatar {
  width: 32px;
  height: 32px;
}
.am-viewport.is-mobile .am-profile-name-row {
  flex-wrap: nowrap;
  gap: 6px;
}
.am-viewport.is-mobile .am-profile-name {
  font-size: 13.5px;
}
.am-viewport.is-mobile .am-profile-sub {
  display: none;
}
.am-viewport.is-mobile .am-hub-mobile-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.am-viewport.is-mobile .am-desktop-only-action {
  display: none !important;
}
.am-viewport.is-mobile .am-hub-nav-right {
  width: 100%;
}
.am-viewport.is-mobile .am-hub-main-tabs {
  display: flex !important;
  width: 100%;
}

.am-tab-body {
  padding-top: 18px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
}

@media (max-width: 680px) {
  .am-tab-body {
    padding-top: 12px;
  }
}

.am-viewport.is-mobile .am-tab-body {
  padding-top: 12px;
}

/* Tab 1: My Library Toolbar */
.am-library-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 18px;
  min-width: 0;
  flex-wrap: wrap;
}

.am-filter-pills {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
}

.am-filter-pills::-webkit-scrollbar {
  display: none;
}

.am-pill {
  height: 30px;
  padding: 0 13px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--am-fg-secondary);
  font: inherit;
  font-size: 12.5px;
  font-weight: 560;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition:
    background-color 160ms var(--am-spring),
    color 160ms ease;
}

.am-pill:hover {
  background: var(--am-surface-hover);
  color: var(--am-fg);
}

.am-pill.active {
  background: var(--am-muted-surface);
  color: var(--am-fg);
  font-weight: 630;
}

.am-library-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}

@media (max-width: 680px) {
  .am-library-toolbar {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
    margin-bottom: 12px;
  }
  .am-library-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 7px;
    width: 100%;
  }
  .am-library-actions > * {
    width: 100%;
    min-width: 0;
  }
}

.am-viewport.is-mobile .am-library-toolbar {
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
  margin-bottom: 12px;
}
.am-viewport.is-mobile .am-library-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
  width: 100%;
}
.am-viewport.is-mobile .am-library-actions > * {
  width: 100%;
  min-width: 0;
}

.am-empty-box {
  margin-top: 24px;
  padding: 48px 24px;
  border-radius: 18px;
  border: 1px dashed var(--am-border-strong);
  background: var(--am-surface);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  color: var(--am-fg-secondary);
  min-width: 0;
}

@media (max-width: 640px) {
  .am-empty-box {
    margin-top: 14px;
    padding: 32px 16px;
  }
}

.am-empty-box h3 {
  margin: 4px 0 0;
  font-size: 16.5px;
  font-weight: 670;
  color: var(--am-fg);
}

.am-empty-box p {
  margin: 0;
  max-width: 460px;
  font-size: 13px;
  line-height: 1.55;
}

/* ============================================================================
   Tab 2 Level-1: Integrated Apple Music Spotlight Capsule + Now Playing Card
   ============================================================================ */
.am-spotlight-header {
  display: flex;
  align-items: center;
  margin-bottom: 18px;
  min-width: 0;
}

.am-spotlight-capsule {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  max-width: 520px;
  min-width: 0;
  height: 40px;
  padding: 0 6px 0 13px;
  border-radius: 12px;
  border: 1px solid var(--am-border);
  background: var(--am-input-bg);
  transition:
    background-color 180ms var(--am-spring),
    border-color 180ms var(--am-spring),
    box-shadow 180ms var(--am-spring);
}

@media (max-width: 680px) {
  .am-spotlight-capsule {
    max-width: 100%;
  }
}

.am-spotlight-capsule:focus-within {
  background: var(--am-input-focus-bg);
  border-color: var(--am-accent);
  box-shadow: 0 0 0 3px var(--am-accent-soft);
}

.am-spotlight-icon {
  color: var(--am-fg-muted);
  flex-shrink: 0;
}

.am-spotlight-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: 0;
  background: transparent;
  color: var(--am-fg);
  font: inherit;
  font-size: 13.2px;
  padding: 0 10px;
  outline: none;
}

.am-spotlight-input::placeholder {
  color: var(--am-fg-muted);
}

.am-spotlight-clear {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 0;
  background: transparent;
  color: var(--am-fg-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: pointer;
  margin-right: 4px;
  transition:
    background-color 140ms ease,
    color 140ms ease;
}

.am-spotlight-clear:hover {
  background: var(--am-surface-hover);
  color: var(--am-fg);
}

.am-spotlight-submit {
  height: 28px;
  padding: 0 12px;
  border-radius: 8px;
  border: 0;
  background: var(--am-accent);
  color: var(--am-accent-fg);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  flex-shrink: 0;
  transition:
    opacity 150ms ease,
    transform 130ms var(--am-spring);
}

.am-spotlight-submit:disabled {
  opacity: 0.35;
  cursor: default;
}

.am-spotlight-submit:not(:disabled):active {
  transform: scale(0.96);
}

.am-search-summary-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  flex-wrap: wrap;
}

.am-text-btn {
  border: 0;
  background: transparent;
  color: var(--am-accent);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  padding: 4px 6px;
  border-radius: 6px;
  white-space: nowrap;
}

.am-text-btn:hover {
  background: var(--am-accent-soft);
}

/* Now Playing Context Card (Level-1 Only) */
.am-nowplaying-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 14px 18px;
  border-radius: 16px;
  border: 1px solid var(--am-border);
  background: var(--am-surface);
  min-width: 0;
  max-width: 100%;
  flex-wrap: wrap;
}

.am-nowplaying-left {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
  flex: 1 1 200px;
}

.am-nowplaying-art {
  width: 54px;
  height: 54px;
  border-radius: 11px;
  object-fit: cover;
  flex-shrink: 0;
  box-shadow: var(--am-cover-shadow);
}

.am-nowplaying-art.fallback {
  background: var(--am-accent-soft);
  color: var(--am-accent);
  display: flex;
  align-items: center;
  justify-content: center;
}

.am-nowplaying-meta {
  min-width: 0;
  flex: 1 1 0%;
}

.am-nowplaying-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 650;
  color: var(--am-accent);
}

.am-nowplaying-title {
  margin-top: 2px;
  font-size: 15px;
  font-weight: 680;
  color: var(--am-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.am-nowplaying-sub {
  margin-top: 1px;
  font-size: 12.2px;
  color: var(--am-fg-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.am-nowplaying-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

@media (max-width: 640px) {
  .am-nowplaying-card {
    padding: 12px 13px;
    gap: 10px;
  }
  .am-nowplaying-art {
    width: 46px;
    height: 46px;
  }
  .am-nowplaying-actions {
    width: 100%;
  }
  .am-nowplaying-actions > * {
    flex: 1 1 0%;
    min-width: 0;
  }
}

/* ============================================================================
   Tab 2 Level-2 & Level-3: Clean Apple Music Editorial Artist / Album Page
   ============================================================================ */
.am-detail-page {
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-width: 100%;
}

.am-breadcrumb-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  min-width: 0;
  max-width: 100%;
}

.am-back-pill {
  height: 32px;
  padding: 0 12px 0 9px;
  border-radius: 999px;
  border: 1px solid var(--am-border);
  background: var(--am-surface);
  color: var(--am-fg);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: 100%;
  cursor: pointer;
  transition:
    background-color 160ms ease,
    border-color 160ms ease,
    transform 130ms var(--am-spring);
}

.am-back-pill svg {
  flex-shrink: 0;
}

.am-back-pill span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.am-back-pill:hover {
  background: var(--am-surface-hover);
  border-color: var(--am-border-strong);
}

.am-back-pill:active {
  transform: scale(0.97);
}

.am-crumb-root {
  height: 32px;
  padding: 0 10px;
  border-radius: 999px;
  border: 0;
  background: transparent;
  color: var(--am-fg-secondary);
  font: inherit;
  font-size: 12.2px;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
}

.am-crumb-root:hover {
  color: var(--am-fg);
  background: var(--am-surface-hover);
}

.am-editorial-hero {
  position: relative;
  display: flex;
  align-items: center;
  gap: 26px;
  padding: 22px 24px;
  border-radius: 20px;
  overflow: hidden;
  background: var(--am-surface);
  border: 1px solid var(--am-hairline);
  min-width: 0;
  max-width: 100%;
}

.am-editorial-glow {
  position: absolute;
  inset: -30%;
  background-size: cover;
  background-position: center;
  filter: blur(56px) saturate(170%);
  opacity: 0.18;
  pointer-events: none;
  z-index: 0;
}

.am-editorial-art {
  position: relative;
  z-index: 1;
  width: 148px;
  height: 148px;
  object-fit: cover;
  flex-shrink: 0;
  box-shadow: var(--am-cover-shadow-hover);
}

.am-editorial-art.artist {
  border-radius: 50%;
}

.am-editorial-art.album {
  border-radius: 16px;
}

.am-editorial-copy {
  position: relative;
  z-index: 1;
  flex: 1;
  min-width: 0;
  max-width: 100%;
}

.am-editorial-eyebrow {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--am-accent);
}

.am-editorial-title {
  margin: 5px 0 7px;
  font-size: 28px;
  font-weight: 780;
  letter-spacing: -0.028em;
  color: var(--am-fg);
  line-height: 1.18;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.am-editorial-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  font-size: 13px;
  font-weight: 520;
  color: var(--am-fg-secondary);
}

.am-author-link {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--am-accent);
  font: inherit;
  font-weight: 620;
  cursor: pointer;
}

.am-author-link:hover {
  text-decoration: underline;
}

.am-editorial-bio {
  margin: 10px 0 0;
  max-width: 780px;
  font-size: 12.6px;
  line-height: 1.58;
  color: var(--am-fg-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
  cursor: pointer;
}

.am-editorial-bio.expanded {
  display: block;
  -webkit-line-clamp: unset;
}

.am-editorial-actions {
  margin-top: 16px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

@media (max-width: 640px) {
  .am-editorial-hero {
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 12px;
    padding: 16px 14px;
    border-radius: 16px;
  }
  .am-editorial-art {
    width: 108px;
    height: 108px;
  }
  .am-editorial-copy {
    width: 100%;
  }
  .am-editorial-title {
    font-size: 20px;
    margin: 4px 0 5px;
  }
  .am-editorial-meta {
    justify-content: center;
    font-size: 12px;
  }
  .am-editorial-actions {
    margin-top: 12px;
    justify-content: center;
    width: 100%;
  }
  .am-editorial-actions > * {
    flex: 1 1 auto;
    min-width: 0;
  }
}

.am-viewport.is-mobile .am-editorial-hero {
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 12px;
  padding: 16px 14px;
  border-radius: 16px;
}
.am-viewport.is-mobile .am-editorial-art {
  width: 108px;
  height: 108px;
}
.am-viewport.is-mobile .am-editorial-copy {
  width: 100%;
}
.am-viewport.is-mobile .am-editorial-title {
  font-size: 20px;
  margin: 4px 0 5px;
}
.am-viewport.is-mobile .am-editorial-meta {
  justify-content: center;
  font-size: 12px;
}
.am-viewport.is-mobile .am-editorial-actions {
  margin-top: 12px;
  justify-content: center;
  width: 100%;
}

.am-album-tracklist,
.am-track-list {
  margin-top: 16px;
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-width: 100%;
}

/* Circular Artist Portrait Shelf */
.am-artist-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: 20px 16px;
}

.am-artist-circle-card {
  border: 0;
  background: transparent;
  padding: 10px 8px;
  border-radius: 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  min-width: 0;
  cursor: pointer;
  color: var(--am-fg);
  font: inherit;
  transition:
    background-color 180ms var(--am-spring),
    transform 200ms var(--am-spring);
}

.am-artist-circle-card:hover {
  background: var(--am-surface-hover);
  transform: translateY(-2px);
}

.am-artist-circle-card img {
  width: 102px;
  height: 102px;
  border-radius: 50%;
  object-fit: cover;
  box-shadow: var(--am-cover-shadow);
  margin-bottom: 10px;
  transition: transform 240ms var(--am-spring);
}

.am-artist-circle-card:hover img {
  transform: scale(1.045);
}

.am-artist-cname {
  width: 100%;
  font-size: 13.5px;
  font-weight: 620;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.am-artist-csub {
  width: 100%;
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--am-fg-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 560px) {
  .am-artist-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px 6px;
  }
  .am-artist-circle-card {
    padding: 8px 4px;
  }
  .am-artist-circle-card img {
    width: 72px;
    height: 72px;
    margin-bottom: 7px;
  }
  .am-artist-cname {
    font-size: 12.5px;
  }
  .am-artist-csub {
    font-size: 11px;
  }
}

.am-viewport.is-xs .am-artist-grid {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px 6px;
}
.am-viewport.is-xs .am-artist-circle-card img {
  width: 72px;
  height: 72px;
}

/* Tab 3: Settings Grouped Card */
.am-settings-panel {
  max-width: 780px;
  min-width: 0;
  border-radius: 16px;
  border: 1px solid var(--am-border);
  background: var(--am-surface);
  padding: 4px 20px;
}

.am-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  min-width: 0;
  padding: 16px 2px;
  border-bottom: 1px solid var(--am-hairline);
}

.am-setting-row > div:first-child {
  flex: 1 1 0%;
  min-width: 0;
}

.am-setting-row.last {
  border-bottom: 0;
}

.am-setting-title {
  font-size: 13.5px;
  font-weight: 590;
  color: var(--am-fg);
}

.am-setting-desc {
  margin-top: 3px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--am-fg-secondary);
  overflow-wrap: anywhere;
}

.am-hub-disclaimer {
  max-width: 780px;
  min-width: 0;
  margin-top: 14px;
  padding: 14px 18px;
  border-radius: 14px;
  border: 1px solid var(--am-border);
  background: var(--am-muted-surface);
}

@media (max-width: 640px) {
  .am-settings-panel {
    padding: 2px 14px;
  }
  .am-setting-row {
    padding: 13px 0;
    gap: 12px;
  }
  .am-hub-disclaimer {
    padding: 12px 14px;
  }
}

.am-hub-disclaimer-title {
  font-size: 12.5px;
  font-weight: 620;
  color: var(--am-fg-secondary);
  margin-bottom: 5px;
}

.am-hub-disclaimer-intro {
  margin: 0;
  font-size: 11.8px;
  line-height: 1.55;
  color: var(--am-fg-muted);
}

.am-hub-disclaimer-list {
  margin: 6px 0 0;
  padding-left: 16px;
  font-size: 11.8px;
  line-height: 1.55;
  color: var(--am-fg-muted);
}

.am-hub-disclaimer-list li + li {
  margin-top: 2px;
}

/* Push Studio Modal Styles */
.am-modal-option-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  min-width: 0;
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--am-muted-surface);
  cursor: pointer;
}

.am-modal-option-row > div:first-child {
  flex: 1 1 0%;
  min-width: 0;
}

.am-push-studio {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  gap: 12px;
  align-items: stretch;
  min-width: 0;
}

.am-push-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.am-push-col-title {
  font-size: 12px;
  font-weight: 620;
  color: var(--am-fg-secondary);
  margin-bottom: 8px;
}

.am-push-arrow {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--am-fg-muted);
  padding-top: 24px;
}

.am-pick-list {
  height: 220px;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  border-radius: 11px;
  border: 1px solid var(--am-border);
  background: var(--am-input-bg);
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

@media (max-width: 580px) {
  .am-push-studio {
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
  .am-push-arrow {
    display: none;
  }
  .am-pick-list {
    height: 148px;
  }
}

.am-pick-item {
  border: 0;
  background: transparent;
  color: var(--am-fg);
  font: inherit;
  text-align: left;
  padding: 8px 10px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  transition: background-color 140ms ease;
}

.am-pick-item:hover {
  background: var(--am-surface-hover);
}

.am-pick-item.selected {
  background: var(--am-accent-soft);
  color: var(--am-accent);
}

.am-pick-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.am-pick-name {
  font-size: 12.5px;
  font-weight: 580;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.am-pick-sub {
  font-size: 11px;
  opacity: 0.75;
  margin-top: 1px;
}

.am-pick-check {
  flex-shrink: 0;
}

.am-pick-empty {
  padding: 32px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--am-fg-muted);
}

/* =========================================================================
   Listening Report & Scrobble Strip (Apple Music Replay × Shadcn)
   ========================================================================= */
.am-scrobble-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  min-width: 0;
  max-width: 100%;
  padding: 13px 16px;
  border-radius: 14px;
  border: 1px solid var(--am-border);
  background: var(--am-surface-solid);
}

.am-scrobble-left {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  min-width: 0;
  flex: 1 1 200px;
}

.am-scrobble-dot {
  width: 9px;
  height: 9px;
  border-radius: 999px;
  margin-top: 5px;
  flex-shrink: 0;
  background: var(--am-fg-muted);
  opacity: 0.45;
  transition: background-color 180ms ease, box-shadow 180ms ease, opacity 180ms ease;
}

.am-scrobble-dot.active {
  background: var(--am-accent);
  opacity: 1;
  box-shadow: 0 0 0 4px var(--am-accent-soft);
}

.am-scrobble-copy {
  min-width: 0;
  flex: 1 1 0%;
}

.am-scrobble-title {
  font-size: 13px;
  font-weight: 610;
  color: var(--am-fg);
}

.am-scrobble-sub {
  margin-top: 2px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--am-fg-secondary);
  overflow-wrap: anywhere;
}

.am-scrobble-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

@media (max-width: 560px) {
  .am-scrobble-strip {
    padding: 11px 13px;
    gap: 10px;
  }
}

.am-replay-bento {
  margin-top: 14px;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  min-width: 0;
  max-width: 100%;
}

@media (max-width: 720px) {
  .am-replay-bento {
    grid-template-columns: minmax(0, 1fr);
  }
}

.am-viewport.is-mobile .am-replay-bento {
  grid-template-columns: minmax(0, 1fr);
}

.am-replay-card {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  padding: 15px 16px;
  border-radius: 14px;
  border: 1px solid var(--am-border);
  background: var(--am-surface-solid);
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), border-color 180ms ease;
}

.am-replay-card.highlight {
  background: linear-gradient(145deg, var(--am-accent-soft), var(--am-surface-solid) 68%);
  border-color: color-mix(in srgb, var(--am-accent) 28%, var(--am-border));
}

.am-replay-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 11.5px;
  font-weight: 590;
  color: var(--am-fg-secondary);
}

.am-replay-card.highlight .am-replay-card-head {
  color: var(--am-accent);
}

.am-replay-value {
  min-width: 0;
  font-size: 21px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--am-fg);
  line-height: 1.2;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.am-replay-meta {
  min-width: 0;
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--am-fg-muted);
  overflow-wrap: anywhere;
}

.am-replay-chart-card {
  margin-top: 14px;
  min-width: 0;
  max-width: 100%;
  overflow-x: clip;
  padding: 15px 16px 13px;
  border-radius: 14px;
  border: 1px solid var(--am-border);
  background: var(--am-surface-solid);
}

.am-replay-chart-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.am-replay-chart-title {
  font-size: 12.5px;
  font-weight: 610;
  color: var(--am-fg);
}

.am-replay-chart-unit {
  font-size: 11px;
  color: var(--am-fg-muted);
}

.am-replay-bars {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: 8px;
  align-items: end;
  width: 100%;
  max-width: 100%;
  min-width: 0;
}

@media (max-width: 560px) {
  .am-replay-chart-card {
    padding: 12px 12px 11px;
  }
  .am-replay-bars {
    gap: 4px;
  }
}

.am-replay-bar-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.am-replay-bar-num {
  font-size: 10px;
  font-weight: 560;
  color: var(--am-fg-secondary);
  white-space: nowrap;
}

.am-replay-bar-track {
  width: 100%;
  max-width: 24px;
  height: 64px;
  border-radius: 7px;
  background: var(--am-surface-hover);
  display: flex;
  align-items: flex-end;
  overflow: hidden;
}

.am-replay-bar-fill {
  width: 100%;
  border-radius: 7px;
  background: var(--am-accent);
  transition: height 280ms cubic-bezier(0.22, 1, 0.36, 1);
}

.am-replay-bar-label {
  font-size: 10px;
  color: var(--am-fg-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.am-profile-cards-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

@media (max-width: 560px) {
  .am-profile-cards-grid {
    grid-template-columns: 1fr;
  }
}

.am-viewport.is-xs .am-profile-cards-grid {
  grid-template-columns: 1fr;
}

.am-profile-archive-card {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--am-border);
  background: var(--am-surface-solid);
  color: var(--am-fg);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 150ms ease, transform 150ms ease;
}

.am-profile-archive-card:hover {
  background: var(--am-surface-hover);
  transform: translateY(-1px);
}

.am-profile-archive-cover {
  width: 42px;
  height: 42px;
  border-radius: 9px;
  object-fit: cover;
  flex-shrink: 0;
  background: var(--am-surface-hover);
}

.am-profile-archive-cover.fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--am-fg-muted);
}

.am-profile-archive-info {
  flex: 1;
  min-width: 0;
}

.am-profile-archive-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--am-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.am-profile-archive-sub {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--am-fg-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.am-profile-archive-arrow {
  color: var(--am-fg-muted);
  flex-shrink: 0;
}

.am-report-list-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
  flex-wrap: wrap;
}

.am-report-detail-head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.am-crumb-sep {
  color: var(--am-fg-muted);
  font-size: 12px;
  user-select: none;
}

.am-editorial-art.fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--am-surface-hover);
  color: var(--am-fg-muted);
  border: 1px solid var(--am-border);
}

.am-editorial-art.favorite-hero {
  background: linear-gradient(145deg, #fa233b 0%, #fb5c74 100%);
  color: #ffffff;
  border-color: transparent;
  box-shadow: 0 18px 40px -14px rgba(250, 35, 59, 0.48);
}

.am-playlist-toolbar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
  flex-wrap: wrap;
  margin-top: 14px;
  margin-bottom: 10px;
}

.am-playlist-filter-box {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 180px;
  min-width: 0;
  max-width: 360px;
  padding: 6px 11px;
  border-radius: 10px;
  border: 1px solid var(--am-border);
  background: var(--am-surface-solid);
  transition: border-color 150ms ease, box-shadow 150ms ease;
}

@media (max-width: 560px) {
  .am-playlist-filter-box {
    max-width: 100%;
  }
}

.am-playlist-filter-box:focus-within {
  border-color: var(--am-accent);
  box-shadow: 0 0 0 3px var(--am-accent-soft);
}

.am-playlist-filter-icon {
  color: var(--am-fg-muted);
  flex-shrink: 0;
}

.am-playlist-filter-input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--am-fg);
  font: inherit;
  font-size: 12.5px;
}

.am-playlist-filter-input::placeholder {
  color: var(--am-fg-muted);
}

.am-playlist-filter-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 999px;
  border: 0;
  background: var(--am-surface-hover);
  color: var(--am-fg-secondary);
  flex-shrink: 0;
  cursor: pointer;
}

.am-playlist-load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px 0 8px;
  min-height: 44px;
}

.am-load-more-status {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.2px;
  color: var(--am-fg-secondary);
}

.am-empty-inline {
  margin-top: 14px;
  padding: 26px 14px;
  border-radius: 14px;
  background: var(--am-muted-surface);
  text-align: center;
  font-size: 12.8px;
  color: var(--am-fg-muted);
}

.am-spin {
  animation: am-spin-kf 0.9s linear infinite;
}

@keyframes am-spin-kf {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.am-sync-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  flex-shrink: 0;
  color: var(--am-fg-secondary);
  background: var(--am-surface-hover);
}

.am-sync-chip-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #22c55e;
  box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.16);
}
</style>
