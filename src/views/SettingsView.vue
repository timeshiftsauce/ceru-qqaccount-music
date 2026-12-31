<script setup lang="ts">
import '../styles/apple-shadcn.css'
import { onMounted, ref } from 'vue'
import { useAction, useView, useViewState } from '@shiqianjiang/ceru-plugin-sdk/vue'
import type { JsonObject } from '@shiqianjiang/ceru-plugin-sdk'
import type { PluginRuntimeSettings, SettingsViewState } from '../types.js'
import UiSwitch from '../components/ui/UiSwitch.vue'

const theme = useView().theme
const state = useViewState<SettingsViewState & JsonObject>()
const loadSettings = useAction('settings.state')
const updateSettings = useAction<Partial<PluginRuntimeSettings>>('hub.updateSettings')
const toastAction = useAction<{ level?: 'info' | 'success' | 'warning' | 'error'; message: string }>(
  'ui.toast',
)

const saving = ref(false)

async function handleToggle(patch: Partial<PluginRuntimeSettings>) {
  if (saving.value) return
  saving.value = true
  try {
    await updateSettings(patch)
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err || '')).trim()
    if (msg && !/^未开启「.+?」权限/.test(msg)) {
      void toastAction({ level: 'error', message: msg }).catch(() => {})
    }
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  void loadSettings().catch(() => {})
})
</script>

<template>
  <div class="am-settings-stack" :data-theme="theme">
    <div class="am-settings-card">
      <div class="am-settings-row">
        <div class="am-settings-copy">
          <div class="am-settings-title">红心实时同步</div>
          <div class="am-settings-desc">在播放器或歌单中点亮红心时，自动同步到已登录的 QQ音乐「我喜欢」</div>
        </div>
        <UiSwitch
          :model-value="state.settings?.syncLikeOnHeart ?? true"
          :disabled="saving"
          @change="(v) => handleToggle({ syncLikeOnHeart: v })"
        />
      </div>

      <div class="am-settings-row">
        <div class="am-settings-copy">
          <div class="am-settings-title">
            听歌记录与时长同步回 QQ音乐
            <span
              v-if="state.scrobbleStatus?.sessionReportedCount"
              class="am-badge am-badge-accent"
              style="margin-left: 8px; vertical-align: middle"
            >
              本次已回传 {{ state.scrobbleStatus.sessionReportedCount }} 首
            </span>
          </div>
          <div class="am-settings-desc">
            播放 QQ音乐歌曲达有效时长后自动上报官方流水网关，实时累积云端最近播放、今日听歌时长、音力值与听歌报告
          </div>
        </div>
        <UiSwitch
          :model-value="state.settings?.syncListeningHistory ?? true"
          :disabled="saving"
          @change="(v) => handleToggle({ syncListeningHistory: v })"
        />
      </div>

      <div class="am-settings-row">
        <div class="am-settings-copy">
          <div class="am-settings-title">臻品母带与高解析无损流解密</div>
          <div class="am-settings-desc">点播会员臻品母带或加密无损音质时，自动执行实时流解密并支持无缝拖动进度</div>
        </div>
        <UiSwitch
          :model-value="state.settings?.preferEncryptedLossless ?? true"
          :disabled="saving"
          @change="(v) => handleToggle({ preferEncryptedLossless: v })"
        />
      </div>

      <div class="am-settings-row">
        <div class="am-settings-copy">
          <div class="am-settings-title">逐字卡拉 OK 歌词</div>
          <div class="am-settings-desc">启用 QRC 逐字时间轴，驱动全屏歌词逐字高亮跳动</div>
        </div>
        <UiSwitch
          :model-value="state.settings?.enableQrcWordTiming ?? true"
          :disabled="saving"
          @change="(v) => handleToggle({ enableQrcWordTiming: v })"
        />
      </div>

      <div class="am-settings-row">
        <div class="am-settings-copy">
          <div class="am-settings-title">外语歌词翻译与罗马音</div>
          <div class="am-settings-desc">自动加载并对齐外语歌曲的中文翻译及逐字罗马音注音</div>
        </div>
        <UiSwitch
          :model-value="state.settings?.enableTranslation ?? true"
          :disabled="saving"
          @change="(v) => handleToggle({ enableTranslation: v, enableRomanization: v })"
        />
      </div>

      <div class="am-settings-row last">
        <div class="am-settings-copy">
          <div class="am-settings-title">无会员权限曲目播放试听片段</div>
          <div class="am-settings-desc">默认关闭以便自动触发跨源换源；开启后在无权限时回退播放官方试听片段</div>
        </div>
        <UiSwitch
          :model-value="state.settings?.allowTrialFallback ?? false"
          :disabled="saving"
          @change="(v) => handleToggle({ allowTrialFallback: v })"
        />
      </div>
    </div>

    <div class="am-disclaimer-card">
      <div class="am-disclaimer-title">免责声明</div>
      <p class="am-disclaimer-intro">
        本插件仅用于访问、处理与播放你本人合法获取或拥有合法授权的音频与个人曲库（如本人账号购买、订阅或合法下载的音乐），目的是让这些内容能在你自己的设备上正常聆听与管理。
      </p>
      <ul class="am-disclaimer-list">
        <li>请勿用于绕过付费、批量抓取、传播他人作品或任何侵犯版权的用途。</li>
        <li>实时流解密或处理的音频与歌词内容仍受原始版权及平台协议约束，不因传输或格式处理而改变。</li>
        <li>使用者需自行承担合规使用责任；项目作者不对任何违规或滥用行为负责。</li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.am-settings-stack {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  min-width: 0;
}

.am-settings-card {
  border-radius: 14px;
  border: 1px solid var(--am-border);
  background: var(--am-surface-solid);
  padding: 4px 18px;
  min-width: 0;
}

.am-settings-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-width: 0;
  padding: 15px 2px;
  border-bottom: 1px solid var(--am-hairline);
}

.am-settings-row.last {
  border-bottom: 0;
}

.am-settings-copy {
  flex: 1 1 0%;
  min-width: 0;
}

.am-settings-title {
  font-size: 13.5px;
  font-weight: 590;
  color: var(--am-fg);
}

.am-settings-desc {
  margin-top: 3px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--am-fg-secondary);
  overflow-wrap: anywhere;
}

.am-disclaimer-card {
  margin-top: 12px;
  padding: 13px 16px;
  border-radius: 12px;
  border: 1px solid var(--am-hairline);
  background: var(--am-muted-surface);
  min-width: 0;
}

@media (max-width: 560px) {
  .am-settings-card {
    padding: 2px 14px;
  }
  .am-settings-row {
    padding: 13px 0;
    gap: 12px;
  }
  .am-disclaimer-card {
    padding: 12px 14px;
  }
}

.am-disclaimer-title {
  font-size: 12.5px;
  font-weight: 620;
  color: var(--am-fg-secondary);
  margin-bottom: 5px;
}

.am-disclaimer-intro {
  margin: 0;
  font-size: 11.8px;
  line-height: 1.55;
  color: var(--am-fg-muted);
}

.am-disclaimer-list {
  margin: 6px 0 0;
  padding-left: 16px;
  font-size: 11.8px;
  line-height: 1.55;
  color: var(--am-fg-muted);
}

.am-disclaimer-list li + li {
  margin-top: 2px;
}
</style>
