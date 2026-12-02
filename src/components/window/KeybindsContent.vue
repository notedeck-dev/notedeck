<script setup lang="ts">
import { json } from '@codemirror/lang-json'
import { type Diagnostic, linter } from '@codemirror/lint'
import { computed, reactive, ref, watch } from 'vue'
import type { Shortcut } from '@/commands/registry'
import { useCommandStore } from '@/commands/registry'
import CollapseBox from '@/components/common/CollapseBox.vue'
import EditorTabs from '@/components/common/EditorTabs.vue'
import CodeEditor from '@/components/deck/widgets/CodeEditor.vue'
import { useClipboardFeedback } from '@/composables/useClipboardFeedback'
import { useDoubleConfirm } from '@/composables/useDoubleConfirm'
import { useEditorTabs } from '@/composables/useEditorTabs'
import { useWindowExternalFile } from '@/composables/useWindowExternalFile'
import { i18n } from '@/i18n'
import { parseRegistrationId } from '@/plugins/registrationId'
import { isExposed } from '@/settings/exposure'
import { useKeybindsStore } from '@/stores/keybinds'
import { useToast } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'
import { STORAGE_KEYS, setStorageJson } from '@/utils/storage'

const jsonLang = json()

const jsonLinter = linter(
  (view) => {
    const diagnostics: Diagnostic[] = []
    const code = view.state.doc.toString()
    if (!code.trim()) return diagnostics
    try {
      JSON.parse(code)
    } catch (e) {
      if (e instanceof Error) {
        diagnostics.push({
          from: 0,
          to: code.length,
          severity: 'error',
          message: e.message,
        })
      }
    }
    return diagnostics
  },
  { delay: 500 },
)

const keybindsStore = useKeybindsStore()

const props = defineProps<{
  initialTab?: string
}>()

// ── Tab management ──
// 生ファイルを直接編集する code タブは開発者向けの面 (#1034)。この窓が
// 自分で opt-in する — タブ機構側で一律に外すと、カスタム CSS や Play 編集の
// ように code タブが唯一の編集面になっている窓を巻き添えで壊す
const editorTabs = computed(() =>
  isExposed('developer')
    ? (['visual', 'code'] as const)
    : (['visual'] as const),
)

const { tab, containerRef: contentRef } = useEditorTabs<'visual' | 'code'>(
  editorTabs,
  props.initialTab === 'code' && !isExposed('developer')
    ? 'visual'
    : ((props.initialTab as 'visual' | 'code') ?? 'visual'),
)

useWindowExternalFile(() =>
  tab.value === 'code' ? { name: 'keybinds.json5' } : null,
)

// ── Visual tab: category-based GUI ──
// 開発者向けの command は開発者モードが off なら割り当て一覧にも出さない
// (#1034)。既定ファイルにしか無い id は登録前でも一般側として扱う
const commandStore = useCommandStore()
const commandIds = computed(() =>
  keybindsStore
    .getAllCommandIds()
    .filter((id) => isExposed(commandStore.commands.get(id)?.exposure)),
)

// プラグインが `Nd:register_command` で登録した command (#1243)。id は
// `<provider>:<name>` (registrationId.ts) で既定ファイルには無いので、一覧は
// registry から引く。表示名はプラグインが付けた label
const PLUGIN_CATEGORY = 'plugin'
const pluginCommandIds = computed(() =>
  [...commandStore.commands.values()]
    .filter((c) => parseRegistrationId(c.id) !== null && isExposed(c.exposure))
    .map((c) => c.id),
)

function commandLabel(cmdId: string): string {
  return (
    COMMAND_LABELS[cmdId]?.() ??
    commandStore.commands.get(cmdId)?.label ??
    cmdId
  )
}

/** プラグイン command の登録元 (storeId か `local:<installId>`)。組込は null */
function commandProvider(cmdId: string): string | null {
  return parseRegistrationId(cmdId)?.provider ?? null
}

// 文言は表示言語の切り替えに追従するよう、引くたびに辞書を読む (#135)
const COMMAND_LABELS: Record<string, () => string> = {
  'command-palette': () => i18n.ts._commands.commandPalette,
  search: () => i18n.ts._commands.search,
  notifications: () => i18n.ts._commands.notifications,
  compose: () => i18n.ts._commands.compose,
  'add-column': () => i18n.ts._commands.addColumn,
  'toggle-sidebar': () => i18n.ts._commands.toggleSidebar,
  'boss-key': () => i18n.ts._commands.bossKey,
  'quick-note': () => i18n.ts._commands.quickNote,
  'account-menu': () => i18n.ts._commands.accountMenu,
  'toggle-dark-mode': () => i18n.ts._commands.toggleDarkMode,
  'zoom-in': () => i18n.ts._commands.zoomIn,
  'zoom-out': () => i18n.ts._commands.zoomOut,
  'zoom-reset': () => i18n.ts._commands.zoomReset,
  'note-next': () => i18n.ts._commands.noteNext,
  'note-prev': () => i18n.ts._commands.notePrev,
  'note-reply': () => i18n.ts._commands.noteReply,
  'note-react': () => i18n.ts._commands.noteReact,
  'note-renote': () => i18n.ts._commands.noteRenote,
  'note-bookmark': () => i18n.ts._commands.noteBookmark,
  'note-open': () => i18n.ts._commands.noteOpen,
  'note-cw': () => i18n.ts._commands.noteCw,
  'column-next': () => i18n.ts._commands.columnNext,
  'column-prev': () => i18n.ts._commands.columnPrev,
  'pop-out-column': () => i18n.ts._commands.popOutColumn,
  'new-window': () => i18n.ts._commands.newWindow,
  'close-all-windows': () => i18n.ts._commands.closeAllWindows,
  'pip-window': () => i18n.ts._commands.pipWindow,
  ...Object.fromEntries(
    Array.from({ length: 9 }, (_, i) => [
      `column-${i + 1}`,
      () => i18n.tsx._commands.focusColumn({ n: i + 1 }),
    ]),
  ),
  ...Object.fromEntries(
    Array.from({ length: 9 }, (_, i) => [
      `quick-react-${i + 1}`,
      () => i18n.tsx._commands.quickReact({ n: i + 1 }),
    ]),
  ),
  ...Object.fromEntries(
    Array.from({ length: 9 }, (_, i) => [
      `profile-${i + 1}`,
      () => i18n.tsx._keybindsContent.profileN({ n: i + 1 }),
    ]),
  ),
}

const CATEGORY_ORDER = [
  'general',
  'navigation',
  'account',
  'column',
  'note',
  'window',
  'profile',
] as const

const COMMAND_CATEGORIES: Record<string, string> = {
  'command-palette': 'general',
  search: 'navigation',
  notifications: 'navigation',
  compose: 'general',
  'add-column': 'column',
  'toggle-sidebar': 'navigation',
  'boss-key': 'general',
  'quick-note': 'general',
  'account-menu': 'account',
  'toggle-dark-mode': 'general',
  'zoom-in': 'general',
  'zoom-out': 'general',
  'zoom-reset': 'general',
  'note-next': 'note',
  'note-prev': 'note',
  'note-reply': 'note',
  'note-react': 'note',
  'note-renote': 'note',
  'note-bookmark': 'note',
  'note-open': 'note',
  'note-cw': 'note',
  'column-next': 'column',
  'column-prev': 'column',
  'pop-out-column': 'window',
  'new-window': 'window',
  'close-all-windows': 'window',
  'pip-window': 'window',
  ...Object.fromEntries(
    Array.from({ length: 9 }, (_, i) => [`column-${i + 1}`, 'column']),
  ),
  ...Object.fromEntries(
    Array.from({ length: 9 }, (_, i) => [`quick-react-${i + 1}`, 'note']),
  ),
  ...Object.fromEntries(
    Array.from({ length: 9 }, (_, i) => [`profile-${i + 1}`, 'profile']),
  ),
}

const CATEGORY_LABELS: Record<string, { label: string; icon: string }> = {
  general: {
    get label() {
      return i18n.ts._keybindsContent.categoryGeneral
    },
    icon: 'ti-settings',
  },
  navigation: {
    get label() {
      return i18n.ts._keybindsContent.categoryNavigation
    },
    icon: 'ti-compass',
  },
  account: {
    get label() {
      return i18n.ts._common.account
    },
    icon: 'ti-user',
  },
  column: {
    get label() {
      return i18n.ts._keybindsContent.categoryColumn
    },
    icon: 'ti-columns',
  },
  note: {
    get label() {
      return i18n.ts._common.note
    },
    icon: 'ti-note',
  },
  window: {
    get label() {
      return i18n.ts._keybindsContent.categoryWindow
    },
    icon: 'ti-app-window',
  },
  profile: {
    get label() {
      return i18n.ts._common.profile
    },
    icon: 'ti-id-badge-2',
  },
}

const expandedSections = reactive<Record<string, boolean>>({})

function toggleSection(key: string) {
  expandedSections[key] = !expandedSections[key]
}

const groupedCommands = computed(() => {
  const groups: {
    category: string
    label: string
    icon: string
    commands: string[]
  }[] = []
  for (const cat of CATEGORY_ORDER) {
    const cmds = commandIds.value.filter((id) => COMMAND_CATEGORIES[id] === cat)
    if (cmds.length > 0) {
      const meta = CATEGORY_LABELS[cat]
      groups.push({
        category: cat,
        label: meta?.label ?? cat,
        icon: meta?.icon ?? 'ti-folder',
        commands: cmds,
      })
    }
  }
  if (pluginCommandIds.value.length > 0) {
    groups.push({
      category: PLUGIN_CATEGORY,
      label: i18n.ts._keybindsContent.categoryPlugin,
      icon: 'ti-puzzle',
      commands: pluginCommandIds.value,
    })
  }
  return groups
})

// Recording state
const recordingCommandId = ref<string | null>(null)
const recordingIndex = ref(-1)

function formatShortcut(s: Shortcut): string {
  const parts: string[] = []
  if (s.ctrl) parts.push('Ctrl')
  if (s.shift) parts.push('Shift')
  if (s.alt) parts.push('Alt')
  parts.push(s.key.length === 1 ? s.key.toUpperCase() : s.key)
  return parts.join(' + ')
}

function startRecording(commandId: string, index: number) {
  recordingCommandId.value = commandId
  recordingIndex.value = index
}

function onKeyDown(e: KeyboardEvent, commandId: string, index: number) {
  if (
    recordingCommandId.value !== commandId ||
    recordingIndex.value !== index
  ) {
    // 記録中でないバッジは Enter / Space で記録を始める (中のボタンからの泡立ちは除く)
    if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
      e.preventDefault()
      startRecording(commandId, index)
    }
    return
  }
  e.preventDefault()
  e.stopPropagation()

  if (e.key === 'Escape') {
    recordingCommandId.value = null
    return
  }

  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return

  const hasModifier = e.ctrlKey || e.metaKey || e.shiftKey || e.altKey
  // 置き換え前が OS 全体なら、修飾キーがある限りそのまま OS 全体に残す
  const previous = keybindsStore.getShortcuts(commandId)[index]
  const scope: Shortcut['scope'] =
    hasModifier && previous?.scope === 'os-global'
      ? 'os-global'
      : hasModifier
        ? 'global'
        : 'body'

  const newShortcut: Shortcut = {
    key: e.key,
    ...(e.ctrlKey || e.metaKey ? { ctrl: true } : {}),
    ...(e.shiftKey ? { shift: true } : {}),
    ...(e.altKey ? { alt: true } : {}),
    scope,
  }

  const shortcuts = [...keybindsStore.getShortcuts(commandId)]
  if (index < shortcuts.length) {
    shortcuts[index] = newShortcut
  } else {
    shortcuts.push(newShortcut)
  }
  keybindsStore.setShortcuts(commandId, shortcuts)
  recordingCommandId.value = null
}

// OS 全体のホットキー (#514) はデスクトップの Tauri だけ。修飾キー無しは
// どのアプリでも単キーを奪うので断る
const canUseOsGlobal = useUiStore().isDesktop

function toggleOsGlobal(commandId: string, index: number) {
  const shortcuts = [...keybindsStore.getShortcuts(commandId)]
  const current = shortcuts[index]
  if (!current) return
  if (current.scope === 'os-global') {
    shortcuts[index] = { ...current, scope: 'global' }
  } else {
    if (!current.ctrl && !current.shift && !current.alt) {
      useToast().show(i18n.ts._keybindsContent.osGlobalNeedsModifier, 'error')
      return
    }
    shortcuts[index] = { ...current, scope: 'os-global' }
  }
  keybindsStore.setShortcuts(commandId, shortcuts)
}

function removeShortcut(commandId: string, index: number) {
  const shortcuts = [...keybindsStore.getShortcuts(commandId)]
  shortcuts.splice(index, 1)
  keybindsStore.setShortcuts(commandId, shortcuts)
}

function addShortcut(commandId: string) {
  const shortcuts = keybindsStore.getShortcuts(commandId)
  startRecording(commandId, shortcuts.length)
}

function resetCommand(commandId: string) {
  keybindsStore.resetToDefault(commandId)
}

// ── Code tab ──
function overridesToJson(): string {
  const overrides = keybindsStore.overrides
  if (Object.keys(overrides).length === 0) return '{}'
  return JSON.stringify(overrides, null, 2)
}

const jsonCode = ref(overridesToJson())

watch(tab, (t) => {
  if (t === 'code') {
    jsonCode.value = overridesToJson()
    codeError.value = null
  }
})

watch(
  () => keybindsStore.overrides,
  () => {
    if (tab.value === 'code') {
      const storeJson = overridesToJson()
      if (storeJson !== jsonCode.value) {
        jsonCode.value = storeJson
      }
    }
  },
  { deep: true },
)

const codeError = ref<string | null>(null)
let codeApplyTimer: ReturnType<typeof setTimeout> | null = null

watch(jsonCode, (code) => {
  if (tab.value !== 'code') return
  if (codeApplyTimer) clearTimeout(codeApplyTimer)
  codeApplyTimer = setTimeout(() => {
    try {
      JSON.parse(code)
      codeError.value = null
    } catch (e) {
      codeError.value =
        e instanceof Error ? e.message : i18n.ts._keybindsContent.jsonParseError
    }
  }, 400)
})

function applyFromCode() {
  if (codeApplyTimer) clearTimeout(codeApplyTimer)
  const code = jsonCode.value
  try {
    const parsed = JSON.parse(code)
    codeError.value = null
    keybindsStore.overrides = parsed
    setStorageJson(STORAGE_KEYS.keybinds, parsed)
  } catch (e) {
    codeError.value =
      e instanceof Error ? e.message : i18n.ts._keybindsContent.jsonParseError
  }
}

// ── Import/Export ──
const {
  copied: copiedMessage,
  imported: importedMessage,
  importError,
  showCopied,
  showImported,
  showImportError,
} = useClipboardFeedback()

async function exportKeybinds() {
  try {
    await navigator.clipboard.writeText(overridesToJson())
    showCopied()
  } catch {
    useToast().show(i18n.ts._common.copyFailed, 'error')
  }
}

async function importKeybinds() {
  try {
    const text = await navigator.clipboard.readText()
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object') {
      showImportError()
      return
    }
    keybindsStore.overrides = parsed
    setStorageJson(STORAGE_KEYS.keybinds, parsed)
    jsonCode.value = overridesToJson()
    codeError.value = null
    showImported()
  } catch {
    showImportError()
  }
}

// ── Reset all with confirmation ──
const { confirming: confirmingReset, trigger: triggerReset } =
  useDoubleConfirm()

function handleReset() {
  triggerReset(() => {
    keybindsStore.resetAll()
    jsonCode.value = '{}'
    codeError.value = null
  })
}
</script>

<template>
  <div ref="contentRef" :class="$style.keybindsContent">
    <EditorTabs
      v-model="tab"
      :tabs="[
        { value: 'visual', icon: 'adjustments', label: i18n.ts._common.visual },
        ...(isExposed('developer')
          ? [{ value: 'code', icon: 'code', label: i18n.ts._common.code }]
          : []),
      ]"
    />

    <!-- Visual tab -->
    <div v-show="tab === 'visual'" :class="$style.visualPanel">
      <div v-for="group in groupedCommands" :key="group.category" :class="$style.section">
        <button class="_button" :class="$style.categoryHeader" :aria-expanded="!!expandedSections[group.category]" @click="toggleSection(group.category)">
          <i :class="'ti ' + group.icon" />
          {{ group.label }}
          <i class="ti ti-chevron-down nd-chevron" :class="[$style.chevron, { 'nd-chevron-closed': !expandedSections[group.category] }]" />
        </button>
        <CollapseBox :open="!!expandedSections[group.category]">
          <div
            v-for="cmdId in group.commands"
            :key="cmdId"
            :class="[$style.keybindRow, { [$style.customized]: keybindsStore.isCustomized(cmdId) }]"
          >
            <div :class="$style.keybindLabel">
              {{ commandLabel(cmdId) }}
              <span v-if="commandProvider(cmdId)" :class="$style.sourceTag">{{ commandProvider(cmdId) }}</span>
            </div>
            <div :class="$style.keybindShortcuts">
              <template v-for="(shortcut, idx) in keybindsStore.getShortcuts(cmdId)" :key="idx">
                <div
                  :class="[$style.shortcutBadge, { [$style.recording]: recordingCommandId === cmdId && recordingIndex === idx }]"
                  role="button"
                  tabindex="0"
                  @click="startRecording(cmdId, idx)"
                  @keydown="onKeyDown($event, cmdId, idx)"
                >
                  <template v-if="recordingCommandId === cmdId && recordingIndex === idx">
                    <span :class="$style.recordingText">{{ i18n.ts._keybindsContent.recording }}</span>
                  </template>
                  <template v-else>
                    {{ formatShortcut(shortcut) }}
                    <span v-if="shortcut.scope === 'os-global'" :class="$style.osGlobalTag">{{ i18n.ts._keybindsContent.osGlobal }}</span>
                    <button
                      v-if="canUseOsGlobal"
                      class="_button"
                      :class="[$style.osGlobalToggle, { [$style.osGlobalOn]: shortcut.scope === 'os-global' }]"
                      :title="i18n.ts._keybindsContent.osGlobalToggle"
                      @click.stop="toggleOsGlobal(cmdId, idx)"
                    >
                      <i class="ti ti-world" />
                    </button>
                    <button :aria-label="i18n.ts._common.delete" class="_button" :class="$style.removeShortcut" @click.stop="removeShortcut(cmdId, idx)">
                      <i class="ti ti-x" />
                    </button>
                  </template>
                </div>
              </template>
              <button
                v-if="recordingCommandId === cmdId && recordingIndex >= keybindsStore.getShortcuts(cmdId).length"
                class="_button"
                :class="[$style.shortcutBadge, $style.recording]"
                tabindex="0"
                @keydown="onKeyDown($event, cmdId, recordingIndex)"
              >
                <span :class="$style.recordingText">{{ i18n.ts._keybindsContent.recording }}</span>
              </button>
              <button class="_button" :class="$style.addShortcutBtn" :title="i18n.ts._keybindsContent.addShortcut" @click="addShortcut(cmdId)">
                <i class="ti ti-plus" />
              </button>
            </div>
            <!-- 既定のままの行でも場所は取っておく (出入りで「+」とチップが横にずれない) -->
            <button
              class="_button"
              :class="[$style.resetBtn, { [$style.resetHidden]: !keybindsStore.isCustomized(cmdId) }]"
              :title="i18n.ts._common.resetToDefault"
              @click="resetCommand(cmdId)"
            >
              <i class="ti ti-restore" />
            </button>
          </div>
        </CollapseBox>
      </div>
    </div>

    <!-- Code tab -->
    <div v-show="tab === 'code'" :class="$style.codePanel">
      <div :class="$style.codeHint">
        {{ i18n.ts._keybindsContent.codeHint }}
      </div>
      <CodeEditor
        v-model="jsonCode"
        :language="jsonLang"
        :linter="jsonLinter"
        :class="[$style.codeEditorWrap, { [$style.hasError]: codeError }]"
        auto-height
      />
      <div v-if="codeError" :class="$style.errorMessage">
        <i class="ti ti-alert-triangle" />
        {{ codeError }}
      </div>
      <div v-if="!codeError && jsonCode.trim() && jsonCode.trim() !== '{}'" :class="$style.codeSuccess">
        <i class="ti ti-check" />
        {{ i18n.ts._common.active }}
      </div>
      <button
        class="_button"
        :class="$style.codeApplyBtn"
        @click="applyFromCode"
      >
        <i class="ti ti-refresh" />
        {{ i18n.ts._common.syncToVisual }}
      </button>
    </div>

    <!-- Actions -->
    <div :class="$style.actions">
      <div :class="$style.actionGroup">
        <button
          class="_button"
          :class="[$style.actionBtn, $style.secondary, { [$style.feedback]: importedMessage || importError }]"
          @click="importKeybinds"
        >
          <i class="ti" :class="importError ? 'ti-alert-circle' : 'ti-clipboard-text'" />
          {{ importError ? i18n.ts._common.invalid : importedMessage ? i18n.ts._common.loaded : i18n.ts._common.import }}
        </button>
        <button
          class="_button"
          :class="[$style.actionBtn, $style.secondary, { [$style.feedback]: copiedMessage }]"
          @click="exportKeybinds"
        >
          <i class="ti ti-clipboard-copy" />
          {{ copiedMessage ? i18n.ts._common.copied : i18n.ts._common.export }}
        </button>
      </div>
      <button
        class="_button"
        :class="[$style.actionBtn, $style.danger, { [$style.confirming]: confirmingReset }]"
        @click="handleReset"
      >
        <i class="ti ti-trash" />
        {{ confirmingReset ? i18n.ts._common.confirmReset : i18n.ts._common.resetAllToDefault }}
      </button>
    </div>
  </div>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;

.keybindsContent {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.active {
  /* modifier */
}

.hasError {
  /* modifier */
}

.confirming {
  /* modifier */
}

// ── Visual tab ──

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
  border-bottom: 1px solid var(--nd-divider);
}

.categoryHeader {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 10px 10px;
  font-size: var(--nd-font-sm);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fg);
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

.keybindRow {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: var(--nd-radius-sm);
  transition: background var(--nd-duration-fast);

  &:hover {
    background: color-mix(in srgb, var(--nd-accent) 8%, transparent);
  }

  &.customized {
    background: color-mix(in srgb, var(--nd-accent) 5%, transparent);
  }
}

.customized {
  /* modifier */
}

.keybindLabel {
  flex: 1;
  font-size: var(--nd-font-md);
  color: var(--nd-fg);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.keybindShortcuts {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.shortcutBadge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  background: var(--nd-buttonBg);
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-xs);
  font-size: var(--nd-font-xs);
  font-family: var(--nd-font-mono);
  color: var(--nd-fg);
  cursor: pointer;
  transition: border-color var(--nd-duration-base), background var(--nd-duration-base);
  outline: none;
  min-height: 26px;

  &:hover {
    border-color: var(--nd-accent);
  }

  &:focus {
    border-color: var(--nd-accent);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--nd-accent) 30%, transparent);
  }

  &.recording {
    border-color: var(--nd-accent);
    background: var(--nd-accent-hover);
    animation: pulse 1s infinite;
  }

  &:hover .removeShortcut,
  &:hover .osGlobalToggle,
  &:focus-within .removeShortcut,
  &:focus-within .osGlobalToggle {
    opacity: 0.6;
  }
}

.recording {
  /* modifier */
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.7; }
}

.recordingText {
  font-style: italic;
  font-family: inherit;
  font-size: 1em;
  color: var(--nd-accentText);
}

/* プラグイン command の登録元 (#1243) */
.sourceTag {
  margin-left: 6px;
  font-size: var(--nd-font-sm);
  color: var(--nd-fgMuted);
}

.osGlobalTag {
  padding: 0 4px;
  border-radius: var(--nd-radius-xs);
  background: var(--nd-accent);
  color: var(--nd-fgOnAccent);
  font-size: var(--nd-font-md);
}

.osGlobalToggle {
  display: flex;
  align-items: center;
  font-size: var(--nd-font-body);
  opacity: 0;
  color: var(--nd-fg);
  transition: opacity var(--nd-duration-base), color var(--nd-duration-base);

  &:hover {
    color: var(--nd-accentText);
  }

  // ホバーの無い端末では常に出す
  @media (hover: none) {
    opacity: 0.6;
  }
}

.osGlobalOn {
  opacity: 1;
  color: var(--nd-accentText);
}

.removeShortcut {
  display: flex;
  align-items: center;
  font-size: var(--nd-font-body);
  opacity: 0;
  color: var(--nd-fg);
  transition: opacity var(--nd-duration-base), color var(--nd-duration-base);

  &:hover {
    opacity: 1 !important;
    color: var(--nd-love);
  }

  @media (hover: none) {
    opacity: 0.6;
  }
}

.addShortcutBtn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: var(--nd-radius-xs);
  font-size: var(--nd-font-sm);
  color: var(--nd-fg);
  opacity: var(--nd-icon-opacity-dim);
  transition: opacity var(--nd-duration-base), background var(--nd-duration-base);

  &:hover {
    opacity: 1;
    background: var(--nd-buttonHoverBg);
  }

  @include touch-target(24px, 2px);
}

.resetHidden {
  visibility: hidden;
}

.resetBtn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: var(--nd-radius-xs);
  font-size: var(--nd-font-md);
  color: var(--nd-fg);
  opacity: var(--nd-icon-opacity-dim);
  transition: opacity var(--nd-duration-base), background var(--nd-duration-base);
  flex-shrink: 0;

  &:hover {
    opacity: 1;
    background: var(--nd-buttonHoverBg);
  }

  @include touch-target(24px, 2px);
}

// ── Code tab ──

.codePanel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.codeHint {
  font-size: var(--nd-font-xs);
  opacity: 0.4;
}

.codeEditorWrap {
  &.hasError {
    box-shadow: 0 0 0 2px var(--nd-love);
    border-radius: var(--nd-radius-sm);
  }
}

.errorMessage {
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

.codeSuccess {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--nd-font-xs);
  color: var(--nd-accentText);
  opacity: 0.7;
}

.codeApplyBtn { @include btn-secondary; }

// ── Actions ──

.actions { @include action-bar; }
.actionGroup { @include action-group; }

.actionBtn {
  &.secondary { @include btn-action; }
  &.danger { @include btn-danger-ghost; }
}

.secondary { /* modifier */ }
.feedback { /* modifier */ }
.danger { /* modifier */ }
.confirming { /* modifier */ }
</style>
