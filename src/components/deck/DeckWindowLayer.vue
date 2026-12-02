<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { WINDOW_COMPONENTS } from '@/components/window/windowComponents'
import { useVaporTransitionGroup } from '@/composables/useVaporTransition'
import { useThemeStore } from '@/stores/theme'
import { useWindowsStore } from '@/stores/windows'
import DeckWindow from './DeckWindow.vue'

const windowsStore = useWindowsStore()
const themeStore = useThemeStore()

// 閉じアニメ (windowOut、--nd-duration-medium) の間 DOM を残す。
// reduced-motion では useVaporTransitionGroup が待たずに外す
const { rendered: renderedWindows, leavingIds } = useVaporTransitionGroup(
  computed(() => windowsStore.windows),
  { enterDuration: 200, leaveDuration: 200 },
)

function getThemeVars(accountId: unknown): Record<string, string> | undefined {
  if (typeof accountId !== 'string') return undefined
  return themeStore.getStyleVarsForAccount(accountId)
}

function closeWindow(id: string) {
  windowsStore.close(id)
}

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  // 上に開いている面 (確認 / メニュー / ライトボックス) の Esc で、下のウィンドウまで
  // 閉じない。window で受けるのは、document に登録した面の preventDefault を先に走らせるため
  if (e.defaultPrevented) return
  try {
    if (document.querySelector('dialog:modal, :popover-open')) return
  } catch {
    // セレクタ未対応環境は従来どおり閉じる
  }
  if (windowsStore.windows.length === 0) return
  const topWin = [...windowsStore.windows].sort(
    (a, b) => b.zIndex - a.zIndex,
  )[0]
  if (topWin) windowsStore.close(topWin.id)
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <!-- Windows (モーダル / 背景 dimming は廃止、すべて並列に表示) -->
  <div>
    <DeckWindow
      v-for="win in renderedWindows"
      :key="win.id"
      :window="win"
      :theme-vars="getThemeVars(win.props.accountId)"
      :closing="leavingIds.has(win.id)"
      @close="closeWindow(win.id)"
    >
      <component
        :is="WINDOW_COMPONENTS[win.type]"
        v-bind="win.props"
        @close="closeWindow(win.id)"
        @success="closeWindow(win.id)"
      />
    </DeckWindow>
  </div>
</template>

<style lang="scss" module>
</style>
