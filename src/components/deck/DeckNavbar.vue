<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, useCssModule, watch } from 'vue'
import { isColumnExposed } from '@/columns/exposure'
import { useCommandStore } from '@/commands/registry'
import AccountAvatar from '@/components/common/AccountAvatar.vue'
import AccountPickerSheet from '@/components/common/AccountPickerSheet.vue'
import ColumnBadges from '@/components/common/ColumnBadges.vue'
import { clearAccountNoteCache } from '@/composables/cacheMaintenance'
import { useAccountActions } from '@/composables/useAccountActions'
import { useColumnBadge } from '@/composables/useColumnBadge'
import { COLUMN_ICONS, COLUMN_LABELS } from '@/composables/useColumnTabs'
import { useMultiAccountAdapters } from '@/composables/useMultiAccountAdapters'
import { useNavbarResize } from '@/composables/useNavbarResize'
import { useNavigation } from '@/composables/useNavigation'
import {
  accountTargetId,
  navbarTargetId,
  useSpotlightStore,
} from '@/composables/useSpotlight'
import { i18n } from '@/i18n'
import {
  type Account,
  getAccountAvatarUrl,
  getAccountLabel,
  isGuestAccount,
  useAccountsStore,
} from '@/stores/accounts'
import { useConfirm } from '@/stores/confirm'
import { isNavDivider, type NavItem, useDeckStore } from '@/stores/deck'
import { useOfflineModeStore } from '@/stores/offlineMode'
import { useRealtimeModeStore } from '@/stores/realtimeMode'
import { useStreamingStore } from '@/stores/streaming'
import { useToast } from '@/stores/toast'
import { useIsCompactLayout } from '@/stores/ui'
import { useWindowsStore } from '@/stores/windows'
import {
  clearAvailableTlCache,
  detectAvailableTimelines,
} from '@/utils/customTimelines'
import { AppError } from '@/utils/errors'
import { hapticLight, hapticMedium } from '@/utils/haptics'
import DeckLaunchPad from './DeckLaunchPad.vue'
import DeckProfileMenu from './DeckProfileMenu.vue'
import DeckSettingsMenu from './DeckSettingsMenu.vue'
import LogoutDialog from './LogoutDialog.vue'
import NavAccountMenu from './NavAccountMenu.vue'

const props = defineProps<{
  mobileDrawerOpen: boolean
  showProfileMenu: boolean
  showSettingsMenu: boolean
  updateAvailable: boolean
}>()

const { getOrCreate } = useMultiAccountAdapters()

const emit = defineEmits<{
  'open-compose': []
  'update:mobileDrawerOpen': [value: boolean]
  'update:showProfileMenu': [value: boolean]
  'update:showSettingsMenu': [value: boolean]
}>()

const $style = useCssModule()
const { navigateToLogin } = useNavigation()
const accountActions = useAccountActions()
const { confirm } = useConfirm()
const commandStore = useCommandStore()
const deckStore = useDeckStore()

/**
 * 表示するナビ項目。開発者向けカラムのボタンは開発者モードが off なら出さない
 * (#1034)。navbar.json5 からは消さないので、on に戻せばそのまま戻る
 */
const navItems = computed(() =>
  deckStore.navItems.filter(
    (item) => isNavDivider(item) || isColumnExposed(item.type),
  ),
)
const offlineModeStore = useOfflineModeStore()
const realtimeModeStore = useRealtimeModeStore()
const windowsStore = useWindowsStore()
const isCompact = useIsCompactLayout()
const { getBadge, clearBadge } = useColumnBadge()
const spotlightStore = useSpotlightStore()

function isNavSpotlighted(item: NavItem): boolean {
  if (isNavDivider(item)) return false
  return spotlightStore.spotlights.has(
    navbarTargetId(item.type, item.accountId),
  )
}

function isAccountSpotlighted(id: string): boolean {
  return spotlightStore.spotlights.has(accountTargetId(id))
}
function clearAccountSpotlight(id: string): void {
  spotlightStore.clear(accountTargetId(id))
}

const accountAttentionCount = computed(
  () =>
    accountsStore.accounts.filter((a) => !a.hasToken && !isGuestAccount(a))
      .length,
)

async function toggleOfflineMode() {
  const isOn = offlineModeStore.isOfflineMode
  const ok = await confirm({
    title: isOn
      ? i18n.ts._deckNavbar.disableOfflineTitle
      : i18n.ts._deckNavbar.enableOfflineTitle,
    message: isOn
      ? i18n.ts._deckNavbar.disableOfflineMessage
      : i18n.ts._deckNavbar.enableOfflineMessage,
    okLabel: isOn ? i18n.ts._deckNavbar.turnOff : i18n.ts._common.switch,
    cancelLabel: i18n.ts._common.cancel,
    type: 'question',
  })
  if (ok) await offlineModeStore.toggle()
}

async function toggleRealtimeMode() {
  const isRealtime = realtimeModeStore.isRealtime
  const ok = await confirm({
    title: isRealtime
      ? i18n.ts._deckNavbar.pollingTitle
      : i18n.ts._deckNavbar.realtimeTitle,
    message: isRealtime
      ? i18n.ts._deckNavbar.pollingMessage
      : i18n.ts._deckNavbar.realtimeMessage,
    okLabel: i18n.ts._common.switch,
    cancelLabel: i18n.ts._common.cancel,
    type: 'question',
  })
  if (ok) realtimeModeStore.toggle()
}

const sidebarType = computed(() => {
  const col = deckStore.columns.find((c) => c.sidebar)
  return col?.type ?? null
})

function navIcon(type: string): string {
  return `ti-${COLUMN_ICONS[type] ?? 'layout-grid'}`
}

function navLabel(item: NavItem): string {
  if (isNavDivider(item)) return ''
  return item.label || COLUMN_LABELS[item.type] || item.type
}

function getNavAction(item: NavItem): () => void {
  if (isNavDivider(item))
    return () => {
      /* divider has no action */
    }
  return () => {
    // spotlight 中のボタンをユーザーがクリック = 認識した。即 clear
    spotlightStore.clear(navbarTargetId(item.type, item.accountId))
    clearBadge(item.type)
    deckStore.toggleSidebarColumn(item.type, item.accountId, {
      ...item.columnProps,
      ...(item.label ? { name: item.label } : {}),
    })
  }
}

function getNavBadge(item: NavItem): number {
  if (isNavDivider(item)) return 0
  return getBadge(item.type)
}

const toastCenter = useToast()

function closeDrawerAndDo(fn: () => void) {
  emit('update:mobileDrawerOpen', false)
  nextTick(fn)
}
const accountsStore = useAccountsStore()
const streamingStore = useStreamingStore()

// オフラインモード中は取りに行かず、解除されたら取り直す (#1350)。
// 口座の数だけを見ていると、見送った分が再起動まで出ない
watch(
  [() => accountsStore.accounts.length, () => offlineModeStore.isOfflineMode],
  () => {
    if (offlineModeStore.isOfflineMode) return
    for (const acc of accountsStore.accounts) {
      if (acc.hasToken) {
        streamingStore.fetchOnlineStatus(acc.id, acc.userId)
      } else {
        streamingStore.disconnect(acc.id)
      }
    }
  },
  { immediate: true },
)

const statusClassMap: Record<string, string> = {
  online: $style.statusOnline,
  active: $style.statusActive,
  offline: $style.statusOffline,
  unknown: $style.statusUnknown,
}

function onlineStatusClass(accountId: string): string | undefined {
  return statusClassMap[streamingStore.getState(accountId)]
}

// Navbar resize
const {
  navWidth,
  navCollapsed,
  isResizing,
  toggleNav,
  handleResize,
  startResize,
} = useNavbarResize()
const subButtonsHovered = ref(false)

// Launch pad ("もっと")
const showLaunchPad = ref(false)
const launchPadAnchor = ref<{ x: number; y: number } | null>(null)

function openLaunchPad(e: MouseEvent) {
  if (!isCompact.value) {
    const btn = e.currentTarget as HTMLElement
    const btnRect = btn.getBoundingClientRect()
    const navRect = btn.closest('nav')?.getBoundingClientRect() ?? btnRect
    launchPadAnchor.value = {
      x: navRect.right + 8,
      y: btnRect.top + btnRect.height / 2,
    }
  } else {
    launchPadAnchor.value = null
  }
  closeDrawerAndDo(() => {
    showLaunchPad.value = true
  })
}

function toggleProfileMenu() {
  if (props.showProfileMenu) {
    emit('update:showProfileMenu', false)
  } else {
    closeDrawerAndDo(() => emit('update:showProfileMenu', true))
  }
}

function toggleSettingsMenu() {
  if (props.showSettingsMenu) {
    emit('update:showSettingsMenu', false)
  } else {
    closeDrawerAndDo(() => emit('update:showSettingsMenu', true))
  }
}

// Account menu
const accountMenuId = ref<string | null>(null)
const showAccountPopup = ref(false)

function toggleAccountPopup() {
  if (showAccountPopup.value) {
    showAccountPopup.value = false
    accountMenuId.value = null
  } else {
    closeDrawerAndDo(() => {
      showAccountPopup.value = true
      accountMenuId.value = null
    })
  }
}
const selectedAccount = computed(() =>
  accountsStore.accounts.find((a) => a.id === accountMenuId.value),
)
const accountModes = ref<Record<string, Record<string, boolean>>>({})
const accountIsAdmin = ref<Record<string, boolean>>({})
const togglingMode = ref(false)
const modeError = ref<string | null>(null)

function toggleAccountMenu(id: string) {
  if (accountMenuId.value === id) {
    accountMenuId.value = null
    return
  }
  accountMenuId.value = id
  modeError.value = null
  loadAccountModes(id)
}

function onDocumentClick() {
  if (showAccountPopup.value) {
    showAccountPopup.value = false
    accountMenuId.value = null
    return
  }
  accountMenuId.value = null
}

document.addEventListener('click', onDocumentClick)
onUnmounted(() => document.removeEventListener('click', onDocumentClick))

async function loadAccountModes(id: string) {
  try {
    const result = await detectAvailableTimelines(id)
    accountModes.value = { ...accountModes.value, [id]: result.modes }
  } catch {
    // non-critical
  }
  try {
    const adapter = await getOrCreate(id)
    if (!adapter) return
    const me = (await adapter.api.getSelf()) as Record<string, unknown>
    accountIsAdmin.value = {
      ...accountIsAdmin.value,
      [id]: me.isAdmin === true || me.isModerator === true,
    }
  } catch {
    // non-critical
  }
}

async function toggleAccountMode(accountId: string, key: string) {
  togglingMode.value = true
  modeError.value = null
  try {
    const modes = accountModes.value[accountId] ?? {}
    const newValue = !modes[key]
    const adapter = await getOrCreate(accountId)
    if (!adapter) throw new Error('account not found')
    await adapter.api.updateUserSetting(key, newValue)
    accountModes.value = {
      ...accountModes.value,
      [accountId]: { ...modes, [key]: newValue },
    }
    clearAvailableTlCache(accountId)
    accountsStore.bumpModeVersion(accountId)
  } catch (e) {
    const err = AppError.from(e)
    if (err.isAuth || err.apiCode === 'PERMISSION_DENIED') {
      modeError.value = i18n.ts._deckNavbar.permissionDenied
    } else {
      modeError.value = err.message
    }
  } finally {
    togglingMode.value = false
  }
}

const logoutTargetId = ref<string | null>(null)

function showLogoutDialog(id: string) {
  logoutTargetId.value = id
  accountMenuId.value = null
}

function logoutKeepData() {
  if (!logoutTargetId.value) return
  const acc = accountsStore.accountMap.get(logoutTargetId.value)
  if (acc) accountActions.logoutConfirmed(acc)
  logoutTargetId.value = null
}

function logoutDeleteAll() {
  if (!logoutTargetId.value) return
  const acc = accountsStore.accountMap.get(logoutTargetId.value)
  // ゲストは LogoutDialog が削除の確認そのもの。それ以外は取り消せない削除なので
  // デスクトップと同じ確認とオフライン中の保護を通す
  if (acc && isGuestAccount(acc)) accountActions.deleteAccountData(acc)
  else if (acc) accountActions.deleteAccount(acc)
  logoutTargetId.value = null
}

async function clearAccountCache(accountId: string) {
  const acc = accountsStore.accountMap.get(accountId)
  if (!acc) return
  const ok = await confirm({
    title: i18n.ts._common.clearCache,
    message: i18n.tsx._deckNavbar.clearCacheConfirm({
      account: getAccountLabel(acc),
    }),
    okLabel: i18n.ts._common.delete,
    type: 'danger',
  })
  if (!ok) return
  await clearAccountNoteCache(accountId)
}

function toggleFirstAccountMenu() {
  if (!isCompact.value) {
    commandStore.execute('account-menu')
    return
  }
  showAccountPopup.value = !showAccountPopup.value
  if (!showAccountPopup.value) accountMenuId.value = null
}

defineExpose({
  toggleNav,
  toggleFirstAccountMenu,
  handleResize,
  navWidth,
})
</script>

<template>
  <div :class="$style.wrapper">
    <nav
      :class="[
        $style.navbar,
        {
          [$style.drawerMode]: isCompact,
          [$style.drawerOpen]: props.mobileDrawerOpen,
        },
      ]"
      :style="isCompact ? undefined : { flexBasis: navWidth + 'px' }"
    >
      <div :class="$style.body">
        <!-- Top header -->
        <div :class="$style.top">
          <button
            class="_button"
            :class="$style.instanceBtn"
            :title="i18n.ts._windows.about"
            @click="closeDrawerAndDo(() => windowsStore.open('about'))"
          >
            <img src="/favicon.svg" :class="$style.instanceIcon" alt="NoteDeck" />
            <span v-if="props.updateAvailable" :class="$style.updateDot" />
          </button>
          <button
            v-if="!navCollapsed || isCompact"
            class="_button"
            :class="[$style.topBtn, offlineModeStore.isOfflineMode ? $style.offlineActive : $style.onlineActive]"
            :title="offlineModeStore.isOfflineMode ? i18n.ts._deckNavbar.switchToOnline : i18n.ts._deckNavbar.switchToOffline"
            @click="hapticLight(); toggleOfflineMode()"
          >
            <i :class="offlineModeStore.isOfflineMode ? 'ti ti-wifi-off' : 'ti ti-wifi'" />
          </button>
          <button
            v-if="!navCollapsed || isCompact"
            class="_button"
            :class="[$style.topBtn, realtimeModeStore.enabled ? $style.realtimeActive : $style.pollingActive, { [$style.itemDisabled]: offlineModeStore.isOfflineMode }]"
            :disabled="offlineModeStore.isOfflineMode"
            :title="realtimeModeStore.enabled ? i18n.ts._deckNavbar.switchToPolling : i18n.ts._deckNavbar.switchToRealtime"
            @click="hapticLight(); toggleRealtimeMode()"
          >
            <i :class="realtimeModeStore.enabled ? 'ti ti-bolt' : 'ti ti-bolt-off'" />
          </button>
        </div>

        <!-- Nav items (scrollable) -->
        <div :class="$style.topScroll">
          <div :class="$style.section">
            <template v-for="(navItem, navIdx) in navItems" :key="navIdx">
              <div v-if="isNavDivider(navItem)" :class="$style.divider" />
              <button
                v-else
                class="_button"
                :class="[
                  $style.item,
                  { [$style.sidebarActive]: sidebarType === navItem.type },
                  isNavSpotlighted(navItem) && $style.spotlighted,
                ]"
                :title="navLabel(navItem)"
                @click="hapticLight(); closeDrawerAndDo(getNavAction(navItem))"
              >
                <div :class="$style.iconWrap">
                  <i :class="['ti', navIcon(navItem.type)]" />
                  <span v-if="getNavBadge(navItem) > 0" :key="getNavBadge(navItem)" :class="$style.badge">{{ getNavBadge(navItem) > 99 ? '99+' : getNavBadge(navItem) }}</span>
                  <ColumnBadges :account-id="navItem.accountId" />
                </div>
                <span :class="$style.label">{{ navLabel(navItem) }}</span>
              </button>
            </template>
            <button
              v-if="!isCompact"
              class="_button"
              :class="$style.item"
              :title="i18n.ts._deckNavbar.more"
              @click="hapticLight(); openLaunchPad($event)"
            >
              <div :class="$style.iconWrap">
                <i class="ti ti-grid-dots" />
              </div>
              <span :class="$style.label">{{ i18n.ts._deckNavbar.more }}</span>
            </button>
          </div>
        </div>

        <!-- Bottom fixed section: buttons -->
        <div :class="[$style.section, $style.bottomSection]">
          <!-- Mobile-only: more, profile & settings -->
          <div v-if="isCompact" :class="$style.mobileOnly">
            <button
              class="_button"
              :class="$style.item"
              :title="i18n.ts._deckNavbar.more"
              @click="hapticLight(); openLaunchPad($event)"
            >
              <i class="ti ti-grid-dots" />
              <span :class="$style.label">{{ i18n.ts._deckNavbar.more }}</span>
            </button>
            <div :class="$style.menuWrap">
              <button
                class="_button"
                :class="$style.item"
                :title="i18n.ts._common.profile"
                @pointerdown.stop
                @click.stop="toggleProfileMenu()"
              >
                <i class="ti ti-layout" />
                <span :class="$style.label">{{ i18n.ts._common.profile }}</span>
              </button>
              <DeckProfileMenu :show="props.showProfileMenu" @close="emit('update:showProfileMenu', false)" />
            </div>
            <div :class="$style.menuWrap">
              <button
                class="_button"
                :class="$style.item"
                :title="i18n.ts._common.settings"
                @pointerdown.stop
                @click.stop="toggleSettingsMenu()"
              >
                <i class="ti ti-settings" />
                <span :class="$style.label">{{ i18n.ts._common.settings }}</span>
              </button>
              <DeckSettingsMenu :show="props.showSettingsMenu" @close="emit('update:showSettingsMenu', false)" />
            </div>
            <!-- アプリの通知 (受信トレイ)。デスクトップはボトムバーの受信トレイボタン -->
            <button
              class="_button"
              :class="$style.item"
              data-notification-bell
              :title="i18n.ts._notificationCenter.title"
              :aria-expanded="toastCenter.inboxOpen.value"
              @click="closeDrawerAndDo(() => toastCenter.setInboxOpen(true))"
            >
              <div :class="$style.iconWrap">
                <i class="ti ti-inbox" />
                <span v-if="toastCenter.unreadCount.value > 0" :key="toastCenter.unreadCount.value" :class="$style.badge">{{ toastCenter.unreadCount.value > 99 ? '99+' : toastCenter.unreadCount.value }}</span>
              </div>
              <span :class="$style.label">{{ i18n.ts._notificationCenter.title }}</span>
            </button>
          </div>
          <div v-if="isCompact" :class="$style.divider" />

          <!-- Offline/Realtime mode (collapsed desktop only) -->
          <template v-if="navCollapsed && !isCompact">
            <button
              class="_button"
              :class="[$style.item, offlineModeStore.isOfflineMode ? $style.offlineActive : $style.onlineActive]"
              :title="offlineModeStore.isOfflineMode ? i18n.ts._deckNavbar.switchToOnline : i18n.ts._deckNavbar.switchToOffline"
              @click="hapticLight(); toggleOfflineMode()"
            >
              <div :class="$style.iconWrap">
                <i :class="offlineModeStore.isOfflineMode ? 'ti ti-wifi-off' : 'ti ti-wifi'" />
              </div>
              <span :class="$style.label">{{ offlineModeStore.isOfflineMode ? i18n.ts._common.offline : i18n.ts._deckNavbar.online }}</span>
            </button>
            <button
              class="_button"
              :class="[$style.item, realtimeModeStore.enabled ? $style.realtimeActive : $style.pollingActive, { [$style.itemDisabled]: offlineModeStore.isOfflineMode }]"
              :disabled="offlineModeStore.isOfflineMode"
              :title="realtimeModeStore.enabled ? i18n.ts._deckNavbar.switchToPolling : i18n.ts._deckNavbar.switchToRealtime"
              @click="hapticLight(); toggleRealtimeMode()"
            >
              <div :class="$style.iconWrap">
                <i :class="realtimeModeStore.enabled ? 'ti ti-bolt' : 'ti ti-bolt-off'" />
              </div>
              <span :class="$style.label">{{ realtimeModeStore.enabled ? i18n.ts._deckNavbar.realtime : i18n.ts._common.polling }}</span>
            </button>
          </template>

          <!-- Post button -->
          <button
            class="_button"
            :class="$style.postBtn"
            :title="i18n.ts._commands.compose"
            @click="hapticMedium(); closeDrawerAndDo(() => emit('open-compose'))"
          >
            <i class="ti ti-pencil" />
            <span :class="$style.label">{{ i18n.ts._common.note }}</span>
          </button>

          <!-- Account button -->
          <div :class="[$style.menuWrap, $style.accountWrap]">
            <button
              class="_button"
              :class="$style.item"
              :title="i18n.ts._common.account"
              @pointerdown.stop
              @click.stop="isCompact ? toggleAccountPopup() : commandStore.execute('account-menu')"
            >
              <div :class="$style.iconWrap">
                <i class="ti ti-user" />
                <span v-if="accountAttentionCount > 0" :key="accountAttentionCount" :class="$style.badge">{{ accountAttentionCount > 99 ? '99+' : accountAttentionCount }}</span>
              </div>
              <span :class="$style.label">{{ i18n.ts._common.account }}</span>
            </button>
            <!-- Mobile: bottom sheet (アカウント選択の共通シート #1018) -->
            <AccountPickerSheet
              v-if="isCompact"
              :show="showAccountPopup"
              :accounts="accountsStore.accounts"
              :active-id="accountMenuId"
              :row-class="(id: string) => isAccountSpotlighted(id) ? $style.accountRowSpotlighted : undefined"
              has-next
              @select="clearAccountSpotlight($event); toggleAccountMenu($event)"
              @close="showAccountPopup = false; accountMenuId = null"
            >
              <!-- ストリーミング接続状態はナビバーだけの情報なのでここで重ねる -->
              <template #avatar="{ account }">
                <span :class="$style.avatarWrap">
                  <AccountAvatar
                    :src="getAccountAvatarUrl(account)"
                    :host="account.host"
                    :size="32"
                    show-server
                    badge-background="var(--nd-navBg)"
                  />
                  <span :class="[$style.onlineIndicator, onlineStatusClass(account.id)]" />
                </span>
              </template>
              <template #footer>
                <div :class="$style.accountPopupDivider" />
                <button
                  class="_button"
                  :class="$style.accountAddBtn"
                  @click="showAccountPopup = false; closeDrawerAndDo(navigateToLogin)"
                >
                  <div :class="$style.accountPopupIcon"><i class="ti ti-plus" /></div>
                  <span>{{ i18n.ts._commands.login }}</span>
                </button>
              </template>
            </AccountPickerSheet>
            <NavAccountMenu
              v-if="showAccountPopup && selectedAccount"
              :key="accountMenuId!"
              show
              :account="selectedAccount"
              :modes="accountModes[selectedAccount.id] ?? {}"
              :toggling-mode="togglingMode"
              :mode-error="modeError"
              :is-admin="accountIsAdmin[selectedAccount.id] ?? false"
              @toggle-mode="toggleAccountMode(selectedAccount.id, $event)"
              @logout="showAccountPopup = false; showLogoutDialog(selectedAccount.id)"
              @relogin="(host: string) => { showAccountPopup = false; closeDrawerAndDo(() => navigateToLogin(host)) }"
              @clear-cache="showAccountPopup = false; clearAccountCache(selectedAccount.id)"
              @close="accountMenuId = null"
            />
          </div>
        </div>
      </div>

      <!-- Sub buttons (protruding tab) -->
      <div v-if="!isCompact" :class="$style.subButtons" @mouseenter="subButtonsHovered = true" @mouseleave="subButtonsHovered = false">
        <div :class="$style.subButton">
          <svg viewBox="0 0 16 64" :class="$style.subButtonShape">
            <g transform="matrix(0.333333,0,0,0.222222,0.000895785,21.3333)">
              <path d="M47.488,7.995C47.79,10.11 47.943,12.266 47.943,14.429C47.997,26.989 47.997,84 47.997,84C47.997,84 44.018,118.246 23.997,133.5C-0.374,152.07 -0.003,192 -0.003,192L-0.003,-96C-0.003,-96 0.151,-56.216 23.997,-37.5C40.861,-24.265 46.043,-1.243 47.488,7.995Z" fill="currentColor" />
            </g>
          </svg>
          <button class="_button" :class="$style.subButtonClickable" :title="i18n.ts._deckNavbar.editNavbar" @click="windowsStore.open('navEditor')">
            <i class="ti ti-settings-2" :class="$style.subButtonIcon" />
          </button>
        </div>
        <div :class="$style.subButtonGapFill" />
        <div :class="$style.subButtonGapFillDivider" />
        <div :class="$style.subButton">
          <svg viewBox="0 0 16 64" :class="$style.subButtonShape">
            <g transform="matrix(0.333333,0,0,0.222222,0.000895785,21.3333)">
              <path d="M47.488,7.995C47.79,10.11 47.943,12.266 47.943,14.429C47.997,26.989 47.997,84 47.997,84C47.997,84 44.018,118.246 23.997,133.5C-0.374,152.07 -0.003,192 -0.003,192L-0.003,-96C-0.003,-96 0.151,-56.216 23.997,-37.5C40.861,-24.265 46.043,-1.243 47.488,7.995Z" fill="currentColor" />
            </g>
          </svg>
          <button class="_button" :class="$style.subButtonClickable" :title="i18n.ts._commands.toggleSidebar" @click="toggleNav">
            <i :class="[navCollapsed ? 'ti ti-chevron-right' : 'ti ti-chevron-left', $style.subButtonIcon]" />
          </button>
        </div>
      </div>

      <!-- Mobile: nav editor button -->
      <div v-if="isCompact && props.mobileDrawerOpen" :class="$style.mobileSubButton">
        <svg viewBox="0 0 16 64" :class="$style.subButtonShape">
          <g transform="matrix(0.333333,0,0,0.222222,0.000895785,21.3333)">
            <path d="M47.488,7.995C47.79,10.11 47.943,12.266 47.943,14.429C47.997,26.989 47.997,84 47.997,84C47.997,84 44.018,118.246 23.997,133.5C-0.374,152.07 -0.003,192 -0.003,192L-0.003,-96C-0.003,-96 0.151,-56.216 23.997,-37.5C40.861,-24.265 46.043,-1.243 47.488,7.995Z" fill="currentColor" />
          </g>
        </svg>
        <button class="_button" :class="$style.subButtonClickable" :title="i18n.ts._deckNavbar.editNavbar" @click="closeDrawerAndDo(() => windowsStore.open('navEditor'))">
          <i class="ti ti-settings-2" :class="$style.subButtonIcon" />
        </button>
      </div>
    </nav>

    <!-- Resize handle -->
    <div
      v-if="!isCompact"
      :class="[$style.resizeHandle, { [$style.resizeActive]: isResizing }]"
      :style="subButtonsHovered ? { pointerEvents: 'none' } : undefined"
      @pointerdown="startResize"
    />

    <LogoutDialog
      :show="logoutTargetId != null"
      :is-guest="logoutTargetId ? isGuestAccount(accountsStore.accountMap.get(logoutTargetId) as Account) : false"
      @keep-data="logoutKeepData"
      @delete-all="logoutDeleteAll"
      @cancel="logoutTargetId = null"
    />

    <DeckLaunchPad v-if="showLaunchPad" :anchor="launchPadAnchor" @close="showLaunchPad = false" />
  </div>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
@use '@/styles/spotlight' as *;
@use '@/styles/navMenu';

.wrapper {
  display: contents;
}

// ============================================================
// Left Navbar — base styles (all sizes)
// ============================================================
// 本家のナビバーは deckBg との境界線を持たない (背景色だけで面を分ける #1045)
.navbar {
  flex: 0 0 auto;
  display: flex;
  background: color-mix(in srgb, var(--nd-navBg) 50%, var(--nd-deckBg));
  position: relative;
  z-index: 1;
  container-type: inline-size;
  container-name: navbar;
}

.body {
  flex: 1;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  direction: rtl;

  > * {
    direction: ltr;
  }
}

// 本家 navbar の --top-height: 80px / padding-left: 6px (#1045)
.top {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  height: 80px;
  padding-left: 6px;
  flex-shrink: 0;
}

.instanceBtn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 1;
}

.instanceIcon {
  width: 38px;
  aspect-ratio: 1;
  border-radius: var(--nd-radius-md);
  user-select: none;
  -webkit-user-select: none;
}

.topBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 1;
  color: var(--nd-navFg, var(--nd-fg));

  :global(.ti) {
    font-size: 20px;
    opacity: 0.7;
    // 子要素の hover も nd-interactive (_buttons.scss) と同じ時間で遷移させる
    transition: opacity var(--nd-duration-base);
  }

  &:hover :global(.ti) {
    opacity: 1;
  }
}

.topScroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  direction: rtl;

  > * {
    direction: ltr;
  }
}

// 項目の背景 pill は本家と同じく左右 17px インセット (本家は
// `width: calc(100% - 34px)` の ::before。NoteDeck は item 自体を pill に
// しているので、section 側の padding で同じ位置に落とす) — #1045
.section {
  display: flex;
  flex-direction: column;
  padding: 0 16px;
}

// 本家 navbar の .bottom は padding-top: 20px
.bottomSection {
  flex-shrink: 0;
  padding-top: 20px;
}

.divider {
  height: 0;
  border-top: solid 0.5px var(--nd-divider);
  margin: 16px 0;
  align-self: stretch;
}

.item {
  display: flex;
  align-items: center;
  gap: 8px;
  // 17px (section) + 13px = 本家のアイコン左端 30px
  padding: 0 12px;
  line-height: 2.85rem;
  border-radius: var(--nd-radius-full);
  color: var(--nd-navFg, var(--nd-fg));
  font-size: var(--nd-font-body);
  white-space: nowrap;
  text-decoration: none;
  transition: background var(--nd-duration-base), color var(--nd-duration-base), transform var(--nd-duration-fast) var(--nd-ease-spring);

  // hover / 選択中はアクセント色 + accentedBg の pill (本家 navbar と同じ)
  &:hover {
    background: var(--nd-accentedBg);
    color: var(--nd-accentText);

    :global(.ti) {
      opacity: 1;
    }
  }

  :global(.ti) {
    @include nav-icon;
    flex-shrink: 0;
    width: 32px;
    text-align: center;
    opacity: 0.7;
  }
}

.sidebarActive {
  background: var(--nd-accentedBg);
  color: var(--nd-accentText);

  :global(.ti) {
    opacity: 1;
  }
}

// AI 操作の可視化 (Spotlight): 視覚仕様は @/styles/_spotlight.scss に集約。
// .sidebarActive は背景色のみで ::after/::before を使わないので隠す処理は不要。
.spotlighted {
  @include spotlight-fill;
}

.onlineActive {
  color: var(--nd-accentText);

  :global(.ti) {
    opacity: 1;
  }
}

.offlineActive {
  color: var(--nd-error);

  :global(.ti) {
    opacity: 1;
  }
}

.realtimeActive {
  color: var(--nd-warn);

  :global(.ti) {
    opacity: 1;
  }
}

.pollingActive {
  color: var(--nd-modePolling);

  :global(.ti) {
    opacity: 1;
  }
}


.itemDisabled {
  opacity: 0.35;
  pointer-events: none;
}

.iconWrap { @include nav-icon-wrap; }
.badge {
  @include nav-badge;
  // ナビバーには積み重ね数のバッジ (左上) が無く、右上はサーバーの
  // バッジが使うので、件数は目に入りやすい左上に出す
  bottom: auto;
  right: auto;
  top: -6px;
  left: -8px;
}

.label {
  overflow: hidden;
  text-overflow: ellipsis;
}

// Account popup — bottom sheet inside <dialog class="_nativeDialog">
/* AI Spotlight: account.switch でこの行の外周を光らせる (中身は潰さない) */
.accountRowSpotlighted {
  position: relative;
  @include spotlight-ring;
}

/* シート末尾の「アカウント追加」。アカウント行と同じ寸法に揃える */
.accountAddBtn {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 12px;
  min-height: 44px;
  width: 100%;
  font-size: var(--nd-font-md);
  color: var(--nd-fg);
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--nd-duration-base);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }
}

.accountPopupIcon {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--nd-buttonBg);
  color: var(--nd-fg);
  font-size: 14px;
  flex-shrink: 0;
}

.accountPopupDivider {
  height: 1px;
  background: var(--nd-divider);
  margin: 4px 0;
}

.avatarWrap {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
}

.onlineIndicator {
  position: absolute;
  bottom: 0;
  left: 0;
  width: 20%;
  height: 20%;
  border-radius: 50%;
  box-shadow: 0 0 0 3px var(--nd-navBg);
}

.statusOnline {
  background: var(--nd-statusOnline);
}

.statusActive {
  background: var(--nd-statusActive);
}

.statusOffline {
  background: var(--nd-statusOffline);
}

.statusUnknown {
  background: var(--nd-statusUnknown);
}




// 本家 navbar の .post: 展開時は高さ 40px の pill (#1045)
.postBtn {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 40px;
  padding: 0 12px;
  border-radius: var(--nd-radius-full);
  background: linear-gradient(90deg, var(--nd-buttonGradateA, var(--nd-accent)), var(--nd-buttonGradateB, var(--nd-accentDarken)));
  color: var(--nd-fgOnAccent);
  font-weight: var(--nd-weight-bold);
  font-size: var(--nd-font-body);
  white-space: nowrap;
  transition: transform var(--nd-duration-fast) var(--nd-ease-spring);

  &:hover {
    transform: scale(1.03);
    box-shadow: 0 4px 12px color-mix(in srgb, var(--nd-accent) 40%, transparent);
  }

  &:active {
    transform: scale(var(--nd-active-scale));
  }

  :global(.ti) {
    flex-shrink: 0;
    width: 32px;
    font-size: var(--nd-font-2xl);
    text-align: center;
  }
}

.resizeHandle {
  flex: 0 0 var(--nd-nav-resize-handle);
  cursor: col-resize;
  background: transparent;
  transition: background var(--nd-duration-base);
  z-index: 10;

  &:hover,
  &.resizeActive {
    background: var(--nd-accent);
    opacity: 0.4;
  }
}

.resizeActive {
  opacity: 0.6;
}

.subButtons {
  --sub-button-width: 20px;

  position: absolute;
  right: 0;
  bottom: 80px;
  translate: 100% 0;
  z-index: 11;
}

.subButton {
  display: block;
  position: relative;
  width: var(--sub-button-width);
  height: 50px;
  align-content: center;
}

.subButtonShape {
  position: absolute;
  z-index: 0;
  top: 0;
  bottom: 0;
  left: 0;
  margin: auto;
  width: var(--sub-button-width);
  height: calc(var(--sub-button-width) * 4);
  pointer-events: none;
  color: color-mix(in srgb, var(--nd-navBg) 50%, var(--nd-deckBg));
}

.subButtonClickable {
  position: absolute;
  z-index: 1;
  display: block;
  max-width: unset;
  width: 24px;
  height: 42px;
  top: 0;
  bottom: 0;
  left: -4px;
  margin: auto;
  font-size: 13px;
  color: var(--nd-navFg, var(--nd-fg));
  cursor: pointer;

  :global(.ti) {
    opacity: 0.7;
    transition: opacity var(--nd-duration-base);
  }

  &:hover :global(.ti) {
    opacity: 1;
  }
}

.subButtonIcon {
  margin-left: -4px;
}

.subButtonGapFill {
  position: relative;
  width: var(--sub-button-width);
  height: 64px;
  margin-top: -32px;
  margin-bottom: -32px;
  pointer-events: none;
  background: color-mix(in srgb, var(--nd-navBg) 50%, var(--nd-deckBg));
}

.subButtonGapFillDivider {
  position: relative;
  z-index: 1;
  margin-left: -2px;
  width: 14px;
  height: 1px;
  background: var(--nd-divider);
  pointer-events: none;
}

.mobileOnly {
  display: flex;
  flex-direction: column;
}

.menuWrap {
  position: relative;
  display: flex;
  flex-direction: column;
}

// 本家 navbar の .account は上下 20px の余白を持ち、ノート投稿ボタンから
// 離れて最下部に落ちる (#1045)
.accountWrap {
  margin-top: 20px;
}

.updateDot { @include update-dot; }

// ============================================================
// Icon-only mode — navbar adapts to its own width via
// Container Query. No class flags needed.
// ============================================================
@container navbar (max-width: 80px) {
  .body {
    overflow: visible;
    direction: ltr;
  }

  .label {
    display: none;
  }

  // アイコンのみ表示。寸法は本家 navbar の .root.iconOnly に合わせる (#1045)
  .top {
    height: auto;
    padding: 20px 0;
    justify-content: center;
  }

  .instanceIcon {
    width: 30px;
    border-radius: var(--nd-radius-md);
  }

  // 本家は `padding: 16px 0` の全幅項目に正方形の pill を敷く。
  // NoteDeck は item 自体を pill にしているので同じ実寸の円で置き換える
  .item {
    justify-content: center;
    padding: 0;
    width: 52px;
    height: 52px;
    margin: 0 auto;
    border-radius: 50%;

    :global(.ti) { @include nav-icon; }
  }

  .section {
    padding: 0;
    align-items: center;
  }

  .divider {
    width: calc(100% - 32px);
    margin: 8px auto;
  }

  .postBtn {
    width: 52px;
    height: 52px;
    padding: 0;
    margin: 0 auto;
    border-radius: 50%;
    justify-content: center;

    :global(.ti) { @include nav-icon; }
  }
}

// ============================================================
// Drawer mode (mobile platform)
// ============================================================
.drawerMode {
  position: fixed;
  top: 0;
  left: 0;
  bottom: 0;
  z-index: calc(var(--nd-z-navbar) + 1);
  width: 250px !important;
  flex-basis: 250px !important;
  padding-top: max(var(--nd-safe-area-top, env(safe-area-inset-top)), 12px);
  padding-bottom: var(--nd-safe-area-bottom, env(safe-area-inset-bottom));
  padding-left: env(safe-area-inset-left, 0px);
  /* 開閉は本家のドロワーと同じ: 300ms で滑りながら現れ、影は付けない (#1045) */
  translate: -100% 0;
  opacity: 0;
  transition:
    translate 300ms cubic-bezier(0.23, 1, 0.32, 1),
    opacity 300ms cubic-bezier(0.23, 1, 0.32, 1);
  box-shadow: none;
  background: var(--nd-navBg);
  backdrop-filter: none;
  -webkit-backdrop-filter: none;

  .item {
    min-height: 44px;
  }
}

.drawerOpen {
  translate: 0 0;
  opacity: 1;
}

.mobileSubButton {
  position: absolute;
  right: 0;
  bottom: 80px;
  translate: 100% 0;
  width: var(--sub-button-width, 20px);
  height: 50px;
  align-content: center;

  .subButtonShape {
    color: var(--nd-navBg);
  }
}
</style>
