<script setup lang="ts">
withDefaults(
  defineProps<{
    count?: number
    showCover?: boolean
    twoCol?: boolean
  }>(),
  {
    count: 8,
    showCover: true,
    twoCol: false,
  },
)
</script>

<template>
  <div :class="twoCol ? 'am-tracks-two-col' : 'am-skel-list'" aria-busy="true">
    <div v-for="i in count" :key="i" class="am-skel-row">
      <div v-if="showCover" class="am-skel-thumb am-shimmer" />
      <div v-else class="am-skel-num am-shimmer" />

      <div class="am-skel-body">
        <div
          class="am-skel-line title am-shimmer"
          :style="{ width: `${52 + ((i * 19) % 32)}%` }"
        />
        <div
          class="am-skel-line sub am-shimmer"
          :style="{ width: `${32 + ((i * 13) % 28)}%` }"
        />
      </div>

      <div class="am-skel-time am-shimmer" />
    </div>
  </div>
</template>

<style scoped>
.am-skel-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.am-skel-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 7px 10px;
  border-radius: 10px;
  min-width: 0;
}

.am-skel-thumb {
  width: 44px;
  height: 44px;
  border-radius: 8px;
  flex-shrink: 0;
}

.am-skel-num {
  width: 26px;
  height: 14px;
  border-radius: 4px;
  flex-shrink: 0;
}

.am-skel-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.am-skel-line {
  border-radius: 5px;
}

.am-skel-line.title {
  height: 13px;
}

.am-skel-line.sub {
  height: 10px;
}

.am-skel-time {
  width: 34px;
  height: 11px;
  border-radius: 4px;
  flex-shrink: 0;
}

.am-shimmer {
  background: var(--am-muted-surface);
  animation: amSkelPulse 1.35s ease-in-out infinite;
}

@keyframes amSkelPulse {
  0%,
  100% {
    opacity: 0.45;
  }
  50% {
    opacity: 0.88;
  }
}
</style>
