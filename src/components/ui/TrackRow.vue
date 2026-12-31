<script setup lang="ts">
import { MoreHorizontal, Music, Play } from 'lucide-vue-next'
import type { HubSerializedTrack } from '../../types.js'

defineProps<{
  track: HubSerializedTrack
  index?: number
  showCover?: boolean
}>()

const emit = defineEmits<{
  play: [track: HubSerializedTrack]
  openArtist: [artistMid: string, artistName?: string]
  openAlbum: [albumMid: string, albumTitle?: string, artworkUrl?: string, artistName?: string]
  contextmenu: [event: MouseEvent, track: HubSerializedTrack]
}>()

function formatDuration(ms: number): string {
  if (!ms || ms <= 0) return ''
  const sec = Math.floor(ms / 1000)
  const mm = Math.floor(sec / 60)
  const ss = String(sec % 60).padStart(2, '0')
  return `${mm}:${ss}`
}
</script>

<template>
  <div
    class="am-track-row"
    @click="emit('play', track)"
    @contextmenu.prevent="(e) => emit('contextmenu', e, track)"
  >
    <div v-if="showCover !== false" class="am-track-thumb">
      <img v-if="track.artworkUrl" :src="track.artworkUrl" :alt="track.title" loading="lazy" />
      <div v-else class="am-track-thumb-fallback">
        <Music :size="16" />
      </div>
      <div class="am-track-thumb-overlay">
        <Play :size="14" fill="currentColor" style="margin-left: 1px" />
      </div>
    </div>
    <div v-else class="am-track-num">
      <span class="num-txt">{{ (index ?? 0) + 1 }}</span>
      <Play :size="13" fill="currentColor" class="num-play" />
    </div>

    <div class="am-track-body">
      <div class="am-track-title-line">
        <span class="am-track-name" :title="track.title">{{ track.title }}</span>
        <span v-if="track.vip" class="am-badge gold">VIP</span>
      </div>
      <div class="am-track-sub-line">
        <span
          v-if="track.artists?.[0]?.mid"
          class="am-link"
          @click.stop="emit('openArtist', track.artists[0].mid, track.artists[0].name || track.artist)"
        >
          {{ track.artist }}
        </span>
        <span v-else>{{ track.artist }}</span>

        <template v-if="track.albumTitle">
          <span class="am-dot">·</span>
          <span
            v-if="track.albumMid"
            class="am-link"
            @click.stop="emit('openAlbum', track.albumMid, track.albumTitle, track.artworkUrl, track.artist)"
          >
            {{ track.albumTitle }}
          </span>
          <span v-else>{{ track.albumTitle }}</span>
        </template>
      </div>
    </div>

    <button
      type="button"
      class="am-track-more"
      title="更多操作"
      aria-label="更多操作"
      @click.stop="(e) => emit('contextmenu', e, track)"
    >
      <MoreHorizontal :size="14.5" />
    </button>

    <span class="am-track-time">{{ formatDuration(track.durationMs) }}</span>
  </div>
</template>

<style scoped>
.am-track-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 7px 10px;
  border-radius: 10px;
  cursor: pointer;
  min-width: 0;
  max-width: 100%;
  transition:
    background-color 160ms var(--am-spring),
    transform 120ms var(--am-spring);
}

.am-track-row::after {
  content: '';
  position: absolute;
  left: 66px;
  right: 10px;
  bottom: 0;
  height: 1px;
  background: var(--am-hairline);
  pointer-events: none;
}

.am-track-row:hover {
  background: var(--am-surface-hover);
}

.am-track-row:active {
  transform: scale(0.992);
}

.am-track-thumb {
  position: relative;
  width: 44px;
  height: 44px;
  border-radius: 8px;
  overflow: hidden;
  flex-shrink: 0;
  background: var(--am-muted-surface);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.14);
}

.am-track-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.am-track-thumb-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--am-fg-muted);
}

.am-track-thumb-overlay {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.44);
  color: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition: opacity 160ms ease;
}

.am-track-row:hover .am-track-thumb-overlay {
  opacity: 1;
}

.am-track-num {
  width: 26px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12.5px;
  color: var(--am-fg-muted);
  font-variant-numeric: tabular-nums;
}

.am-track-num .num-play {
  display: none;
  color: var(--am-accent);
}

.am-track-row:hover .am-track-num .num-txt {
  display: none;
}

.am-track-row:hover .am-track-num .num-play {
  display: block;
}

.am-track-body {
  flex: 1;
  min-width: 0;
  contain: inline-size;
}

.am-track-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.am-track-name {
  font-size: 13.5px;
  font-weight: 540;
  color: var(--am-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.am-track-sub-line {
  margin-top: 2px;
  font-size: 12px;
  color: var(--am-fg-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.am-dot {
  margin: 0 4px;
  opacity: 0.6;
}

.am-link:hover {
  color: var(--am-fg);
  text-decoration: underline;
}

.am-track-more {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 0;
  background: transparent;
  color: var(--am-fg-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  opacity: 0;
  transition:
    opacity 140ms ease,
    background-color 140ms ease,
    color 140ms ease;
}

.am-track-row:hover .am-track-more,
.am-track-row:focus-within .am-track-more {
  opacity: 1;
}

.am-track-more:hover {
  background: var(--am-muted-surface);
  color: var(--am-fg);
}

.am-track-time {
  font-size: 12px;
  color: var(--am-fg-muted);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
  padding-left: 4px;
}

@media (hover: none), (pointer: coarse), (max-width: 680px) {
  .am-track-more {
    opacity: 0.86;
    width: 32px;
    height: 32px;
  }
}

@media (max-width: 520px) {
  .am-track-row {
    gap: 9px;
    padding: 6px 6px;
  }
  .am-track-row::after {
    left: 55px;
    right: 6px;
  }
  .am-track-thumb {
    width: 40px;
    height: 40px;
  }
  .am-track-time {
    font-size: 11.5px;
    padding-left: 0;
  }
}
</style>
