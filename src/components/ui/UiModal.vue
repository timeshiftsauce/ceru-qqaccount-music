<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { X } from 'lucide-vue-next'

const props = defineProps<{
  open: boolean
  title: string
  description?: string
  maxWidth?: string
}>()

const emit = defineEmits<{
  close: []
}>()

function onKeydown(e: KeyboardEvent) {
  if (props.open && e.key === 'Escape') {
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <Transition name="ui-modal-anim">
    <div v-if="open" class="ui-modal-backdrop" role="dialog" aria-modal="true" @click.self="emit('close')">
      <div class="ui-modal-panel" :style="maxWidth ? { maxWidth } : undefined">
        <header class="ui-modal-head">
          <div>
            <h3 class="ui-modal-title">{{ title }}</h3>
            <p v-if="description" class="ui-modal-desc">{{ description }}</p>
          </div>
          <button type="button" class="ui-modal-close" aria-label="关闭" @click="emit('close')">
            <X :size="16" />
          </button>
        </header>
        <div class="ui-modal-body">
          <slot />
        </div>
        <footer v-if="$slots.footer" class="ui-modal-foot">
          <slot name="footer" />
        </footer>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.ui-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: var(--am-backdrop);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.ui-modal-panel {
  width: 100%;
  max-width: 520px;
  max-height: min(85vh, 85dvh);
  min-width: 0;
  display: flex;
  flex-direction: column;
  border-radius: 16px;
  background: var(--am-surface-solid);
  border: 1px solid var(--am-border-strong);
  box-shadow: var(--am-modal-shadow);
  overflow: hidden;
}

.ui-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 20px 12px;
}

.ui-modal-head > div:first-child {
  flex: 1 1 0%;
  min-width: 0;
}

.ui-modal-title {
  margin: 0;
  font-size: 16px;
  font-weight: 680;
  letter-spacing: -0.015em;
  color: var(--am-fg);
}

.ui-modal-desc {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: var(--am-fg-secondary);
  line-height: 1.45;
}

.ui-modal-close {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  border: 0;
  background: transparent;
  color: var(--am-fg-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease;
}

.ui-modal-close:hover {
  background: var(--am-surface-hover);
  color: var(--am-fg);
}

.ui-modal-body {
  padding: 4px 20px 18px;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
}

.ui-modal-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px 16px;
  border-top: 1px solid var(--am-hairline);
}

@media (max-width: 640px) {
  .ui-modal-backdrop {
    align-items: flex-end;
    padding: 10px 10px calc(10px + env(safe-area-inset-bottom, 0px));
  }
  .ui-modal-panel {
    max-width: 100% !important;
    max-height: min(86vh, 86dvh);
    border-radius: 18px;
  }
  .ui-modal-head {
    padding: 15px 16px 10px;
  }
  .ui-modal-body {
    padding: 4px 16px 14px;
  }
  .ui-modal-foot {
    padding: 10px 16px 14px;
  }
}

.ui-modal-anim-enter-active,
.ui-modal-anim-leave-active {
  transition: opacity 200ms var(--am-spring);
}

.ui-modal-anim-enter-active .ui-modal-panel,
.ui-modal-anim-leave-active .ui-modal-panel {
  transition:
    transform 220ms var(--am-spring),
    opacity 200ms var(--am-spring);
}

.ui-modal-anim-enter-from,
.ui-modal-anim-leave-to {
  opacity: 0;
}

.ui-modal-anim-enter-from .ui-modal-panel,
.ui-modal-anim-leave-to .ui-modal-panel {
  transform: scale(0.955) translateY(6px);
  opacity: 0;
}
</style>
