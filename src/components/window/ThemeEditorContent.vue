<script setup lang="ts">
import { json } from '@codemirror/lang-json'
import JSON5 from 'json5'
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  useCssModule,
  watch,
} from 'vue'
import CollapseBox from '@/components/common/CollapseBox.vue'
import EditorTabs from '@/components/common/EditorTabs.vue'
import CodeEditor from '@/components/deck/widgets/CodeEditor.vue'
import ThemePreview from '@/components/ThemePreview.vue'
import type { EditorAction } from '@/components/window/EditorActionBar.vue'
import EditorActionBar from '@/components/window/EditorActionBar.vue'
import EditorItemHeader from '@/components/window/EditorItemHeader.vue'
import { useClipboardFeedback } from '@/composables/useClipboardFeedback'
import { openEditHistoryWindow } from '@/composables/useEditHistoryWindow'
import { useEditorTabs } from '@/composables/useEditorTabs'
import { useExternalEditSync } from '@/composables/useExternalEditSync'
import { useMenuKeyboard } from '@/composables/useMenuKeyboard'
import { useWindowExternalFile } from '@/composables/useWindowExternalFile'
import { i18n } from '@/i18n'
import { isExposed } from '@/settings/exposure'
import { accountScopeKey, useAccountsStore } from '@/stores/accounts'
import { useConfirm } from '@/stores/confirm'
import { misskeyThemeOf, type ThemeItem, useThemeStore } from '@/stores/theme'
import { useToast } from '@/stores/toast'
import { DARK_BASE, LIGHT_BASE } from '@/theme/builtinThemes'
import { parseColor } from '@/theme/colorUtils'
import { compileMisskeyTheme } from '@/theme/compiler'
import type { MisskeyTheme } from '@/theme/types'
import { createJson5Linter } from '@/utils/json5Linter'
import { THEME_EXT } from '@/utils/settingsFs'

const jsonLang = json()
const jsonLinter = createJson5Linter()

const props = defineProps<{
  initialThemeId?: string
  initialTab?: string
  /** テーマカラム経由で開いた場合の紐付け対象 account id 一覧。
   *  - per-account カラム: [accountId]
   *  - 全アカウントカラム: 全 logged-in account の id
   *  保存時 installedFor に追加 + 各 account の per-column 適用が走る。 */
  initialAccountIds?: string[]
}>()

const themeStore = useThemeStore()
const accountsStore = useAccountsStore()
const { confirm } = useConfirm()

// 生ファイルを直接編集する code タブは開発者向けの面 (#1034)。この窓が
// 自分で opt-in する — タブ機構側で一律に外すと、カスタム CSS や Play 編集の
// ように code タブが唯一の編集面になっている窓を巻き添えで壊す
const editorTabs = computed(() =>
  isExposed('developer')
    ? (['visual', 'code'] as const)
    : (['visual'] as const),
)

const { tab, containerRef: editorRef } = useEditorTabs<'visual' | 'code'>(
  editorTabs,
  props.initialTab === 'code' && !isExposed('developer')
    ? 'visual'
    : ((props.initialTab as 'visual' | 'code') ?? 'visual'),
)

const themeName = ref('My Theme')
const baseMode = ref<'dark' | 'light'>('dark')
// Track the ID of the theme being edited (null = new theme)
const editingThemeId = ref<string | null>(null)

// 外部エディタ起動用: 既存テーマのみ対象（未保存・対応表未確定は disabled）。
// ファイル名は対応表 (fileBase) を参照する — 表示名から計算しない (#913)
useWindowExternalFile(() => {
  if (tab.value !== 'code') return null
  const current = editingThemeId.value
    ? themeStore.get(editingThemeId.value)
    : undefined
  return {
    name: current?.fileBase ? `${current.fileBase}${THEME_EXT}` : '',
    subdir: 'themes',
    disabled: !current?.fileBase,
  }
})

// Primary color props that users typically want to edit directly
const PRIMARY_PROPS: { key: string; label: string }[] = [
  {
    key: 'accent',
    get label() {
      return i18n.ts._themeEditorContent.propAccent
    },
  },
  {
    key: 'bg',
    get label() {
      return i18n.ts._themeEditorContent.propBg
    },
  },
  {
    key: 'fg',
    get label() {
      return i18n.ts._themeEditorContent.propFg
    },
  },
  {
    key: 'panel',
    get label() {
      return i18n.ts._themeEditorContent.propPanel
    },
  },
  {
    key: 'navBg',
    get label() {
      return i18n.ts._themeEditorContent.propNavBg
    },
  },
  {
    key: 'love',
    get label() {
      return i18n.ts._themeEditorContent.propLove
    },
  },
  {
    key: 'link',
    get label() {
      return i18n.ts._themeEditorContent.propLink
    },
  },
  {
    key: 'hashtag',
    get label() {
      return i18n.ts._common.hashtag
    },
  },
  {
    key: 'mention',
    get label() {
      return i18n.ts._common.mention
    },
  },
  {
    key: 'renote',
    get label() {
      return i18n.ts._common.renote
    },
  },
  {
    key: 'divider',
    get label() {
      return i18n.ts._themeEditorContent.propDivider
    },
  },
  {
    key: 'success',
    get label() {
      return i18n.ts._themeEditorContent.propSuccess
    },
  },
  {
    key: 'error',
    get label() {
      return i18n.ts._themeEditorContent.propError
    },
  },
  {
    key: 'warn',
    get label() {
      return i18n.ts._themeEditorContent.propWarn
    },
  },
]

// Working props: only user overrides (not base theme defaults)
const overrides = ref<Record<string, string>>({})

// Snapshot for reset
let savedOverrides: Record<string, string> = {}
let savedName = 'My Theme'
let savedBaseMode: 'dark' | 'light' = 'dark'

function saveSnapshot() {
  savedOverrides = { ...overrides.value }
  savedName = themeName.value
  savedBaseMode = baseMode.value
}

function resetToSnapshot() {
  overrides.value = { ...savedOverrides }
  themeName.value = savedName
  baseMode.value = savedBaseMode
}

const hasChangesFromSnapshot = computed(() => {
  if (themeName.value !== savedName) return true
  if (baseMode.value !== savedBaseMode) return true
  const keys = new Set([
    ...Object.keys(overrides.value),
    ...Object.keys(savedOverrides),
  ])
  for (const k of keys) {
    if (overrides.value[k] !== savedOverrides[k]) return true
  }
  return false
})

const baseTheme = computed(() =>
  baseMode.value === 'dark' ? DARK_BASE : LIGHT_BASE,
)

// Compiled preview of current theme
const previewTheme = computed<MisskeyTheme>(() => ({
  id: `editor-${Date.now()}`,
  name: themeName.value,
  base: baseMode.value,
  props: { ...overrides.value },
}))

// Resolved color values for color picker display
const resolvedColors = computed(() => {
  const compiled = compileMisskeyTheme(previewTheme.value, baseTheme.value)
  return compiled
})

// Code editor content
const codeContent = ref('')
const codeError = ref<string | null>(null)

function syncCodeFromVisual() {
  const theme: MisskeyTheme = {
    id: `custom-${Date.now()}`,
    name: themeName.value,
    base: baseMode.value,
    props: { ...baseTheme.value.props, ...overrides.value },
  }
  codeContent.value = JSON.stringify(theme, null, 2)
  codeError.value = null
}

function syncVisualFromCode() {
  try {
    const parsed = JSON5.parse(codeContent.value)
    if (!parsed || typeof parsed !== 'object' || !parsed.props) {
      codeError.value = i18n.ts._themeEditorContent.noProps
      return
    }
    themeName.value = parsed.name || 'Untitled'
    baseMode.value = parsed.base === 'light' ? 'light' : 'dark'
    // Filter out props that match the base theme defaults
    const base = parsed.base === 'light' ? LIGHT_BASE : DARK_BASE
    const filtered: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed.props)) {
      if (base.props[key] !== value) {
        filtered[key] = value as string
      }
    }
    overrides.value = filtered
    codeError.value = null
  } catch (e) {
    codeError.value =
      e instanceof Error
        ? e.message
        : i18n.ts._themeEditorContent.jsonParseError
  }
}

// Suppress preview during tab-switch syncs
let suppressPreview = false

// Sync between tabs when switching (immediate: populate code tab if opened directly)
watch(
  tab,
  (newTab) => {
    suppressPreview = true
    if (newTab === 'code') syncCodeFromVisual()
    if (newTab === 'visual' && codeContent.value.trim()) syncVisualFromCode()
    nextTick(() => {
      suppressPreview = false
    })
  },
  { immediate: true },
)

// Convert resolved color to hex for input[type=color]
function toHex(value: string): string {
  const rgba = parseColor(value)
  if (!rgba) return '#000000'
  const r = Math.round(rgba[0]).toString(16).padStart(2, '0')
  const g = Math.round(rgba[1]).toString(16).padStart(2, '0')
  const b = Math.round(rgba[2]).toString(16).padStart(2, '0')
  return `#${r}${g}${b}`
}

function resolvedHex(key: string): string {
  return toHex(resolvedColors.value[key] ?? '')
}

function resolvedDisplay(key: string): string {
  const value = resolvedColors.value[key] ?? ''
  const rgba = parseColor(value)
  if (!rgba) return '#000000'
  const hex = toHex(value)
  if (rgba[3] < 1) {
    return `${hex} (${Math.round(rgba[3] * 100)}%)`
  }
  return hex
}

function hasAlpha(key: string): boolean {
  const rgba = parseColor(resolvedColors.value[key] ?? '')
  return rgba !== null && rgba[3] < 1
}

function updateColor(key: string, hex: string) {
  overrides.value = { ...overrides.value, [key]: hex }
}

function resetProp(key: string) {
  const next = { ...overrides.value }
  delete next[key]
  overrides.value = next
}

function isOverridden(key: string): boolean {
  return key in overrides.value
}

// Get display value: override expression or base default
function displayValue(key: string): string {
  if (key in overrides.value) return overrides.value[key] ?? ''
  return baseTheme.value.props[key] ?? ''
}

// Is this prop a reference/expression (starts with @ or :)?
function isExpression(value: string): boolean {
  const v = value.trim()
  return v.startsWith('@') || v.startsWith(':') || v.startsWith('"')
}

// Apply theme to app in real-time
function applyPreview() {
  themeStore.applySource({
    kind: baseMode.value === 'dark' ? 'custom-dark' : 'custom-light',
    theme: previewTheme.value,
  })
}

// Watch overrides for live preview (50ms for responsive drag feel)
let previewTimer: ReturnType<typeof setTimeout> | null = null
watch(
  [overrides, baseMode],
  () => {
    if (suppressPreview) return
    if (previewTimer) clearTimeout(previewTimer)
    previewTimer = setTimeout(applyPreview, 50)
  },
  { deep: true },
)

// Install feedback
const installedMessage = ref(false)

function buildCurrentTheme(): MisskeyTheme {
  const id = editingThemeId.value ?? `custom-${Date.now()}`
  return {
    id,
    name: themeName.value,
    base: baseMode.value,
    props: { ...baseTheme.value.props, ...overrides.value },
  }
}

// Install as a permanent theme.
// テーマカラム経由 (initialAccountIds 指定) なら全 ids を installedFor に追加し
// 各 account の per-column theme として即時適用。設定経由など ids 無指定なら
// 従来通りグローバル選択 (selectedDarkThemeId) を更新する。
async function installTheme() {
  if (tab.value === 'code') syncVisualFromCode()
  if (codeError.value) return
  const theme = buildCurrentTheme()
  const ids = props.initialAccountIds ?? []
  // installedFor は安定キー (#1113)、per-column 適用キャッシュは内部 ID
  const keys = ids
    .map((id) => accountsStore.accounts.find((a) => a.id === id))
    .filter((a): a is NonNullable<typeof a> => !!a)
    .map(accountScopeKey)
  await themeStore.installTheme(JSON.stringify(theme), keys)
  if (ids.length > 0) {
    for (const id of ids) {
      themeStore.applyAccountTheme(theme, baseMode.value, id)
    }
  } else {
    themeStore.selectTheme(theme.id, baseMode.value)
  }
  editingThemeId.value = theme.id
  saveSnapshot()
  installedMessage.value = true
  setTimeout(() => {
    installedMessage.value = false
  }, 2000)
}

// Export / Import
const {
  copied: copiedMessage,
  imported: importedMessage,
  importError,
  copyToClipboard,
  showImported,
  showImportError,
} = useClipboardFeedback()

// --- 下部アクションバー (全編集ウィンドウ共通の並び) ---
const barActions = computed<EditorAction[]>(() => {
  const list: EditorAction[] = [
    {
      key: 'import',
      label: importError.value
        ? i18n.ts._common.disabled
        : importedMessage.value
          ? i18n.ts._common.loaded
          : i18n.ts._common.import,
      icon: importError.value ? 'alert-circle' : 'clipboard-text',
    },
    {
      key: 'export',
      label: copiedMessage.value
        ? i18n.ts._common.copied
        : i18n.ts._common.export,
      icon: 'clipboard-copy',
    },
  ]
  // 履歴は開発者向けの面 (#1034)。入口だけ隠す
  if (editingThemeId.value && isExposed('developer')) {
    list.push({
      key: 'history',
      label: i18n.ts._common.history,
      icon: 'history',
    })
  }
  if (hasChangesFromSnapshot.value) {
    list.push({
      key: 'reset',
      icon: 'arrow-back-up',
      title: i18n.ts._common.undo,
    })
  }
  return list
})

const barPrimary = computed<EditorAction>(() => ({
  key: 'install',
  label: installedMessage.value
    ? i18n.ts._common.saved
    : editingThemeId.value
      ? i18n.ts._themeEditorContent.overwriteSave
      : i18n.ts._common.install,
  icon: installedMessage.value ? 'check' : 'device-floppy',
}))

/** AI が過去に何を変えたかを diff で追う (#981)。編集中のテーマが対象。 */
function openHistory() {
  const id = editingThemeId.value
  const theme = id ? themeStore.get(id) : undefined
  if (!theme) return
  openEditHistoryWindow({
    kind: 'theme',
    basename: theme.fileBase ?? theme.id,
    itemId: theme.id,
    name: theme.name,
  })
}

function onBarAction(key: string) {
  if (key === 'history') openHistory()
  else if (key === 'install') installTheme()
  else if (key === 'import') importTheme()
  else if (key === 'export') exportTheme()
  else if (key === 'reset') resetToSnapshot()
}

async function exportTheme() {
  if (tab.value === 'code') syncVisualFromCode()
  const theme: MisskeyTheme = {
    id: `custom-${Date.now()}`,
    name: themeName.value,
    base: baseMode.value,
    props: { ...baseTheme.value.props, ...overrides.value },
  }
  const json = JSON.stringify(theme, null, 2)
  await copyToClipboard(json)
}

async function importTheme() {
  try {
    const text = await navigator.clipboard.readText()
    const parsed = JSON5.parse(text)
    if (!parsed || typeof parsed !== 'object' || !parsed.props) {
      showImportError()
      return
    }
    themeName.value = parsed.name || 'Untitled'
    baseMode.value = parsed.base === 'light' ? 'light' : 'dark'
    overrides.value = { ...parsed.props }
    editingThemeId.value = null
    codeError.value = null
    saveSnapshot()
    showImported()
  } catch {
    showImportError()
  }
}

// Load existing theme for editing
function loadFromInstalled(theme: MisskeyTheme) {
  themeName.value = theme.name
  baseMode.value = theme.base ?? 'dark'
  // Filter out props that match the base theme defaults
  const base = theme.base === 'light' ? LIGHT_BASE : DARK_BASE
  const filtered: Record<string, string> = {}
  for (const [key, value] of Object.entries(theme.props)) {
    if (base.props[key] !== value) {
      filtered[key] = value
    }
  }
  overrides.value = filtered
  editingThemeId.value = theme.id
  saveSnapshot()
}

/**
 * 外部からの変更 (履歴からの revert / AI の theme.update) を編集中の値へ
 * 取り込む。未保存の変更があるときはユーザーの編集を優先する。
 */
/**
 * 外部からの変更 (履歴からの revert / AI の theme.update) を編集中の値へ
 * 取り込む。規則は useExternalEditSync 側にある。
 *
 * テーマはオブジェクトのまま比べると保存のたびに参照が変わるので、
 * 見た目に効く部分のキーで同一性を見る。
 */
function editingThemeOf(): ThemeItem | undefined {
  return editingThemeId.value ? themeStore.get(editingThemeId.value) : undefined
}

function themeKey(theme: ThemeItem | undefined): string {
  return theme
    ? JSON.stringify([theme.name, theme.content.base, theme.content.props])
    : ''
}

let lastSyncedThemeKey = ''
useExternalEditSync<string>({
  source: () => {
    const theme = editingThemeOf()
    return theme ? themeKey(theme) : undefined
  },
  current: () => lastSyncedThemeKey,
  isDirty: () => hasChangesFromSnapshot.value,
  apply: (key) => {
    lastSyncedThemeKey = key
    const theme = editingThemeOf()
    if (!theme) return
    loadFromInstalled(misskeyThemeOf(theme))
    if (tab.value === 'code') syncCodeFromVisual()
  },
})

// Delete installed theme
// 他の配布物 (skill / widget / plugin / query) と同じく confirm → 元に戻せる
// トースト (#988)
async function deleteInstalledTheme(theme: ThemeItem, e: Event) {
  e.stopPropagation()
  const ok = await confirm({
    title: i18n.ts._themeEditorContent.deleteTitle,
    message: i18n.tsx._themeEditorContent.deleteMessage({ name: theme.name }),
    okLabel: i18n.ts._common.delete,
    type: 'danger',
  })
  if (!ok) return
  const undo = await themeStore.removeTheme(theme.id)
  if (undo) {
    useToast().show(i18n.ts._themeEditorContent.deleted, 'info', {
      action: { label: i18n.ts._common.undo, onClick: undo },
    })
  }
}

// Section expand states (default: all collapsed)
const expandedSections = reactive<Record<string, boolean>>({})

function toggleSection(section: string) {
  expandedSections[section] = !expandedSections[section]
}

// All non-primary props that have overrides
const secondaryOverrides = computed(() => {
  const primaryKeys = new Set(PRIMARY_PROPS.map((p) => p.key))
  return Object.keys(overrides.value)
    .filter((k) => !primaryKeys.has(k))
    .sort()
})

// Override count for primary
const primaryOverrideCount = computed(() => {
  const primaryKeys = new Set(PRIMARY_PROPS.map((p) => p.key))
  return Object.keys(overrides.value).filter((k) => primaryKeys.has(k)).length
})

// All base theme props not in primary or already overridden
const availableSecondaryProps = computed(() => {
  const primaryKeys = new Set(PRIMARY_PROPS.map((p) => p.key))
  const overriddenKeys = new Set(Object.keys(overrides.value))
  return Object.keys(baseTheme.value.props)
    .filter((k) => !primaryKeys.has(k) && !overriddenKeys.has(k))
    .sort()
})

// Filtered props for add-prop dropdown search
const addPropSearch = ref('')
const filteredSecondaryProps = computed(() => {
  const q = addPropSearch.value.toLowerCase()
  if (!q) return availableSecondaryProps.value
  return availableSecondaryProps.value.filter((k) =>
    k.toLowerCase().includes(q),
  )
})

// Custom dropdown states
const showLoadDropdown = ref(false)
const showAddPropDropdown = ref(false)
const cssModule = useCssModule()

const loadTriggerRef = ref<HTMLElement | null>(null)
const loadPanelRef = ref<HTMLElement | null>(null)
const addPropTriggerRef = ref<HTMLElement | null>(null)
const addPropPanelRef = ref<HTMLElement | null>(null)

function closeLoadDropdown() {
  showLoadDropdown.value = false
  loadTriggerRef.value?.focus()
}

function closeAddPropDropdown() {
  showAddPropDropdown.value = false
  addPropSearch.value = ''
  addPropTriggerRef.value?.focus()
}

function selectInstalledTheme(theme: ThemeItem) {
  loadFromInstalled(misskeyThemeOf(theme))
  closeLoadDropdown()
}

function selectAddProp(key: string) {
  const baseVal = baseTheme.value.props[key] ?? ''
  overrides.value = { ...overrides.value, [key]: baseVal }
  closeAddPropDropdown()
}

const loadKeyboard = useMenuKeyboard({
  containerRef: loadPanelRef,
  itemSelector: '[role="menuitem"]',
  onClose: closeLoadDropdown,
})
watch(showLoadDropdown, (v) => {
  if (v) nextTick(loadKeyboard.activate)
  else loadKeyboard.deactivate()
})

// 検索欄も矢印キーの並びに入れる (開いたらそのまま絞り込める)
const addPropKeyboard = useMenuKeyboard({
  containerRef: addPropPanelRef,
  itemSelector: 'input, button',
  onClose: closeAddPropDropdown,
})
watch(showAddPropDropdown, (v) => {
  if (v) nextTick(addPropKeyboard.activate)
  else addPropKeyboard.deactivate()
})

// Resolve accent color from a theme for preview swatch
function themeAccentColor(theme: MisskeyTheme): string {
  const base = theme.base === 'light' ? LIGHT_BASE : DARK_BASE
  const compiled = compileMisskeyTheme(theme, base)
  return compiled.accent ?? '#888'
}

// Close dropdowns on outside click
function handleOutsideClick(e: MouseEvent) {
  const target = e.target as HTMLElement
  if (!target.closest(`.${cssModule.dropdown}`)) {
    showLoadDropdown.value = false
    showAddPropDropdown.value = false
    addPropSearch.value = ''
  }
}

// Load theme from initialThemeId prop (e.g. when opened from settings grid)
watch(
  () => props.initialThemeId,
  (id) => {
    if (!id) return
    const theme = themeStore.get(id)
    if (theme) {
      loadFromInstalled(misskeyThemeOf(theme))
      if (tab.value === 'code') syncCodeFromVisual()
    }
  },
  { immediate: true },
)

onMounted(() => document.addEventListener('click', handleOutsideClick))
onUnmounted(() => {
  document.removeEventListener('click', handleOutsideClick)
  // 50ms のプレビュー debounce が unmount 後に発火して document を触らないようにする
  if (previewTimer) clearTimeout(previewTimer)
})
</script>

<template>
  <div ref="editorRef" :class="$style.editor">
      <!-- カラムのカードと同じ位置・同じ枠でアイテムを識別できるようにする (#955)。
           テーマの識別子はアイコンではなく配色そのものなので、アイコン枠には
           ThemeCard と同じ ThemePreview を入れる -->
      <EditorItemHeader
        fallback-icon="palette"
        :name="themeName || 'Untitled'"
      >
        <template #icon>
          <ThemePreview :theme="previewTheme" :class="$style.headerPreview" />
        </template>
        <template #sub>
          <span :class="$style.headerBadge">{{ baseMode === 'light' ? i18n.ts._themeEditorContent.light : i18n.ts._themeEditorContent.dark }}</span>
        </template>
      </EditorItemHeader>

      <EditorTabs
        v-model="tab"
        :tabs="[
          { value: 'visual', icon: 'palette', label: i18n.ts._common.visual },
          ...(isExposed('developer')
            ? [{ value: 'code', icon: 'code', label: i18n.ts._common.code }]
            : []),
        ]"
      />

      <!-- Visual Editor -->
      <div v-show="tab === 'visual'" :class="$style.visualPanel">
        <!-- Theme info -->
        <div :class="$style.section">
          <button class="_button" :class="$style.sectionLabel" :aria-expanded="!!expandedSections.info" @click="toggleSection('info')">
            <i class="ti ti-tag" />
            {{ i18n.ts._themeEditorContent.themeInfo }}
            <i class="ti ti-chevron-down nd-chevron" :class="[$style.chevron, { 'nd-chevron-closed': !expandedSections.info }]" />
          </button>
          <CollapseBox :open="!!expandedSections.info">
            <div :class="$style.sectionBody">
              <input
                v-model="themeName"
                :class="$style.nameInput"
                type="text"
                :placeholder="i18n.ts._themeEditorContent.themeName"
                spellcheck="false"
              />
              <div :class="$style.baseToggle">
                <button
                  class="_button"
                  :class="[$style.baseBtn, { [$style.active]: baseMode === 'dark' }]"
                  @click="baseMode = 'dark'"
                >
                  <i class="ti ti-moon" />
                  Dark
                </button>
                <button
                  class="_button"
                  :class="[$style.baseBtn, { [$style.active]: baseMode === 'light' }]"
                  @click="baseMode = 'light'"
                >
                  <i class="ti ti-sun" />
                  Light
                </button>
              </div>
            </div>
          </CollapseBox>
        </div>

        <!-- Load from existing -->
        <div v-if="themeStore.items.length" :class="$style.section">
          <button class="_button" :class="$style.sectionLabel" :aria-expanded="!!expandedSections.existing" @click="toggleSection('existing')">
            <i class="ti ti-folder-open" />
            {{ i18n.ts._themeEditorContent.existingThemes }}
            <i class="ti ti-chevron-down nd-chevron" :class="[$style.chevron, { 'nd-chevron-closed': !expandedSections.existing }]" />
          </button>
          <CollapseBox :open="!!expandedSections.existing">
            <div :class="$style.sectionBody">
              <div :class="$style.dropdown">
                <button
                  ref="loadTriggerRef"
                  class="_button"
                  :class="$style.dropdownTrigger"
                  aria-haspopup="menu"
                  :aria-expanded="showLoadDropdown"
                  @click="showLoadDropdown = !showLoadDropdown"
                >
                  <span>{{ i18n.ts._themeEditorContent.selectTheme }}</span>
                  <i class="ti ti-chevron-down" :class="$style.dropdownChevron" />
                </button>
                <div v-if="showLoadDropdown" ref="loadPanelRef" :class="$style.dropdownPanel" role="menu">
                  <div
                    v-for="t in themeStore.items"
                    :key="t.id"
                    :class="$style.dropdownItem"
                    role="menuitem"
                    tabindex="0"
                    @click="selectInstalledTheme(t)"
                    @keydown.enter="selectInstalledTheme(t)"
                    @keydown.space.prevent="selectInstalledTheme(t)"
                  >
                    <div
                      :class="$style.themeSwatch"
                      :style="{ background: themeAccentColor(misskeyThemeOf(t)) }"
                    />
                    <span :class="$style.dropdownItemLabel">{{ t.name }}</span>
                    <span :class="$style.dropdownItemBadge">{{ t.content.base }}</span>
                    <button
                      class="_button"
                      :class="$style.dropdownItemDelete"
                      :title="i18n.ts._common.delete"
                      @click="deleteInstalledTheme(t, $event)"
                    >
                      <i class="ti ti-trash" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </CollapseBox>
        </div>

        <!-- Primary Colors -->
        <div :class="$style.section">
          <button
            class="_button"
            :class="$style.sectionLabel"
            :aria-expanded="!!expandedSections.primary"
            @click="toggleSection('primary')"
          >
            <i class="ti ti-palette" />
            {{ i18n.ts._themeEditorContent.primaryColors }}
            <span v-if="primaryOverrideCount > 0" :class="$style.sectionValue">
              {{ primaryOverrideCount }}/{{ PRIMARY_PROPS.length }}
            </span>
            <i class="ti ti-chevron-down nd-chevron" :class="[$style.chevron, { 'nd-chevron-closed': !expandedSections.primary }]" />
          </button>
          <CollapseBox :open="!!expandedSections.primary">
            <div :class="$style.sectionBody">
              <div :class="$style.propList">
                <div
                  v-for="prop in PRIMARY_PROPS"
                  :key="prop.key"
                  :class="[$style.propRow, { [$style.overridden]: isOverridden(prop.key) }]"
                >
                  <div :class="$style.propInfo">
                    <div :class="$style.colorPickerWrap">
                      <input
                        type="color"
                        :class="$style.colorPicker"
                        :value="resolvedHex(prop.key)"
                        @input="(e) => updateColor(prop.key, (e.target as HTMLInputElement).value)"
                      />
                      <div
                        :class="[$style.colorSwatch, { [$style.checkerboard]: hasAlpha(prop.key) }]"
                        :style="{ backgroundColor: resolvedColors[prop.key] ?? 'transparent' }"
                      />
                    </div>
                    <div :class="$style.propLabel">
                      <span :class="$style.propLabelText">{{ prop.label }}</span>
                      <span :class="$style.propKey">{{ prop.key }}</span>
                    </div>
                    <button
                      v-if="isOverridden(prop.key)"
                      class="_button"
                      :class="$style.resetBtn"
                      :title="i18n.ts._common.resetToDefault"
                      @click="resetProp(prop.key)"
                    >
                      <i class="ti ti-x" />
                    </button>
                  </div>
                  <div :class="$style.propControls">
                    <input
                      :class="[$style.propValueInput, { [$style.expression]: isExpression(displayValue(prop.key)) }]"
                      type="text"
                      :value="displayValue(prop.key)"
                      :placeholder="baseTheme.props[prop.key] ?? ''"
                      spellcheck="false"
                      @change="(e) => updateColor(prop.key, (e.target as HTMLInputElement).value)"
                      @keydown.enter="(e) => updateColor(prop.key, (e.target as HTMLInputElement).value)"
                    />
                    <span v-if="isExpression(displayValue(prop.key))" :class="$style.resolvedHex">
                      {{ resolvedDisplay(prop.key) }}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </CollapseBox>
        </div>

        <!-- Secondary overrides -->
        <div v-if="secondaryOverrides.length" :class="$style.section">
          <button
            class="_button"
            :class="$style.sectionLabel"
            :aria-expanded="!!expandedSections.secondary"
            @click="toggleSection('secondary')"
          >
            <i class="ti ti-adjustments" />
            {{ i18n.ts._themeEditorContent.extraProperties }}
            <span :class="$style.sectionValue">{{ secondaryOverrides.length }}</span>
            <i class="ti ti-chevron-down nd-chevron" :class="[$style.chevron, { 'nd-chevron-closed': !expandedSections.secondary }]" />
          </button>
          <CollapseBox :open="!!expandedSections.secondary">
            <div :class="$style.sectionBody">
              <div :class="$style.propList">
                <div
                  v-for="key in secondaryOverrides"
                  :key="key"
                  :class="[$style.propRow, $style.overridden]"
                >
                  <div :class="$style.propInfo">
                    <div :class="$style.colorPickerWrap">
                      <input
                        type="color"
                        :class="$style.colorPicker"
                        :value="resolvedHex(key)"
                        @input="(e) => updateColor(key, (e.target as HTMLInputElement).value)"
                      />
                      <div
                        :class="[$style.colorSwatch, { [$style.checkerboard]: hasAlpha(key) }]"
                        :style="{ backgroundColor: resolvedColors[key] ?? 'transparent' }"
                      />
                    </div>
                    <div :class="$style.propLabel">
                      <span :class="$style.propKey">{{ key }}</span>
                    </div>
                    <button
                      class="_button"
                      :class="$style.resetBtn"
                      :title="i18n.ts._common.delete"
                      @click="resetProp(key)"
                    >
                      <i class="ti ti-x" />
                    </button>
                  </div>
                  <div :class="$style.propControls">
                    <input
                      :class="[$style.propValueInput, { [$style.expression]: isExpression(displayValue(key)) }]"
                      type="text"
                      :value="displayValue(key)"
                      spellcheck="false"
                      @change="(e) => updateColor(key, (e.target as HTMLInputElement).value)"
                      @keydown.enter="(e) => updateColor(key, (e.target as HTMLInputElement).value)"
                    />
                    <span v-if="isExpression(displayValue(key))" :class="$style.resolvedHex">
                      {{ resolvedDisplay(key) }}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </CollapseBox>
        </div>

        <!-- Add more props -->
        <div :class="$style.section">
          <div :class="$style.dropdown">
            <button
              ref="addPropTriggerRef"
              class="_button"
              :class="$style.dropdownTrigger"
              aria-haspopup="true"
              :aria-expanded="showAddPropDropdown"
              @click="showAddPropDropdown = !showAddPropDropdown"
            >
              <i class="ti ti-plus" />
              <span>{{ i18n.tsx._themeEditorContent.addProperty({ n: availableSecondaryProps.length }) }}</span>
              <i class="ti ti-chevron-down" :class="$style.dropdownChevron" />
            </button>
            <div v-if="showAddPropDropdown" ref="addPropPanelRef" :class="$style.dropdownPanel">
              <div :class="$style.dropdownSearch">
                <i class="ti ti-search" :class="$style.searchIcon" />
                <input
                  v-model="addPropSearch"
                  :class="$style.searchInput"
                  type="text"
                  :placeholder="i18n.ts._themeEditorContent.search"
                  spellcheck="false"
                  @click.stop
                />
              </div>
              <button
                v-for="key in filteredSecondaryProps"
                :key="key"
                class="_button"
                :class="$style.dropdownItem"
                @click="selectAddProp(key)"
              >
                <div
                  :class="$style.themeSwatch"
                  :style="{ backgroundColor: resolvedColors[key] ?? 'transparent' }"
                />
                <span :class="$style.dropdownItemLabel">{{ key }}</span>
              </button>
              <div v-if="filteredSecondaryProps.length === 0" :class="$style.dropdownEmpty">
                {{ i18n.ts._themeEditorContent.noMatchingProperties }}
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Code Editor -->
      <div v-show="tab === 'code'" :class="$style.codePanel">
        <CodeEditor
          v-model="codeContent"
          :language="jsonLang"
          :linter="jsonLinter"
          :class="$style.codeEditorWrap"
        />
        <div v-if="codeError" :class="$style.codeError">{{ codeError }}</div>
        <button
          class="_button"
          :class="$style.codeApplyBtn"
          @click="syncVisualFromCode"
        >
          <i class="ti ti-check" />
          {{ i18n.ts._themeEditorContent.applyFromCode }}
        </button>
      </div>

      <EditorActionBar
        :actions="barActions"
        :primary="barPrimary"
        @action="onBarAction"
      />
  </div>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
@use '@/styles/inputs' as *;

.editor {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

/* アイコン枠 (48px) をそのまま配色プレビューで埋める */
.headerPreview {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.headerBadge {
  font-size: var(--nd-font-md);
  padding: 0 6px;
  border-radius: var(--nd-radius-md);
  background: color-mix(in srgb, var(--nd-fg) 10%, transparent);
  line-height: 1.6;
  flex-shrink: 0;
}

.active {
  /* modifier */
}

.expression {
  /* modifier */
}

.overridden {
  /* modifier */
}

.checkerboard {
  /* modifier */
}

.visualPanel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.section {
  display: flex;
  flex-direction: column;
  padding: 12px 10px;
  border-bottom: 1px solid var(--nd-divider);
}

.sectionLabel {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--nd-font-sm);
  font-weight: var(--nd-weight-bold);
  opacity: 0.7;
  cursor: pointer;
  transition: opacity var(--nd-duration-base);

  &:hover {
    opacity: 1;
  }
}

.chevron {
  margin-left: auto;
  font-size: var(--nd-font-body);
}

.sectionBody {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
}

.sectionValue {
  font-weight: var(--nd-weight-regular);
  font-size: var(--nd-font-body);
  opacity: 0.8;
}

.nameInput {
  @include input-base;
  font-weight: var(--nd-weight-bold);
}

.baseToggle {
  display: flex;
  gap: 4px;
}

.baseBtn {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  padding: 6px 10px;
  border-radius: var(--nd-radius-sm);
  font-size: var(--nd-font-sm);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fg);
  opacity: 0.5;
  background: var(--nd-buttonBg);
  transition: opacity var(--nd-duration-base), background var(--nd-duration-base);
  justify-content: center;

  &:hover {
    opacity: 0.7;
  }

  &.active {
    opacity: 1;
    background: var(--nd-accentedBg);
    color: var(--nd-accentText);
  }
}

.dropdown {
  position: relative;
  width: 100%;
}

.dropdownTrigger {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 10px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-sm);
  background: var(--nd-bg);
  color: var(--nd-fg);
  font-size: var(--nd-font-sm);
  text-align: left;
  transition: border-color var(--nd-duration-base), background var(--nd-duration-base);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }
}

.dropdownChevron {
  margin-left: auto;
  opacity: 0.4;
  font-size: var(--nd-font-md);
}

.dropdownPanel {
  @include dropdown-panel;
}

.dropdownSearch {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--nd-divider);
  position: sticky;
  top: 0;
  background: var(--nd-panel);
  z-index: 1;
  transition: border-color var(--nd-duration-base);

  // 入力欄は枠なしなので、焦点はバーの下線で見せる
  &:focus-within {
    border-bottom-color: var(--nd-accent);
  }
}

.searchIcon {
  opacity: 0.4;
  font-size: var(--nd-font-md);
  flex-shrink: 0;
}

.searchInput {
  flex: 1;
  border: none;
  background: transparent;
  color: var(--nd-fg);
  font-size: var(--nd-font-sm);
  outline: none;

  &::placeholder {
    color: var(--nd-fg);
    opacity: 0.3;
  }
}

.dropdownItem {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  font-size: var(--nd-font-sm);
  color: var(--nd-fg);
  text-align: left;
  cursor: pointer;
  transition: background var(--nd-duration-base);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }

  & + & {
    border-top: 1px solid color-mix(in srgb, var(--nd-divider) 50%, transparent);
  }
}

.dropdownItemLabel {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dropdownItemBadge {
  font-size: var(--nd-font-md);
  opacity: 0.5;
  flex-shrink: 0;
}

.dropdownItemDelete {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  opacity: var(--nd-icon-opacity-dim);
  flex-shrink: 0;
  transition: opacity var(--nd-duration-base), color var(--nd-duration-base);

  &:hover {
    opacity: 1;
    color: var(--nd-love);
  }

  @include touch-target(20px);
}

.dropdownEmpty {
  padding: 12px 10px;
  font-size: var(--nd-font-sm);
  opacity: 0.4;
  text-align: center;
}

.themeSwatch {
  width: 16px;
  height: 16px;
  border-radius: var(--nd-radius-xs);
  border: 1px solid var(--nd-divider);
  flex-shrink: 0;
}

.propList {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.propRow {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  border-radius: var(--nd-radius-sm);
  transition: background var(--nd-duration-base);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }

  &.overridden {
    background: color-mix(in srgb, var(--nd-accent) 5%, transparent);
  }
}

.propInfo {
  display: flex;
  align-items: center;
  gap: 8px;
}

.propLabel {
  display: flex;
  align-items: baseline;
  gap: 6px;
  flex: 1;
  min-width: 0;
}

.propLabelText {
  font-size: var(--nd-font-sm);
  font-weight: var(--nd-weight-medium);
}

.propKey {
  font-family: var(--nd-font-mono);
  font-size: var(--nd-font-2xs);
  opacity: 0.4;
}

.propControls {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-left: 34px;
}

.colorPickerWrap {
  position: relative;
  width: 26px;
  height: 26px;
  flex-shrink: 0;
}

.colorPicker {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}

.colorSwatch {
  width: 26px;
  height: 26px;
  border-radius: var(--nd-radius-sm);
  border: 1px solid var(--nd-divider);
  pointer-events: none;

  &.checkerboard {
    background-image:
      linear-gradient(45deg, #808080 25%, transparent 25%),
      linear-gradient(-45deg, #808080 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #808080 75%),
      linear-gradient(-45deg, transparent 75%, #808080 75%);
    background-size: 8px 8px;
    background-position: 0 0, 0 4px, 4px -4px, -4px 0;
  }
}

.propValueInput {
  @include input-base;
  flex: 1;
  min-width: 0;
  padding: 4px 6px;
  font-family: var(--nd-font-mono);
  font-size: var(--nd-font-xs);

  &.expression {
    color: var(--nd-accentText);
  }
}

.resolvedHex {
  font-family: var(--nd-font-mono);
  font-size: var(--nd-font-2xs);
  opacity: 0.4;
  flex-shrink: 0;
  white-space: nowrap;
}

.resetBtn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  opacity: var(--nd-icon-opacity-dim);
  flex-shrink: 0;
  transition: opacity var(--nd-duration-base), color var(--nd-duration-base);

  &:hover {
    opacity: 1;
    color: var(--nd-love);
  }

  @include touch-target(22px, 2px);
}

.codePanel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  flex: 1;
  min-height: 0;
}

.codeEditorWrap {
  flex: 1;
  min-width: 0;
}

.codeError {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 8px;
  border-radius: var(--nd-radius-sm);
  background: color-mix(in srgb, var(--nd-love) 10%, var(--nd-bg));
  color: var(--nd-love);
  font-size: var(--nd-font-xs);
  word-break: break-all;
}

.codeApplyBtn { @include btn-secondary; }

</style>
