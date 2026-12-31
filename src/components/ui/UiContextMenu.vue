<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Component } from 'vue'
import { Heart, Music2 } from 'lucide-vue-next'

export interface UiContextMenuItem {
  id: string
  label: string
  icon?: Component
  danger?: boolean
  disabled?: boolean
  dividerBefore?: boolean
}

export interface UiContextMenuHeader {
  title: string
  subtitle?: string
  coverUrl?: string
  favorite?: boolean
}

const props = defineProps<{
  open: boolean
  x: number
  y: number
  header?: UiContextMenuHeader
  items: UiContextMenuItem[]
}>()

const emit = defineEmits<{
  close: []
  select: [id: string]
}>()

const backdropRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
const posLeft = ref(12)
const posTop = ref(12)

async function updatePosition() {
  if (!props.open) return
  posLeft.value = Math.max(8, props.x)
  posTop.value = Math.max(8, props.y)
  await nextTick()
  const backdrop = backdropRef.value
  const panel = panelRef.value
  if (!backdrop || !panel) return
  const bRect = backdrop.getBoundingClientRect()
  const pRect = panel.getBoundingClientRect()
  const localX = props.x - bRect.left
  const localY = props.y - bRect.top
  const maxLeft = Math.max(8, bRect.width - pRect.width - 8)
  const maxTop = Math.max(8, bRect.height - pRect.height - 8)
  posLeft.value = Math.max(8, Math.min(localX, maxLeft))
  posTop.value = Math.max(8, Math.min(localY, maxTop))
}

watch(
  () => [props.open, props.x, props.y, props.items.length],
  () => {
    void updatePosition()
  },
  { immediate: true },
)

function onKeydown(e: KeyboardEvent) {
  if (props.open && e.key === 'Escape') {
    emit('close')
  }
}

function onWindowBlur() {
  if (props.open) {
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('blur', onWindowBlur)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('blur', onWindowBlur)
})

function handleSelect(item: UiContextMenuItem) {
  if (item.disabled) return
  emit('select', item.id)
  emit('close')
}
</script>

<template>
  <Transition name="ui-ctx-pop">
    <div
      v-if="open"
      ref="backdropRef"
      class="ui-ctx-backdrop"
      @click.self="emit('close')"
      @contextmenu.prevent.self="emit('close')"
    >
      <div
        ref="panelRef"
        class="ui-ctx-panel"
        role="menu"
        :style="{ left: `${posLeft}px`, top: `${posTop}px` }"
        @contextmenu.prevent
      >
        <div v-if="header" class="ui-ctx-header">
          <div class="ui-ctx-thumb" :class="{ favorite: header.favorite }">
            <img v-if="header.coverUrl" :src="header.coverUrl" :alt="header.title" />
            <Heart v-else-if="header.favorite" :size="15" fill="currentColor" />
            <Music2 v-else :size="15" />
          </div>
          <div class="ui-ctx-head-copy">
            <div class="ui-ctx-head-title" :title="header.title">{{ header.title }}</div>
            <div v-if="header.subtitle" class="ui-ctx-head-sub" :title="header.subtitle">
              {{ header.subtitle }}
            </div>
          </div>
        </div>

        <div class="ui-ctx-list">
          <template v-for="item in items" :key="item.id">
            <div v-if="item.dividerBefore" class="ui-ctx-divider" />
            <button
              type="button"
              role="menuitem"
              class="ui-ctx-item"
              :class="{ danger: item.danger, disabled: item.disabled }"
              :disabled="item.disabled"
              @click="handleSelect(item)"
            >
              <component :is="item.icon" v-if="item.icon" :size="14" class="ui-ctx-ico" />
              <span class="ui-ctx-label">{{ item.label }}</span>
            </button>
          </template>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.ui-ctx-backdrop {
  position: fixed;
  inset: 0;
  z-index: 120;
  background: transparent;
}

.ui-ctx-panel {
  position: absolute;
  min-width: 214px;
  max-width: 272px;
  padding: 6px;
  border-radius: 13px;
  border: 1px solid var(--am-border-strong);
  background: var(--am-header-glass);
  backdrop-filter: blur(26px) saturate(190%);
  -webkit-backdrop-filter: blur(26px) saturate(190%);
  box-shadow: var(--am-modal-shadow);
  color: var(--am-fg);
  transform-origin: top left;
}

.ui-ctx-header {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 6px 8px 8px;
  margin-bottom: 4px;
  border-bottom: 1px solid var(--am-hairline);
}

.ui-ctx-thumb {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  overflow: hidden;
  flex-shrink: 0;
  background: var(--am-muted-surface);
  color: var(--am-fg-muted);
  display: flex;
  align-items: center;
  justify-content: center;
}

.ui-ctx-thumb.favorite {
  background: linear-gradient(140deg, #f43f5e 0%, #e11d48 52%, #9f1239 100%);
  color: #ffffff;
}

.ui-ctx-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.ui-ctx-head-copy {
  flex: 1;
  min-width: 0;
}

.ui-ctx-head-title {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--am-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ui-ctx-head-sub {
  margin-top: 1px;
  font-size: 11px;
  color: var(--am-fg-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ui-ctx-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.ui-ctx-divider {
  height: 1px;
  margin: 4px 6px;
  background: var(--am-hairline);
}

.ui-ctx-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7.5px 9px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--am-fg);
  font: inherit;
  font-size: 12.5px;
  font-weight: 510;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 120ms ease,
    color 120ms ease;
}

.ui-ctx-item:hover:not(.disabled) {
  background: var(--am-surface-hover);
}

.ui-ctx-item.danger {
  color: var(--am-danger);
}

.ui-ctx-item.danger:hover:not(.disabled) {
  background: var(--am-danger-soft);
}

.ui-ctx-item.disabled {
  opacity: 0.45;
  cursor: default;
}

.ui-ctx-ico {
  flex-shrink: 0;
  opacity: 0.88;
}

.ui-ctx-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ui-ctx-pop-enter-active,
.ui-ctx-pop-leave-active {
  transition: opacity 130ms var(--am-spring);
}

.ui-ctx-pop-enter-active .ui-ctx-panel,
.ui-ctx-pop-leave-active .ui-ctx-panel {
  transition:
    transform 140ms var(--am-spring),
    opacity 130ms var(--am-spring);
}

.ui-ctx-pop-enter-from,
.ui-ctx-pop-leave-to {
  opacity: 0;
}

.ui-ctx-pop-enter-from .ui-ctx-panel,
.ui-ctx-pop-leave-to .ui-ctx-panel {
  opacity: 0;
  transform: scale(0.95) translateY(-3px);
}

@media (max-width: 560px) {
  .ui-ctx-backdrop {
    background: var(--am-backdrop);
  }
  .ui-ctx-panel {
    left: 12px !important;
    right: 12px !important;
    top: auto !important;
    bottom: calc(12px + env(safe-area-inset-bottom, 0px)) !important;
    min-width: 0;
    max-width: none;
    width: auto;
    max-height: min(74vh, 74dvh);
    overflow-y: auto;
    padding: 8px;
    border-radius: 16px;
    transform-origin: bottom center;
  }
  .ui-ctx-item {
    padding: 10px 10px;
    font-size: 13.5px;
  }
}
</style>
