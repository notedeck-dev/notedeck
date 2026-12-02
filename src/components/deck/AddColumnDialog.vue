<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch, watchEffect } from 'vue'
import {
  CROSS_ACCOUNT_UNAVAILABLE_LABELS,
  crossAccountUnavailableReason,
} from '@/columns/accountScope'
import { exposedColumnGroups } from '@/columns/exposure'
import {
  ACCOUNT_INDEPENDENT_TYPES,
  ACCOUNT_OPTIONAL_TYPES,
  buildColumnDefaults,
  COLUMN_ICONS,
  COLUMN_LABELS,
  COLUMN_REGISTRY,
  CROSS_ACCOUNT_TYPES,
  DEFAULT_COLUMN_WIDTH,
  GUEST_ALLOWED_TYPES,
  type SelectableItem,
  type SelectableSpec,
} from '@/columns/registry'
import AccountAvatar from '@/components/common/AccountAvatar.vue'
import AccountPickerRow from '@/components/common/AccountPickerRow.vue'
import CollapseBox from '@/components/common/CollapseBox.vue'
import LoadingSpinner from '@/components/common/LoadingSpinner.vue'
import { showLoginPrompt } from '@/composables/useLoginPrompt'
import { useMultiAccountAdapters } from '@/composables/useMultiAccountAdapters'
import { useNativeDialog } from '@/composables/useNativeDialog'
import {
  commandItemTargetId,
  useSpotlightStore,
} from '@/composables/useSpotlight'
import { formatUserHandle, useUserSearch } from '@/composables/useUserSearch'
import { i18n } from '@/i18n'
import { type ColumnSource, sameSource } from '@/services/columnSource'
import {
  getAccountAvatarUrl,
  getAccountLabel,
  isGuestAccount,
  useAccountsStore,
} from '@/stores/accounts'
import type { ColumnType, DeckColumn } from '@/stores/deck'
import { useDeckStore } from '@/stores/deck'
import { useToast } from '@/stores/toast'
import { useIsCompactLayout } from '@/stores/ui'
import { AppError } from '@/utils/errors'
import { logWarn } from '@/utils/logger'
import { proxyThumbUrl } from '@/utils/mediaProxy'
import { motionDuration } from '@/utils/motion'

const props = defineProps<{
  mode?: 'deck' | 'pip'
}>()

const { getOrCreate } = useMultiAccountAdapters()

const emit = defineEmits<{
  close: []
  columnSelected: [column: Omit<DeckColumn, 'id'>]
}>()

const deckStore = useDeckStore()
const accountsStore = useAccountsStore()
const spotlightStore = useSpotlightStore()

function finalizeColumn(config: Omit<DeckColumn, 'id'>) {
  if (props.mode === 'pip') {
    emit('columnSelected', config)
  } else {
    deckStore.addColumn(config)
    close()
  }
}

/** 追加候補。開発者モードが off なら開発者向けの種別は並ばない (#1034) */
const columnGroups = computed(() => exposedColumnGroups())

const expandedCategories = reactive<Record<string, boolean>>({})

/**
 * カテゴリの開閉。シート表示は高さが限られるので、開いたカテゴリに場所を譲る —
 * 他のカテゴリを畳んだうえで、見出しがシート上端に来るようスクロールする。
 * (デスクトップは高さに余裕があるので複数開いたままにできる)
 */
function toggleCategory(key: string, event: MouseEvent) {
  const open = !expandedCategories[key]
  if (isSheet.value && open) {
    for (const g of columnGroups.value) expandedCategories[g.group] = false
  }
  expandedCategories[key] = open
  if (!open || !isSheet.value) return
  // 見出しは sticky で、貼り付いている間は位置が実際の場所を表さないので節で測る
  const section = (event.currentTarget as HTMLElement | null)?.parentElement
  nextTick(() => {
    if (section) followSectionToTop(section)
  })
}

let followFrame = 0

/**
 * 節をシート上端まで運ぶ。上のカテゴリは退場のフェード (CollapseBox) が
 * 終わってから消えて節の位置が変わるため、smooth スクロールで一度に狙うと
 * 消える前の位置を目指してずれる。毎フレーム節の現在位置を測り直し、
 * そこへ向けて進める
 */
function followSectionToTop(section: HTMLElement) {
  const scroller = popupRef.value
  if (!scroller) return
  cancelAnimationFrame(followFrame)
  const duration = motionDuration('--nd-duration-slow', 280)
  const from = scroller.scrollTop
  const start = performance.now()
  const step = (now: number) => {
    const target =
      scroller.scrollTop +
      section.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top
    const t = duration > 0 ? Math.min(1, (now - start) / duration) : 1
    scroller.scrollTop = from + (target - from) * (1 - (1 - t) ** 3)
    // 上のカテゴリが消えるのは退場のフェードの後なので、少し長めに追う
    if (now - start < duration + 100) followFrame = requestAnimationFrame(step)
  }
  followFrame = requestAnimationFrame(step)
}

// spotlight (チュートリアル) が特定のカラム種別を指しているときは、その種別を
// 含むカテゴリを開いておく。閉じたままだと種別ボタンが DOM に存在せず、
// 光らせる対象が無いまま手順が進まなくなる。開くだけで閉じないので、
// spotlight が無いときの既定 (全て閉じる) は変わらない
watchEffect(() => {
  for (const g of columnGroups.value) {
    const spotlighted = g.types.some((t) =>
      spotlightStore.spotlights.has(commandItemTargetId(`col-${t}`)),
    )
    if (spotlighted) expandedCategories[g.group] = true
  }
})

const addColumnType = ref<ColumnType | null>(null)

/** 「全アカウント」で開けない理由 (#1017)。null なら開ける */
const crossAccountReason = computed(() =>
  addColumnType.value
    ? crossAccountUnavailableReason(addColumnType.value)
    : null,
)

/** Whether the selected column type requires authentication */
const requiresAuth = computed(() => {
  if (!addColumnType.value) return false
  return !GUEST_ALLOWED_TYPES.has(addColumnType.value)
})

function selectColumnType(type: ColumnType) {
  // 選んだ = 認識した。spotlight を即 clear (光らせ続けない原則)
  spotlightStore.clear(commandItemTargetId(`col-${type}`))
  addColumnType.value = type
  // Account-independent types: skip account selection
  if (ACCOUNT_INDEPENDENT_TYPES.has(type)) {
    addColumnForAccount(null)
    return
  }
  // Account-optional types: always show selection screen so user can choose "no account"
  if (ACCOUNT_OPTIONAL_TYPES.has(type)) return
  const authRequired = !GUEST_ALLOWED_TYPES.has(type)
  const accounts = accountsStore.accounts.filter(
    (a) => !(authRequired && isGuestAccount(a)),
  )
  // per-account 専用型で選べるアカウントが無い: 空の選択画面を出さず
  // ログイン誘導を返す (#693 と同原則、クイックピックと同挙動)
  if (accounts.length === 0 && !CROSS_ACCOUNT_TYPES.has(type)) {
    addColumnType.value = null
    useToast().show(i18n.ts._addColumnDialog.loginRequired, 'info')
    return
  }
  // Auto-select if only one valid account
  const account = accounts[0]
  if (accounts.length === 1 && account) {
    if (!account.hasToken && authRequired) {
      showLoginPrompt()
    } else {
      addColumnForAccount(account.id)
    }
  }
}

/** Selectable config bundled with its column type for the item-selection flow */
interface ActiveSelectable {
  type: ColumnType
  label: string
  spec: SelectableSpec
}

function getSelectable(type: ColumnType): ActiveSelectable | null {
  const spec = COLUMN_REGISTRY[type]
  if (!spec?.selectable) return null
  return { type, label: spec.label, spec: spec.selectable }
}

function addColumnForAccount(accountId: string | null) {
  const type = addColumnType.value || 'timeline'
  const selectable = getSelectable(type)
  if (selectable && accountId) {
    fetchSelectItems(selectable, accountId)
    return
  }
  if (selectable) {
    startSourcesPick(selectable)
    return
  }
  finalizeColumn({
    type,
    ...buildColumnDefaults(type, accountId),
  } as Omit<DeckColumn, 'id'>)
}

const selectAccountId = ref<string | null>(null)
const selectItems = ref<SelectableItem[]>([])
const selectLoading = ref(false)
const selectError = ref<AppError | null>(null)
const selectConfig = ref<ActiveSelectable | null>(null)

// Unified search input for searchable configs (user, channel, etc.)
const searchQuery = ref('')
let searchDebounce: ReturnType<typeof setTimeout> | undefined

// User search via shared composable
const {
  query: userSearchQuery,
  results: userSearchResults,
  searching: userSearching,
  error: userSearchError,
  retry: retryUserSearch,
} = useUserSearch(() => selectAccountId.value)

watch(userSearchResults, (users) => {
  if (selectConfig.value?.type !== 'user') return
  selectItems.value = users.map((u) => ({
    id: u.id,
    name: formatUserHandle(u),
    avatarUrl: u.avatarUrl ?? undefined,
  }))
})

watch(userSearching, (v) => {
  if (selectConfig.value?.type === 'user') selectLoading.value = v
})

watch(userSearchError, (e) => {
  if (selectConfig.value?.type === 'user') selectError.value = e
})

// Dispatch search by config type
watch(searchQuery, (val) => {
  if (searchDebounce) clearTimeout(searchDebounce)
  const config = selectConfig.value
  if (!config?.spec.search) return

  // User: delegate to useUserSearch composable
  if (config.type === 'user') {
    userSearchQuery.value = val
    return
  }

  // Generic: server-side search with fallback to initial list
  const q = val.trim()
  const accountId = selectAccountId.value
  if (!q || !accountId) {
    if (accountId) fetchInitialItems(config, accountId)
    return
  }
  searchDebounce = setTimeout(() => searchSelectItems(config, q), 300)
})

async function searchSelectItems(config: ActiveSelectable, query: string) {
  if (!config.spec.search || !selectAccountId.value) return
  selectLoading.value = true
  selectError.value = null
  try {
    selectItems.value = await config.spec.search(selectAccountId.value, query)
  } catch (e) {
    logWarn(`deck-search-${config.type}`, e)
    selectItems.value = []
    selectError.value = AppError.from(e)
  } finally {
    selectLoading.value = false
  }
}

async function fetchInitialItems(config: ActiveSelectable, accountId: string) {
  selectLoading.value = true
  selectError.value = null
  try {
    selectItems.value = await config.spec.fetch(accountId)
  } catch (e) {
    logWarn(`deck-fetch-${config.type}`, e)
    selectItems.value = []
    selectError.value = AppError.from(e)
  } finally {
    selectLoading.value = false
  }
}

function retrySelectItems() {
  const config = selectConfig.value
  const accountId = selectAccountId.value
  if (!config || !accountId) return
  if (config.type === 'user') {
    void retryUserSearch()
    return
  }
  const q = searchQuery.value.trim()
  if (q && config.spec.search) void searchSelectItems(config, q)
  else void fetchInitialItems(config, accountId)
}

async function fetchSelectItems(config: ActiveSelectable, accountId: string) {
  selectConfig.value = config
  selectAccountId.value = accountId
  searchQuery.value = ''
  userSearchQuery.value = ''
  selectError.value = null
  if (config.type === 'user') {
    // User: search-only, no initial list
    selectItems.value = []
    selectLoading.value = false
    return
  }
  selectLoading.value = true
  selectError.value = null
  try {
    selectItems.value = await config.spec.fetch(accountId)
  } catch (e) {
    logWarn(`deck-fetch-${config.type}`, e)
    selectItems.value = []
    selectError.value = AppError.from(e)
  } finally {
    selectLoading.value = false
  }
}

// --- 全アカウント × 選択式 (#1017 案 2): アカウントごとに項目を選んで束ねる ---
const sourcesConfig = ref<ActiveSelectable | null>(null)
/** 選べるアカウント (ログイン中で、認証が要る種別ならゲストを除く) */
const sourceAccounts = computed(() =>
  accountsStore.accounts.filter(
    (a) => a.hasToken && !(requiresAuth.value && isGuestAccount(a)),
  ),
)
const expandedSourceAccount = ref<string | null>(null)
const sourceItems = reactive<Record<string, SelectableItem[]>>({})
const sourceLoading = reactive<Record<string, boolean>>({})
const sourceErrors = reactive<Record<string, AppError | undefined>>({})
const sourceQuery = ref('')
const selectedSources = ref<ColumnSource[]>([])
let sourceSearchDebounce: ReturnType<typeof setTimeout> | undefined

function startSourcesPick(config: ActiveSelectable) {
  sourcesConfig.value = config
  selectedSources.value = []
  sourceQuery.value = ''
  for (const k of Object.keys(sourceItems)) delete sourceItems[k]
  for (const k of Object.keys(sourceErrors)) delete sourceErrors[k]
  expandedSourceAccount.value = null
  const first = sourceAccounts.value[0]
  if (first) void toggleSourceAccount(first.id)
}

function resetSourcesPick() {
  sourcesConfig.value = null
  selectedSources.value = []
  expandedSourceAccount.value = null
  sourceQuery.value = ''
}

async function toggleSourceAccount(accountId: string) {
  if (expandedSourceAccount.value === accountId) {
    expandedSourceAccount.value = null
    return
  }
  expandedSourceAccount.value = accountId
  sourceQuery.value = ''
  if (!sourceItems[accountId] || sourceErrors[accountId]) {
    await loadSourceItems(accountId, '')
  }
}

async function loadSourceItems(accountId: string, query: string) {
  const config = sourcesConfig.value
  if (!config) return
  sourceLoading[accountId] = true
  sourceErrors[accountId] = undefined
  try {
    const q = query.trim()
    if (q && config.spec.search) {
      sourceItems[accountId] = await config.spec.search(accountId, q)
    } else if (config.type === 'user') {
      // ユーザーは検索専用で初期一覧が無い
      sourceItems[accountId] = []
    } else {
      sourceItems[accountId] = await config.spec.fetch(accountId)
    }
  } catch (e) {
    logWarn(`deck-sources-${config.type}`, e)
    sourceItems[accountId] = []
    sourceErrors[accountId] = AppError.from(e)
  } finally {
    sourceLoading[accountId] = false
  }
}

watch(sourceQuery, (val) => {
  if (sourceSearchDebounce) clearTimeout(sourceSearchDebounce)
  const accountId = expandedSourceAccount.value
  if (!sourcesConfig.value || !accountId) return
  sourceSearchDebounce = setTimeout(
    () => void loadSourceItems(accountId, val),
    300,
  )
})

function isSourceSelected(accountId: string, item: SelectableItem): boolean {
  return selectedSources.value.some((s) =>
    sameSource(s, { accountId, id: item.id }),
  )
}

function toggleSource(accountId: string, item: SelectableItem) {
  const config = sourcesConfig.value
  if (!config) return
  const target = { accountId, id: item.id }
  if (isSourceSelected(accountId, item)) {
    selectedSources.value = selectedSources.value.filter(
      (s) => !sameSource(s, target),
    )
    return
  }
  const name = config.spec.formatName ? config.spec.formatName(item) : item.name
  selectedSources.value = [...selectedSources.value, { ...target, name }]
}

function selectedCountFor(accountId: string): number {
  return selectedSources.value.filter((s) => s.accountId === accountId).length
}

function addSourcesColumn() {
  const config = sourcesConfig.value
  const sources = selectedSources.value
  if (!config || sources.length === 0) return
  // 名前は ID にならない写し。1 つだけなら per-account と同じくその名前を出す
  const only = sources.length === 1 ? sources[0] : undefined
  finalizeColumn({
    type: config.type,
    name: only?.name ?? null,
    width: DEFAULT_COLUMN_WIDTH,
    accountId: null,
    sources,
    active: true,
  } as Omit<DeckColumn, 'id'>)
}

// --- Inline create for list/antenna/clip ---
const showCreateForm = ref(false)
const createName = ref('')
const createLoading = ref(false)

async function createNewItem() {
  const config = selectConfig.value
  const accountId = selectAccountId.value
  if (!config?.spec.createEndpoint || !accountId) return
  const name = createName.value.trim()
  if (!name) return
  createLoading.value = true
  try {
    const adapter = await getOrCreate(accountId)
    if (!adapter) throw new Error('account not found')
    const created = (await adapter.api.request(config.spec.createEndpoint, {
      name,
      ...config.spec.createDefaults,
    })) as SelectableItem
    // Add column with the newly created item
    const colName = config.spec.formatName
      ? config.spec.formatName(created)
      : created.name
    finalizeColumn({
      type: config.type,
      name: colName,
      width: DEFAULT_COLUMN_WIDTH,
      accountId,
      [config.spec.idKey]: created.id,
      active: true,
    } as Omit<DeckColumn, 'id'>)
    showCreateForm.value = false
    createName.value = ''
  } catch (e) {
    logWarn(`deck-create-${config.type}`, e)
    // 失敗時はフォームと入力を残す (もう一度送れるように)
    useToast().show(
      i18n.tsx._addColumnDialog.createFailed({
        label: config.label,
        hint: AppError.from(e).hint,
      }),
      'error',
    )
  } finally {
    createLoading.value = false
  }
}

function addSelectableColumn(item: SelectableItem) {
  const config = selectConfig.value
  const accountId = selectAccountId.value
  if (!accountId || !config) return
  const name = config.spec.formatName ? config.spec.formatName(item) : item.name
  finalizeColumn({
    type: config.type,
    name,
    width: DEFAULT_COLUMN_WIDTH,
    accountId,
    [config.spec.idKey]: item.id,
    active: true,
  } as Omit<DeckColumn, 'id'>)
}

const dialogRef = ref<HTMLDialogElement | null>(null)
const popupRef = ref<HTMLElement | null>(null)
const showDialog = ref(true)

// コンパクト表示では他のメニュー同様ボトムシートで出す (#1018)。PiP は
// カラムの中身として埋め込まれるので対象外
const isCompact = useIsCompactLayout()
const isSheet = computed(() => isCompact.value && props.mode !== 'pip')

if (props.mode !== 'pip') {
  useNativeDialog(dialogRef, showDialog, {
    onCancel: () => close(),
  })
}

function close() {
  emit('close')
}
</script>

<template>
  <component
    :is="mode !== 'pip' ? 'dialog' : 'div'"
    ref="dialogRef"
    :class="[mode === 'pip' ? $style.addInline : [$style.addOverlay, '_nativeDialog', isSheet && $style.mobileBackdrop]]"
  >
    <div ref="popupRef" :class="[mode === 'pip' ? $style.addPopupInline : $style.addPopup, isSheet && [$style.addSheet, $style.sheetContentEnter]]">
      <div v-if="!(mode === 'pip' && !addColumnType && !selectConfig && !sourcesConfig)" :class="[$style.addPopupHeader, mode === 'pip' && $style.addPopupHeaderPip]">
        <button v-if="addColumnType && !selectConfig && !sourcesConfig" :aria-label="i18n.ts._common.back" class="_button" :class="$style.addBackBtn" @click="addColumnType = null">
          <i class="ti ti-arrow-left" />
        </button>
        <button v-else-if="sourcesConfig" :aria-label="i18n.ts._common.back" class="_button" :class="$style.addBackBtn" @click="resetSourcesPick()">
          <i class="ti ti-arrow-left" />
        </button>
        <button v-else-if="selectConfig" :aria-label="i18n.ts._common.back" class="_button" :class="$style.addBackBtn" @click="selectConfig = null; selectItems = []; selectAccountId = null; searchQuery = ''; selectError = null">
          <i class="ti ti-arrow-left" />
        </button>
        <span :class="$style.addPopupTitle">
          {{ sourcesConfig ? i18n.tsx._addColumnDialog.selectSources({ label: sourcesConfig.label }) : selectConfig ? i18n.tsx._addColumnDialog.selectItem({ label: selectConfig.label }) : addColumnType ? i18n.ts._addColumnDialog.selectAccount : i18n.ts._commands.addColumn }}
        </span>
      </div>

      <!-- Step 1: Column type selection -->
      <template v-if="!addColumnType">
        <div
          v-for="g in columnGroups"
          :key="g.group"
          :class="$style.addCategorySection"
        >
          <button class="_button" :class="$style.addCategoryLabel" :aria-expanded="!!expandedCategories[g.group]" @click="toggleCategory(g.group, $event)">
            <i class="ti" :class="`ti-${g.icon}`" />
            {{ g.label }}
            <i class="ti ti-chevron-down nd-chevron" :class="[$style.chevron, { 'nd-chevron-closed': !expandedCategories[g.group] }]" />
          </button>
          <CollapseBox :open="!!expandedCategories[g.group]">
            <button
              v-for="t in g.types"
              :key="t"
              class="_button"
              :class="[$style.addTypeBtn, { [$style.spotlighted]: spotlightStore.spotlights.has(commandItemTargetId(`col-${t}`)) }]"
              @click="selectColumnType(t)"
            >
              <i class="ti" :class="`ti-${COLUMN_ICONS[t]}`" />
              <span>{{ COLUMN_LABELS[t] }}</span>
            </button>
          </CollapseBox>
        </div>
      </template>

      <!-- Step 3b: 全アカウント × 選択式 — アカウントごとに項目を選んで 1 つのカラムに束ねる (#1017 案 2) -->
      <template v-else-if="sourcesConfig">
        <div :class="$style.sourcesHint">{{ i18n.tsx._addColumnDialog.sourcesHint({ label: sourcesConfig.label }) }}</div>
        <template v-for="account in sourceAccounts" :key="account.id">
          <AccountPickerRow
            :label="getAccountLabel(account)"
            :hint="selectedCountFor(account.id) > 0 ? String(selectedCountFor(account.id)) : undefined"
            @click="toggleSourceAccount(account.id)"
          >
            <template #avatar>
              <AccountAvatar
                :src="getAccountAvatarUrl(account)"
                :host="account.host"
                :size="32"
                show-server
                badge-background="var(--nd-navBg)"
              />
            </template>
          </AccountPickerRow>
          <CollapseBox :open="expandedSourceAccount === account.id">
            <div v-if="sourcesConfig.spec.search" :class="$style.selectSearchBar">
              <i class="ti ti-search" :class="$style.selectSearchIcon" />
              <input
                v-model="sourceQuery"
                :class="$style.selectSearchInput"
                type="text"
                :placeholder="i18n.tsx._common.searchItem({ label: sourcesConfig.label })"
              />
            </div>
            <div v-if="sourceLoading[account.id]" :class="$style.addPopupLoading"><LoadingSpinner /></div>
            <div v-else-if="sourceErrors[account.id]" :class="[$style.addPopupEmpty, $style.addPopupError]">
              <div>{{ i18n.tsx._addColumnDialog.fetchFailed({ label: sourcesConfig.label, hint: sourceErrors[account.id]!.hint }) }}</div>
              <button class="_button" :class="$style.retryBtn" @click="loadSourceItems(account.id, sourceQuery)">
                <i class="ti ti-refresh" />
                {{ i18n.ts._common.retry }}
              </button>
            </div>
            <div
              v-else-if="(sourceItems[account.id] ?? []).length === 0 && (!sourcesConfig.spec.search || sourceQuery.trim())"
              :class="$style.addPopupEmpty"
            >
              {{ i18n.tsx._addColumnDialog.notFound({ label: sourcesConfig.label }) }}
            </div>
            <button
              v-for="item in sourceItems[account.id] ?? []"
              :key="item.id"
              class="_button"
              :class="[$style.addTypeBtn, $style.sourceItem, isSourceSelected(account.id, item) && $style.sourceSelected]"
              :aria-pressed="isSourceSelected(account.id, item)"
              @click="toggleSource(account.id, item)"
            >
              <img v-if="item.avatarUrl" :src="proxyThumbUrl(item.avatarUrl, 56)" :class="$style.selectItemAvatar" />
              <i v-else class="ti" :class="`ti-${COLUMN_ICONS[sourcesConfig.type]}`" />
              <span>{{ item.name }}</span>
              <i v-if="isSourceSelected(account.id, item)" class="ti ti-check" :class="$style.sourceCheck" />
            </button>
          </CollapseBox>
        </template>
        <button
          class="_button"
          :class="[$style.addTypeBtn, $style.createBtn]"
          :disabled="selectedSources.length === 0"
          @click="addSourcesColumn"
        >
          <i class="ti ti-plus" />
          <span>{{ i18n.tsx._addColumnDialog.addSelected({ count: selectedSources.length }) }}</span>
        </button>
      </template>

      <!-- Step 3a: Item selection (list/antenna/channel/clip/user) -->
      <template v-else-if="selectConfig">
        <div v-if="selectConfig.spec.search" :class="$style.selectSearchBar">
          <i class="ti ti-search" :class="$style.selectSearchIcon" />
          <input
            v-model="searchQuery"
            :class="$style.selectSearchInput"
            type="text"
            :placeholder="i18n.tsx._common.searchItem({ label: selectConfig.label })"
          />
          <i v-if="selectLoading" class="ti ti-loader-2 nd-spin" :class="$style.selectSearchIcon" />
        </div>

        <!-- Inline create form -->
        <div v-if="selectConfig.spec.createEndpoint && showCreateForm" :class="$style.createForm">
          <form @submit.prevent="createNewItem">
            <input
              v-model="createName"
              :class="$style.createInput"
              type="text"
              :placeholder="i18n.tsx._addColumnDialog.itemNamePlaceholder({ label: selectConfig.label })"
              :disabled="createLoading"
            />
            <div :class="$style.createActions">
              <button type="button" class="_button" :class="$style.createCancelBtn" @click="showCreateForm = false; createName = ''">
                {{ i18n.ts._common.cancel }}
              </button>
              <button
                type="submit"
                class="_button"
                :class="$style.createSubmitBtn"
                :disabled="!createName.trim() || createLoading"
                :title="createName.trim() ? undefined : i18n.ts._common.inputRequiredHint"
              >
                <i v-if="createLoading" class="ti ti-loader-2 nd-spin" />
                <template v-else>{{ i18n.ts._addColumnDialog.create }}</template>
              </button>
            </div>
          </form>
        </div>
        <!-- Create button -->
        <button
          v-else-if="selectConfig.spec.createEndpoint"
          class="_button"
          :class="[$style.addTypeBtn, $style.createBtn]"
          @click="showCreateForm = true"
        >
          <i class="ti ti-plus" />
          <span>{{ i18n.tsx._addColumnDialog.createNew({ label: selectConfig.label }) }}</span>
        </button>

        <div v-if="!selectConfig.spec.search && selectLoading" :class="$style.addPopupLoading"><LoadingSpinner /></div>
        <div v-else-if="!selectLoading && selectError" :class="[$style.addPopupEmpty, $style.addPopupError]">
          <div>{{ i18n.tsx._addColumnDialog.fetchFailed({ label: selectConfig.label, hint: selectError.hint }) }}</div>
          <button class="_button" :class="$style.retryBtn" @click="retrySelectItems">
            <i class="ti ti-refresh" />
            {{ i18n.ts._common.retry }}
          </button>
        </div>
        <div v-else-if="!selectLoading && selectItems.length === 0 && (!selectConfig.spec.search || searchQuery.trim())" :class="$style.addPopupEmpty">{{ i18n.tsx._addColumnDialog.notFound({ label: selectConfig.label }) }}</div>
        <button
          v-for="item in selectItems"
          :key="item.id"
          class="_button"
          :class="$style.addTypeBtn"
          @click="addSelectableColumn(item)"
        >
          <img v-if="item.avatarUrl" :src="proxyThumbUrl(item.avatarUrl, 56)" :class="$style.selectItemAvatar" />
          <i v-else class="ti" :class="`ti-${COLUMN_ICONS[selectConfig.type]}`" />
          <span>{{ item.name }}</span>
        </button>
      </template>

      <!-- Step 2: Account selection (行はナビバーのアカウント一覧に揃える #1018) -->
      <template v-else>
        <!-- 全アカウント: 0 件でも開ける (ナビバーのデフォルト項目がトグルで
             開けることとの整合)。1 件のときだけ per-account 選択に譲って非表示 -->
        <AccountPickerRow
          v-if="addColumnType && CROSS_ACCOUNT_TYPES.has(addColumnType) && accountsStore.accounts.length !== 1"
          :label="i18n.ts._common.allAccounts"
          @click="addColumnForAccount(null)"
        >
          <!-- カラムヘッダーと同じ記号で示す (#1018)。誰が含まれるかは可変な
               ので顔は並べない -->
          <template #avatar>
            <i class="ti ti-user" :class="$style.addAccountIcon" />
          </template>
        </AccountPickerRow>
        <!-- 対応していない種別は行を消さず、無効の行と理由を出す (#1017)。
             構造上できないのか未実装なのかを見て分かるようにする -->
        <AccountPickerRow
          v-else-if="addColumnType && crossAccountReason && accountsStore.accounts.length !== 1"
          :label="i18n.ts._common.allAccounts"
          :hint="CROSS_ACCOUNT_UNAVAILABLE_LABELS[crossAccountReason]"
          disabled
        >
          <template #avatar>
            <i class="ti ti-user" :class="$style.addAccountIcon" />
          </template>
        </AccountPickerRow>
        <AccountPickerRow
          v-if="addColumnType && ACCOUNT_OPTIONAL_TYPES.has(addColumnType)"
          :label="i18n.ts._addColumnDialog.noAccount"
          @click="addColumnForAccount(null)"
        >
          <template #avatar>
            <i class="ti ti-circle-off" :class="[$style.addAccountIcon, $style.addAccountIconMuted]" />
          </template>
        </AccountPickerRow>
        <AccountPickerRow
          v-for="account in accountsStore.accounts"
          :key="account.id"
          :label="getAccountLabel(account)"
          :disabled="isGuestAccount(account) && requiresAuth"
          :title="isGuestAccount(account) && requiresAuth ? i18n.ts._addColumnDialog.guestUnavailable : ''"
          @click="(!account.hasToken && requiresAuth) ? showLoginPrompt() : addColumnForAccount(account.id)"
        >
          <template #avatar>
            <AccountAvatar
              :src="getAccountAvatarUrl(account)"
              :host="account.host"
              :size="32"
              show-server
              badge-background="var(--nd-navBg)"
            />
          </template>
        </AccountPickerRow>
      </template>
    </div>
  </component>
</template>

<style lang="scss" module>
@use '@/styles/navMenu';
@use '@/styles/spotlight' as *;
@use '@/styles/inputs' as *;

.addOverlay {
  &::backdrop {
    background: var(--nd-modalBg);
  }

  @media (prefers-reduced-motion: no-preference) {
    // シート表示は下からのスライド (sheetContentEnter) に任せる
    > .addPopup:not(.addSheet) {
      animation: addPopupIn var(--nd-duration-medium) var(--nd-ease-menu);
    }
  }
}

.addPopup {
  background: var(--nd-navBg);
  border-radius: var(--nd-radius-sheet);
  box-shadow: var(--nd-shadow-l);
  width: calc(100% - 32px);
  max-width: 480px;
  max-height: 90vh;
  overflow-y: auto;
}

/* コンパクト表示: 画面下からのシート (他のメニューと同じ形) */
.addSheet {
  width: 100%;
  max-width: none;
  max-height: 80vh;
  border-radius: var(--nd-radius-sheet) var(--nd-radius-sheet) 0 0;
  box-shadow: var(--nd-shadow-sheet);
  padding-bottom: var(--nd-safe-area-bottom, env(safe-area-inset-bottom));
  overscroll-behavior: contain;
}

.addInline {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}

.addPopupInline {
  background: var(--nd-bg);
  width: 100%;
  flex: 1;
  overflow-y: auto;
}

.addPopupHeader {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 20px 24px 16px;
  font-size: 1em;
  font-weight: var(--nd-weight-bold);
  border-bottom: 1px solid var(--nd-divider);
}

.addPopupHeaderPip {
  padding: 12px 16px;
  font-size: var(--nd-font-body);
}

.addPopupTitle {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.addPopupEmpty {
  padding: 2rem;
  text-align: center;
  color: var(--nd-fg);
  opacity: 0.6;
  font-size: var(--nd-font-body);

  a {
    color: var(--nd-accentText);
  }
}

.addPopupError {
  color: var(--nd-love);
  opacity: 1;
}

.retryBtn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 12px;
  padding: 6px 14px;
  border-radius: var(--nd-radius-full);
  background: var(--nd-buttonBg);
  color: var(--nd-fg);
  font-size: var(--nd-font-md);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }
}

.addPopupLoading {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2rem;
}

/* 「全アカウント」「アカウントなし」の記号。アバターと同じ枠に収める */
.addAccountIcon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  font-size: 24px;
  flex-shrink: 0;
}

.addAccountIconMuted {
  opacity: 0.5;
}

.addBackBtn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: var(--nd-radius-sm);
  opacity: 0.7;
  transition: background var(--nd-duration-base), opacity var(--nd-duration-base);

  &:hover {
    background: var(--nd-buttonHoverBg);
    opacity: 1;
  }
}

.addTypeBtn {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 0 24px;
  line-height: 2.85rem;
  font-size: var(--nd-font-body);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fgHighlighted);
  transition: background var(--nd-duration-base);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }

  & + & {
    border-top: 1px solid var(--nd-divider);
  }

  :global(.ti) {
    flex-shrink: 0;
    width: 32px;
    font-size: 1.5rem;
    text-align: center;
    opacity: 0.7;
  }

  // AI / チュートリアルが指し示した項目を一時的に光らせる。視覚仕様は
  // navbar / bottombar / コマンドパレットと共通 (@/styles/_spotlight.scss)。
  &.spotlighted {
    @include spotlight-fill;
  }
}

.addCategorySection {
  & + & {
    border-top: 1px solid var(--nd-divider);
  }
}

.addCategoryLabel {
  display: flex;
  align-items: center;
  gap: 6px;
  position: sticky;
  top: 0;
  z-index: 1;
  width: 100%;
  padding: 10px 24px;
  background: var(--nd-popup);
  font-size: var(--nd-font-sm);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fg);
  opacity: 0.7;
  cursor: pointer;
  transition: opacity var(--nd-duration-base);

  &:hover {
    opacity: 1;
  }

  .addPopupInline & {
    background: var(--nd-bg);
  }
}

.chevron {
  margin-left: auto;
  font-size: var(--nd-font-body);
}

.sourcesHint {
  padding: 8px 24px;
  font-size: var(--nd-font-sm);
  color: var(--nd-fgMuted);
}

.sourceItem {
  padding-left: 40px;
}

.sourceSelected {
  color: var(--nd-accentText);
}

.sourceCheck {
  margin-left: auto;
}

.selectSearchBar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 12px 24px;
  border-bottom: 1px solid var(--nd-divider);
}

.selectSearchIcon {
  flex-shrink: 0;
  opacity: 0.4;
}

.selectSearchInput {
  flex: 1;
  min-width: 0;
  background: var(--nd-buttonBg);
  border: none;
  border-radius: var(--nd-radius-sm);
  padding: 8px 12px;
  font-size: var(--nd-font-body);
  color: var(--nd-fg);
  outline: none;

  &:focus {
    box-shadow: 0 0 0 2px var(--nd-accent);
  }

  &::placeholder {
    color: var(--nd-fg);
    opacity: 0.4;
  }
}

.selectItemAvatar {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  flex-shrink: 0;
  object-fit: cover;
}

.createBtn {
  color: var(--nd-accentText);
  opacity: 0.85;

  &:hover {
    opacity: 1;
  }
}

.createForm {
  padding: 8px 12px;
}

.createInput {
  @include input-base;
  width: 100%;
  padding: 8px 12px;
  font-size: var(--nd-font-body);
}

.createActions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
  margin-top: 8px;
}

.createCancelBtn {
  padding: 4px 12px;
  border-radius: var(--nd-radius-sm);
  font-size: var(--nd-font-md);
  color: var(--nd-fg);
  opacity: 0.7;

  &:hover {
    background: var(--nd-buttonHoverBg);
  }
}

.createSubmitBtn {
  padding: 4px 12px;
  border-radius: var(--nd-radius-sm);
  font-size: var(--nd-font-md);
  background: var(--nd-accent);
  color: var(--nd-fgOnAccent);

  &:hover {
    opacity: 0.9;
  }

  &:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
}

@keyframes addPopupIn {
  from { opacity: 0; transform: scale(0.95); }
}
</style>
