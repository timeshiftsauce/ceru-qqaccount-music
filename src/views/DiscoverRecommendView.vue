<script setup lang="ts">
import '../styles/apple-shadcn.css'
import { computed, markRaw, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  ChevronDown,
  ChevronUp,
  Compass,
  Copy,
  Disc3,
  ExternalLink,
  Heart,
  ListPlus,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Sparkles,
  UserRound,
} from 'lucide-vue-next'
import { useAction, useView, useViewState } from '@shiqianjiang/ceru-plugin-sdk/vue'
import type { JsonObject } from '@shiqianjiang/ceru-plugin-sdk'
import type {
  DiscoverSerializedPlaylist,
  DiscoverViewState,
  HubSerializedTrack,
} from '../types.js'
import UiTabs from '../components/ui/UiTabs.vue'
import UiButton from '../components/ui/UiButton.vue'
import UiContextMenu, {
  type UiContextMenuHeader,
  type UiContextMenuItem,
} from '../components/ui/UiContextMenu.vue'
import ArtworkCard from '../components/ui/ArtworkCard.vue'
import TrackRow from '../components/ui/TrackRow.vue'
import { toCompactTrackRef, toPlainJson } from '../utils/plain.js'

const theme = useView().theme
const isIsolatedFrame = typeof window !== 'undefined' && window.self !== window.top
const state = useViewState<DiscoverViewState & JsonObject>()

const loadRecommendState = useAction('recommend.state')
const refreshAllAction = useAction('recommend.refresh')
const refreshRadarAction = useAction('recommend.radarRefresh')
const playAction = useAction<{ refs: any[]; ref?: any }>('play')
const openPlaylistAction = useAction<{
  ref: any
  title?: string
  cover?: string
  author?: string
  trackCount?: number
  description?: string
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
const importPlaylistCardAction = useAction<{ ref: any }>('playlist.import.card')
const likeQqTrackAction = useAction<
  { songMid: string; liked?: boolean; songId?: number; songType?: number },
  { ok: boolean; liked: boolean; message: string }
>('track.likeQq')
const startRadioAction = useAction<{
  mode: 'guess' | 'current'
  seedMid?: string
  seedSongId?: number
  seedTitle?: string
}>('radio.start')
const stopRadioAction = useAction<{ restore: boolean }>('radio.stop')
const openHubAction = useAction<{
  tab?: string
  pendingExploreTarget?: {
    kind: 'artist' | 'album'
    mid: string
    name?: string
    title?: string
    artistName?: string
    artworkUrl?: string
  }
}>('hub.open')
const toastAction = useAction<{ level?: 'info' | 'success' | 'warning' | 'error'; message: string }>(
  'ui.toast',
)
const openReloginAction = useAction('auth.openRelogin')

const activeTrackShelf = ref<'daily' | 'radar' | 'new'>('daily')
const showAllTracks = ref(false)
const loadingInitial = ref(false)
const refreshingAll = ref(false)
const refreshingRadar = ref(false)
const radioBusy = ref(false)
const reloginBusy = ref(false)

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

const trackShelfTabs = computed(() => {
  const tabs = []
  if ((state.value?.dailyTracks?.length || 0) > 0) {
    tabs.push({
      value: 'daily',
      label: state.value?.signedIn ? '今日私享' : '热门精选',
      badge: state.value.dailyTracks.length,
    })
  }
  if ((state.value?.radarTracks?.length || 0) > 0) {
    tabs.push({
      value: 'radar',
      label: '听歌雷达',
      badge: state.value.radarTracks.length,
    })
  }
  if ((state.value?.newTracks?.length || 0) > 0) {
    tabs.push({
      value: 'new',
      label: '新歌首发',
      badge: state.value.newTracks.length,
    })
  }
  return tabs.length
    ? tabs
    : [
        { value: 'daily', label: '精选推荐' },
        { value: 'radar', label: '听歌雷达' },
        { value: 'new', label: '新歌首发' },
      ]
})

const currentShelfTracks = computed<HubSerializedTrack[]>(() => {
  const s = state.value
  if (!s) return []
  if (activeTrackShelf.value === 'daily' && s.dailyTracks?.length) return s.dailyTracks
  if (activeTrackShelf.value === 'radar' && s.radarTracks?.length) return s.radarTracks
  if (activeTrackShelf.value === 'new' && s.newTracks?.length) return s.newTracks
  return s.dailyTracks?.length
    ? s.dailyTracks
    : s.radarTracks?.length
      ? s.radarTracks
      : s.newTracks || []
})

const visibleTracks = computed(() =>
  showAllTracks.value ? currentShelfTracks.value : currentShelfTracks.value.slice(0, 12),
)

const dailyCollageCovers = computed(() => {
  const pool =
    state.value?.dailyTracks?.length
      ? state.value.dailyTracks
      : state.value?.newTracks || []
  const urls: string[] = []
  for (const t of pool) {
    if (t.artworkUrl && !urls.includes(t.artworkUrl)) {
      urls.push(t.artworkUrl)
      if (urls.length === 4) break
    }
  }
  return urls
})

const radarHeroCover = computed(() => {
  return state.value?.radarTracks?.find((t) => t.artworkUrl)?.artworkUrl || ''
})

async function handleRefreshAll() {
  if (refreshingAll.value) return
  refreshingAll.value = true
  try {
    await refreshAllAction()
  } catch (err) {
    notify('error', err)
  } finally {
    refreshingAll.value = false
  }
}

async function handleRefreshRadar() {
  if (refreshingRadar.value) return
  refreshingRadar.value = true
  try {
    await refreshRadarAction()
    activeTrackShelf.value = 'radar'
  } catch (err) {
    notify('error', err)
  } finally {
    refreshingRadar.value = false
  }
}

function playTrackList(list: HubSerializedTrack[], selected?: HubSerializedTrack) {
  if (!list.length) return
  const target = selected || list[0]
  void playAction({
    refs: list.map((t) => toCompactTrackRef(t.ref, t.title, t.artist)),
    ref: toCompactTrackRef(target.ref, target.title, target.artist),
  }).catch((err) => notify('error', err))
}

async function toggleRadio(mode: 'guess' | 'current' = 'guess') {
  if (radioBusy.value) return
  radioBusy.value = true
  try {
    if (state.value?.radio?.active && mode === 'guess') {
      await stopRadioAction({ restore: true })
    } else {
      await startRadioAction({ mode })
    }
  } catch (err) {
    notify('error', err)
  } finally {
    radioBusy.value = false
  }
}

async function stopAndRestoreRadio() {
  if (radioBusy.value) return
  radioBusy.value = true
  try {
    await stopRadioAction({ restore: true })
  } catch (err) {
    notify('error', err)
  } finally {
    radioBusy.value = false
  }
}

function openPlaylist(pl: DiscoverSerializedPlaylist) {
  void openPlaylistAction({
    ref: toPlainJson(pl.ref),
    title: pl.title,
    cover: pl.artworkUrl,
    author: pl.author,
    trackCount: pl.trackCount,
    description: pl.description,
  }).catch((err) => notify('error', err))
}

function importPlaylist(pl: DiscoverSerializedPlaylist) {
  void importPlaylistCardAction({ ref: toPlainJson(pl.ref) }).catch((err) => notify('error', err))
}

const playingPlaylistId = ref<string | null>(null)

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

function handlePrefetchPlaylist(pl: DiscoverSerializedPlaylist) {
  void prefetchPlaylistAction({ ref: toPlainJson(pl.ref), id: pl.id }).catch(() => undefined)
}

async function handleDirectPlayPlaylist(pl: DiscoverSerializedPlaylist) {
  if (playingPlaylistId.value) return
  playingPlaylistId.value = pl.id
  try {
    const res = (await playPlaylistAction({ ref: toPlainJson(pl.ref), id: pl.id })) as {
      ok?: boolean
      count?: number
    } | null
    notify(
      'success',
      res?.count ? `已开始播放「${pl.title}」(${res.count} 首)` : `已开始播放「${pl.title}」`,
    )
  } catch (err) {
    notify('error', err)
  } finally {
    if (playingPlaylistId.value === pl.id) {
      playingPlaylistId.value = null
    }
  }
}

function openPlaylistMenu(e: MouseEvent, pl: DiscoverSerializedPlaylist) {
  const shareId = String(pl.ref?.id || pl.id).replace(/^dir:/, '')
  const shareUrl = `https://y.qq.com/n/ryqq/playlist/${encodeURIComponent(shareId)}`
  ctxMenu.value = {
    open: true,
    x: e.clientX,
    y: e.clientY,
    header: {
      title: pl.title,
      subtitle: pl.author || (pl.trackCount ? `${pl.trackCount} 首曲目` : 'QQ音乐推荐歌单'),
      coverUrl: pl.artworkUrl || undefined,
    },
    items: [
      { id: 'play', label: '立即播放歌单', icon: markRaw(Play) },
      { id: 'open', label: '打开歌单详情', icon: markRaw(ExternalLink) },
      { id: 'import', label: '导入到澜音本地歌单', icon: markRaw(ListPlus), dividerBefore: true },
      { id: 'copy', label: '复制歌单链接', icon: markRaw(Copy), dividerBefore: true },
    ],
    handlers: {
      play: () => handleDirectPlayPlaylist(pl),
      open: () => openPlaylist(pl),
      import: () => importPlaylist(pl),
      copy: () => copyTextSafe(shareUrl, '歌单链接'),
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
      play: async () => {
        try {
          await playAction({
            refs: list.map((item) => toCompactTrackRef(item.ref, item.title, item.artist)),
            ref: toCompactTrackRef(track.ref, track.title, track.artist),
          })
        } catch (err) {
          notify('error', err)
        }
      },
      radio: async () => {
        try {
          const snap = (await startRadioAction({
            mode: 'current',
            seedMid: String(track.id || ''),
            ...(typeof track.songId === 'number' && track.songId > 0
              ? { seedSongId: track.songId }
              : {}),
            seedTitle: String(track.title || ''),
          })) as { seedTitle?: string } | null
          notify('success', `已围绕「${snap?.seedTitle || track.title}」开启相似漫游`)
        } catch (err) {
          notify('error', err || '开启相似漫游失败')
        }
      },
      like: async () => {
        try {
          await likeQqTrackAction({
            songMid: track.id,
            liked: true,
            songId: track.songId,
          })
        } catch (err) {
          notify('error', err || '收藏到 QQ音乐失败')
        }
      },
      artist: () => {
        if (primaryArtist?.mid) {
          jumpToArtist(primaryArtist.mid, primaryArtist.name)
        }
      },
      album: () => {
        if (track.albumMid) {
          jumpToAlbum(track.albumMid, track.albumTitle, track.artworkUrl, track.artist)
        }
      },
      copy: () => copyTextSafe(shareUrl, '歌曲链接'),
    },
  }
}

function jumpToArtist(artistMid: string, artistName?: string) {
  if (!artistMid) return
  void openHubAction({
    tab: 'explore',
    pendingExploreTarget: {
      kind: 'artist',
      mid: artistMid,
      name: artistName,
    },
  }).catch((err) => notify('error', err))
}

function jumpToAlbum(
  albumMid: string,
  albumTitle?: string,
  artworkUrl?: string,
  artistName?: string,
) {
  if (!albumMid) return
  void openHubAction({
    tab: 'explore',
    pendingExploreTarget: {
      kind: 'album',
      mid: albumMid,
      title: albumTitle,
      artworkUrl,
      artistName,
    },
  }).catch((err) => notify('error', err))
}

const viewportRef = ref<HTMLElement | null>(null)
const containerWidth = ref(960)
const isMobileLayout = computed(() => containerWidth.value > 0 && containerWidth.value <= 680)
const isCompactMobile = computed(() => containerWidth.value > 0 && containerWidth.value <= 520)
let savedScrollTop = 0
let isViewportVisible = true
let isProgrammaticScroll = false
let viewportResizeObserver: ResizeObserver | null = null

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

function handleViewportScroll() {
  closeCtxMenu()
  if (isProgrammaticScroll) return
  const el = viewportRef.value
  if (!el || !isViewportVisible || el.clientHeight <= 0) return
  savedScrollTop = el.scrollTop
}

onMounted(async () => {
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
      const wasVisible = isViewportVisible
      isViewportVisible = nowVisible
      if (!wasVisible && nowVisible && savedScrollTop > 0) {
        setViewportScrollInstant(savedScrollTop)
      }
    })
    viewportResizeObserver.observe(viewportRef.value)
  }

  if (!state.value?.loaded) {
    loadingInitial.value = true
  }
  try {
    await loadRecommendState()
    if (!state.value?.dailyTracks?.length && state.value?.radarTracks?.length) {
      activeTrackShelf.value = 'radar'
    }
  } catch (err) {
    notify('error', err)
  } finally {
    loadingInitial.value = false
  }
})

onBeforeUnmount(() => {
  if (viewportResizeObserver) {
    viewportResizeObserver.disconnect()
    viewportResizeObserver = null
  }
})
</script>

<template>
  <div
    ref="viewportRef"
    class="am-viewport"
    :class="{
      'am-home-bleed': !isIsolatedFrame,
      'is-mobile': isMobileLayout,
      'is-xs': isCompactMobile,
    }"
    :data-theme="theme"
    @scroll="handleViewportScroll"
  >
    <div class="am-page-inner" :style="isIsolatedFrame ? { paddingInline: '4px' } : undefined">
      <!-- Expired Session Prompt Bar -->
      <div v-if="state.authExpired && !state.signedIn" class="am-expired-strip">
        <div class="am-expired-copy">
          <strong>
            QQ音乐账号{{
              state.authExpiredAccountName ? `「${state.authExpiredAccountName}」` : ''
            }}登录已过期
          </strong>
          <span>续期令牌已失效，重新登录后即可恢复今日私享 30 首与会员高音质曲库</span>
        </div>
        <UiButton
          variant="primary"
          size="sm"
          pill
          :loading="reloginBusy"
          @click="handleOpenRelogin"
        >
          <span>重新登录 QQ音乐</span>
        </UiButton>
      </div>

      <!-- Subtle Editorial Subheader -->
      <div class="am-discover-topbar">
        <div class="am-discover-greeting">
          <span class="am-greeting-title">精选电台与私享</span>
          <span class="am-section-sub">
            {{
              state.signedIn
                ? `为 ${state.nickname || '你'} 实时定制`
                : state.authExpired
                  ? '当前处于访客模式，点击上方按钮可一键恢复登录'
                  : '登录右上角 QQ音乐账号可解锁专属每日 30 首'
            }}
          </span>
        </div>
        <UiButton
          variant="ghost"
          size="sm"
          :loading="refreshingAll"
          title="刷新全部推荐"
          @click="handleRefreshAll"
        >
          <RefreshCw v-if="!refreshingAll" :size="13.5" />
          <span>刷新</span>
        </UiButton>
      </div>

      <!-- Loading Skeleton -->
      <div v-if="loadingInitial && !state.loaded" class="am-skeleton-grid">
        <div v-for="n in 3" :key="n" class="am-skeleton-station" />
      </div>

      <!-- Apple Music Editorial Station Hero Cards (3-Column) -->
      <section v-else class="am-station-grid">
        <!-- Card 1: Daily 30 -->
        <article
          class="am-station-card daily"
          @click="
            playTrackList(
              state.dailyTracks?.length ? state.dailyTracks : currentShelfTracks,
            )
          "
        >
          <div class="am-station-top">
            <div>
              <div class="am-station-eyebrow">
                <Sparkles :size="12" />
                <span>{{ state.signedIn ? 'DAILY PICKS · 每日更新' : 'FEATURED MIX' }}</span>
              </div>
              <h3 class="am-station-name">
                {{ state.signedIn ? '今日私享 30 首' : '热门精选曲目' }}
              </h3>
              <p class="am-station-caption">
                {{
                  state.signedIn
                    ? '贴合你的近期听歌口味，一键畅听'
                    : `精选 ${currentShelfTracks.length || 20} 首当下流行热歌`
                }}
              </p>
            </div>

            <div v-if="dailyCollageCovers.length >= 4" class="am-mosaic">
              <img v-for="(url, idx) in dailyCollageCovers" :key="idx" :src="url" alt="" />
            </div>
            <div v-else-if="dailyCollageCovers[0]" class="am-single-art">
              <img :src="dailyCollageCovers[0]" alt="" />
            </div>
          </div>

          <div class="am-station-foot">
            <span class="am-station-meta">
              {{ (state.dailyTracks?.length || currentShelfTracks.length || 0) }} 首单曲
            </span>
            <button type="button" class="am-station-play" aria-label="播放今日私享">
              <Play :size="16" fill="currentColor" style="margin-left: 1.5px" />
            </button>
          </div>
        </article>

        <!-- Card 2: Personal Continuation Radio -->
        <article
          class="am-station-card radio"
          :class="{ live: state.radio?.active }"
          @click="toggleRadio('guess')"
        >
          <div class="am-station-top">
            <div>
              <div class="am-station-eyebrow">
                <span v-if="state.radio?.active" class="am-eq">
                  <span /><span /><span /><span />
                </span>
                <Radio v-else :size="12" />
                <span>{{ state.radio?.active ? 'ON AIR · 正在漫游' : 'PERSONAL STATION' }}</span>
              </div>
              <h3 class="am-station-name">私人漫游电台</h3>
              <p class="am-station-caption">
                <template v-if="state.radio?.active">
                  {{
                    state.radio.mode === 'current' && state.radio.seedTitle
                      ? `基于《${state.radio.seedTitle}》漫游 · 已续 ${state.radio.totalAppended} 首`
                      : `猜你喜欢无限续播 · 已续 ${state.radio.totalAppended} 首`
                  }}
                </template>
                <template v-else>
                  队尾自动无感续歌，退出一键恢复原播放队列
                </template>
              </p>
            </div>
          </div>

          <div class="am-station-foot" @click.stop>
            <button
              v-if="!state.radio?.active"
              type="button"
              class="am-station-chip"
              :disabled="radioBusy"
              @click="toggleRadio('current')"
            >
              按当前歌曲相似漫游
            </button>
            <button
              v-else
              type="button"
              class="am-station-chip"
              :disabled="radioBusy"
              @click="stopAndRestoreRadio"
            >
              <RotateCcw :size="12" />
              <span>退出并还原队列</span>
            </button>

            <button
              type="button"
              class="am-station-play"
              :disabled="radioBusy"
              :aria-label="state.radio?.active ? '退出漫游' : '开启私人漫游'"
              @click="toggleRadio('guess')"
            >
              <RotateCcw v-if="state.radio?.active" :size="15" />
              <Play v-else :size="16" fill="currentColor" style="margin-left: 1.5px" />
            </button>
          </div>
        </article>

        <!-- Card 3: Listening Radar -->
        <article
          class="am-station-card radar"
          @click="playTrackList(state.radarTracks?.length ? state.radarTracks : currentShelfTracks)"
        >
          <div class="am-station-top">
            <div>
              <div class="am-station-eyebrow">
                <Compass :size="12" />
                <span>DISCOVERY RADAR</span>
              </div>
              <h3 class="am-station-name">{{ state.radarTitle || '听歌雷达' }}</h3>
              <p class="am-station-caption">从熟悉旋律出发，挖掘潜在宝藏单曲</p>
            </div>

            <div v-if="radarHeroCover" class="am-single-art">
              <img :src="radarHeroCover" alt="" />
            </div>
          </div>

          <div class="am-station-foot" @click.stop>
            <button
              type="button"
              class="am-station-chip"
              :disabled="refreshingRadar"
              @click="handleRefreshRadar"
            >
              <RefreshCw :size="12" :class="{ 'am-spin': refreshingRadar }" />
              <span>换一批雷达</span>
            </button>

            <button
              type="button"
              class="am-station-play"
              aria-label="播放听歌雷达"
              @click="
                playTrackList(state.radarTracks?.length ? state.radarTracks : currentShelfTracks)
              "
            >
              <Play :size="16" fill="currentColor" style="margin-left: 1.5px" />
            </button>
          </div>
        </article>
      </section>

      <!-- Shelf 2: Recommended Playlists (Apple Music Square Cover Grid) -->
      <section v-if="state.playlists?.length" class="am-section">
        <div class="am-section-head">
          <h2 class="am-section-title">
            {{ state.signedIn ? '为你推荐歌单' : '精选歌单' }}
          </h2>
        </div>

        <div class="am-cover-grid">
          <ArtworkCard
            v-for="pl in state.playlists.slice(0, 12)"
            :key="pl.id"
            :title="pl.title"
            :subtitle="pl.subtitle"
            :artwork-url="pl.artworkUrl"
            :badge="pl.trackCount ? `${pl.trackCount} 首` : undefined"
            show-import
            separate-play-action
            :play-loading="playingPlaylistId === pl.id"
            show-menu-button
            @open="openPlaylist(pl)"
            @play="handleDirectPlayPlaylist(pl)"
            @prefetch="handlePrefetchPlaylist(pl)"
            @import="importPlaylist(pl)"
            @contextmenu="(e) => openPlaylistMenu(e, pl)"
          />
        </div>
      </section>

      <!-- Shelf 3: 2-Column Apple Music Quick-Pick Track Grid -->
      <section v-if="currentShelfTracks.length" class="am-section">
        <div class="am-section-head">
          <div class="am-shelf-left">
            <h2 class="am-section-title">精选单曲</h2>
            <UiTabs
              v-if="trackShelfTabs.length > 1"
              v-model="activeTrackShelf"
              :options="trackShelfTabs"
              size="sm"
              @update:model-value="showAllTracks = false"
            />
          </div>

          <div class="am-shelf-right">
            <UiButton
              v-if="currentShelfTracks.length > 12"
              variant="ghost"
              size="sm"
              @click="showAllTracks = !showAllTracks"
            >
              <span>{{ showAllTracks ? '收起' : `展开全部 ${currentShelfTracks.length} 首` }}</span>
              <ChevronUp v-if="showAllTracks" :size="14" />
              <ChevronDown v-else :size="14" />
            </UiButton>
            <UiButton
              variant="secondary"
              size="sm"
              pill
              @click="playTrackList(currentShelfTracks)"
            >
              <Play :size="12.5" fill="currentColor" />
              <span>播放全部</span>
            </UiButton>
          </div>
        </div>

        <Transition name="am-fade-slide" mode="out-in">
          <div :key="activeTrackShelf" class="am-tracks-two-col">
            <TrackRow
              v-for="(track, idx) in visibleTracks"
              :key="track.id"
              :track="track"
              :index="idx"
              @play="(t) => playTrackList(currentShelfTracks, t)"
              @open-artist="jumpToArtist"
              @open-album="jumpToAlbum"
              @contextmenu="(e, t) => openTrackMenu(e, t, currentShelfTracks)"
            />
          </div>
        </Transition>
      </section>
    </div>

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
.am-expired-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  margin-bottom: 14px;
  padding: 12px 16px;
  border-radius: 14px;
  border: 1px solid color-mix(in srgb, var(--am-gold) 36%, var(--am-border));
  background: var(--am-gold-soft);
}

.am-expired-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.am-expired-copy strong {
  font-size: 13.5px;
  font-weight: 650;
  color: var(--am-fg);
}

.am-expired-copy span {
  font-size: 12px;
  color: var(--am-fg-secondary);
}

.am-discover-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.am-discover-greeting {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}

.am-greeting-title {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--am-fg);
}

.am-skeleton-grid,
.am-station-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}

@media (max-width: 960px) {
  .am-skeleton-grid,
  .am-station-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.am-skeleton-station {
  height: 168px;
  border-radius: 16px;
  background: var(--am-muted-surface);
  animation: pulse 1.5s ease-in-out infinite;
}

@keyframes pulse {
  0%,
  100% {
    opacity: 0.55;
  }
  50% {
    opacity: 0.9;
  }
}

/* Apple Music Editorial Station Cards */
.am-station-card {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-height: 170px;
  padding: 18px 18px 15px;
  border-radius: 16px;
  color: #ffffff;
  overflow: hidden;
  cursor: pointer;
  box-shadow: var(--am-cover-shadow);
  transition:
    transform 240ms var(--am-spring),
    box-shadow 240ms var(--am-spring);
}

.am-station-card::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 16px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18);
  pointer-events: none;
}

.am-station-card:hover {
  transform: translateY(-2.5px);
  box-shadow: var(--am-cover-shadow-hover);
}

.am-station-card:active {
  transform: scale(0.988);
}

.am-station-card.daily {
  background: linear-gradient(135deg, #0f766e 0%, #115e59 48%, #134e4a 100%);
}

.am-station-card.radio {
  background: linear-gradient(135deg, #be123c 0%, #9f1239 52%, #4c0519 100%);
}

.am-station-card.radio.live {
  background: linear-gradient(135deg, #e11d48 0%, #be123c 55%, #881337 100%);
}

.am-station-card.radar {
  background: linear-gradient(135deg, #1d4ed8 0%, #1e40af 52%, #172554 100%);
}

.am-station-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  min-width: 0;
}

.am-station-top > div:first-child {
  flex: 1 1 0%;
  min-width: 0;
}

.am-station-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: rgba(255, 255, 255, 0.76);
}

.am-station-name {
  margin: 6px 0 4px;
  font-size: 19px;
  font-weight: 730;
  letter-spacing: -0.022em;
  line-height: 1.25;
}

.am-station-caption {
  margin: 0;
  font-size: 12.2px;
  line-height: 1.45;
  color: rgba(255, 255, 255, 0.8);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.am-mosaic {
  width: 68px;
  height: 68px;
  border-radius: 11px;
  overflow: hidden;
  flex-shrink: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
  grid-template-rows: 1fr 1fr;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.32);
}

.am-mosaic img,
.am-single-art img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.am-single-art {
  width: 68px;
  height: 68px;
  border-radius: 11px;
  overflow: hidden;
  flex-shrink: 0;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.32);
}

.am-station-foot {
  margin-top: 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

.am-station-meta {
  font-size: 11.5px;
  font-weight: 560;
  color: rgba(255, 255, 255, 0.78);
}

.am-station-chip {
  height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: #ffffff;
  font: inherit;
  font-size: 11.5px;
  font-weight: 580;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 160ms ease,
    transform 130ms var(--am-spring);
}

.am-station-chip:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.25);
}

.am-station-chip:active:not(:disabled) {
  transform: scale(0.96);
}

.am-station-play {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 0;
  background: rgba(255, 255, 255, 0.24);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: pointer;
  transition:
    transform 180ms var(--am-spring),
    background-color 160ms ease;
}

.am-station-card:hover .am-station-play {
  background: rgba(255, 255, 255, 0.34);
  transform: scale(1.06);
}

.am-shelf-left,
.am-shelf-right {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  max-width: 100%;
  flex-wrap: wrap;
}

@media (max-width: 560px) {
  .am-station-grid,
  .am-skeleton-grid {
    gap: 12px;
  }
  .am-station-card {
    min-height: 150px;
    padding: 15px 15px 13px;
  }
  .am-station-name {
    font-size: 17.5px;
  }
  .am-mosaic,
  .am-single-art {
    width: 56px;
    height: 56px;
  }
}
</style>
