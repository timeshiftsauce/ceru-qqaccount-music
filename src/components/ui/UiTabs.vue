<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

export interface UiTabOption {
  value: string
  label: string
  badge?: string | number
}

const props = defineProps<{
  modelValue: string
  options: UiTabOption[]
  size?: 'sm' | 'md'
  block?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const trackRef = ref<HTMLElement | null>(null)
const thumbLeft = ref(0)
const thumbWidth = ref(0)
const ready = ref(false)
let observer: ResizeObserver | null = null

function updateThumb() {
  const el = trackRef.value
  if (!el) return
  const activeBtn = el.querySelector<HTMLElement>(`[data-tab-val="${props.modelValue}"]`)
  if (!activeBtn) return
  thumbLeft.value = activeBtn.offsetLeft
  thumbWidth.value = activeBtn.offsetWidth
  if (el.scrollWidth > el.clientWidth + 2) {
    activeBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  if (!ready.value) {
    requestAnimationFrame(() => {
      ready.value = true
    })
  }
}

watch(
  () => [props.modelValue, props.options.length, props.block],
  () => {
    void nextTick(updateThumb)
  },
)

onMounted(() => {
  updateThumb()
  if (typeof ResizeObserver !== 'undefined' && trackRef.value) {
    observer = new ResizeObserver(updateThumb)
    observer.observe(trackRef.value)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
})
</script>

<template>
  <div ref="trackRef" class="ui-tabs" :class="[size || 'md', { block }]" role="tablist">
    <div
      v-if="thumbWidth > 0"
      class="ui-tabs-thumb"
      :class="{ animated: ready }"
      :style="{
        width: `${thumbWidth}px`,
        transform: `translate3d(${thumbLeft}px, 0, 0)`,
      }"
    />
    <button
      v-for="opt in options"
      :key="opt.value"
      type="button"
      role="tab"
      class="ui-tabs-btn"
      :class="{ active: modelValue === opt.value }"
      :aria-selected="modelValue === opt.value"
      :data-tab-val="opt.value"
      @click="emit('update:modelValue', opt.value)"
    >
      <span class="ui-tabs-label">{{ opt.label }}</span>
      <span v-if="opt.badge !== undefined && opt.badge !== ''" class="ui-tabs-badge">
        {{ opt.badge }}
      </span>
    </button>
  </div>
</template>

<style scoped>
.ui-tabs {
  position: relative;
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 10px;
  background: var(--am-tab-track);
  user-select: none;
  max-width: 100%;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.ui-tabs::-webkit-scrollbar {
  display: none;
}

.ui-tabs.block {
  display: flex;
  width: 100%;
}

.ui-tabs.sm {
  padding: 2.5px;
  border-radius: 8px;
}

.ui-tabs-thumb {
  position: absolute;
  top: 3px;
  bottom: 3px;
  left: 0;
  border-radius: 7.5px;
  background: var(--am-tab-thumb);
  box-shadow: var(--am-tab-thumb-shadow);
  pointer-events: none;
  z-index: 0;
}

.ui-tabs.sm .ui-tabs-thumb {
  top: 2.5px;
  bottom: 2.5px;
  border-radius: 6px;
}

.ui-tabs-thumb.animated {
  transition:
    transform 240ms var(--am-spring),
    width 240ms var(--am-spring);
}

.ui-tabs-btn {
  position: relative;
  z-index: 1;
  border: 0;
  background: transparent;
  color: var(--am-fg-secondary);
  height: 28px;
  padding: 0 13px;
  border-radius: 7.5px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 550;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  flex-shrink: 0;
  white-space: nowrap;
  transition: color 160ms ease;
}

.ui-tabs.block .ui-tabs-btn {
  flex: 1 1 0%;
  min-width: 0;
  padding: 0 6px;
  font-size: 12px;
  gap: 3px;
}

.ui-tabs.block .ui-tabs-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ui-tabs.sm .ui-tabs-btn {
  height: 25px;
  padding: 0 10px;
  font-size: 12px;
}

.ui-tabs-btn:hover {
  color: var(--am-fg);
}

.ui-tabs-btn.active {
  color: var(--am-tab-active-fg, var(--am-fg));
  font-weight: 600;
}

.ui-tabs-badge {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--am-muted-surface);
  color: var(--am-fg-secondary);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

@media (max-width: 400px) {
  .ui-tabs.block .ui-tabs-btn {
    padding: 0 4px;
    font-size: 11.5px;
  }
  .ui-tabs.block .ui-tabs-badge {
    display: none;
  }
}
</style>
