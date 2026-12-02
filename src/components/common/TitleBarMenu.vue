<script setup lang="ts">
import { disable, enable, isEnabled } from '@tauri-apps/plugin-autostart'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { QuickPickItem } from '@/commands/quickPick'
import { getSettingsItems } from '@/commands/quickPickProviders'
import { useCommandStore } from '@/commands/registry'
import { backupDirPath, exportDirPath } from '@/composables/backupFiles'
import { useAppDistribution } from '@/composables/useAppDistribution'
import { useMenuKeyboard } from '@/composables/useMenuKeyboard'
import { usePortal } from '@/composables/usePortal'
import { useVaporTransition } from '@/composables/useVaporTransition'
import { i18n } from '@/i18n'
import { useKeybindsStore } from '@/stores/keybinds'
import { useToast } from '@/stores/toast'
import { AppError } from '@/utils/errors'
import { getLogDir, getSettingsDir } from '@/utils/settingsFs'
import { shortcutLabel } from '@/utils/shortcutLabel'

const menuOpen = ref(false)
const activeCategory = ref<string | null>(null)
const {
  visible: menuVisible,
  entering: menuEntering,
  leaving: menuLeaving,
} = useVaporTransition(menuOpen, { enterDuration: 200, leaveDuration: 150 })

const menuPortalRef = ref<HTMLElement | null>(null)
usePortal(menuPortalRef)

// 開く前に焦点のあった要素。キーボードで閉じたらここへ戻す
let returnFocusEl: HTMLElement | null = null

function toggleMenu() {
  if (menuOpen.value) {
    closeMenu()
    return
  }
  returnFocusEl = document.activeElement as HTMLElement | null
  menuOpen.value = true
}

function closeMenu() {
  if (menuPanelRef.value?.contains(document.activeElement)) {
    returnFocusEl?.focus()
  }
  menuOpen.value = false
  activeCategory.value = null
  clearConeGuard()
}

// ── Prediction cone ──
const menuPanelRef = ref<HTMLElement | null>(null)

const { activate: activateKeyboard, deactivate: deactivateKeyboard } =
  useMenuKeyboard({
    containerRef: menuPanelRef,
    itemSelector: 'button',
    onClose: closeMenu,
  })

watch(menuVisible, (v) => {
  if (v) nextTick(activateKeyboard)
  else deactivateKeyboard()
})
const coneGuardRef = ref<HTMLElement | null>(null)

function onCategoryEnter(cat: string) {
  if (activeCategory.value && activeCategory.value !== cat) {
    if (coneGuardRef.value) return
  }
  activeCategory.value = cat
}

function onMenuMouseMove(e: MouseEvent) {
  if (!activeCategory.value || !menuPanelRef.value) {
    clearConeGuard()
    return
  }

  const panel = menuPanelRef.value.getBoundingClientRect()
  const subRight = panel.right + 220

  const cx = e.clientX - panel.left
  const cy = e.clientY - panel.top
  const rtX = subRight - panel.left
  const rtY = 0 - panel.top
  const rbY = window.innerHeight - panel.top

  if (!coneGuardRef.value) {
    const guard = document.createElement('div')
    guard.style.cssText =
      'position:absolute;inset:0;pointer-events:auto;z-index:1;'
    menuPanelRef.value.appendChild(guard)
    coneGuardRef.value = guard
    guard.addEventListener('mousemove', onGuardMove)
    guard.addEventListener('mouseleave', clearConeGuard)
  }

  coneGuardRef.value.style.clipPath = `polygon(${cx}px ${cy}px, ${rtX}px ${rtY}px, ${rtX}px ${rbY}px)`
}

function onGuardMove(_e: MouseEvent) {
  const el = document.elementFromPoint(_e.clientX, _e.clientY)
  if (el && el !== coneGuardRef.value) {
    clearConeGuard()
  }
}

function clearConeGuard() {
  if (coneGuardRef.value) {
    coneGuardRef.value.remove()
    coneGuardRef.value = null
  }
}

// ── Autostart ──
// Microsoft Store 版はログイン時の起動をまだ登録できないので出さない (#849)
const { managesItself } = useAppDistribution()
const autostartEnabled = ref(false)

onMounted(async () => {
  try {
    autostartEnabled.value = await isEnabled()
  } catch {
    // autostart not available (e.g. web)
  }
})

async function toggleAutostart() {
  try {
    if (autostartEnabled.value) {
      await disable()
    } else {
      await enable()
    }
    autostartEnabled.value = await isEnabled()
  } catch (e) {
    useToast().show(
      i18n.tsx._titleBarMenu.autostartFailed({ hint: AppError.from(e).hint }),
      'error',
    )
  }
}

async function openDir(resolve: () => Promise<string>) {
  try {
    const dir = await resolve()
    if (dir) await revealItemInDir(dir)
  } catch (e) {
    useToast().show(
      i18n.tsx._titleBarMenu.openFolderFailed({ hint: AppError.from(e).hint }),
      'error',
    )
  }
  closeMenu()
}

const openSettingsDir = () => openDir(getSettingsDir)
const openLogDir = () => openDir(getLogDir)
const openBackupDir = () => openDir(backupDirPath)
const openDownloadDir = () => openDir(exportDirPath)

// ── Actions ──
// ズームはコマンド経由 (キーバインドと同じ経路で settings.json5 に残る, #704)。
// 表示するショートカットもユーザーの割り当てから引く
const commandStore = useCommandStore()
const keybindsStore = useKeybindsStore()
function runZoom(id: 'zoom-in' | 'zoom-out' | 'zoom-reset') {
  commandStore.execute(id)
}
function zoomShortcut(id: string): string {
  const cmd = commandStore.commands.get(id)
  const s = cmd ? keybindsStore.resolveShortcuts(cmd)[0] : undefined
  return s ? shortcutLabel(s) : ''
}

// 設定の種類。定義元はコマンドパレットの設定の一覧と同じ (SETTINGS_SECTIONS、#1035)。
// 露出 (開発者モード) と端末の条件で変わるので、開くたびに引く
const settingsItems = computed(() => (menuOpen.value ? getSettingsItems() : []))

function openSetting(item: QuickPickItem) {
  closeMenu()
  item.action?.()
}

function reloadApp() {
  closeMenu()
  window.location.reload()
}

defineExpose({ toggleMenu })
</script>

<template>
  <div
    v-if="menuVisible"
    ref="menuPortalRef"
    :class="[$style.backdrop, menuEntering && $style.enter, menuLeaving && $style.leave]"
    @click="closeMenu"
  >
    <div ref="menuPanelRef" :class="$style.panel" @click.stop @mousemove="onMenuMouseMove">
      <!-- アプリの設定の入口 (ボトムバーの右端は知らせだけにした)。コマンドパレットへ
           飛ばさず、ここで設定の種類を選んでそのウィンドウを開く -->
      <div
        :class="$style.categoryItem"
        @mouseenter="onCategoryEnter('settings')"
        @click="onCategoryEnter('settings')"
      >
        <button class="_popupItem" :class="[activeCategory === 'settings' && $style.itemActive]">
          <i class="ti ti-settings" />
          <span>{{ i18n.ts._common.settings }}</span>
          <i class="ti ti-chevron-right" :class="$style.chevron" />
        </button>
        <div v-if="activeCategory === 'settings'" :class="$style.sub">
          <button
            v-for="item in settingsItems"
            :key="item.id"
            class="_popupItem"
            @click="openSetting(item)"
          >
            <i :class="'ti ti-' + item.icon" />
            <span>{{ item.label }}</span>
          </button>
        </div>
      </div>
      <div
        :class="$style.categoryItem"
        @mouseenter="onCategoryEnter('file')"
        @click="onCategoryEnter('file')"
      >
        <button class="_popupItem" :class="[activeCategory === 'file' && $style.itemActive]">
          <i class="ti ti-file" />
          <span>{{ i18n.ts._titleBarMenu.file }}</span>
          <i class="ti ti-chevron-right" :class="$style.chevron" />
        </button>
        <div v-if="activeCategory === 'file'" :class="$style.sub">
          <button class="_popupItem" @click="openSettingsDir">
            <i class="ti ti-folder-open" />
            <span>{{ i18n.ts._titleBarMenu.openSettingsFolder }}</span>
          </button>
          <button class="_popupItem" @click="openLogDir">
            <i class="ti ti-folder-open" />
            <span>{{ i18n.ts._titleBarMenu.openLogFolder }}</span>
          </button>
          <button class="_popupItem" @click="openDownloadDir">
            <i class="ti ti-folder-down" />
            <span>{{ i18n.ts._titleBarMenu.openDownloadFolder }}</span>
          </button>
          <button class="_popupItem" @click="openBackupDir">
            <i class="ti ti-database-export" />
            <span>{{ i18n.ts._titleBarMenu.openBackupFolder }}</span>
          </button>
          <div v-if="managesItself" class="_popupDivider" />
          <button v-if="managesItself" class="_popupItem" @click="toggleAutostart">
            <i class="ti ti-power" />
            <span>{{ i18n.ts._titleBarMenu.launchAtStartup }}</span>
            <i :class="[autostartEnabled ? 'ti ti-check' : 'ti ti-minus', $style.kbd]" />
          </button>
        </div>
      </div>
      <div
        :class="$style.categoryItem"
        @mouseenter="onCategoryEnter('view')"
        @click="onCategoryEnter('view')"
      >
        <button class="_popupItem" :class="[activeCategory === 'view' && $style.itemActive]">
          <i class="ti ti-layout" />
          <span>{{ i18n.ts._titleBarMenu.view }}</span>
          <i class="ti ti-chevron-right" :class="$style.chevron" />
        </button>
        <div v-if="activeCategory === 'view'" :class="$style.sub">
          <button class="_popupItem" @click="runZoom('zoom-in')">
            <i class="ti ti-zoom-in" />
            <span>{{ i18n.ts._titleBarMenu.zoomIn }}</span>
            <kbd :class="$style.kbd">{{ zoomShortcut('zoom-in') }}</kbd>
          </button>
          <button class="_popupItem" @click="runZoom('zoom-out')">
            <i class="ti ti-zoom-out" />
            <span>{{ i18n.ts._titleBarMenu.zoomOut }}</span>
            <kbd :class="$style.kbd">{{ zoomShortcut('zoom-out') }}</kbd>
          </button>
          <button class="_popupItem" @click="runZoom('zoom-reset')">
            <i class="ti ti-zoom-reset" />
            <span>{{ i18n.ts._titleBarMenu.zoomReset }}</span>
            <kbd :class="$style.kbd">{{ zoomShortcut('zoom-reset') }}</kbd>
          </button>
          <div class="_popupDivider" />
          <button class="_popupItem" @click="reloadApp">
            <i class="ti ti-refresh" />
            <span>{{ i18n.ts._common.reload }}</span>
            <kbd :class="$style.kbd">Ctrl+Shift+R</kbd>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style lang="scss" module>
$menu-bg: color-mix(in srgb, var(--nd-navBg) 50%, var(--nd-deckBg));

.backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--nd-z-popup);
  background: rgba(0, 0, 0, 0.08);
}

.enter {
  animation: fadeIn var(--nd-duration-base) var(--nd-ease-decel);
}

.leave {
  animation: fadeOut var(--nd-duration-base) var(--nd-ease-decel) forwards;
}

@keyframes fadeIn {
  from { opacity: 0; }
}

@keyframes fadeOut {
  to { opacity: 0; }
}

.panel {
  position: fixed;
  top: 32px;
  left: 0;
  min-width: 160px;
  box-shadow: var(--nd-shadow-m);
  font-size: 14px;
  z-index: calc(var(--nd-z-popup) + 1);
  background: $menu-bg;

  button {
    font-size: inherit;
  }
}

.itemActive {
  background: var(--nd-buttonHoverBg);
}

.categoryItem {
  position: relative;
}

.chevron {
  margin-left: auto;
  font-size: var(--nd-font-sm);
  opacity: 0.4;
}

.sub {
  position: absolute;
  left: 100%;
  top: 0;
  min-width: 180px;
  // 設定の種類は多い。窓が低い / 拡大表示のときに画面の下へはみ出すと、ページは
  // スクロールしないので末尾を選べなくなる。32px はパネルの上端 (タイトルバーの高さ)
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  overscroll-behavior: contain;
  border-radius: 0;
  box-shadow: var(--nd-shadow-m);
  font-size: 14px;
  background: $menu-bg;
}

.kbd {
  margin-left: auto;
  font-size: var(--nd-font-sm);
  opacity: 0.4;
  font-family: inherit;
}
</style>
