<script setup lang="ts">
const props = defineProps<{
  modelValue: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  change: [value: boolean]
}>()

function toggle() {
  if (props.disabled) return
  const next = !props.modelValue
  emit('update:modelValue', next)
  emit('change', next)
}
</script>

<template>
  <button
    type="button"
    role="switch"
    class="ui-switch"
    :class="{ checked: modelValue }"
    :aria-checked="modelValue"
    :disabled="disabled"
    @click="toggle"
  >
    <span class="ui-switch-thumb" />
  </button>
</template>

<style scoped>
.ui-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 40px;
  height: 23px;
  padding: 2px;
  border-radius: 999px;
  border: 1px solid var(--am-border);
  background: var(--am-muted-surface);
  cursor: pointer;
  flex-shrink: 0;
  outline: none;
  transition:
    background-color 200ms var(--am-spring),
    border-color 200ms var(--am-spring);
}

.ui-switch:focus-visible {
  box-shadow: 0 0 0 3px var(--am-accent-ring);
}

.ui-switch.checked {
  background: var(--am-accent);
  border-color: var(--am-accent);
}

.ui-switch:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ui-switch-thumb {
  width: 17px;
  height: 17px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.28);
  transform: translate3d(0, 0, 0);
  transition: transform 220ms var(--am-spring);
}

.ui-switch.checked .ui-switch-thumb {
  transform: translate3d(17px, 0, 0);
}
</style>
