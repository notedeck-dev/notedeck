<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { createCliHandlers } from '@/commands/cliHandlers'
import { getCliMeta, parseCliInput } from '@/commands/cliParser'
import type { QuickPickItem } from '@/commands/quickPick'
import {
  getColumnTypeItems,
  getProfileItems,
  getSettingsItems,
} from '@/commands/quickPickProviders'
import type { Command } from '@/commands/registry'
import { useCommandStore } from '@/commands/registry'
import AccountAvatar from '@/components/common/AccountAvatar.vue'
import { useAccountPicker } from '@/composables/useAccountPicker'
import { handleDeepLink } from '@/composables/useDeepLink'
import { useNavigation } from '@/composables/useNavigation'
import { usePortal } from '@/composables/usePortal'
import {
  commandItemTargetId,
  useSpotlightStore,
} from '@/composables/useSpotlight'
import { i18n } from '@/i18n'
import { fuzzyMatch } from '@/services/fuzzyMatch'
import { isExposed } from '@/settings/exposure'
import { useAccountsStore } from '@/stores/accounts'
import { useDeckStore } from '@/stores/deck'
import { useKeybindsStore } from '@/stores/keybinds'
import { isImeComposing } from '@/utils/ime'
import { proxyThumbUrl } from '@/utils/mediaProxy'
import { shortcutLabel } from '@/utils/shortcutLabel'

const commandStore = useCommandStore()
const keybindsStore = useKeybindsStore()
const spotlightStore = useSpotlightStore()
const query = ref('')
const selectedIndex = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)
const inputWrapRef = ref<HTMLElement | null>(null)
const dropdownPos = ref({ top: 0, left: 0, width: 0 })

// --- Quick Pick / Prefix mode ---
type PaletteMode = 'addColumn' | 'profile' | 'settings'

const PREFIX_MAP: Record<string, PaletteMode> = {
  '+': 'addColumn',
  '~': 'profile',
  '*': 'settings',
}

const activePrefix = computed<PaletteMode | null>(() => {
  if (commandStore.quickPickStack.length > 0) return null
  const first = query.value[0]
  return first ? (PREFIX_MAP[first] ?? null) : null
})

const prefixQuery = computed(() =>
  activePrefix.value ? query.value.slice(1) : query.value,
)

/** Items for prefix-triggered mode (no Quick Pick stack yet) */
const prefixItems = computed<QuickPickItem[]>(() => {
  switch (activePrefix.value) {
    case 'settings':
      return getSettingsItems()
    case 'profile':
      return getProfileItems()
    case 'addColumn':
      return getColumnTypeItems()
    default:
      return []
  }
})

const currentQuickPickStep = computed(
  () => commandStore.quickPickStack.at(-1) ?? null,
)

/** Quick Pick items grouped by group field, filtered by fuzzy search */
interface QuickPickGroup {
  group: string
  items: QuickPickItem[]
}

const filteredQuickPickGroups = computed<QuickPickGroup[]>(() => {
  // Use prefix items when in prefix mode, otherwise use Quick Pick stack
  const items = currentQuickPickStep.value
    ? currentQuickPickStep.value.items
    : prefixItems.value

  if (items.length === 0) return []

  // Skip client-side filter when step has onQueryChange (server-side search)
  const serverSearch = currentQuickPickStep.value?.onQueryChange
  const q = currentQuickPickStep.value
    ? commandStore.quickPickQuery
    : prefixQuery.value
  const matched = serverSearch
    ? items
    : q
      ? items.filter((item) => fuzzyMatch(q, item.label))
      : items

  const map = new Map<string, QuickPickItem[]>()
  for (const item of matched) {
    const g = item.group ?? ''
    const list = map.get(g) ?? []
    list.push(item)
    map.set(g, list)
  }

  const groups: QuickPickGroup[] = []
  for (const [group, items] of map) {
    groups.push({ group, items })
  }
  return groups
})

const flatQuickPickList = computed(() =>
  filteredQuickPickGroups.value.flatMap((g) => g.items),
)

/** selectedIndex が属するグループのインデックス */
const currentGroupIndex = computed(() => {
  const groups = filteredQuickPickGroups.value
  if (groups.length <= 1) return 0
  let offset = 0
  for (let i = 0; i < groups.length; i++) {
    const size = groups[i]?.items.length ?? 0
    if (selectedIndex.value < offset + size) return i
    offset += size
  }
  return groups.length - 1
})

/** 現在グループの先頭の flatQuickPickList 上のインデックス */
const currentGroupStartIndex = computed(() => {
  const groups = filteredQuickPickGroups.value
  let offset = 0
  for (let i = 0; i < currentGroupIndex.value; i++) {
    offset += groups[i]?.items.length ?? 0
  }
  return offset
})

async function selectQuickPickItem(item: QuickPickItem) {
  // ユーザーが選んだ = 認識した。spotlight を即 clear (光らせ続けない原則)
  spotlightStore.clear(commandItemTargetId(item.id))
  if (item.children) {
    const children = await item.children()
    // Skip push if palette was closed during async (e.g. finalizeAddColumn)
    // or if children is empty (direct finalization)
    if (!commandStore.isOpen || children.length === 0) return
    commandStore.pushQuickPick({
      title: item.label,
      placeholder: i18n.tsx._common.searchItem({ label: item.label }),
      items: children,
    })
    selectedIndex.value = 0
    nextTick(() => inputRef.value?.focus())
  } else if (item.action) {
    commandStore.close()
    item.action()
  }
}

const overlayRef = useTemplateRef<HTMLElement>('overlayRef')
const dropdownRef = useTemplateRef<HTMLElement>('dropdownRef')
usePortal(overlayRef)
usePortal(dropdownRef)

const isDeepLink = computed(() => query.value.startsWith('notedeck://'))
// 「>」はコマンドを探すモードの印 (command-palette が付けて開く)。照合には含めない
const commandQuery = computed(() =>
  query.value.startsWith('>') ? query.value.slice(1).trimStart() : query.value,
)
const cliMatch = computed(() => parseCliInput(commandQuery.value))
const cliMeta = computed(() =>
  cliMatch.value ? getCliMeta(cliMatch.value.name) : undefined,
)

const { navigateToNote, navigateToUser } = useNavigation()
const cliHandlers = createCliHandlers({
  deckStore: useDeckStore(),
  accountsStore: useAccountsStore(),
  navigateToNote,
  navigateToUser,
  toggleAccountMenu: () => commandStore.execute('account-menu'),
  pickAccount: useAccountPicker().pickAccount,
})

interface CommandGroup {
  category: string
  label: string
  commands: Command[]
}

const categoryLabels: Record<string, string> = {
  get general() {
    return i18n.ts._commandPalette.categoryGeneral
  },
  get note() {
    return i18n.ts._common.note
  },
  get navigation() {
    return i18n.ts._commandPalette.categoryNavigation
  },
  get column() {
    return i18n.ts._commandPalette.categoryColumn
  },
  get account() {
    return i18n.ts._common.account
  },
}

const categoryOrder = ['general', 'note', 'navigation', 'column', 'account']

const filteredGroups = computed<CommandGroup[]>(() => {
  const enabled = commandStore
    .getEnabled()
    .filter((c) => c.visible !== false && isExposed(c.exposure))

  const matched = commandQuery.value
    ? enabled.filter((c) => fuzzyMatch(commandQuery.value, c.label))
    : enabled

  const map = new Map<string, Command[]>()
  for (const cmd of matched) {
    const list = map.get(cmd.category) ?? []
    list.push(cmd)
    map.set(cmd.category, list)
  }

  const groups: CommandGroup[] = []
  for (const cat of categoryOrder) {
    const cmds = map.get(cat)
    if (cmds?.length) {
      groups.push({
        category: cat,
        label: categoryLabels[cat] ?? cat,
        commands: cmds,
      })
    }
  }
  return groups
})

const flatList = computed(() => filteredGroups.value.flatMap((g) => g.commands))

const listRef = useTemplateRef<HTMLElement>('listRef')

function moveDown(list: readonly unknown[]) {
  selectedIndex.value = Math.min(selectedIndex.value + 1, list.length - 1)
}

function moveUp() {
  selectedIndex.value = Math.max(selectedIndex.value - 1, 0)
}

function jumpToGroup(direction: 1 | -1) {
  const groups = filteredQuickPickGroups.value
  if (groups.length <= 1) return
  const nextIdx =
    (currentGroupIndex.value + direction + groups.length) % groups.length
  let offset = 0
  for (let i = 0; i < nextIdx; i++) {
    offset += groups[i]?.items.length ?? 0
  }
  selectedIndex.value = offset
}

function onKeydown(e: KeyboardEvent) {
  if (isImeComposing(e)) return
  const inQuickPick =
    currentQuickPickStep.value != null || activePrefix.value != null

  // --- Ctrl+N / Ctrl+P: Emacs風ナビゲーション ---
  if (e.ctrlKey && !e.shiftKey && !e.altKey) {
    if (e.key === 'n') {
      e.preventDefault()
      if (inQuickPick) moveDown(flatQuickPickList.value)
      else if (!cliMatch.value) moveDown(flatList.value)
      return
    }
    if (e.key === 'p') {
      e.preventDefault()
      if (inQuickPick || !cliMatch.value) moveUp()
      return
    }
    // Ctrl+G: Emacs keyboard-quit — 戻る/閉じる
    if (e.key === 'g') {
      e.preventDefault()
      if (currentQuickPickStep.value) {
        commandStore.popQuickPick()
        selectedIndex.value = 0
      } else {
        commandStore.close()
      }
      return
    }
  }

  // --- Tab / Shift+Tab: グループ間ジャンプ ---
  if (e.key === 'Tab' && inQuickPick) {
    e.preventDefault()
    jumpToGroup(e.shiftKey ? -1 : 1)
    return
  }

  // --- ArrowDown / ArrowUp ---
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    if (inQuickPick) moveDown(flatQuickPickList.value)
    else if (!cliMatch.value) moveDown(flatList.value)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    if (inQuickPick || !cliMatch.value) moveUp()
  } else if (e.key === 'Enter') {
    e.preventDefault()
    if (inQuickPick) {
      const item = flatQuickPickList.value[selectedIndex.value]
      if (item) selectQuickPickItem(item)
    } else if (query.value.startsWith('notedeck://')) {
      commandStore.close()
      handleDeepLink(query.value)
    } else if (cliMatch.value) {
      const { name, args } = cliMatch.value
      const meta = getCliMeta(name)
      if (meta?.needsArgs && !args.trim()) return
      const handler = cliHandlers[name]
      if (!handler) return
      commandStore.close()
      handler(args)
    } else {
      const cmd = flatList.value[selectedIndex.value]
      if (cmd) {
        commandStore.close()
        cmd.execute()
      }
    }
  } else if (e.key === 'Backspace') {
    // Pop Quick Pick stack when input is empty (skip for server-search steps)
    if (
      currentQuickPickStep.value &&
      commandStore.quickPickQuery === '' &&
      !currentQuickPickStep.value.onQueryChange
    ) {
      e.preventDefault()
      commandStore.popQuickPick()
      selectedIndex.value = 0
    }
  } else if (e.key === 'Escape') {
    e.preventDefault()
    commandStore.close()
  } else if (e.altKey) {
    // Alt+キー: グループ相対で候補を直接選択 (1-9, 0, a-z)
    let idx = -1
    if (e.key >= '1' && e.key <= '9') idx = Number.parseInt(e.key, 10) - 1
    else if (e.key === '0') idx = 9
    else if (e.key >= 'a' && e.key <= 'z') idx = e.key.charCodeAt(0) - 97 + 10

    if (idx >= 0) {
      const hasGroups = filteredQuickPickGroups.value.length > 1
      if (inQuickPick) {
        const baseIdx = hasGroups ? currentGroupStartIndex.value : 0
        const item = flatQuickPickList.value[baseIdx + idx]
        if (item) {
          e.preventDefault()
          selectQuickPickItem(item)
        }
      } else {
        const cmd = flatList.value[idx]
        if (cmd) {
          e.preventDefault()
          commandStore.close()
          cmd.execute()
        }
      }
    }
  }
}

function runCommand(cmd: Command) {
  commandStore.close()
  cmd.execute()
}

function updateDropdownPos() {
  if (inputWrapRef.value) {
    const rect = inputWrapRef.value.getBoundingClientRect()
    dropdownPos.value = {
      top: rect.bottom + 4,
      left: rect.left,
      width: rect.width,
    }
  }
}

watch(query, (val) => {
  selectedIndex.value = 0
  // Sync query to quickPickQuery when in Quick Pick mode
  if (currentQuickPickStep.value != null) {
    commandStore.quickPickQuery = val
    currentQuickPickStep.value.onQueryChange?.(val)
  }
})

watch(
  () => commandStore.quickPickStack.length,
  () => {
    // Reset input when Quick Pick stack changes
    query.value = ''
    selectedIndex.value = 0
    nextTick(() => inputRef.value?.focus())
  },
)

watch(selectedIndex, () => {
  nextTick(() => {
    const el = listRef.value?.querySelector('[data-selected]')
    el?.scrollIntoView({ block: 'nearest' })
  })
})

watch(
  () => commandStore.isOpen,
  (open) => {
    if (open) {
      if (commandStore.initialInput) {
        query.value = commandStore.initialInput
        commandStore.initialInput = null
      } else {
        query.value = ''
      }
      selectedIndex.value = 0
      nextTick(() => {
        updateDropdownPos()
        inputRef.value?.focus()
        if (query.value) {
          inputRef.value?.setSelectionRange(
            query.value.length,
            query.value.length,
          )
        }
      })
    }
  },
  { immediate: true },
)

const inputPlaceholder = computed(() => {
  if (currentQuickPickStep.value) return currentQuickPickStep.value.placeholder
  return i18n.ts._commandPalette.inputPlaceholder
})

/** グループ内インデックス → ヒントキー文字（1-9, 0, a-z） */
function hintKey(groupItemIndex: number): string | null {
  if (groupItemIndex < 9) return `${groupItemIndex + 1}`
  if (groupItemIndex === 9) return '0'
  if (groupItemIndex < 36) return String.fromCharCode(97 + groupItemIndex - 10) // a-z
  return null
}

function hintLabel(groupItemIndex: number): string | null {
  const key = hintKey(groupItemIndex)
  return key ? `Alt+${key}` : null
}

function primaryShortcut(cmd: Command): string | null {
  // 設定で変えた後の値を出す (登録時の写しは古い、#1243)
  const shortcuts = keybindsStore.resolveShortcuts(cmd)
  const s = shortcuts.find((s) => s.ctrl || s.shift || s.alt) ?? shortcuts[0]
  return s ? shortcutLabel(s) : null
}
</script>

<template>
  <!--
    VS Code integrated architecture:
    - Input lives in the titlebar (inline, same position as URI display)
    - Dropdown list is portaled to body (avoids ancestor overflow clipping)
  -->

  <!-- Background overlay (portaled) -->
  <div ref="overlayRef" :class="$style.overlayBg" @click="commandStore.close()" />

  <!-- Input: lives in the titlebar DOM, replaces URI display -->
  <div ref="inputWrapRef" :class="$style.inputWrap" @keydown="onKeydown">
    <i :class="['ti ti-search', $style.inputIcon]" />
    <input
      ref="inputRef"
      v-model="query"
      :class="$style.input"
      :placeholder="inputPlaceholder"
      spellcheck="false"
    />
    <kbd :class="$style.inputKbd">Esc</kbd>
  </div>

  <!-- Dropdown list (portaled to body — scroll works regardless of ancestors) -->
  <div
    ref="dropdownRef"
    :class="$style.dropdown"
    :style="{
      top: dropdownPos.top + 'px',
      left: dropdownPos.left + 'px',
      width: dropdownPos.width + 'px',
    }"
    @click.stop
    @keydown="onKeydown"
  >
    <!-- Quick Pick mode (prefix or stacked) -->
    <template v-if="currentQuickPickStep || activePrefix">
      <div v-if="currentQuickPickStep" :class="$style.quickPickHeader">
        <button
          v-if="commandStore.quickPickStack.length > 1"
          :aria-label="i18n.ts._common.back"
          :class="$style.backBtn"
          @click="commandStore.popQuickPick(); selectedIndex = 0"
        >
          <i class="ti ti-arrow-left" />
        </button>
        <span :class="$style.quickPickTitle">{{ currentQuickPickStep.title }}</span>
      </div>
      <div v-if="currentQuickPickStep?.loading" :class="$style.empty">{{ i18n.ts._common.loading }}</div>
      <div v-else-if="flatQuickPickList.length" ref="listRef" :class="$style.list">
        <template v-for="(group, gi) in filteredQuickPickGroups" :key="group.group">
          <div v-if="gi > 0" :class="$style.separator" />
          <div v-if="group.group" :class="$style.category">{{ group.group }}</div>
          <button
            v-for="(item, ii) in group.items"
            :key="item.id"
            :class="[$style.item, { [$style.selected]: flatQuickPickList[selectedIndex]?.id === item.id, [$style.spotlighted]: spotlightStore.spotlights.has(commandItemTargetId(item.id)) }]"
            :data-selected="flatQuickPickList[selectedIndex]?.id === item.id ? '' : undefined"
            @click="selectQuickPickItem(item)"
            @mouseenter="selectedIndex = flatQuickPickList.indexOf(item)"
          >
            <AccountAvatar
              v-if="item.avatarUrl"
              :class="$style.itemAvatar"
              :src="item.avatarUrl"
              :host="item.serverHost"
              :size="24"
              show-server
              badge-background="var(--nd-popup)"
            />
            <i v-else :class="['ti ti-' + item.icon, $style.itemIcon]" />
            <div :class="$style.itemContent">
              <span :class="$style.itemLabel">{{ item.label }}</span>
              <span v-if="item.description" :class="$style.itemDesc">{{ item.description }}</span>
            </div>
            <kbd
              v-if="gi === currentGroupIndex && hintLabel(ii)"
              :class="$style.itemKbd"
            >
              {{ hintLabel(ii) }}
            </kbd>
            <i v-if="item.children" :class="['ti ti-chevron-right', $style.itemChevron]" />
          </button>
        </template>
      </div>
      <div v-else :class="$style.empty">{{ i18n.ts._commandPalette.noMatchingItems }}</div>
    </template>

    <!-- Deep link URI mode -->
    <div v-else-if="isDeepLink" :class="$style.cli">
      <div :class="$style.cliRow">
        <i :class="['ti ti-link', $style.itemIcon]" />
        <span :class="$style.cliAction">
          {{ i18n.ts._commandPalette.enterToOpen }}
          <strong>{{ query }}</strong>
        </span>
      </div>
    </div>

    <!-- CLI mode -->
    <div v-else-if="cliMatch && cliMeta" :class="$style.cli">
      <div :class="$style.cliRow">
        <i :class="['ti ti-' + cliMeta.icon, $style.itemIcon]" />
        <span
          v-if="cliMeta.needsArgs && !cliMatch.args.trim()"
          :class="$style.cliHint"
        >
          {{ cliMeta.usage }}
        </span>
        <span v-else :class="$style.cliAction">
          {{ i18n.ts._commandPalette.enterToRun }}
          <strong>{{ cliMatch.name }}</strong>
          {{ cliMatch.args }}
        </span>
      </div>
      <div :class="$style.cliDesc">{{ cliMeta.about }}</div>
    </div>

    <!-- Command list -->
    <div v-else-if="flatList.length" ref="listRef" :class="$style.list">
      <template v-for="(group, gi) in filteredGroups" :key="group.category">
        <div v-if="gi > 0" :class="$style.separator" />
        <div :class="$style.category">{{ group.label }}</div>
        <button
          v-for="cmd in group.commands"
          :key="cmd.id"
          :class="[$style.item, { [$style.selected]: flatList[selectedIndex]?.id === cmd.id }]"
          :data-selected="flatList[selectedIndex]?.id === cmd.id ? '' : undefined"
          @click="runCommand(cmd)"
          @mouseenter="selectedIndex = flatList.indexOf(cmd)"
        >
          <i :class="['ti ti-' + cmd.icon, $style.itemIcon]" />
          <span :class="$style.itemLabel">{{ cmd.label }}</span>
          <kbd v-if="primaryShortcut(cmd)" :class="$style.itemKbd">
            {{ primaryShortcut(cmd) }}
          </kbd>
        </button>
      </template>
    </div>

    <div v-else :class="$style.empty">{{ i18n.ts._commandPalette.noMatchingCommands }}</div>
  </div>
</template>

<style module lang="scss">
@use '@/styles/buttons' as *;
@use '@/styles/spotlight' as *;

/* ========================================
   Background overlay
   ======================================== */
.overlayBg {
  position: fixed;
  inset: 0;
  z-index: calc(var(--nd-z-palette) - 1);
  background: rgba(0, 0, 0, 0.08);
  animation: nd-fade-in var(--nd-duration-base) var(--nd-ease-decel);
}

/* ========================================
   Input (lives in titlebar, same slot as URI)
   Matches TitleBar .titlebarSearchBar dimensions.
   ======================================== */
.inputWrap {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--nd-accent);
  border-radius: var(--nd-radius-sm);
  background: color-mix(in srgb, var(--nd-fg) 10%, transparent);
  color: var(--nd-fg);
  // コマンドパレットは IDE 面なので等幅フォント (#1085)。input / kbd / item は inherit で追随
  font-family: var(--nd-font-mono);
}

.inputIcon {
  font-size: 12px;
  opacity: 0.5;
  flex-shrink: 0;
}

.input {
  flex: 1;
  background: none;
  border: none;
  outline: none;
  color: var(--nd-fg);
  font-size: 12px;
  font-family: inherit;
  line-height: 20px;
  min-width: 0;

  &::placeholder {
    color: var(--nd-fg);
    opacity: 0.4;
  }
}

.inputKbd {
  font-size: 10px;
  padding: 0 4px;
  border-radius: var(--nd-radius-xs);
  background: color-mix(in srgb, var(--nd-fg) 8%, transparent);
  opacity: 0.4;
  font-family: inherit;
  border: none;
  flex-shrink: 0;
  line-height: 1.5;
}

/* ========================================
   Dropdown (portaled to body, position: fixed)
   ======================================== */
.dropdown {
  position: fixed;
  z-index: var(--nd-z-palette);
  background: var(--nd-popup);
  border: 1px solid color-mix(in srgb, var(--nd-fg) 6%, transparent);
  border-top: none;
  border-radius: 0 0 var(--nd-radius-sm) var(--nd-radius-sm);
  box-shadow: var(--nd-shadow-l);
  font-family: var(--nd-font-mono);
  // 閉じるのは VS Code と同じく即時。開くときだけ入力欄から垂れ下がるように出す
  animation: paletteIn var(--nd-duration-base) var(--nd-ease-decel);
}

@keyframes paletteIn {
  from { opacity: 0; translate: 0 -4px; }
}

/* ========================================
   List (scroll container)
   ======================================== */
.list {
  max-height: calc(20 * 22px);
  overflow-y: auto;
  padding: 4px 0;
  scrollbar-color: color-mix(in srgb, var(--nd-fg) 15%, transparent) transparent;

  &::-webkit-scrollbar {
    width: 6px;
  }

  &::-webkit-scrollbar-track {
    background: transparent;
  }

  &::-webkit-scrollbar-thumb {
    background: color-mix(in srgb, var(--nd-fg) 12%, transparent);
    border-radius: var(--nd-radius-xs);
  }
}

.separator {
  height: 1px;
  margin: 2px 0;
  background: color-mix(in srgb, var(--nd-fg) 6%, transparent);
}

.category {
  padding: 6px 12px 2px;
  font-size: 11px;
  font-weight: var(--nd-weight-regular);
  color: var(--nd-fg);
  opacity: 0.5;
}

.item {
  @include nd-interactive;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 4px 12px;
  border: none;
  border-left: 2px solid transparent;
  background: none;
  color: var(--nd-fg);
  font-size: 13px;
  font-family: inherit;
  cursor: pointer;
  text-align: left;
  line-height: 22px;

  &.selected {
    background: color-mix(in srgb, var(--nd-accent) 18%, transparent);
    border-left-color: var(--nd-accent);
    color: var(--nd-fgHighlighted);
  }

  &:hover:not(.selected) {
    background: color-mix(in srgb, var(--nd-fg) 4%, transparent);
  }

  // AI / チュートリアルが指し示した項目を一時的に光らせる。視覚仕様は
  // navbar / bottombar と共通 (@/styles/_spotlight.scss)。
  &.spotlighted {
    @include spotlight-fill;

    // 選択中の緑ラインと同じ位置を spotlight 色で置き換える
    border-left-color: color-mix(in srgb, var(--nd-spotlight) 85%, transparent);
  }
}

.itemIcon {
  font-size: 14px;
  opacity: 0.5;
  width: 24px;
  text-align: center;
  flex-shrink: 0;
}

.itemAvatar {
  flex-shrink: 0;
}

.itemLabel {
  flex: 1;
}

.itemKbd {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: var(--nd-radius-xs);
  background: color-mix(in srgb, var(--nd-fg) 6%, transparent);
  border: 0.5px solid color-mix(in srgb, var(--nd-fg) 10%, transparent);
  border-bottom-width: 1px;
  opacity: 0.6;
  font-family: inherit;
  white-space: nowrap;
  // .item の line-height: 22px を継承すると padding/border 込みで行高を超え、
  // Alt+N ヒント出現時にアイテムが縦に膨らんでレイアウトシフトする
  line-height: 1.5;
  flex-shrink: 0;
}

.empty {
  padding: 14px 12px;
  text-align: center;
  color: var(--nd-fg);
  opacity: 0.4;
  font-size: 13px;
}

/* ========================================
   Quick Pick header
   ======================================== */
.quickPickHeader {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px 2px;
}

.backBtn {
  @include nd-interactive;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: var(--nd-radius-sm);
  background: none;
  color: var(--nd-fg);
  cursor: pointer;
  opacity: 0.5;

  &:hover {
    background: var(--nd-buttonHoverBg);
    opacity: 1;
  }
}

.quickPickTitle {
  font-size: 12px;
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fg);
  opacity: 0.6;
}

.itemContent {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.itemDesc {
  font-size: 11px;
  opacity: 0.45;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.itemChevron {
  font-size: 14px;
  opacity: 0.3;
  flex-shrink: 0;
}

.cli {
  padding: 10px 12px;
}

.cliRow {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--nd-fg);
}

.cliHint {
  opacity: 0.5;
}

.cliAction strong {
  color: var(--nd-accentText);
}

.cliDesc {
  margin-top: 4px;
  padding-left: 26px;
  font-size: 12px;
  color: var(--nd-fg);
  opacity: 0.45;
}
</style>
