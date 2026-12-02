<script setup lang="ts">
// アプリの通知の受信トレイ (VS Code の通知センター)。ベル (NotificationBell)
// で開く。デスクトップはボトムバーの上に出るパネル、スマホサイズは
// ボトムシート。開閉状態は stores/toast の inboxOpen が持つ。
// フォーカスの出入りと Esc は中身 (NotificationInboxList) が受け持つ
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useBackButton } from '@/composables/useBackButton'
import { useNativeDialog } from '@/composables/useNativeDialog'
import { useNativePopover } from '@/composables/useNativePopover'
import { useVaporTransition } from '@/composables/useVaporTransition'
import { useToast } from '@/stores/toast'
import { useIsCompactLayout } from '@/stores/ui'
import NotificationInboxList from './NotificationInboxList.vue'

const { inboxOpen, setInboxOpen } = useToast()

// 位置は inline で持つ (他のポップアップと同じく位置は描画時の値)。
// デスクトップはボトムバー (42px) の上、右端に揃える
const PANEL_POSITION = { right: '12px', bottom: '54px' }
const isCompact = useIsCompactLayout()

function close() {
  setInboxOpen(false)
}

const { visible, entering, leaving } = useVaporTransition(inboxOpen, {
  enterDuration: 200,
  // 退場はシート (navMenu.scss、--nd-duration-medium) とポップアップ
  // (--nd-duration-base) で長さが違う
  get leaveDuration() {
    return isCompact.value ? 200 : 150
  },
})

// --- デスクトップ: パネル (popover で top layer に出す) ---
const panelRef = ref<HTMLElement | null>(null)
useNativePopover(
  panelRef,
  computed(() => visible.value && !isCompact.value),
)

// 外側を押したら閉じる。ベル自身は開閉のトグルなので除く
function onPointerDown(e: PointerEvent) {
  const target = e.target as Element | null
  if (!target || panelRef.value?.contains(target)) return
  if (target.closest('[data-notification-bell]')) return
  close()
}
watch(
  () => inboxOpen.value && !isCompact.value,
  (on) => {
    if (on) {
      // 開いたクリック自体を拾わない
      setTimeout(() => document.addEventListener('pointerdown', onPointerDown))
    } else {
      document.removeEventListener('pointerdown', onPointerDown)
    }
  },
)
onScopeDispose(() => document.removeEventListener('pointerdown', onPointerDown))

// --- スマホサイズ: ボトムシート ---
const dialogRef = ref<HTMLDialogElement | null>(null)
useNativeDialog(
  dialogRef,
  computed(() => visible.value && isCompact.value),
  { onCancel: close, leaveDuration: 200 },
)

// Android back button / gesture で閉じる。シートは useNativeDialog が登録する
useBackButton(
  computed(() => inboxOpen.value && !isCompact.value),
  close,
)
</script>

<template>
  <template v-if="visible">
    <dialog
      v-if="isCompact"
      ref="dialogRef"
      class="_nativeDialog"
      :class="[$style.mobileBackdrop, leaving ? $style.sheetBackdropLeave : $style.sheetBackdropEnter]"
    >
      <div
        tabindex="-1"
        :class="[$style.sheet, leaving ? $style.sheetContentLeave : $style.sheetContentEnter]"
        @pointerdown.stop
      >
        <NotificationInboxList @close="close" />
      </div>
    </dialog>
    <div
      v-else
      ref="panelRef"
      popover="manual"
      class="_popup"
      :class="[$style.panel, entering && $style.panelEnter, leaving && $style.panelLeave]"
      :style="PANEL_POSITION"
    >
      <NotificationInboxList @close="close" />
    </div>
  </template>
</template>

<style lang="scss" module>
@use '@/styles/navMenu';

.panel {
  position: fixed;
  width: min(420px, calc(100vw - 24px));
  max-height: min(480px, calc(100vh - 120px));
  display: flex;
  flex-direction: column;
  color: var(--nd-fg);
  overflow: hidden;
}

.panelEnter {
  animation: panelIn var(--nd-duration-slow) var(--nd-ease-decel) both;
}

/* 退場の時間は useVaporTransition の leaveDuration (150ms) と同じ */
.panelLeave {
  animation: panelOut var(--nd-duration-base) var(--nd-ease-decel) both;
}

@keyframes panelIn {
  from { opacity: 0; translate: 0 8px; }
}

@keyframes panelOut {
  to { opacity: 0; translate: 0 8px; }
}

.sheet {
  width: 100%;
  margin: 0;
  border-radius: var(--nd-radius-sheet) var(--nd-radius-sheet) 0 0;
  background: color-mix(in srgb, var(--nd-navBg) 96%, transparent);
  box-shadow: var(--nd-shadow-sheet);
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding-bottom: var(--nd-safe-area-bottom, env(safe-area-inset-bottom));

  &:focus,
  &:focus-visible {
    outline: none;
  }
}
</style>
