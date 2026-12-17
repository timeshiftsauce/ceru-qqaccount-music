<script setup lang="ts">
import '../styles/apple-shadcn.css'
import { computed, onMounted, ref, watch } from 'vue'
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Check,
  ChevronRight,
  Clock3,
  Disc3,
  Heart,
  Link2,
  Mic2,
  Music2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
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
  QqPlaylistSummary,
} from '../types.js'
import UiTabs from '../components/ui/UiTabs.vue'
import UiButton from '../components/ui/UiButton.vue'
import UiSwitch from '../components/ui/UiSwitch.vue'
import UiModal from '../components/ui/UiModal.vue'
import ArtworkCard from '../components/ui/ArtworkCard.vue'
import TrackRow from '../components/ui/TrackRow.vue'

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
}>('hub.state')
const refreshReportAction = useAction('hub.refreshReport')
const loadProfileCardAction = useAction<{ cardId?: string; clear?: boolean }>('hub.loadProfileCard')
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
const searchArtistsAlbums = useAction<{ query: string }>('hub.searchArtistsAlbums')
const exploreArtist = useAction<{ singerMid: string }>('hub.exploreArtist')
const exploreAlbum = useAction<{ albumMid: string }>('hub.exploreAlbum')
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
const stopRadioAction = useAction<{ restore: boolean }>('radio.stop')
const updateSettingsAction = useAction<Partial<PluginRuntimeSettings>>('hub.updateSettings')

const viewportRef = ref<HTMLElement | null>(null)
const currentTab = ref<'library' | 'report' | 'explore' | 'settings'>('library')
const exploreTransitionName = ref<'am-nav-push' | 'am-nav-pop'>('am-nav-push')
const libraryFilter = ref<'all' | 'owned' | 'collected'>('all')
const reportTrackSegment = ref<'recent' | 'day' | 'week' | 'month'>('recent')
const reportRefreshing = ref(false)
const searchQuery = ref('')
const bioExpanded = ref(false)
const busy = ref(false)
const syncingLikes = ref(false)
const banner = ref<{ kind: 'ok' | 'err'; text: string } | null>(null)
const previousArtistMidBeforeAlbum = ref<string>('')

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
  if (rep.activeProfileDetail) return rep.activeProfileDetail.tracks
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

async function ensureReportLoaded(force = false) {
  if (!state.value?.signedIn || reportRefreshing.value) return
  if (!force && state.value?.listeningReport?.loaded) return
  reportRefreshing.value = true
  try {
    await refreshReportAction()
  } catch (err) {
    banner.value = {
      kind: 'err',
      text: err instanceof Error ? err.message : String(err),
    }
  } finally {
    reportRefreshing.value = false
  }
}

function handleOpenProfileCard(cardId: string) {
  void runTask(() => loadProfileCardAction({ cardId }))
}

function handleClearProfileCard() {
  void runTask(() => loadProfileCardAction({ clear: true }))
}

/**
 * Distinct stage key inside `explore` so Vue `<Transition mode="out-in" @before-enter>`
 * smoothly animates between Level-1 (Explore Home / Search), Level-2 (Artist), and Level-3 (Album),
 * and ALWAYS resets `viewportRef.scrollTop = 0` before the incoming sub-page paints!
 */
const exploreStageKey = computed(() => {
  if (state.value?.albumDetail) {
    return `album:${state.value.albumDetail.album.mid || state.value.albumDetail.album.title}`
  }
  if (state.value?.artistDetail) {
    return `artist:${state.value.artistDetail.artist.mid || state.value.artistDetail.artist.name}`
  }
  if (state.value?.searchResults) {
    return `search:${state.value.searchResults.keyword}`
  }
  return 'explore:home'
})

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

function buildSingerCover(mid: string): string {
  return `https://y.gtimg.cn/music/photo_new/T001R300x300M000${mid}.jpg`
}

function resetViewportScroll() {
  const el = viewportRef.value
  if (!el) return
  el.scrollTop = 0
}

async function runTask(fn: () => Promise<any>, okText?: string) {
  if (busy.value) return
  busy.value = true
  banner.value = null
  try {
    const res = await fn()
    if (okText) {
      banner.value = { kind: 'ok', text: okText }
    } else if (res?.message) {
      banner.value = { kind: 'ok', text: String(res.message) }
    }
  } catch (err) {
    banner.value = {
      kind: 'err',
      text: err instanceof Error ? err.message : String(err),
    }
  } finally {
    busy.value = false
  }
}

function handleTabSelect(nextTab: string) {
  if (!['library', 'report', 'explore', 'settings'].includes(nextTab)) return
  const target = nextTab as 'library' | 'report' | 'explore' | 'settings'
  if (currentTab.value === target && target === 'explore' && (state.value?.artistDetail || state.value?.albumDetail)) {
    // Clicking the active "歌手与专辑" tab again while inside a sub-page pops back to Explore Home!
    resetExploreToHome()
    return
  }
  currentTab.value = target
  if (target === 'report') {
    void ensureReportLoaded(false)
  }
}

function resetExploreToHome() {
  exploreTransitionName.value = 'am-nav-pop'
  searchQuery.value = ''
  bioExpanded.value = false
  previousArtistMidBeforeAlbum.value = ''
  void runTask(() => loadHubState({ activeTab: 'explore', resetExplore: true }))
}

watch(
  () => state.value?.openSeq,
  (seq) => {
    if (!seq) return
    const nextTab = state.value?.activeTab
    if (nextTab && ['library', 'report', 'explore', 'settings'].includes(nextTab)) {
      currentTab.value = nextTab
      resetViewportScroll()
      if (nextTab === 'report') {
        void ensureReportLoaded(false)
      }
    }
  },
)

function handleSearchSubmit() {
  const q = searchQuery.value.trim()
  if (!q) return
  exploreTransitionName.value = 'am-nav-push'
  previousArtistMidBeforeAlbum.value = ''
  bioExpanded.value = false
  void runTask(() => searchArtistsAlbums({ query: q }))
}

function openArtist(singerMidOrName: string, direction: 'push' | 'pop' = 'push') {
  const key = singerMidOrName.trim()
  if (!key) return
  exploreTransitionName.value = direction === 'pop' ? 'am-nav-pop' : 'am-nav-push'
  bioExpanded.value = false
  currentTab.value = 'explore'
  previousArtistMidBeforeAlbum.value = ''
  void runTask(() => exploreArtist({ singerMid: key }))
}

function openAlbum(albumMid: string, fromArtistMid?: string) {
  const key = albumMid.trim()
  if (!key) return
  exploreTransitionName.value = 'am-nav-push'
  bioExpanded.value = false
  currentTab.value = 'explore'
  previousArtistMidBeforeAlbum.value =
    fromArtistMid || state.value?.artistDetail?.artist?.mid || ''
  void runTask(() => exploreAlbum({ albumMid: key }))
}

function backFromAlbum() {
  const targetArtist =
    previousArtistMidBeforeAlbum.value || state.value?.albumDetail?.album?.artistMid || ''
  if (targetArtist) {
    openArtist(targetArtist, 'pop')
  } else {
    resetExploreToHome()
  }
}

function playTrackFromList(list: HubSerializedTrack[], selected?: HubSerializedTrack) {
  if (!list.length) return
  void runTask(() =>
    playTracksAction({
      refs: list.map((t) => t.ref),
      selectedRef: (selected || list[0]).ref,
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
  })
}

async function openPushModalDialog() {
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
  banner.value = null
  try {
    const res: any = await syncFavoritesAction({ removeStale: removeStaleLikes.value })
    showSyncLikesModal.value = false
    if (res?.message) banner.value = { kind: 'ok', text: String(res.message) }
  } catch (err) {
    banner.value = { kind: 'err', text: err instanceof Error ? err.message : String(err) }
  } finally {
    syncingLikes.value = false
  }
}

async function handleConfirmPushToQq() {
  const localItem = (state.value?.localPlaylists || []).find(
    (p) => p.id === selectedLocalId.value,
  )
  if (!localItem) {
    banner.value = { kind: 'err', text: '请先在左侧选择一个要推送的澜音歌单' }
    return
  }

  await runTask(async () => {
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
    showPushModal.value = false
    return res
  })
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
    pendingDeletePlaylist.value = null
    return res
  }, `已删除歌单「${target.name}」`)
}

function toggleSetting(patch: Partial<PluginRuntimeSettings>) {
  void runTask(() => updateSettingsAction(patch))
}

onMounted(async () => {
  try {
    const res: any = await loadHubState()
    if (res?.activeTab && ['library', 'report', 'explore', 'settings'].includes(res.activeTab)) {
      currentTab.value = res.activeTab
      if (res.activeTab === 'report') {
        void ensureReportLoaded(false)
      }
    } else if (!res?.signedIn) {
      currentTab.value = 'explore'
    }
  } catch {
    // Non-fatal
  }
})
</script>

<template>
  <div ref="viewportRef" class="am-viewport" :data-theme="theme">
    <!-- Frosted Glass Sticky Header -->
    <header class="am-hub-sticky">
      <div class="am-hub-sticky-inner">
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
                {{ state.signedIn ? state.account?.nickname : 'QQ音乐' }}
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
            </div>
            <span class="am-profile-sub">
              {{
                state.signedIn
                  ? `音乐号 ${state.account?.uin}`
                  : '右上角账号菜单登录可同步歌单与会员曲库'
              }}
            </span>
          </div>
        </div>

        <div class="am-hub-nav-right">
          <button
            v-if="state.radio?.active"
            type="button"
            class="am-live-radio-pill"
            title="点击退出漫游并还原原队列"
            @click="runTask(() => stopRadioAction({ restore: true }))"
          >
            <span class="am-eq"><span /><span /><span /><span /></span>
            <span>漫游中 · 退出还原</span>
            <RotateCcw :size="12" />
          </button>

          <UiTabs
            :model-value="currentTab"
            :options="navTabs"
            @update:model-value="handleTabSelect"
          />

          <UiButton
            variant="ghost"
            size="icon"
            :loading="busy"
            title="刷新数据"
            @click="runTask(() => loadHubState({ activeTab: currentTab }))"
          >
            <RefreshCw v-if="!busy" :size="14.5" />
          </UiButton>
        </div>
      </div>
    </header>

    <div class="am-page-inner">
      <!-- Feedback Banner -->
      <Transition name="am-fade-slide">
        <div v-if="banner" class="am-toast-bar" :class="banner.kind">
          <span>{{ banner.text }}</span>
          <button type="button" class="am-toast-close" @click="banner = null">
            <X :size="14" />
          </button>
        </div>
      </Transition>

      <Transition name="am-fade-slide" mode="out-in" @before-enter="resetViewportScroll">
        <!-- ================================================================
             TAB 1: 我的曲库 (Visual Apple Music Playlist Library + Clean Actions)
             ================================================================ -->
        <section v-if="currentTab === 'library'" key="library" class="am-tab-body">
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
                @click="openPushModalDialog"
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
              show-import
              :show-delete="Boolean(pl.owned && !pl.isFavoriteDir && pl.dirId)"
              @open="openQqPlaylistInHost(pl)"
              @import="runTask(() => pullPlaylistAction({ playlistId: pl.id, name: pl.name }))"
              @delete="pendingDeletePlaylist = pl"
            />
          </div>

          <div v-else-if="state.signedIn" class="am-empty-box">
            <Music2 :size="36" />
            <h3>暂无匹配的歌单</h3>
            <p>你可以新建一个 QQ音乐自建歌单，或通过歌单链接一键导入</p>
            <div style="display: flex; gap: 10px; margin-top: 6px">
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
            <h3>连接你的 QQ音乐个人曲库</h3>
            <p>
              点击澜音右上角账号菜单添加「QQ音乐账号」（支持手机 QQ、微信扫码及 Cookie），即可在此浏览并双向同步你的「我喜欢」与全部歌单。
            </p>
            <div style="display: flex; gap: 10px; margin-top: 6px">
              <UiButton variant="primary" size="md" pill @click="openImportDialog()">
                <Link2 :size="14" />
                <span>免登录导入公开歌单链接</span>
              </UiButton>
              <UiButton variant="secondary" size="md" pill @click="currentTab = 'explore'">
                <Mic2 :size="14" />
                <span>浏览热门歌手与专辑</span>
              </UiButton>
            </div>
          </div>
        </section>

        <!-- ================================================================
             TAB 2: 歌手与专辑 (True Level-1 Explore -> Level-2 Artist -> Level-3 Album
             with Directional Push/Pop Animation & Guaranteed Top-of-Page Scroll Reset!)
             ================================================================ -->
        <section v-else-if="currentTab === 'explore'" key="explore" class="am-tab-body">
          <Transition
            :name="exploreTransitionName"
            mode="out-in"
            @before-enter="resetViewportScroll"
          >
            <!-- LEVEL 3 / 2B: Dedicated Album Detail Secondary Page (Clean, Zero Top Clutter!) -->
            <div
              v-if="state.albumDetail"
              :key="exploreStageKey"
              class="am-detail-page"
            >
              <nav class="am-breadcrumb-bar">
                <button type="button" class="am-back-pill" @click="backFromAlbum">
                  <ArrowLeft :size="14.5" />
                  <span>
                    {{
                      previousArtistMidBeforeAlbum || state.albumDetail.album.artistMid
                        ? state.albumDetail.album.artistName || '歌手主页'
                        : '歌手与专辑'
                    }}
                  </span>
                </button>
                <button
                  v-if="previousArtistMidBeforeAlbum || state.albumDetail.album.artistMid"
                  type="button"
                  class="am-crumb-root"
                  @click="resetExploreToHome"
                >
                  歌手与专辑
                </button>
              </nav>

              <div class="am-editorial-hero">
                <div
                  v-if="state.albumDetail.album.artworkUrl"
                  class="am-editorial-glow"
                  :style="{ backgroundImage: `url(${state.albumDetail.album.artworkUrl})` }"
                />
                <img
                  v-if="state.albumDetail.album.artworkUrl"
                  :src="state.albumDetail.album.artworkUrl"
                  class="am-editorial-art album"
                  alt=""
                />
                <div class="am-editorial-copy">
                  <span class="am-editorial-eyebrow">ALBUM · 专辑</span>
                  <h1 class="am-editorial-title">{{ state.albumDetail.album.title }}</h1>
                  <div class="am-editorial-meta">
                    <button
                      v-if="state.albumDetail.album.artistMid"
                      type="button"
                      class="am-author-link"
                      @click="openArtist(state.albumDetail.album.artistMid!, 'pop')"
                    >
                      {{ state.albumDetail.album.artistName }}
                    </button>
                    <span v-else>{{ state.albumDetail.album.artistName }}</span>
                    <span v-if="state.albumDetail.album.releaseDate">
                      · {{ state.albumDetail.album.releaseDate }}
                    </span>
                    <span>· {{ state.albumDetail.tracks.length }} 首歌曲</span>
                  </div>
                  <p
                    v-if="state.albumDetail.album.description"
                    class="am-editorial-bio"
                    :class="{ expanded: bioExpanded }"
                    @click="bioExpanded = !bioExpanded"
                  >
                    {{ state.albumDetail.album.description }}
                  </p>
                  <div class="am-editorial-actions">
                    <UiButton
                      variant="primary"
                      size="md"
                      pill
                      @click="playTrackFromList(state.albumDetail.tracks)"
                    >
                      <Play :size="14" fill="currentColor" />
                      <span>播放整张专辑</span>
                    </UiButton>
                  </div>
                </div>
              </div>

              <div class="am-album-tracklist">
                <TrackRow
                  v-for="(track, idx) in state.albumDetail.tracks"
                  :key="track.id"
                  :track="track"
                  :index="idx"
                  :show-cover="false"
                  @play="(t) => playTrackFromList(state.albumDetail!.tracks, t)"
                  @open-artist="(mid) => openArtist(mid, 'push')"
                />
              </div>
            </div>

            <!-- LEVEL 2A: Dedicated Artist Detail Secondary Page (Clean, Zero Top Clutter!) -->
            <div
              v-else-if="state.artistDetail"
              :key="exploreStageKey"
              class="am-detail-page"
            >
              <nav class="am-breadcrumb-bar">
                <button type="button" class="am-back-pill" @click="resetExploreToHome">
                  <ArrowLeft :size="14.5" />
                  <span>歌手与专辑</span>
                </button>
              </nav>

              <div class="am-editorial-hero">
                <div
                  v-if="state.artistDetail.artist.avatarUrl"
                  class="am-editorial-glow"
                  :style="{ backgroundImage: `url(${state.artistDetail.artist.avatarUrl})` }"
                />
                <img
                  v-if="state.artistDetail.artist.avatarUrl"
                  :src="state.artistDetail.artist.avatarUrl"
                  class="am-editorial-art artist"
                  alt=""
                />
                <div class="am-editorial-copy">
                  <span class="am-editorial-eyebrow">ARTIST · 歌手</span>
                  <h1 class="am-editorial-title">{{ state.artistDetail.artist.name }}</h1>
                  <div class="am-editorial-meta">
                    <span>
                      {{ state.artistDetail.artist.songCount || state.artistDetail.topTracks.length }} 首单曲
                    </span>
                    <span v-if="state.artistDetail.artist.albumCount">
                      · {{ state.artistDetail.artist.albumCount }} 张专辑
                    </span>
                  </div>
                  <p
                    v-if="state.artistDetail.artist.description"
                    class="am-editorial-bio"
                    :class="{ expanded: bioExpanded }"
                    title="点击展开或收起简介"
                    @click="bioExpanded = !bioExpanded"
                  >
                    {{ state.artistDetail.artist.description }}
                  </p>
                  <div class="am-editorial-actions">
                    <UiButton
                      variant="primary"
                      size="md"
                      pill
                      @click="playTrackFromList(state.artistDetail.topTracks)"
                    >
                      <Play :size="14" fill="currentColor" />
                      <span>播放热门单曲</span>
                    </UiButton>
                  </div>
                </div>
              </div>

              <!-- Artist Top Songs (2-Column Apple Music Grid) -->
              <div v-if="state.artistDetail.topTracks.length" class="am-section">
                <div class="am-section-head">
                  <h3 class="am-section-title">热门单曲</h3>
                </div>
                <div class="am-tracks-two-col">
                  <TrackRow
                    v-for="(track, idx) in state.artistDetail.topTracks.slice(0, 16)"
                    :key="track.id"
                    :track="track"
                    :index="idx"
                    @play="(t) => playTrackFromList(state.artistDetail!.topTracks, t)"
                    @open-album="(albMid) => openAlbum(albMid, state.artistDetail!.artist.mid)"
                  />
                </div>
              </div>

              <!-- Artist Albums Shelf -->
              <div v-if="state.artistDetail.albums?.length" class="am-section">
                <div class="am-section-head">
                  <h3 class="am-section-title">代表专辑</h3>
                </div>
                <div class="am-cover-grid">
                  <ArtworkCard
                    v-for="alb in state.artistDetail.albums"
                    :key="alb.mid"
                    :title="alb.title"
                    :subtitle="alb.releaseDate || state.artistDetail.artist.name"
                    :artwork-url="alb.artworkUrl"
                    @open="openAlbum(alb.mid, state.artistDetail.artist.mid)"
                  />
                </div>
              </div>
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
                      @click="openArtist(ar.mid, 'push')"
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
                      @open="openAlbum(al.mid)"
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
                          'push',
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
                      @click="openAlbum(state.currentPlaying.albumMid)"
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
                      @click="openArtist(ar.mid, 'push')"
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
          <!-- Live Scrobble Sync Strip -->
          <div class="am-scrobble-strip">
            <div class="am-scrobble-left">
              <span
                class="am-scrobble-dot"
                :class="{ active: state.settings?.syncListeningHistory ?? true }"
              />
              <div class="am-scrobble-copy">
                <div class="am-scrobble-title">
                  {{
                    (state.settings?.syncListeningHistory ?? true)
                      ? '听歌记录与时长实时回传已开启'
                      : '听歌记录与时长回传已暂停'
                  }}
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
                    播放、暂停或切歌时自动向 QQ音乐云端同步听歌状态与有效时长（实时计入今日时长与音力值，画像趋势按日汇总）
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
          <div v-if="!state.signedIn" class="am-empty-card" style="margin-top: 16px">
            <div class="am-empty-icon">
              <BarChart3 :size="24" />
            </div>
            <div class="am-empty-title">登录 QQ音乐查看听歌报告与时长</div>
            <div class="am-empty-desc">
              请从澜音右上角账号菜单登录 QQ音乐账号，即可实时同步听歌时长、浏览音力值与专属听歌报告。
            </div>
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

            <!-- Official Expandable Listening Archive Cards (if upstream provides them) -->
            <div
              v-if="
                state.listeningReport?.profileCards?.length &&
                !state.listeningReport?.activeProfileDetail
              "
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
                  @click="handleOpenProfileCard(card.id)"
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

            <!-- Active Profile Card Detail OR Cloud Footprint & Top Tracks -->
            <div class="am-section" style="margin-top: 22px">
              <template v-if="state.listeningReport?.activeProfileDetail">
                <div class="am-report-list-toolbar">
                  <div class="am-report-detail-head">
                    <button
                      type="button"
                      class="am-back-pill"
                      @click="handleClearProfileCard"
                    >
                      <ArrowLeft :size="14" />
                      <span>返回报告</span>
                    </button>
                    <div>
                      <h3 class="am-section-title">
                        {{ state.listeningReport.activeProfileDetail.title }}
                      </h3>
                      <span
                        v-if="state.listeningReport.activeProfileDetail.subtitle"
                        class="am-section-sub"
                      >
                        {{ state.listeningReport.activeProfileDetail.subtitle }}
                      </span>
                    </div>
                  </div>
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
              </template>

              <template v-else>
                <div class="am-report-list-toolbar">
                  <UiTabs
                    :model-value="reportTrackSegment"
                    :options="reportSegmentTabs"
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
              </template>

              <div v-if="activeReportTracks.length" class="am-track-list" style="margin-top: 12px">
                <TrackRow
                  v-for="(track, idx) in activeReportTracks"
                  :key="track.id"
                  :track="track"
                  :index="idx"
                  @play="playTrackFromList(activeReportTracks, track)"
                  @open-artist="(mid: string) => openArtist(mid, 'push')"
                  @open-album="(mid: string) => openAlbum(mid)"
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
  </div>
</template>

<style scoped>
/* Sticky Frosted Top Bar */
.am-hub-sticky {
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--am-header-glass);
  backdrop-filter: blur(22px) saturate(180%);
  -webkit-backdrop-filter: blur(22px) saturate(180%);
  border-bottom: 1px solid var(--am-hairline);
}

.am-hub-sticky-inner {
  width: 100%;
  padding: 13px 2rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

@media (max-width: 780px) {
  .am-hub-sticky-inner {
    padding: 12px 18px;
  }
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
}

.am-profile-name {
  font-size: 14.5px;
  font-weight: 670;
  letter-spacing: -0.01em;
  color: var(--am-fg);
}

.am-profile-sub {
  font-size: 11.5px;
  color: var(--am-fg-secondary);
  margin-top: 1px;
}

.am-hub-nav-right {
  display: flex;
  align-items: center;
  gap: 10px;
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
  cursor: pointer;
  transition: transform 140ms var(--am-spring);
}

.am-live-radio-pill:hover {
  transform: scale(1.02);
}

.am-toast-bar {
  margin-top: 14px;
  padding: 10px 14px;
  border-radius: 10px;
  font-size: 12.5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.am-toast-bar.ok {
  background: var(--am-accent-soft);
  color: var(--am-accent);
}

.am-toast-bar.err {
  background: var(--am-danger-soft);
  color: var(--am-danger);
}

.am-toast-close {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 2px;
  display: flex;
}

.am-tab-body {
  padding-top: 18px;
}

/* Tab 1: My Library Toolbar */
.am-library-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 20px;
  flex-wrap: wrap;
}

.am-filter-pills {
  display: flex;
  align-items: center;
  gap: 6px;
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
  flex-wrap: wrap;
}

.am-empty-box {
  margin-top: 28px;
  padding: 52px 24px;
  border-radius: 18px;
  border: 1px dashed var(--am-border-strong);
  background: var(--am-surface);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  color: var(--am-fg-secondary);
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
}

.am-spotlight-capsule {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  max-width: 520px;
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
}

.am-text-btn:hover {
  background: var(--am-accent-soft);
}

/* Now Playing Context Card (Level-1 Only) */
.am-nowplaying-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 18px;
  border-radius: 16px;
  border: 1px solid var(--am-border);
  background: var(--am-surface);
  flex-wrap: wrap;
}

.am-nowplaying-left {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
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

/* ============================================================================
   Tab 2 Level-2 & Level-3: Clean Apple Music Editorial Artist / Album Page
   ============================================================================ */
.am-detail-page {
  display: flex;
  flex-direction: column;
}

.am-breadcrumb-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 14px;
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
  cursor: pointer;
  transition:
    background-color 160ms ease,
    border-color 160ms ease,
    transform 130ms var(--am-spring);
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
  gap: 28px;
  padding: 22px 24px;
  border-radius: 20px;
  overflow: hidden;
  background: var(--am-surface);
  border: 1px solid var(--am-hairline);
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

@media (max-width: 640px) {
  .am-editorial-hero {
    flex-direction: column;
    align-items: flex-start;
    gap: 18px;
  }
}

.am-editorial-art {
  position: relative;
  z-index: 1;
  width: 152px;
  height: 152px;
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
}

.am-editorial-eyebrow {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--am-accent);
}

.am-editorial-title {
  margin: 5px 0 7px;
  font-size: 30px;
  font-weight: 780;
  letter-spacing: -0.028em;
  color: var(--am-fg);
  line-height: 1.18;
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
  gap: 10px;
}

.am-album-tracklist {
  margin-top: 20px;
  display: flex;
  flex-direction: column;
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
  font-size: 13.5px;
  font-weight: 620;
}

.am-artist-csub {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--am-fg-secondary);
}

/* Tab 3: Settings Grouped Card */
.am-settings-panel {
  max-width: 780px;
  border-radius: 16px;
  border: 1px solid var(--am-border);
  background: var(--am-surface);
  padding: 4px 20px;
}

.am-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 16px 2px;
  border-bottom: 1px solid var(--am-hairline);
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
}

/* Push Studio Modal Styles */
.am-modal-option-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--am-muted-surface);
  cursor: pointer;
}

.am-push-studio {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  gap: 12px;
  align-items: stretch;
}

@media (max-width: 580px) {
  .am-push-studio {
    grid-template-columns: minmax(0, 1fr);
  }
  .am-push-arrow {
    display: none;
  }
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
  border-radius: 11px;
  border: 1px solid var(--am-border);
  background: var(--am-input-bg);
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 3px;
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
  gap: 16px;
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
}

.am-scrobble-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.am-replay-bento {
  margin-top: 14px;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

@media (max-width: 580px) {
  .am-replay-bento {
    grid-template-columns: 1fr;
  }
}

.am-replay-card {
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
  font-size: 11.5px;
  font-weight: 590;
  color: var(--am-fg-secondary);
}

.am-replay-card.highlight .am-replay-card-head {
  color: var(--am-accent);
}

.am-replay-value {
  font-size: 21px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--am-fg);
  line-height: 1.2;
}

.am-replay-meta {
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--am-fg-muted);
}

.am-replay-chart-card {
  margin-top: 14px;
  padding: 15px 16px 13px;
  border-radius: 14px;
  border: 1px solid var(--am-border);
  background: var(--am-surface-solid);
}

.am-replay-chart-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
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
}

.am-replay-bar-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.am-replay-bar-num {
  font-size: 10.5px;
  font-weight: 560;
  color: var(--am-fg-secondary);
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
  font-size: 10.5px;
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

.am-profile-archive-card {
  display: flex;
  align-items: center;
  gap: 11px;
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
  gap: 12px;
  flex-wrap: wrap;
}

.am-report-detail-head {
  display: flex;
  align-items: center;
  gap: 12px;
}
</style>
