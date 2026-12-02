<script setup lang="ts">
import { onErrorCaptured, ref } from 'vue'
import { i18n } from '@/i18n'

/**
 * カラム単位のエラーバウンダリ。子コンポーネントが描画中に throw しても
 * デッキ全体を巻き込まず、フォールバック UI と再読み込み導線を出す。
 */
const error = ref<unknown>(null)
const retryKey = ref(0)

onErrorCaptured((err, _instance, info) => {
  console.error(`[column] uncaught error in ${info}:`, err)
  error.value = err
  return false
})

function retry() {
  error.value = null
  retryKey.value++
}
</script>

<template>
  <!-- key が無いと v-if の自動 key (0) が下の retryKey の初期値と重なり、別物の
       div を同じ要素として patch して例外になる -->
  <div v-if="error" key="boundary" :class="$style.boundary">
    <i class="ti ti-alert-triangle" :class="$style.icon" />
    <div :class="$style.title">{{ i18n.ts._columnErrorBoundary.title }}</div>
    <button class="_button" :class="$style.retryBtn" @click="retry">
      <i class="ti ti-refresh" />
      {{ i18n.ts._common.reload }}
    </button>
  </div>
  <div v-else :key="retryKey" :class="$style.content">
    <slot />
  </div>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
.boundary {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px 16px;
  border-radius: var(--nd-radius-lg);
  background: var(--nd-panel);
  color: var(--nd-fg);
}

.icon {
  font-size: 1.8em;
  opacity: 0.6;
}

.title {
  font-size: var(--nd-font-md);
  opacity: 0.8;
  text-align: center;
}

.retryBtn {
  @include btn-primary-fill;
  @include nd-interactive;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 14px;
  border-radius: var(--nd-radius-full);
  font-size: var(--nd-font-md);
  font-weight: var(--nd-weight-bold);
}

.content {
  display: contents;
}
</style>
