<script setup lang="ts">
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { computed, ref, watch } from 'vue'
import { normalizeDriveFile } from '@/adapters/misskey/api/drive'
import type { DriveFolder, NormalizedDriveFile } from '@/adapters/types'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import DriveItemMenu from '@/components/common/DriveItemMenu.vue'
import LoadingSpinner from '@/components/common/LoadingSpinner.vue'
import MkDriveFolderSelectDialog from '@/components/common/MkDriveFolderSelectDialog.vue'
import MkFileGrid from '@/components/common/MkFileGrid.vue'
import MkFolderGrid from '@/components/common/MkFolderGrid.vue'
import { useColumnPullScroller } from '@/composables/useColumnPullScroller'
import { useColumnSetup } from '@/composables/useColumnSetup'
import {
  driveErrorMessage,
  useDriveActions,
} from '@/composables/useDriveActions'
import { useDriveFolder } from '@/composables/useDriveFolder'
import { useFileExport } from '@/composables/useFileExport'
import { i18n } from '@/i18n'
import { getAccountAvatarUrl } from '@/stores/accounts'
import { useConfirm } from '@/stores/confirm'
import { type DeckColumn as DeckColumnType, useDeckStore } from '@/stores/deck'
import { useToast } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'
import { useWindowsStore } from '@/stores/windows'
import { proxyThumbUrl } from '@/utils/mediaProxy'
import DeckColumn from './DeckColumn.vue'

const props = defineProps<{
  column: DeckColumnType
}>()

// 読み込み / エラーはフォルダ状態と一緒に useDriveFolder が持つ
const {
  account,
  columnThemeVars,
  serverErrorImageUrl,
  isLoggedOut,
  scroller,
  scrollToTop,
  initAdapter,
} = useColumnSetup(() => props.column)
useColumnPullScroller(scroller)

const {
  currentFolderId,
  folderStack,
  folders,
  files,
  loading,
  error,
  fetchDrive,
  openFolder,
  goUp,
  goRoot,
  selectedIds,
  toggleFile,
  selectAll,
  deselectCurrent,
  deselectAll,
  selectedOutsideCount,
} = useDriveFolder({
  accountId: () => props.column.accountId ?? undefined,
  initialFolderId: props.column.folderId,
})

const deckStore = useDeckStore()
const driveActions = useDriveActions()

// accountId が falsy（ゲスト・アカウント削除後）のとき書き込み系 UI を出さない
const canWrite = computed(() => !!props.column.accountId)

function onCreateFolder() {
  // 成功時は emitDriveFilesChanged → watch 経由で refetch される
  driveActions.createFolder(props.column.accountId, currentFolderId.value)
}

// --- Item context menu (#792) ---
const itemMenuRef = ref<InstanceType<typeof DriveItemMenu>>()
const menuKind = ref<'file' | 'folder'>('file')
const menuItem = ref<NormalizedDriveFile | DriveFolder | null>(null)

function onFolderMenu(folder: DriveFolder, e: MouseEvent) {
  menuKind.value = 'folder'
  menuItem.value = folder
  itemMenuRef.value?.open(e)
}

function onFileMenu(file: NormalizedDriveFile, e: MouseEvent) {
  menuKind.value = 'file'
  menuItem.value = file
  itemMenuRef.value?.open(e)
}

function onMenuOpenRequest(item: NormalizedDriveFile | DriveFolder) {
  if (menuKind.value === 'folder') {
    openFolder(item as DriveFolder)
  } else {
    onFileClick(item as NormalizedDriveFile)
  }
}

// Report visible drive files to deckStore (汎用 visibleItems API)
watch(
  files,
  (items) => {
    deckStore.reportVisibleItems(props.column.id, items)
  },
  { immediate: true },
)

const { confirm } = useConfirm()
const windowsStore = useWindowsStore()

const canGoUp = computed(() => folderStack.value.length > 0)

// --- Selection mode ---
const selectMode = ref(false)

function toggleSelectMode() {
  selectMode.value = !selectMode.value
  if (!selectMode.value) {
    deselectAll()
  }
}

// 現フォルダの files がすべて選択済みか（トグルの述語 — フォルダスコープ固定）
const allCurrentSelected = computed(
  () =>
    files.value.length > 0 &&
    files.value.every((f) => selectedIds.value.has(f.id)),
)

function toggleCurrentSelection() {
  if (allCurrentSelected.value) {
    deselectCurrent()
  } else {
    selectAll()
  }
}

const batchDeleting = ref(false)
const batchDeleteError = ref<string | null>(null)

async function batchDelete() {
  if (
    !props.column.accountId ||
    batchDeleting.value ||
    selectedIds.value.size === 0
  )
    return
  const count = selectedIds.value.size
  const outside = selectedOutsideCount.value
  // 階層またぎ選択では表示外の選択の存在を confirm 文面で明示する (§2.5-3)
  const ok = await confirm({
    title: i18n.ts._deckDriveColumn.bulkDeleteTitle,
    message:
      outside > 0
        ? i18n.tsx._deckDriveColumn.bulkDeleteConfirmWithOutside_plural({
            count,
            outside,
          })
        : i18n.tsx._deckDriveColumn.bulkDeleteConfirm_plural({ count }),
    okLabel: i18n.ts._common.delete,
    type: 'danger',
  })
  if (!ok || batchDeleting.value) return
  batchDeleting.value = true
  batchDeleteError.value = null
  const idsToDelete = [...selectedIds.value]
  try {
    const adapter = await initAdapter()
    if (!adapter) throw new Error('account not found')
    for (const fileId of idsToDelete) {
      await adapter.api.deleteDriveFile(fileId)
      files.value = files.value.filter((f) => f.id !== fileId)
    }
    deselectAll()
    selectMode.value = false
  } catch (e) {
    batchDeleteError.value = driveErrorMessage(e)
  } finally {
    batchDeleting.value = false
    // 部分成功分を他ビュー（ピッカー等）にも反映する
    uiStore.emitDriveFilesChanged(props.column.accountId)
  }
}

// --- Bulk export to local disk (#92) ---
// ブラウザのダウンロード準拠: 確認ダイアログなしで
// Downloads/notedeck/{host}/{user}/ へ即保存し、トーストで結果を返す
const fileExport = useFileExport()
const toast = useToast()

async function resolveSelectedFiles(): Promise<{
  targets: NormalizedDriveFile[]
  missing: number
}> {
  const accountId = props.column.accountId
  if (!accountId) return { targets: [], missing: 0 }
  const inView = new Map(files.value.map((f) => [f.id, f]))
  const targets: NormalizedDriveFile[] = []
  let missing = 0
  const adapter = await initAdapter()
  for (const id of selectedIds.value) {
    const known = inView.get(id)
    if (known) {
      targets.push(known)
      continue
    }
    // 他階層で選択したファイルは ID しか手元に無いため個別に取得する
    try {
      if (!adapter) throw new Error('account not found')
      const raw = await adapter.api.getDriveFile(id)
      targets.push(normalizeDriveFile(raw as never))
    } catch {
      missing++
    }
  }
  return { targets, missing }
}

async function exportSelection() {
  const acc = account.value
  if (!acc || fileExport.running.value || selectedIds.value.size === 0) return
  const { targets, missing } = await resolveSelectedFiles()
  if (missing > 0) {
    toast.show(
      i18n.tsx._deckDriveColumn.exportMissing_plural({ count: missing }),
      'warning',
    )
  }
  if (targets.length === 0) return
  await fileExport.start(
    [acc.host, acc.username],
    targets.map((f) => ({ fileId: f.id, url: f.url, name: f.name })),
  )
}

watch(fileExport.finished, (fin) => {
  if (!fin) return
  if (fileExport.cancelled.value) {
    toast.show(i18n.ts._deckDriveColumn.exportCancelled, 'info')
    return
  }
  const failed = fileExport.failedCount.value
  if (failed > 0) {
    toast.show(
      i18n.tsx._deckDriveColumn.exportFailed_plural({ count: failed }),
      'error',
      {
        action: {
          label: i18n.ts._common.retry,
          onClick: () => fileExport.retryFailed(),
        },
      },
    )
    return
  }
  const skipped = fileExport.skippedCount.value
  const done = fileExport.doneCount.value
  toast.show(
    skipped > 0
      ? i18n.tsx._deckDriveColumn.exportedWithSkipped_plural({
          count: done,
          skipped,
        })
      : i18n.tsx._deckDriveColumn.exported_plural({ count: done }),
    'success',
    {
      action: {
        label: i18n.ts._deckDriveColumn.openFolder,
        onClick: () => {
          const dir = fileExport.savedDir.value
          if (dir) revealItemInDir(dir)
        },
      },
    },
  )
})

// --- Bulk / single move (#792) ---
const moveDialogOpen = ref(false)
const moveFileIds = ref<string[]>([])
const moving = ref(false)

function openMoveDialogForSelection() {
  if (selectedIds.value.size === 0) return
  moveFileIds.value = [...selectedIds.value]
  moveDialogOpen.value = true
}

function onMenuMoveRequest(file: NormalizedDriveFile) {
  moveFileIds.value = [file.id]
  moveDialogOpen.value = true
}

async function onMoveConfirm(folderId: string | null) {
  moveDialogOpen.value = false
  if (moving.value || moveFileIds.value.length === 0) return
  moving.value = true
  try {
    const ok = await driveActions.moveFiles(
      props.column.accountId,
      moveFileIds.value,
      folderId,
    )
    // 成功時は全クリア（選択モードは維持）。一覧更新は bump → watch 経由
    if (ok) deselectAll()
  } finally {
    moving.value = false
    moveFileIds.value = []
  }
}

// 詳細はカラム内遷移ではなくウィンドウで開く（「詳細系はウィンドウ」モデル #792）
function onFileClick(file: NormalizedDriveFile) {
  if (selectMode.value) {
    toggleFile(file.id)
  } else {
    windowsStore.open('drive-file-detail', {
      accountId: props.column.accountId,
      fileId: file.id,
      originFolderId: currentFolderId.value,
      originStack: [...folderStack.value],
    })
  }
}

// --- File upload ---
const fileInput = ref<HTMLInputElement | null>(null)
const uploading = ref(false)

function openFilePicker() {
  fileInput.value?.click()
}

async function onFileSelected(e: Event) {
  const input = e.target as HTMLInputElement
  if (!input.files?.length || !props.column.accountId) return
  uploading.value = true
  try {
    const adapter = await initAdapter()
    if (!adapter) throw new Error('account not found')
    for (const file of input.files) {
      const buf = await file.arrayBuffer()
      await adapter.api.uploadFile(
        file.name,
        [...new Uint8Array(buf)],
        file.type || 'application/octet-stream',
        false,
        currentFolderId.value,
      )
    }
    fetchDrive()
  } catch (e) {
    toast.show(driveErrorMessage(e), 'error')
  } finally {
    uploading.value = false
    input.value = ''
  }
}

// Listen for external drive-files-changed signal (e.g. from file drop)
// 注意: setup store の分割代入はリアクティビティを失い watch が発火しない
const uiStore = useUiStore()
watch(
  () => uiStore.driveFilesChanged,
  (sig) => {
    if (sig.accountId === props.column.accountId) {
      fetchDrive()
    }
  },
)

// Initial load
fetchDrive()
</script>

<template>
  <!-- data-drive-folder-id: OS ファイルドロップの投入先フォルダを DeckLayout が
       elementFromPoint 経由で読むために公開する (#796)。空文字 = ルート -->
  <DeckColumn :column-id="column.id" :title="column.name ?? i18n.ts._columns.drive" :theme-vars="columnThemeVars" :pull-refresh="fetchDrive" :data-drive-folder-id="currentFolderId ?? ''" @header-click="scrollToTop" @refresh="fetchDrive()">
    <template #header-icon>
      <button v-if="canGoUp" class="_button" :class="$style.headerRefresh" :title="i18n.ts._common.back" @click.stop="goUp">
        <i class="ti ti-arrow-left" />
      </button>
      <i v-else class="ti ti-cloud" :class="$style.tlHeaderIcon" />
    </template>

    <template #header-meta>
      <button v-if="folderStack.length > 1" class="_button" :class="$style.headerRefresh" :title="i18n.ts._deckDriveColumn.root" @click.stop="goRoot">
        <i class="ti ti-home" />
      </button>
      <button v-if="canWrite" class="_button" :class="[$style.headerRefresh, { [$style.headerBtnActive]: selectMode }]" :title="i18n.ts._deckDriveColumn.select" @click.stop="toggleSelectMode">
        <i class="ti ti-checkbox" />
      </button>
      <button v-if="canWrite" class="_button" :class="$style.headerRefresh" :title="i18n.ts._common.newFolder" :aria-label="i18n.ts._common.newFolder" :disabled="selectMode" @click.stop="onCreateFolder">
        <i class="ti ti-folder-plus" />
      </button>
      <button v-if="canWrite" class="_button" :class="$style.headerRefresh" :title="i18n.ts._deckDriveColumn.upload" :aria-label="i18n.ts._deckDriveColumn.upload" :disabled="selectMode || uploading" @click.stop="openFilePicker">
        <i :class="uploading ? 'ti ti-loader-2 nd-spin' : 'ti ti-upload'" />
      </button>
    </template>

    <input
      ref="fileInput"
      type="file"
      multiple
      style="display: none"
      @change="onFileSelected"
    />

    <DriveItemMenu
      ref="itemMenuRef"
      :kind="menuKind"
      :item="menuItem"
      :account-id="column.accountId"
      context="grid"
      @open-request="onMenuOpenRequest"
      @move-request="onMenuMoveRequest"
    />

    <!-- Grid view -->
    <!-- Breadcrumb -->
    <div v-if="folderStack.length > 0" :class="$style.driveBreadcrumb">
      <button :aria-label="i18n.ts._deckDriveColumn.root" class="_button" :class="$style.driveBreadcrumbItem" @click="goRoot">
        <i class="ti ti-cloud" />
      </button>
      <template v-for="(folder, i) in folderStack" :key="folder.id">
        <i class="ti ti-chevron-right" :class="$style.driveBreadcrumbSep" />
        <button
          class="_button"
          :class="[$style.driveBreadcrumbItem, { [$style.current]: i === folderStack.length - 1 }]"
          @click="i < folderStack.length - 1 ? openFolder(folder) : undefined"
        >
          {{ folder.name }}
        </button>
      </template>
    </div>

    <div ref="scroller" :class="$style.driveGridScroll">
      <div v-if="loading && !isLoggedOut" :class="$style.columnLoading"><LoadingSpinner /></div>
      <ColumnEmptyState
        v-else-if="error && !isLoggedOut"
        :class="$style.driveState"
        :error="error"
        :account-id="column.accountId"
        is-error
        :image-url="serverErrorImageUrl"
        :cta-label="i18n.ts._common.retry"
        cta-icon="ti-refresh"
        @cta="fetchDrive()"
      />
      <ColumnEmptyState
        v-else-if="!isLoggedOut && folders.length === 0 && files.length === 0"
        :class="$style.driveState"
        :message="i18n.ts._deckDriveColumn.empty"
        :cta-label="canWrite && !selectMode ? i18n.ts._deckDriveColumn.upload : undefined"
        cta-icon="ti-upload"
        @cta="openFilePicker"
      />
      <template v-else-if="!isLoggedOut">
        <!-- フォルダ → ファイルを 1 つのグリッドに連続配置
             (flat = display: contents でセルを直接流し込む。奇数個でも空セルが出ない) -->
        <div :class="$style.driveItemsGrid">
          <MkFolderGrid
            :folders="folders"
            :show-item-menu="canWrite"
            :select-mode="selectMode"
            flat
            @folder-click="openFolder"
            @folder-menu="onFolderMenu"
          />
          <!-- ファイル名は表示せず正方形のみ。名前は tooltip / 詳細ウィンドウ -->
          <MkFileGrid
            :files="files"
            :select-mode="selectMode"
            :selected-ids="selectedIds"
            :show-item-menu="canWrite"
            :show-label="false"
            flat
            @file-click="onFileClick"
            @file-menu="onFileMenu"
          />
        </div>
      </template>
    </div>

    <!-- Selection action bar (§2.1: フォルダスコープトグル / すべて解除 / 移動 / 保存 / 件数 / 削除)。
         ボタンは常設して disabled で切り替え、件数は残り幅に置く (選択数で位置が動かない) -->
    <div v-if="selectMode" :class="$style.driveActionBar">
      <button
        class="_button"
        :class="$style.driveActionBtn"
        :disabled="files.length === 0"
        :aria-label="allCurrentSelected ? i18n.ts._deckDriveColumn.deselectFolder : i18n.ts._deckDriveColumn.selectFolder"
        :title="allCurrentSelected ? i18n.ts._deckDriveColumn.deselectFolder : i18n.ts._deckDriveColumn.selectFolder"
        @click="toggleCurrentSelection"
      >
        <i :class="allCurrentSelected ? 'ti ti-square-off' : 'ti ti-checks'" />
      </button>
      <button
        class="_button"
        :class="$style.driveActionBtn"
        :disabled="selectedIds.size === 0"
        :aria-label="i18n.ts._deckDriveColumn.deselectAll"
        :title="i18n.ts._deckDriveColumn.deselectAll"
        @click="deselectAll"
      >
        <i class="ti ti-x" />
      </button>
      <button
        class="_button"
        :class="$style.driveActionBtn"
        :disabled="selectedIds.size === 0 || moving"
        :aria-label="i18n.ts._deckDriveColumn.move"
        :title="i18n.ts._deckDriveColumn.moveSelected"
        @click="openMoveDialogForSelection"
      >
        <i :class="moving ? 'ti ti-loader-2 nd-spin' : 'ti ti-folder-symlink'" />
      </button>
      <button
        class="_button"
        :class="$style.driveActionBtn"
        :disabled="selectedIds.size === 0 || fileExport.running.value"
        :aria-label="i18n.ts._common.save"
        :title="fileExport.running.value ? i18n.tsx._deckDriveColumn.exporting({ done: fileExport.completedCount.value, total: fileExport.total.value }) : i18n.ts._deckDriveColumn.exportSelected"
        @click="exportSelection"
      >
        <i :class="fileExport.running.value ? 'ti ti-loader-2 nd-spin' : 'ti ti-download'" />
      </button>
      <span :class="$style.driveActionCount">
        {{ i18n.tsx._deckDriveColumn.selectedCount_plural({ count: selectedIds.size }) }}<template v-if="selectedOutsideCount > 0">{{ i18n.tsx._deckDriveColumn.selectedOutside({ n: selectedOutsideCount }) }}</template>
      </span>
      <div v-if="batchDeleteError" :class="$style.driveActionError">{{ batchDeleteError }}</div>
      <button
        class="_button"
        :class="[$style.driveActionBtn, $style.driveActionDanger]"
        :disabled="selectedIds.size === 0 || batchDeleting"
        :aria-label="i18n.ts._common.delete"
        :title="i18n.ts._deckDriveColumn.deleteSelected"
        @click="batchDelete"
      >
        <i :class="batchDeleting ? 'ti ti-loader-2 nd-spin' : 'ti ti-trash'" />
      </button>
    </div>

    <MkDriveFolderSelectDialog
      v-if="moveDialogOpen && column.accountId"
      :account-id="column.accountId"
      :initial-folder-id="currentFolderId"
      :initial-stack="[...folderStack]"
      @confirm="onMoveConfirm"
      @cancel="moveDialogOpen = false"
    />
  </DeckColumn>
</template>

<style lang="scss" module>
@use './column-common.module.scss';
/* --- Breadcrumb --- */
.driveBreadcrumb {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--nd-divider);
  flex-shrink: 0;
  overflow-x: auto;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }
}

.driveBreadcrumbItem {
  font-size: var(--nd-font-xs);
  color: var(--nd-accentText);
  white-space: nowrap;
  padding: 2px 4px;
  border-radius: var(--nd-radius-xs);
  transition: background var(--nd-duration-base);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }

  &.current {
    color: var(--nd-fg);
    cursor: default;
  }
}

.driveBreadcrumbSep {
  font-size: 10px;
  opacity: 0.3;
  flex-shrink: 0;
}

/* --- Grid scroll --- */
.driveGridScroll {
  composes: columnScroller from './column-common.module.scss';
  position: relative;
}

/* 他のカラムの空・エラー表示と同じく面の縦中央に置く (スクロール容器は flex ではないので高さで埋める) */
.driveState {
  height: 100%;
}

/* フォルダ + ファイルを連続で流し込む共通グリッド */
.driveItemsGrid {
  composes: gridContainer from '../common/drive-grid.module.scss';
}


/* --- Selection mode --- */
button.headerBtnActive {
  color: var(--nd-accentText);
  opacity: 1;
}

.driveActionBar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 6px 8px;
  border-top: 1px solid var(--nd-divider);
  background: var(--nd-panel);
}

.driveActionCount {
  font-size: var(--nd-font-sm);
  opacity: 0.6;
  white-space: nowrap;
  padding: 0 4px;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}

.driveActionBtn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  border-radius: var(--nd-radius-sm);
  color: var(--nd-accentText);
  font-size: 16px;
  transition: background var(--nd-duration-base);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }

  &:disabled {
    opacity: var(--nd-disabled-opacity);
    cursor: default;
  }
}

.driveActionDanger {
  margin-left: auto;
  color: var(--nd-love);

  &:hover {
    background: var(--nd-love-hover);
  }
}

.driveActionError {
  font-size: var(--nd-font-xs);
  color: var(--nd-love);
  flex: 1;
  min-width: 0;
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
