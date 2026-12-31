<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Download, Heart, Loader2, MoreHorizontal, Music2, Play, Trash2 } from 'lucide-vue-next'

const props = defineProps<{
  title: string
  subtitle?: string
  artworkUrl?: string
  badge?: string
  favoriteCard?: boolean
  showImport?: boolean
  showDelete?: boolean
  separatePlayAction?: boolean
  playLoading?: boolean
  showMenuButton?: boolean
}>()

const emit = defineEmits<{
  open: []
  play: []
  import: []
  delete: []
  contextmenu: [event: MouseEvent]
  prefetch: []
}>()

const imgRef = ref<HTMLImageElement | null>(null)
const imgLoaded = ref(false)
const imgError = ref(false)
let prefetchTimer: ReturnType<typeof setTimeout> | null = null

function syncCachedImgLoaded() {
  const el = imgRef.value
  if (el && el.complete && el.naturalWidth > 0) {
    imgLoaded.value = true
  }
}

watch(
  () => props.artworkUrl,
  () => {
    imgLoaded.value = false
    imgError.value = false
    void nextTick(syncCachedImgLoaded)
  },
)

function onPointerEnter() {
  if (prefetchTimer) clearTimeout(prefetchTimer)
  prefetchTimer = setTimeout(() => {
    prefetchTimer = null
    emit('prefetch')
  }, 110)
}

function onPointerLeave() {
  if (prefetchTimer) {
    clearTimeout(prefetchTimer)
    prefetchTimer = null
  }
}

onMounted(() => {
  syncCachedImgLoaded()
})

onBeforeUnmount(() => {
  onPointerLeave()
})

function handlePlayClick() {
  if (props.separatePlayAction) {
    emit('play')
  } else {
    emit('open')
  }
}
</script>

<template>
  <article
    class="am-art-card"
    @click="emit('open')"
    @contextmenu.prevent="(e) => emit('contextmenu', e)"
    @pointerenter="onPointerEnter"
    @pointerleave="onPointerLeave"
  >
    <div class="am-art-frame" :class="{ favorite: favoriteCard }">
      <img
        v-if="artworkUrl && !imgError"
        ref="imgRef"
        :src="artworkUrl"
        :alt="title"
        loading="lazy"
        class="am-art-img"
        :class="{ loaded: imgLoaded }"
        @load="imgLoaded = true"
        @error="imgError = true"
      />
      <div v-else class="am-art-fallback">
        <Heart v-if="favoriteCard" :size="36" fill="currentColor" />
        <Music2 v-else :size="34" />
      </div>

      <span v-if="badge" class="am-art-badge">{{ badge }}</span>

      <div v-if="showMenuButton || showImport || showDelete" class="am-art-top-actions" @click.stop>
        <button
          v-if="showMenuButton"
          type="button"
          class="am-art-mini-btn"
          title="更多操作"
          aria-label="更多操作"
          @click="(e) => emit('contextmenu', e)"
        >
          <MoreHorizontal :size="14" />
        </button>
        <template v-else>
          <button
            v-if="showImport"
            type="button"
            class="am-art-mini-btn"
            title="同步/导入到澜音本地歌单"
            @click="emit('import')"
          >
            <Download :size="13" />
          </button>
          <button
            v-if="showDelete"
            type="button"
            class="am-art-mini-btn danger"
            title="删除此自建歌单"
            @click="emit('delete')"
          >
            <Trash2 :size="13" />
          </button>
        </template>
      </div>

      <button
        type="button"
        class="am-art-play"
        :aria-label="separatePlayAction ? '播放歌单' : '打开'"
        :title="separatePlayAction ? '直接播放此歌单' : '打开'"
        @click.stop="handlePlayClick"
      >
        <Loader2 v-if="playLoading" :size="15" class="am-spin" />
        <Play v-else :size="16" fill="currentColor" style="margin-left: 1.5px" />
      </button>
    </div>

    <div class="am-art-meta">
      <div class="am-art-title" :title="title">{{ title }}</div>
      <div v-if="subtitle" class="am-art-sub" :title="subtitle">{{ subtitle }}</div>
    </div>
  </article>
</template>

<style scoped>
.am-art-card {
  display: flex;
  flex-direction: column;
  gap: 9px;
  cursor: pointer;
  min-width: 0;
}

.am-art-frame {
  position: relative;
  width: 100%;
  aspect-ratio: 1 / 1;
  border-radius: 13px;
  overflow: hidden;
  background: var(--am-muted-surface);
  box-shadow: var(--am-cover-shadow);
  transition:
    transform 260ms var(--am-spring),
    box-shadow 260ms var(--am-spring);
}

.am-art-frame::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 13px;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.09);
  pointer-events: none;
}

.am-art-frame.favorite {
  background: linear-gradient(140deg, #f43f5e 0%, #e11d48 52%, #9f1239 100%);
}

.am-art-card:hover .am-art-frame {
  transform: translateY(-2px);
  box-shadow: var(--am-cover-shadow-hover);
}

.am-art-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  transform: scale(1.01);
  transition:
    opacity 260ms ease,
    transform 340ms var(--am-spring);
}

.am-art-img.loaded {
  opacity: 1;
  transform: scale(1);
}

.am-art-card:hover .am-art-img.loaded {
  transform: scale(1.045);
}

.am-art-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--am-fg-muted);
}

.am-art-frame.favorite .am-art-fallback {
  color: rgba(255, 255, 255, 0.94);
}

.am-art-badge {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 3px 7px;
  border-radius: 999px;
  background: rgba(15, 15, 18, 0.56);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: rgba(255, 255, 255, 0.95);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
}

.am-art-top-actions {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  gap: 5px;
  opacity: 0;
  transform: translateY(-3px);
  transition:
    opacity 190ms var(--am-spring),
    transform 190ms var(--am-spring);
}

.am-art-card:hover .am-art-top-actions,
.am-art-card:focus-within .am-art-top-actions {
  opacity: 1;
  transform: translateY(0);
}

.am-art-mini-btn {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 0;
  background: rgba(18, 18, 22, 0.62);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition:
    transform 150ms var(--am-spring),
    background-color 150ms ease;
}

.am-art-mini-btn:hover {
  transform: scale(1.08);
  background: rgba(18, 18, 22, 0.85);
}

.am-art-mini-btn.danger:hover {
  background: #e11d48;
}

.am-art-play {
  position: absolute;
  left: 10px;
  bottom: 10px;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 0;
  background: rgba(255, 255, 255, 0.24);
  backdrop-filter: blur(16px) saturate(180%);
  -webkit-backdrop-filter: blur(16px) saturate(180%);
  color: #ffffff;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.28);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0;
  transform: scale(0.86);
  transition:
    opacity 200ms var(--am-spring),
    transform 200ms var(--am-spring),
    background-color 160ms ease;
}

.am-art-card:hover .am-art-play,
.am-art-card:focus-within .am-art-play {
  opacity: 1;
  transform: scale(1);
}

.am-art-play:hover {
  background: var(--am-accent);
  transform: scale(1.07) !important;
}

.am-spin {
  animation: amSpin 0.8s linear infinite;
}

@keyframes amSpin {
  to {
    transform: rotate(360deg);
  }
}

.am-art-meta {
  min-width: 0;
  padding: 0 2px;
}

.am-art-title {
  font-size: 13.5px;
  font-weight: 580;
  line-height: 1.35;
  color: var(--am-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.am-art-sub {
  margin-top: 2px;
  font-size: 12px;
  color: var(--am-fg-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (hover: none), (pointer: coarse), (max-width: 680px) {
  .am-art-top-actions {
    opacity: 1;
    transform: translateY(0);
  }
  .am-art-play {
    opacity: 1;
    transform: scale(1);
    width: 32px;
    height: 32px;
    left: 8px;
    bottom: 8px;
  }
}
</style>
