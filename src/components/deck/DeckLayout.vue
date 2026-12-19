<script setup lang="ts">
import { storeToRefs } from 'pinia'
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from 'vue'
import { useCommandStore } from '@/commands/registry'
import AppConfirm from '@/components/common/AppConfirm.vue'
import AppPrompt from '@/components/common/AppPrompt.vue'
import AppToast from '@/components/common/AppToast.vue'
import AppTooltip from '@/components/common/AppTooltip.vue'
import MkRippleEffect from '@/components/common/MkRippleEffect.vue'
import NotificationCenter from '@/components/common/notifications/NotificationCenter.vue'
import { useBackButton } from '@/composables/useBackButton'
import { useDeckInit } from '@/composables/useDeckInit'
import { requestMoveColumn } from '@/composables/useDeckWindow'
import { droppedFileSrc, useFileDrop } from '@/composables/useFileDrop'
import { showLoginPrompt } from '@/composables/useLoginPrompt'
import { useMultiAccountAdapters } from '@/composables/useMultiAccountAdapters'
import { useNavigation } from '@/composables/useNavigation'
import { usePortal } from '@/composables/usePortal'
import { useRippleEffect } from '@/composables/useRippleEffect'
import { provideScrollDirection } from '@/composables/useScrollDirection'
import { useSpotlightStore } from '@/composables/useSpotlight'
import { useUpdater } from '@/composables/useUpdater'
import { useVaporTransition } from '@/composables/useVaporTransition'
import { i18n } from '@/i18n'
import { isGuestAccount, useAccountsStore } from '@/stores/accounts'
import { useDeckStore } from '@/stores/deck'
import { useStreamInspectorStore } from '@/stores/streamInspector'
import { useToast } from '@/stores/toast'
import {
  type ComposeRequest,
  useIsCompactLayout,
  useUiStore,
} from '@/stores/ui'
import DeckBottomBar from './DeckBottomBar.vue'
import DeckColumnsArea from './DeckColumnsArea.vue'
import DeckMobileNav from './DeckMobileNav.vue'
import DeckNavbar from './DeckNavbar.vue'
import DeckPetOverlay from './DeckPetOverlay.vue'

const MkPostForm = defineAsyncComponent(
  () => import('@/components/common/MkPostForm.vue'),
)
const AddColumnDialog = defineAsyncComponent(
  () => import('./AddColumnDialog.vue'),
)

const {
  navigateToNote,
  navigateToUser,
  navigateToSearch,
  navigateToClientSearch,
  navigateToNotifications,
} = useNavigation()
const commandStore = useCommandStore()
const deckStore = useDeckStore()
const spotlightStore = useSpotlightStore()
const uiStore = useUiStore()
const accountsStore = useAccountsStore()
const isCompact = useIsCompactLayout()
const navbarRef = ref<InstanceType<typeof DeckNavbar> | null>(null)
const columnsAreaRef = ref<InstanceType<typeof DeckColumnsArea> | null>(null)
const { compactAddMenuOpen: showAddMenu } = storeToRefs(uiStore)
const showCompose = ref(false)
const showProfileMenu = ref(false)
const showSettingsMenu = ref(false)
// ドロワー開閉は store 所有 (チュートリアル等が programmatic に開けるよう)
const { mobileDrawerOpen } = storeToRefs(uiStore)
const pendingFilePaths = ref<string[]>([])
const pendingComposeAccountId = ref<string | null>(null)
/** deep link `notedeck://compose` のプリセット (#512)。フォームを開くだけで送信はしない */
const pendingComposePreset = ref<ComposeRequest | null>(null)
const addMenuPortalRef = useTemplateRef<HTMLElement>('addMenuPortalRef')
const composePortalRef = useTemplateRef<HTMLElement>('composePortalRef')
usePortal(addMenuPortalRef)
usePortal(composePortalRef)
const activeColumnIndex = computed(() => {
  const id = deckStore.activeColumnId
  if (!id) return 0
  const idx = deckStore.windowLayout.findIndex((g) => g.includes(id))
  return idx >= 0 ? idx : 0
})
const { updateAvailable } = useUpdater()
useStreamInspectorStore().startWatching()
const { ripples, remove: removeRipple } = useRippleEffect()

// Android back button: close overlays instead of exiting
if (uiStore.isMobilePlatform) {
  useBackButton(mobileDrawerOpen, () => {
    mobileDrawerOpen.value = false
  })
  // 投稿フォーム (MkPostForm) は自分で登録する
  // カラム追加 (AddColumnDialog) は useNativeDialog が登録する
}

const wallpaperStyle = computed(() =>
  deckStore.wallpaper != null
    ? { backgroundImage: `url(${deckStore.wallpaper})` }
    : undefined,
)

const IMAGE_EXTENSIONS = /\.(jpe?g|png|gif|webp|avif|bmp|svg)$/i

function openCompose() {
  const accounts = accountsStore.accounts
  if (!accounts.some((a) => a.hasToken)) {
    // 投稿可能なアカウントが無い間は無言で握りつぶさずフィードバックを返す (#693)。
    // ログアウト済みアカウントが残っていれば再ログイン誘導、
    // 未ログイン (0 件・ゲストのみ) なら新規ログイン誘導。
    if (accounts.some((a) => !isGuestAccount(a))) {
      showLoginPrompt()
    } else {
      useToast().show(i18n.ts._deckLayout.loginToPost, 'info')
    }
    return
  }
  showCompose.value = !showCompose.value
  if (!showCompose.value) {
    pendingFilePaths.value = []
  }
}

function closeCompose() {
  showCompose.value = false
  pendingFilePaths.value = []
  pendingComposeAccountId.value = null
  pendingComposePreset.value = null
}

// deep link からの投稿フォーム要求。初期値は MkPostForm の mount 時にしか
// 入らないので、開いている最中なら一度閉じて開き直す
watch(
  () => uiStore.composeRequest,
  async (request) => {
    if (!request) return
    uiStore.composeRequest = null
    if (showCompose.value) {
      closeCompose()
      await nextTick()
    }
    pendingComposePreset.value = request
    openCompose()
    // ログイン誘導などで開けなかったら、次に手で開くときへ持ち越さない
    if (!showCompose.value) pendingComposePreset.value = null
  },
)

function toggleAddMenu() {
  if (!isCompact.value) {
    commandStore.openWithInput('+')
  } else {
    showAddMenu.value = !showAddMenu.value
  }
}

// File drop handling
// Drop targets follow physical layering: only the topmost visible surface accepts drops.
// - Post form open → only the form itself (not the backdrop)
// - Post form closed → only columns (not the deck background)
const { getOrCreate } = useMultiAccountAdapters()
const fileDrop = useFileDrop((paths, position) => {
  const el = document.elementFromPoint(position.x, position.y)

  if (showCompose.value) {
    // Only accept drops that land on the post form, not the dark backdrop
    if (el?.closest('[data-post-form]')) {
      pendingFilePaths.value = paths
    }
    return
  }

  const columnCell = el?.closest('[data-column-id]') as HTMLElement | null
  if (!columnCell) return

  const colId = columnCell.dataset.columnId
  const col = colId ? columnsAreaRef.value?.columnMap.get(colId) : undefined

  if (col?.type === 'drive' && col.accountId) {
    const accountId = col.accountId
    // カラムが開いている現在フォルダへ入れる (#796)。空文字 = ルート
    const folderId =
      (el?.closest('[data-drive-folder-id]') as HTMLElement | null)?.dataset
        .driveFolderId || null
    for (const path of paths) {
      getOrCreate(accountId)
        .then((adapter) => {
          if (!adapter) throw new Error('account not found')
          return adapter.api.uploadFileFromPath(path, false, folderId)
        })
        .then(() => uiStore.emitDriveFilesChanged(accountId))
    }
    return
  }

  if (col?.type === 'chat' && colId) {
    uiStore.emitChatFileDrop(colId, paths)
    return
  }

  if (paths.length === 1 && IMAGE_EXTENSIONS.test(paths[0] ?? '')) {
    deckStore.setWallpaper(droppedFileSrc(paths[0] ?? ''))
  }
})

// Vapor-compatible transitions
// 退場は .fadeLeave / .modalLeave (--nd-duration-base = 150ms) と揃える
const drawerT = useVaporTransition(mobileDrawerOpen, { leaveDuration: 150 })
const addMenuT = useVaporTransition(showAddMenu, { leaveDuration: 150 })
const composeShow = computed(
  () => showCompose.value && accountsStore.accounts.length > 0,
)
// 初期選択はトークン保持アカウントを優先する。1 番目がログアウト中でも
// 投稿できないアカウントで開かない (#693)
const composeAccountId = computed(() => {
  // composeShow がアカウント 1 件以上を保証するので '' には実質落ちない
  const fallback =
    accountsStore.accounts.find((a) => a.hasToken) ?? accountsStore.accounts[0]
  return pendingComposeAccountId.value ?? fallback?.id ?? ''
})
const composeT = useVaporTransition(composeShow, { leaveDuration: 150 })
const fileDropShow = computed(() => fileDrop.isDragging.value)
const fileDropT = useVaporTransition(fileDropShow, { leaveDuration: 150 })
const crossDropShow = computed(() => !!deckStore.crossWindowDragColumnId)
const crossDropT = useVaporTransition(crossDropShow, { leaveDuration: 150 })

// チャット/AIチャット系カラムでは入力欄の送信ボタンと FAB が重なるため隠す。
// デスクトップ→モバイルサイズ切替直後など activeColumnId が未確定な瞬間は
// 「スマホサイズで実際に表示される先頭カラム」(windowLayout[0][0]) にフォールバック
const fabShow = computed(() => {
  if (!isCompact.value) return false
  const id = deckStore.activeColumnId ?? deckStore.windowLayout[0]?.[0]
  if (!id) return true
  const col = deckStore.columnMap.get(id)
  return col?.type !== 'chat' && col?.type !== 'ai'
})
const fabT = useVaporTransition(fabShow, { leaveDuration: 150 })

provideScrollDirection()

// Initialize deck data + app-level side effects
deckStore.load()

useDeckInit({
  openCompose,
  navigateToSearch,
  navigateToClientSearch,
  navigateToNotifications,
  navigateToNote,
  navigateToUser,
  toggleAddMenu,
  navbarRef,
})

// Preload heavy chunks during idle time so first open is instant (production only —
// in dev, on-demand transpilation makes this counterproductive)
if (import.meta.env.PROD) {
  onMounted(() => {
    const idle =
      window.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 200))
    idle(() => {
      import('@/components/common/MkPostForm.vue')
      import('@/components/window/NoteDetailContent.vue')
      import('@/components/window/UserProfileContent.vue')
    })
  })
}

function scrollToColumn(index: number) {
  const group = deckStore.windowLayout[index]
  const colId = group?.[0]
  if (!colId) return

  if (colId === deckStore.activeColumnId) {
    columnsAreaRef.value?.scrollColumnToTop(index)
    return
  }

  deckStore.setActiveColumn(colId)
}

// columnMap for DeckMobileNav (computed from store directly)
const columns = computed(() => deckStore.columns)

// Cross-window drag & drop
function acceptCrossWindowDrop() {
  const columnId = deckStore.crossWindowDragColumnId
  if (!columnId) return
  deckStore.crossWindowDragColumnId = null
  // Move column to this window
  requestMoveColumn(columnId, deckStore.currentWindowId ?? null)
}
</script>

<template>
  <div :class="[$style.root, { [$style.mobile]: isCompact }]">
    <!-- キーボード利用者がナビバーを飛ばしてカラムへ移るためのスキップリンク。
         フォーカスが載ったときだけ見える -->
    <a href="#nd-main" :class="$style.skipLink">{{ i18n.ts._common.skipToMain }}</a>

    <!-- Spotlight 用 SR-only aria-live 領域 (AI 操作のテキスト読み上げ) -->
    <div :class="$style.srOnly" aria-live="polite" aria-atomic="true">
      {{ spotlightStore.lastAnnouncement }}
    </div>

    <DeckNavbar
      ref="navbarRef"
      :mobile-drawer-open="mobileDrawerOpen"
      :show-profile-menu="showProfileMenu"
      :show-settings-menu="showSettingsMenu"
      :update-available="updateAvailable"
      @open-compose="openCompose"
      @update:mobile-drawer-open="mobileDrawerOpen = $event"
      @update:show-profile-menu="showProfileMenu = $event"
      @update:show-settings-menu="showSettingsMenu = $event"
    />

    <!-- Main content area (main ランドマーク。先頭のスキップリンクの飛び先) -->
    <main
      id="nd-main"
      tabindex="-1"
      :class="[$style.mainArea, { [$style.withWallpaper]: deckStore.wallpaper != null }]"
      :style="wallpaperStyle"
    >
      <DeckColumnsArea ref="columnsAreaRef" @add-column="toggleAddMenu" />

      <DeckBottomBar
        v-if="!isCompact"
        :columns="columns"
        :layout="deckStore.windowLayout"
        :active-column-index="activeColumnIndex"
        @scroll-to-column="scrollToColumn"
      />
    </main>

    <!-- Mobile FAB -->
    <button
      v-if="fabT.visible.value"
      class="_button"
      :class="[$style.fab, fabT.entering.value && $style.fadeEnter, fabT.leaving.value && $style.fadeLeave]"
      :title="i18n.ts._deckLayout.newNote"
      @click="openCompose"
    >
      <i class="ti ti-pencil" />
    </button>

    <!-- Mobile drawer overlay -->
    <div
      v-if="drawerT.visible.value"
      :class="[$style.drawerOverlay, drawerT.entering.value && $style.fadeEnter, drawerT.leaving.value && $style.fadeLeave]"
      @click="mobileDrawerOpen = false"
    />

    <!-- Mobile bottom nav -->
    <DeckMobileNav
      v-if="isCompact"
      :columns="columns"
      :layout="deckStore.windowLayout"
      :active-column-index="activeColumnIndex"
      @scroll-to-column="scrollToColumn"
      @toggle-add-menu="toggleAddMenu"
      @toggle-drawer="mobileDrawerOpen = !mobileDrawerOpen"
    />

    <!-- Add column popup -->
    <div v-if="addMenuT.visible.value" ref="addMenuPortalRef">
      <AddColumnDialog
        :class="[addMenuT.entering.value && $style.modalEnter, addMenuT.leaving.value && $style.modalLeave]"
        @close="showAddMenu = false"
      />
    </div>

    <div v-if="composeT.visible.value" ref="composePortalRef">
      <MkPostForm
        :class="[composeT.entering.value && $style.modalEnter, composeT.leaving.value && $style.modalLeave]"
        :account-id="composeAccountId"
        :initial-file-paths="pendingFilePaths"
        :initial-text="pendingComposePreset?.text"
        :initial-cw="pendingComposePreset?.cw"
        :initial-visibility="pendingComposePreset?.visibility"
        :initial-local-only="pendingComposePreset?.localOnly"
        @close="closeCompose"
        @posted="closeCompose"
      />
    </div>

    <!-- File drop overlay -->
    <div
      v-if="fileDropT.visible.value"
      :class="[$style.fileDropOverlay, fileDropT.entering.value && $style.fadeEnter, fileDropT.leaving.value && $style.fadeLeave]"
    >
      <div :class="$style.dropContent">
        <i class="ti ti-upload" />
        <span>{{ i18n.ts._deckLayout.dropToUpload }}</span>
      </div>
    </div>

    <AppToast />
    <NotificationCenter />
    <AppConfirm />
    <AppPrompt />
    <AppTooltip />

    <!-- Misskey-style ripple effects (reaction celebration particles) -->
    <MkRippleEffect
      v-for="r in ripples"
      :key="r.id"
      :x="r.x"
      :y="r.y"
      @done="removeRipple(r.id)"
    />

    <!-- デッキの上に浮かぶペット (#1080) -->
    <DeckPetOverlay />

    <!-- Cross-window column drop overlay -->
    <div
      v-if="crossDropT.visible.value"
      :class="[$style.crossWindowDropOverlay, crossDropT.entering.value && $style.fadeEnter, crossDropT.leaving.value && $style.fadeLeave]"
      @click="acceptCrossWindowDrop"
    >
      <div :class="$style.dropContent">
        <i class="ti ti-arrows-move" />
        <span>{{ i18n.ts._deckLayout.moveColumnHere }}</span>
      </div>
    </div>
  </div>
</template>

<style lang="scss" module>
.root {
  display: flex;
  flex: 1;
  min-height: 0;
  width: 100%;
}

// Spotlight (AI 操作可視化) 用 SR-only aria-live region。
// 視覚的には不可視、スクリーンリーダーのみ拾う。
.srOnly {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.mobile {
  flex-direction: column;
  padding-top: var(--nd-safe-area-top, env(safe-area-inset-top));
  padding-left: env(safe-area-inset-left, 0px);
  padding-right: env(safe-area-inset-right, 0px);
  background: var(--nd-navBg);
}

.skipLink {
  position: fixed;
  top: 8px;
  left: 8px;
  z-index: var(--nd-z-toast);
  padding: 8px 12px;
  border-radius: var(--nd-radius-sm);
  background: var(--nd-accent);
  color: var(--nd-fgOnAccent);
  font-weight: var(--nd-weight-bold);
  translate: 0 -200%;

  &:focus-visible {
    translate: none;
  }
}

.mainArea {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--nd-deckBg);

  /* スキップリンクの飛び先としてフォーカスを受けるだけで、操作対象ではない */
  &:focus {
    outline: none;
  }
}

.withWallpaper {
  background: none;
  background-size: cover;
  background-position: center;
}

.fab {
  display: flex;
  align-items: center;
  justify-content: center;
  position: fixed;
  right: calc(16px + env(safe-area-inset-right));
  bottom: calc(var(--nd-mobileNavHeight, 0px) + 12px);
  z-index: var(--nd-z-overlay);
  width: 56px;
  height: 56px;
  border-radius: 50%;
  background: linear-gradient(
    90deg,
    var(--nd-buttonGradateA, var(--nd-accent)),
    var(--nd-buttonGradateB, var(--nd-accentDarken))
  );
  color: var(--nd-fgOnAccent);
  font-size: 20px;
  box-shadow: var(--nd-shadow-m);

  // signal は影の深さ 1 つ。以前は scale(1.05) と accent 40% の色付き影を
  // 同時に出していたが、暗い面の上の色付きグローは装飾でしかない
  &:hover {
    box-shadow: var(--nd-shadow-l);
  }

  &:active {
    transform: scale(var(--nd-active-scale-sm));
  }
}

.drawerOverlay {
  position: fixed;
  inset: 0;
  z-index: var(--nd-z-navbar);
  background: var(--nd-modalBg);
}

.fileDropOverlay {
  position: fixed;
  inset: 0;
  z-index: calc(var(--nd-z-popup) - 1);
  background: var(--nd-overlayDark);
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.crossWindowDropOverlay {
  position: fixed;
  inset: 0;
  z-index: calc(var(--nd-z-popup) - 2);
  background: color-mix(in srgb, var(--nd-accent) 20%, rgba(0, 0, 0, 0.5));
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  border: 3px dashed var(--nd-accent);

  &:hover {
    background: color-mix(in srgb, var(--nd-accent) 30%, rgba(0, 0, 0, 0.5));
  }
}

.dropContent {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  color: #fff;
  font-size: 18px;
  font-weight: var(--nd-weight-bold);

  .ti {
    font-size: 48px;
    opacity: 0.9;
  }
}

.fadeEnter { animation: fadeIn var(--nd-duration-base) var(--nd-ease-decel); }
.fadeLeave { animation: fadeOut var(--nd-duration-base) var(--nd-ease-decel) forwards; }
@keyframes fadeIn { from { opacity: 0; } }
@keyframes fadeOut { to { opacity: 0; } }

.modalEnter { animation: modalIn var(--nd-duration-medium) var(--nd-ease-menu); }
.modalLeave { animation: modalOut var(--nd-duration-base) var(--nd-ease-decel) forwards; }
@keyframes modalIn { from { opacity: 0; } }
@keyframes modalOut { to { opacity: 0; } }
</style>

