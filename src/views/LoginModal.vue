<script setup lang="ts">
import '../styles/apple-shadcn.css'
import { computed, onMounted, ref } from 'vue'
import { CheckCircle2, KeyRound, QrCode, RefreshCw, ShieldCheck } from 'lucide-vue-next'
import { useAction, useView, useViewState } from '@shiqianjiang/ceru-plugin-sdk/vue'
import type { JsonObject } from '@shiqianjiang/ceru-plugin-sdk'
import type { LoginModalCustomState } from '../types.js'
import UiTabs from '../components/ui/UiTabs.vue'
import UiButton from '../components/ui/UiButton.vue'

interface HostLoginViewState {
  status?: string
  qrImage?: string
  error?: string
  custom?: LoginModalCustomState
}

const theme = useView().theme
const state = useViewState<HostLoginViewState & JsonObject>()

const loadLoginState = useAction('login.state')
const switchChannelAction = useAction<{ channel: 'qq' | 'wx' | 'cookie' }>('login.switchChannel')
const refreshQrAction = useAction('login.refreshQr')
const submitCookieAction = useAction<{ cookie: string }>('login.submitCookie')
const toastAction = useAction<{ level?: 'info' | 'success' | 'warning' | 'error'; message: string }>(
  'ui.toast',
)

const channelOptions = [
  { value: 'qq', label: 'QQ 扫码' },
  { value: 'wx', label: '微信扫码' },
  { value: 'cookie', label: 'Cookie 凭据' },
]

const cookieInput = ref('')
const busy = ref(false)

function notifyError(err: unknown) {
  const msg = (err instanceof Error ? err.message : String(err || '')).trim()
  if (!msg || /^未开启「.+?」权限/.test(msg)) return
  void toastAction({ level: 'error', message: msg }).catch(() => {})
}

const currentChannel = computed<'qq' | 'wx' | 'cookie'>(
  () => state.value?.custom?.channel || 'qq',
)

const reloginReason = computed(() => String(state.value?.custom?.reason || '').trim())
const qrSrc = computed(() => state.value?.custom?.qrImage || state.value?.qrImage || '')
const qrStatus = computed(() => state.value?.custom?.status || state.value?.status || 'waiting')
const statusText = computed(() => {
  if (state.value?.custom?.message) return state.value.custom.message
  if (state.value?.error) return state.value.error
  if (currentChannel.value === 'qq') return '打开手机 QQ 扫一扫授权登录'
  if (currentChannel.value === 'wx') return '打开手机微信扫一扫授权登录'
  return '粘贴包含 qm_keyst / qqmusic_key 与 uin 的凭据'
})

async function handleSelectChannel(val: string) {
  const ch = (val === 'wx' ? 'wx' : val === 'cookie' ? 'cookie' : 'qq') as
    | 'qq'
    | 'wx'
    | 'cookie'
  if (busy.value || currentChannel.value === ch) return
  busy.value = true
  try {
    await switchChannelAction({ channel: ch })
  } catch (err) {
    notifyError(err)
  } finally {
    busy.value = false
  }
}

async function handleRefreshQr() {
  if (busy.value) return
  busy.value = true
  try {
    await refreshQrAction()
  } catch (err) {
    notifyError(err)
  } finally {
    busy.value = false
  }
}

async function handleCookieSubmit() {
  const raw = cookieInput.value.trim()
  if (!raw) {
    void toastAction({
      level: 'warning',
      message: '请先粘贴有效的 QQ音乐 Cookie 或 JSON 凭据',
    }).catch(() => {})
    return
  }
  busy.value = true
  try {
    const res = (await submitCookieAction({ cookie: raw })) as { message?: string } | null
    if (res?.message) {
      void toastAction({ level: 'success', message: res.message }).catch(() => {})
    }
  } catch (err) {
    notifyError(err)
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  void loadLoginState().catch(() => {})
})
</script>

<template>
  <div class="am-login-shell" :data-theme="theme">
    <div v-if="reloginReason" class="am-relogin-reason">
      {{ reloginReason }}
    </div>

    <div class="am-login-tabs">
      <UiTabs
        block
        :model-value="currentChannel"
        :options="channelOptions"
        @update:model-value="handleSelectChannel"
      />
    </div>

    <Transition name="am-fade-slide" mode="out-in">
      <!-- QR Login Panel -->
      <div v-if="currentChannel !== 'cookie'" :key="currentChannel" class="am-qr-stage">
        <div class="am-qr-card">
          <img v-if="qrSrc" :src="qrSrc" alt="登录二维码" class="am-qr-img" />
          <div v-else class="am-qr-placeholder">
            <QrCode :size="36" />
            <span>正在生成二维码…</span>
          </div>

          <Transition name="am-fade-slide">
            <div v-if="qrStatus === 'scanned'" class="am-qr-mask ok">
              <CheckCircle2 :size="28" />
              <strong>已扫码</strong>
              <span>请在手机上点击确认登录</span>
            </div>
            <div
              v-else-if="qrStatus === 'expired' || qrStatus === 'error'"
              class="am-qr-mask expired"
            >
              <span>{{ qrStatus === 'expired' ? '二维码已过期' : '获取二维码失败' }}</span>
              <UiButton variant="primary" size="sm" pill :loading="busy" @click="handleRefreshQr">
                <RefreshCw v-if="!busy" :size="13" />
                <span>重新获取</span>
              </UiButton>
            </div>
          </Transition>
        </div>

        <p class="am-login-hint" :class="{ err: qrStatus === 'error' }">
          {{ statusText }}
        </p>

        <UiButton variant="ghost" size="sm" :loading="busy" @click="handleRefreshQr">
          <RefreshCw v-if="!busy" :size="13" />
          <span>刷新二维码</span>
        </UiButton>
      </div>

      <!-- Cookie Login Panel -->
      <div v-else key="cookie" class="am-cookie-stage">
        <textarea
          v-model="cookieInput"
          class="am-textarea"
          rows="5"
          placeholder="uin=o123456; qm_keyst=Q_H_L_...; psrf_musickey_createtime=..."
        />
        <p class="am-login-hint">
          <KeyRound :size="12" style="vertical-align: -1px; margin-right: 4px" />
          支持浏览器 `y.qq.com` 请求头 Cookie 字符串或 `{ uin, musickey }` JSON
        </p>
        <UiButton
          variant="primary"
          size="lg"
          style="width: 100%"
          :loading="busy"
          @click="handleCookieSubmit"
        >
          验证并登录账号
        </UiButton>
      </div>
    </Transition>

    <div class="am-login-foot">
      <ShieldCheck :size="13" />
      <span>凭据加密保存在澜音本地保险箱，支持自动无感续期</span>
    </div>
  </div>
</template>

<style scoped>
.am-login-shell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  padding: 12px 14px 10px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
}

.am-relogin-reason {
  width: 100%;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--am-gold) 32%, transparent);
  background: var(--am-gold-soft);
  color: var(--am-gold);
  font-size: 12px;
  line-height: 1.45;
  text-align: center;
}

.am-login-tabs {
  display: flex;
  justify-content: center;
  width: 100%;
  min-width: 0;
}

.am-qr-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  width: 100%;
}

.am-qr-card {
  position: relative;
  width: min(196px, 64vw);
  height: min(196px, 64vw);
  padding: 12px;
  border-radius: 18px;
  background: #ffffff;
  box-shadow: var(--am-cover-shadow);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.am-qr-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.am-qr-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: #71717a;
  font-size: 12px;
}

.am-qr-mask {
  position: absolute;
  inset: 0;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 14px;
  text-align: center;
  color: #18181b;
  font-size: 12.5px;
}

.am-qr-mask.ok {
  color: #059669;
}

.am-cookie-stage {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.am-login-hint {
  margin: 0;
  font-size: 12.5px;
  color: var(--am-fg-secondary);
  text-align: center;
  line-height: 1.45;
}

.am-login-hint.err {
  color: var(--am-danger);
}

.am-login-foot {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--am-fg-muted);
}
</style>
