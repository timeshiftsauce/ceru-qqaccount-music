<script setup lang="ts">
import { Loader2 } from 'lucide-vue-next'

defineProps<{
  variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'glass' | 'destructive'
  size?: 'sm' | 'md' | 'lg' | 'icon'
  pill?: boolean
  loading?: boolean
  disabled?: boolean
  title?: string
  type?: 'button' | 'submit'
}>()
</script>

<template>
  <button
    :type="type || 'button'"
    class="ui-btn"
    :class="[variant || 'secondary', size || 'md', { pill, loading }]"
    :disabled="disabled || loading"
    :title="title"
  >
    <Loader2 v-if="loading" :size="14" class="am-spin" />
    <slot />
  </button>
</template>

<style scoped>
.ui-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 9px;
  border: 1px solid transparent;
  font: inherit;
  font-size: 12.5px;
  font-weight: 560;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  outline: none;
  transition:
    background-color 170ms var(--am-spring),
    border-color 170ms var(--am-spring),
    color 170ms var(--am-spring),
    transform 130ms var(--am-spring),
    box-shadow 170ms var(--am-spring),
    opacity 150ms ease;
}

.ui-btn:active:not(:disabled) {
  transform: scale(0.965);
}

.ui-btn:focus-visible {
  box-shadow: 0 0 0 3px var(--am-accent-ring);
}

.ui-btn:disabled {
  opacity: 0.46;
  cursor: not-allowed;
}

/* Sizes */
.ui-btn.sm {
  height: 30px;
  padding: 0 11px;
  font-size: 12px;
  border-radius: 8px;
}

.ui-btn.md {
  height: 34px;
  padding: 0 14px;
}

.ui-btn.lg {
  height: 40px;
  padding: 0 18px;
  font-size: 13.5px;
  border-radius: 10px;
}

.ui-btn.icon {
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: 8px;
}

.ui-btn.pill {
  border-radius: 999px;
}

/* Variants */
.ui-btn.primary {
  background: var(--am-accent);
  color: var(--am-accent-fg);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--am-accent) 28%, transparent);
}

.ui-btn.primary:hover:not(:disabled) {
  filter: brightness(1.06);
}

.ui-btn.secondary {
  background: var(--am-muted-surface);
  color: var(--am-fg);
}

.ui-btn.secondary:hover:not(:disabled) {
  background: var(--am-surface-active);
}

.ui-btn.outline {
  background: transparent;
  border-color: var(--am-border-strong);
  color: var(--am-fg);
}

.ui-btn.outline:hover:not(:disabled) {
  background: var(--am-surface-hover);
}

.ui-btn.ghost {
  background: transparent;
  color: var(--am-fg-secondary);
}

.ui-btn.ghost:hover:not(:disabled) {
  background: var(--am-surface-hover);
  color: var(--am-fg);
}

.ui-btn.glass {
  background: rgba(255, 255, 255, 0.16);
  backdrop-filter: blur(16px) saturate(160%);
  -webkit-backdrop-filter: blur(16px) saturate(160%);
  border-color: rgba(255, 255, 255, 0.18);
  color: #ffffff;
}

.ui-btn.glass:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.25);
}

.ui-btn.destructive {
  background: var(--am-danger-soft);
  color: var(--am-danger);
}

.ui-btn.destructive:hover:not(:disabled) {
  filter: brightness(1.08);
}
</style>
