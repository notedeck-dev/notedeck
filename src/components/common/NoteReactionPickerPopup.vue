<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, defineAsyncComponent, ref, useCssModule, watch } from 'vue'
import AccountAvatar from '@/components/common/AccountAvatar.vue'
import { useBackButton } from '@/composables/useBackButton'
import { useNativeDialog } from '@/composables/useNativeDialog'
import { useNativePopover } from '@/composables/useNativePopover'
import { useVaporTransition } from '@/composables/useVaporTransition'
import { i18n } from '@/i18n'
import {
  getAccountAvatarUrl,
  getAccountLabel,
  useAccountsStore,
} from '@/stores/accounts'
import { useUiStore } from '@/stores/ui'
import { proxyThumbUrl } from '@/utils/mediaProxy'
import { placeBelowOrAbove } from '@/utils/popupPlacement'
import { COLUMN_SELECTOR, extractThemeVars } from '@/utils/themeVars'

const MkReactionPicker = defineAsyncComponent(
  () => import('./MkReactionPicker.vue'),
)

const props = defineProps<{
  serverHost: string
  accountId: string
  /**
   * 宛先アカウントをヘッダーに出す (#1058 §5.6)。束ねた行では主ビューの
   * アカウントが暗黙の宛先になるため、操作の瞬間に見えるようにする。
   * tooltip は正本にしない (タッチで到達できない)
   */
  showActingAccount?: boolean
}>()

const emit = defineEmits<{
  pick: [reaction: string]
  close: []
}>()

const $style = useCssModule()
const { isCompactLayout: isCompact } = storeToRefs(useUiStore())
const accountsStore = useAccountsStore()
const actingAccount = computed(() =>
  props.showActingAccount
    ? accountsStore.accountMap.get(props.accountId)
    : undefined,
)
const show = ref(false)
// 右端揃え。left + translateX(-100%) だと中身 (async component) がロード
// されるまで幅 0 で左端が右端に来てしまい、初回だけ隣のカラムにはみ出して
// から本来の位置に飛ぶ。right 指定なら幅に依存せず最初から確定する。
const pos = ref({ right: 0, y: 0 })
const theme = ref<Record<string, string>>({})
const pickerRef = ref<HTMLElement | null>(null)
const dialogRef = ref<HTMLDialogElement | null>(null)
const triggerRef = ref<HTMLElement | null>(null)

const { visible, leaving } = useVaporTransition(show, {
  enterDuration: 200,
  // 退場はシート (navMenu.scss、--nd-duration-medium) とポップアップ
  // (--nd-duration-base) で長さが違う
  get leaveDuration() {
    return isCompact.value ? 200 : 150
  },
})

// Desktop: popover (top layer, outside-click dismiss)
useNativePopover(
  pickerRef,
  computed(() => visible.value && !isCompact.value),
  {
    onClose: () => close(),
    leaveDuration: 150,
    dismissOnOutsideClick: true,
    ignoreOutsideClickFor: triggerRef,
  },
)

// Mobile: dialog (top layer + dark backdrop)
useNativeDialog(
  dialogRef,
  computed(() => visible.value && isCompact.value),
  {
    onCancel: () => close(),
    leaveDuration: 200,
  },
)

// Android back button / gesture で閉じる。シートは useNativeDialog が登録する
useBackButton(
  computed(() => show.value && !isCompact.value),
  () => close(),
)

const contentClass = computed(() => [
  $style.reactionPickerPopup,
  leaving.value
    ? isCompact.value
      ? $style.sheetContentLeave
      : $style.popupContentLeave
    : isCompact.value
      ? $style.sheetContentEnter
      : $style.popupContentEnter,
])

function open(anchor: MouseEvent | HTMLElement) {
  const btn =
    anchor instanceof HTMLElement
      ? anchor
      : (anchor.currentTarget as HTMLElement)
  triggerRef.value = btn
  const rect = btn.getBoundingClientRect()
  const column = btn.closest(COLUMN_SELECTOR) as HTMLElement | null
  const colRect = column?.getBoundingClientRect()
  const rightEdge = colRect ? colRect.right - 8 : rect.right
  pos.value = {
    right: document.documentElement.clientWidth - rightEdge,
    y: rect.bottom + 4,
  }
  if (column) theme.value = extractThemeVars(column)
  if (show.value) {
    close()
  } else {
    show.value = true
  }
}

// 高さは表示されてから分かる (popover は表示前は 0)。寸法が付いたら、下に
// 収まらないときに上へ逃がす
let sizeObserver: ResizeObserver | null = null
watch(pickerRef, (el) => {
  sizeObserver?.disconnect()
  sizeObserver = null
  if (!el) return
  sizeObserver = new ResizeObserver(() => {
    const trigger = triggerRef.value
    if (!trigger || el.offsetHeight === 0) return
    pos.value = {
      ...pos.value,
      y: placeBelowOrAbove(
        trigger.getBoundingClientRect(),
        el.offsetHeight,
        window.innerHeight,
      ),
    }
  })
  sizeObserver.observe(el)
})

function close() {
  show.value = false
  emit('close')
}

defineExpose({ open })
</script>

<template>
  <!-- Desktop: popover -->
  <div
    v-if="visible && !isCompact"
    ref="pickerRef"
    popover="manual"
    :class="contentClass"
    :style="{ ...theme, top: pos.y + 'px', right: pos.right + 'px' }"
  >
    <div v-if="actingAccount" :class="$style.actingAccount">
      <AccountAvatar :src="proxyThumbUrl(getAccountAvatarUrl(actingAccount), 40) ?? ''" :host="actingAccount.host" :size="18" :show-server="false" />
      <span>{{ i18n.tsx._noteReactionPickerPopup.actingAs({ account: getAccountLabel(actingAccount) }) }}</span>
    </div>
    <MkReactionPicker
      :server-host="serverHost"
      :account-id="accountId"
      @pick="(r: string) => { emit('pick', r); close() }"
    />
  </div>

  <!-- Mobile: dialog (bottom sheet with dark backdrop) -->
  <dialog
    v-if="visible && isCompact"
    ref="dialogRef"
    class="_nativeDialog"
    :class="[
      $style.mobileBackdrop,
      leaving ? $style.sheetBackdropLeave : $style.sheetBackdropEnter,
    ]"
  >
    <div
      autofocus
      tabindex="-1"
      :class="contentClass"
      :style="theme"
    >
      <div v-if="actingAccount" :class="$style.actingAccount">
        <AccountAvatar :src="proxyThumbUrl(getAccountAvatarUrl(actingAccount), 40) ?? ''" :host="actingAccount.host" :size="18" :show-server="false" />
        <span>{{ i18n.tsx._noteReactionPickerPopup.actingAs({ account: getAccountLabel(actingAccount) }) }}</span>
      </div>
      <MkReactionPicker
        :server-host="serverHost"
        :account-id="accountId"
        @pick="(r: string) => { emit('pick', r); close() }"
      />
    </div>
  </dialog>
</template>

<style lang="scss" module>
@use '@/styles/navMenu';

.actingAccount {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px 0;
  font-size: var(--nd-font-sm);
  opacity: 0.85;
}

.reactionPickerPopup {
  position: fixed;
  // 本家 (MkModal) はアンカーとの位置関係で起点を決める。ピッカーは常に
  // トリガーの直下に出て水平方向はトリガーを跨ぐので center top 相当になる
  transform-origin: center top;
  background: color-mix(in srgb, var(--nd-popup, var(--nd-panel)) 96%, transparent);
  border-radius: var(--nd-radius);
  box-shadow: var(--nd-shadow-m);
  overflow: hidden;
  contain: layout paint;

  .mobileBackdrop & {
    position: static;
    width: 100%;
    border-radius: var(--nd-radius-sheet) var(--nd-radius-sheet) 0 0;
    box-shadow: var(--nd-shadow-sheet);
    padding-bottom: var(--nd-safe-area-bottom, env(safe-area-inset-bottom));
  }
}

/* Desktop popup content — scale + fade */
.popupContentEnter { animation: reactionPickerIn var(--nd-duration-medium) var(--nd-ease-menu); }
.popupContentLeave { animation: reactionPickerOut var(--nd-duration-base) var(--nd-ease-decel) forwards; }
@keyframes reactionPickerIn { from { opacity: 0; transform: scale(0.85); } }
@keyframes reactionPickerOut { to { opacity: 0; transform: scale(0.9); } }

/* モバイルのシートは navMenu.scss の sheetBackdrop* / sheetContent* */

</style>
