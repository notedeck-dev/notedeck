<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  launchPlugin,
  parsePluginMeta,
  runningPluginBodyHash,
} from '@/aiscript/plugin-api'
import type { LoopbackConsentStatus } from '@/bindings'
import EditorTabs from '@/components/common/EditorTabs.vue'
import FormSwitch from '@/components/common/form/FormSwitch.vue'
import AiScriptEditor from '@/components/deck/widgets/AiScriptEditor.vue'
import type { EditorAction } from '@/components/window/EditorActionBar.vue'
import EditorActionBar from '@/components/window/EditorActionBar.vue'
import { useClipboardFeedback } from '@/composables/useClipboardFeedback'
import { useDoubleConfirm } from '@/composables/useDoubleConfirm'
import {
  historyBasename,
  openEditHistoryWindow,
} from '@/composables/useEditHistoryWindow'
import { useEditorTabs } from '@/composables/useEditorTabs'
import { useExternalEditSync } from '@/composables/useExternalEditSync'
import { useLoopbackConsent } from '@/composables/useLoopbackConsent'
import { useWindowExternalFile } from '@/composables/useWindowExternalFile'
import { i18n } from '@/i18n'
import { type ScopeTarget, withScopeTarget } from '@/services/distributable'
import { readOnlyReason } from '@/services/sidecarFileCollection'
import { isExposed } from '@/settings/exposure'
import { useAiScriptLogsStore } from '@/stores/aiscriptLogs'
import { usePluginsStore } from '@/stores/plugins'
import { useToast } from '@/stores/toast'
import { isProxiable, proxyCssUrl } from '@/utils/mediaProxy'

const props = defineProps<{
  initialPluginId?: string
  initialTab?: string
  /** プラグインカラム経由で開いた場合のインストール先スコープ (#771)。
   *  - per-account カラム: { kind: 'account', key: accountScopeKey }
   *  - 全アカウントカラム: { kind: 'global' }
   *  未指定 (カラム外から開いた場合) は全体スコープ扱い。 */
  initialScope?: ScopeTarget
}>()

const pluginsStore = usePluginsStore()

// 編集中プラグイン
const editingPluginId = ref(props.initialPluginId ?? null)

const plugin = computed(() =>
  editingPluginId.value ? pluginsStore.get(editingPluginId.value) : undefined,
)

const aiscriptLogsStore = useAiScriptLogsStore()
const pluginLogs = computed(() =>
  editingPluginId.value
    ? aiscriptLogsStore.entriesFor('plugin', editingPluginId.value)
    : [],
)

// 新規インストールモード
const isNewInstall = computed(() => !plugin.value)

// --- 手元のポートへの接続 (#1293) ---
// 宣言と同意の状態は Rust の command が答える (TS の解析結果は使わない)。
// 本文が変わると同意は失効するので、本文の変更のたびに読み直す
const loopbackConsent = useLoopbackConsent()
const loopbackStatus = ref<LoopbackConsentStatus | null>(null)
async function loadLoopbackStatus() {
  const id = editingPluginId.value
  if (!id) {
    loopbackStatus.value = null
    return
  }
  try {
    loopbackStatus.value = await loopbackConsent.status(id)
  } catch {
    loopbackStatus.value = null
  }
}
watch(
  () => [editingPluginId.value, plugin.value?.content] as const,
  () => void loadLoopbackStatus(),
  { immediate: true },
)
const loopbackDeclared = computed(
  () => (loopbackStatus.value?.declared.length ?? 0) > 0,
)
/** 動作中の本文が保存されているものと違う (同意の判定は保存されている本文で行う) */
const loopbackRunningStale = computed(() => {
  const st = loopbackStatus.value
  if (!st || !plugin.value) return false
  const running = runningPluginBodyHash(plugin.value.id)
  return running !== null && running !== st.hash
})
function loopbackState(port: number): 'granted' | 'stale' | 'none' {
  const st = loopbackStatus.value
  if (!st || !st.granted.includes(port)) return 'none'
  return st.stale ? 'stale' : 'granted'
}
async function grantLoopback(port: number) {
  const id = editingPluginId.value
  const st = loopbackStatus.value
  if (!id || !st) return
  try {
    await loopbackConsent.grant(id, port, st.hash)
  } catch (e) {
    useToast().show(e instanceof Error ? e.message : String(e), 'error')
  }
  await loadLoopbackStatus()
}
async function revokeLoopback(port: number) {
  const id = editingPluginId.value
  if (!id) return
  await loopbackConsent.revoke(id, port)
  await loadLoopbackStatus()
}
function restartPlugin() {
  if (plugin.value) void launchPlugin(plugin.value)
}
/** 設定タブを出す条件: config があるか、loopback の宣言があるか */
const hasSettingsTab = computed(() => {
  const config = plugin.value?.extra.config
  return (
    (config !== undefined && Object.keys(config).length > 0) ||
    loopbackDeclared.value
  )
})

// --- Tabs ---
/**
 * プラグインのソースを見せてよいか (#1034)。配布物は「カラムは一般 /
 * 作成・編集は開発者」なので、インストール済みプラグインの code タブは
 * 開発者モードに従う。設定とログは管理の面なので一般側に残る。
 *
 * 新規インストールは code が唯一の面なので出す — 隠すのは入口 (管理カラムの
 * 「新規プラグインを作成」) の側で、開いた窓を空にはしない。
 */
const codeExposed = computed(() => isNewInstall.value || isExposed('developer'))

const tabOptions = computed<readonly ('config' | 'code' | 'logs')[]>(() => {
  if (isNewInstall.value) {
    return ['code']
  }
  const tabs: ('config' | 'code' | 'logs')[] = codeExposed.value
    ? ['code', 'logs']
    : ['logs']
  if (hasSettingsTab.value) {
    tabs.unshift('config')
  }
  return tabs
})

const defaultTab = computed(() => {
  if (isNewInstall.value) return 'code'
  if (props.initialTab === 'code' && codeExposed.value) return 'code'
  if (hasSettingsTab.value) return 'config'
  return codeExposed.value ? 'code' : 'logs'
})

const { tab, containerRef: editorRef } = useEditorTabs(
  tabOptions,
  (defaultTab.value as 'config' | 'code' | 'logs') ?? 'code',
)

useWindowExternalFile(() => {
  if (tab.value !== 'code' || isNewInstall.value) return null
  const p = plugin.value
  // 対応表 (fileBase) のファイル名で開く。未割当 = ファイル未作成なら出さない
  if (!p?.fileBase) return null
  return {
    name: `${p.fileBase}.is`,
    subdir: 'plugins',
  }
})

const tabDefs = computed(() => {
  const defs: { value: string; icon: string; label: string }[] = []
  for (const t of tabOptions.value) {
    if (t === 'config')
      defs.push({
        value: 'config',
        icon: 'settings',
        label: i18n.ts._common.settings,
      })
    if (t === 'code')
      defs.push({ value: 'code', icon: 'code', label: i18n.ts._common.code })
    if (t === 'logs')
      defs.push({
        value: 'logs',
        icon: 'list',
        label: i18n.ts._pluginsContent.logs,
      })
  }
  return defs
})

// --- Code editing ---
const editingCode = ref('')
const codeModified = ref(false)

function initCode() {
  if (plugin.value) {
    editingCode.value = plugin.value.content
  } else {
    editingCode.value = ''
  }
  codeModified.value = false
}
initCode()

watch(editingCode, (val) => {
  if (plugin.value) {
    codeModified.value = val !== plugin.value.content
  }
})

watch(tab, (t) => {
  if (t === 'code' && plugin.value) {
    editingCode.value = plugin.value.content
    codeModified.value = false
  }
})

/**
 * 外部からの src 変更 (履歴からの revert / AI 編集 / 外部エディタ) を編集
 * バッファへ取り込む。規則は useExternalEditSync 側にある。
 */
useExternalEditSync<string>({
  source: () => plugin.value?.content,
  current: () => editingCode.value,
  isDirty: () => codeModified.value,
  apply: (src) => {
    editingCode.value = src
    codeModified.value = false
  },
})

/** 保存。有効なら store の hook が新しいソースで起動し直す */
async function saveCode() {
  if (!plugin.value) return
  const ok = await pluginsStore.update(plugin.value.id, {
    content: editingCode.value,
  })
  if (!ok) {
    // 読取専用 (ソース欠損) は保存されない (#1111)
    useToast().show(readOnlyReason(), 'warning')
    return
  }
  codeModified.value = false
}

// --- Install ---
const installError = ref<string | null>(null)

async function doInstall() {
  installError.value = null
  const code = editingCode.value.trim()
  if (!code) {
    installError.value = i18n.ts._pluginsContent.codeRequired
    return
  }

  const meta = parsePluginMeta(code)
  if (!meta) {
    installError.value = i18n.ts._pluginsContent.invalidHeader
    return
  }

  if (pluginsStore.items.some((p) => p.name === meta.name)) {
    installError.value = i18n.tsx._pluginsContent.alreadyInstalled({
      name: meta.name,
    })
    return
  }

  const configData: Record<string, unknown> = {}
  if (meta.config) {
    for (const [key, def] of Object.entries(meta.config)) {
      configData[key] = def.default
    }
  }

  // 有効で追加するので store が起動まで行う
  const added = await pluginsStore.add({
    name: meta.name,
    description: meta.description,
    scope: withScopeTarget(
      { kind: 'shared', global: false, installedFor: [] },
      props.initialScope ?? { kind: 'global' },
    ),
    content: code,
    extra: {
      version: meta.version,
      author: meta.author,
      permissions: meta.permissions,
      config: meta.config,
      configData,
      active: true,
    },
  })

  editingPluginId.value = added.id
  tab.value = 'config'
}

// --- Rename ---
const isRenaming = ref(false)
const renamingValue = ref('')

function startRename() {
  if (!plugin.value) return
  renamingValue.value = plugin.value.name
  isRenaming.value = true
}

async function commitRename() {
  if (!plugin.value) return
  const newName = renamingValue.value.trim()
  isRenaming.value = false
  if (newName && newName !== plugin.value.name) {
    if (!(await pluginsStore.update(plugin.value.id, { name: newName }))) {
      useToast().show(readOnlyReason(), 'warning')
    }
  }
}

function cancelRename() {
  isRenaming.value = false
}

// --- Config ---
/** 設定値の更新。有効なら store の hook が新しい値で起動し直す */
async function updateConfig(key: string, value: unknown) {
  if (!plugin.value) return
  const newData = { ...plugin.value.extra.configData, [key]: value }
  if (!(await pluginsStore.setConfigData(plugin.value.id, newData))) {
    useToast().show(readOnlyReason(), 'warning')
  }
}

function resetConfig(key: string) {
  const def = plugin.value?.extra.config?.[key]
  if (!def) return
  void updateConfig(key, def.default)
}

function isConfigCustomized(key: string): boolean {
  const def = plugin.value?.extra.config?.[key]
  if (!def || !plugin.value) return false
  return plugin.value.extra.configData[key] !== def.default
}

const { confirming: confirmingResetConfig, trigger: triggerResetConfig } =
  useDoubleConfirm()

function handleResetAllConfig() {
  if (!plugin.value?.extra.config) return
  triggerResetConfig(() => {
    const p = plugin.value
    if (!p?.extra.config) return
    const defaults: Record<string, unknown> = {}
    for (const [key, def] of Object.entries(p.extra.config)) {
      defaults[key] = def.default
    }
    void pluginsStore.setConfigData(p.id, defaults)
  })
}

const hasCustomConfig = computed(() => {
  const config = plugin.value?.extra.config
  if (!config) return false
  return Object.keys(config).some((key) => isConfigCustomized(key))
})

// --- Clipboard ---
const {
  copied: copiedMessage,
  imported: importedMessage,
  importError: importClipError,
  copyToClipboard,
  readFromClipboard,
  showImported,
  showImportError,
} = useClipboardFeedback()

async function exportPlugin() {
  if (!plugin.value) return
  await copyToClipboard(plugin.value.content)
}

// --- 下部アクションバー (全編集ウィンドウ共通の並び) ---
const barActions = computed<EditorAction[]>(() => {
  // 新規インストール中はまだ export するものが無い
  if (!plugin.value) return []
  // ソースを読み書きするアクションは code タブと同じ扱い (#1034)
  if (!codeExposed.value) return []
  return [
    {
      key: 'import',
      label: importClipError.value
        ? i18n.ts._common.invalid
        : importedMessage.value
          ? i18n.ts._common.loaded
          : i18n.ts._common.import,
      icon: importClipError.value ? 'alert-circle' : 'clipboard-text',
    },
    {
      key: 'export',
      label: copiedMessage.value
        ? i18n.ts._common.copied
        : i18n.ts._common.export,
      icon: 'clipboard-copy',
    },
    // 履歴は開発者向けの面 (#1034)。入口だけ隠す
    ...(isExposed('developer')
      ? [
          {
            key: 'history',
            label: i18n.ts._common.history,
            icon: 'history',
          },
        ]
      : []),
  ]
})

/** AI が過去に何を変えたかを diff で追う (#981)。 */
function openHistory() {
  const p = plugin.value
  if (!p) return
  openEditHistoryWindow({
    kind: 'plugin',
    basename: historyBasename(p.fileBase, p.name, p.id),
    itemId: p.id,
    name: p.name,
  })
}

const barPrimary = computed<EditorAction | null>(() => {
  if (!plugin.value) {
    return { key: 'install', label: i18n.ts._common.install, icon: 'download' }
  }
  if (!codeExposed.value) return null
  return {
    key: 'save',
    label: i18n.ts._pluginsContent.saveAndRestart,
    icon: 'device-floppy',
    disabled: !codeModified.value,
  }
})

function onBarAction(key: string) {
  if (key === 'save') saveCode()
  else if (key === 'install') doInstall()
  else if (key === 'import') importPlugin()
  else if (key === 'export') exportPlugin()
  else if (key === 'history') openHistory()
}

async function importPlugin() {
  const text = await readFromClipboard()
  if (!text?.trim()) {
    showImportError()
    return
  }
  editingCode.value = text
  tab.value = 'code'
  showImported()
}
</script>

<template>
  <div ref="editorRef" :class="$style.pluginsContent">
    <!-- Header: plugin meta (existing plugin only) -->
    <div v-if="plugin" :class="$style.header">
      <!-- カラムのカードと同じ iconUrl マスク + フォールバックにする (#955)。
           以前は配布アイコンを持つプラグインでも常に puzzle を出していた -->
      <div :class="$style.headerIcon">
        <span
          v-if="isProxiable(plugin.iconUrl)"
          :class="$style.headerIconImg"
          :style="{ '--icon-url': proxyCssUrl(plugin.iconUrl, 48) }"
          aria-hidden="true"
        />
        <i v-else class="ti ti-puzzle" />
      </div>
      <div :class="$style.headerMeta">
        <div v-if="isRenaming" :class="$style.renameRow">
          <input
            v-model="renamingValue"
            :class="$style.renameInput"
            type="text"
            @keydown.enter="commitRename"
            @keydown.escape="cancelRename"
            @blur="commitRename"
          />
        </div>
        <div v-else :class="$style.nameRow">
          <span :class="$style.headerName">{{ plugin.name }}</span>
          <button class="_button" :class="$style.renameBtn" :title="i18n.ts._common.rename" @click="startRename">
            <i class="ti ti-edit" />
          </button>
        </div>
        <div :class="$style.headerSub">
          v{{ plugin.extra.version }}
          <template v-if="plugin.extra.author"> · {{ plugin.extra.author }}</template>
          <span v-if="plugin.extra.active" :class="$style.statusBadge">{{ i18n.ts._pluginsContent.enabled }}</span>
          <span v-else :class="[$style.statusBadge, $style.statusBadgeInactive]">{{ i18n.ts._common.disabled }}</span>
        </div>
        <div v-if="plugin.description" :class="$style.headerDesc">{{ plugin.description }}</div>
      </div>
    </div>

    <!-- Tabs -->
    <EditorTabs
      v-if="!isNewInstall"
      v-model="tab"
      :tabs="tabDefs"
    />

    <!-- Config tab -->
    <div v-if="!isNewInstall && tab === 'config' && plugin" :class="$style.configPanel">
      <div v-if="plugin.extra.config" :class="$style.configList">
        <div
          v-for="(def, key) in plugin.extra.config"
          :key="key"
          :class="[$style.configItem, { [$style.configItemCustomized]: isConfigCustomized(key as string) }]"
        >
          <div :class="$style.configHeader">
            <label :class="$style.configLabel">{{ def.label }}</label>
            <button
              v-if="isConfigCustomized(key as string)"
              class="_button"
              :class="$style.configResetBtn"
              :title="i18n.ts._common.resetToDefault"
              @click="resetConfig(key as string)"
            >
              <i class="ti ti-restore" />
            </button>
          </div>
          <p v-if="def.description" :class="$style.configDesc">{{ def.description }}</p>
          <template v-if="def.type === 'boolean'">
            <FormSwitch
              :model-value="!!plugin.extra.configData[key]"
              :label="def.label"
              @update:model-value="(v) => updateConfig(key as string, v)"
            />
          </template>
          <template v-else-if="def.type === 'string'">
            <input
              :class="$style.configInput"
              type="text"
              :value="plugin.extra.configData[key] as string"
              :placeholder="String(def.default ?? '')"
              @change="updateConfig(key as string, ($event.target as HTMLInputElement).value)"
            />
          </template>
          <template v-else-if="def.type === 'number'">
            <input
              :class="$style.configInput"
              type="number"
              :value="plugin.extra.configData[key] as number"
              :placeholder="String(def.default ?? '')"
              @change="updateConfig(key as string, Number(($event.target as HTMLInputElement).value))"
            />
          </template>
        </div>
      </div>
      <button
        v-if="hasCustomConfig"
        class="_button"
        :class="[$style.resetAllBtn, { [$style.confirming]: confirmingResetConfig }]"
        @click="handleResetAllConfig"
      >
        <i class="ti ti-restore" />
        {{ confirmingResetConfig ? i18n.ts._common.confirmReset : i18n.ts._common.resetAllToDefault }}
      </button>

      <!-- 手元のポートへの接続 (#1293): 宣言があれば出す。許可 / 取り消しはここと権限ウィンドウ -->
      <div v-if="loopbackDeclared && loopbackStatus" :class="$style.loopbackSection">
        <div :class="$style.configLabel">{{ i18n.ts._pluginsContent.loopbackTitle }}</div>
        <p :class="$style.configDesc">{{ i18n.ts._pluginsContent.loopbackHint }}</p>
        <div v-if="loopbackRunningStale" :class="$style.loopbackStale">
          <span>{{ i18n.ts._pluginsContent.loopbackRestartHint }}</span>
          <button class="_button" :class="$style.loopbackBtn" @click="restartPlugin">
            <i class="ti ti-refresh" />
            {{ i18n.ts._pluginsContent.loopbackRestart }}
          </button>
        </div>
        <div
          v-for="port in loopbackStatus.declared"
          :key="port"
          :class="$style.loopbackRow"
        >
          <i class="ti ti-plug" />
          <span :class="$style.loopbackPort">{{ i18n.tsx._pluginsContent.loopbackPort({ port: String(port) }) }}</span>
          <span :class="[$style.loopbackState, { [$style.loopbackStateOn]: loopbackState(port) === 'granted' }]">
            {{
              loopbackState(port) === 'granted'
                ? i18n.ts._pluginsContent.loopbackGranted
                : loopbackState(port) === 'stale'
                  ? i18n.ts._pluginsContent.loopbackStale
                  : i18n.ts._pluginsContent.loopbackNotGranted
            }}
          </span>
          <button
            v-if="loopbackState(port) === 'granted'"
            class="_button"
            :class="$style.loopbackBtn"
            @click="revokeLoopback(port)"
          >
            {{ i18n.ts._pluginsContent.loopbackRevoke }}
          </button>
          <button
            v-else
            class="_button"
            :class="[$style.loopbackBtn, $style.loopbackBtnPrimary]"
            @click="grantLoopback(port)"
          >
            {{ i18n.ts._pluginsContent.loopbackAllow }}
          </button>
        </div>
      </div>
    </div>

    <!-- Code tab -->
    <div v-show="isNewInstall || tab === 'code'" :class="$style.codePanel">
      <p v-if="isNewInstall" :class="$style.codeHint">
        {{ i18n.ts._pluginsContent.installHint }}
      </p>
      <p v-else :class="$style.codeHint">
        {{ i18n.ts._pluginsContent.codeHint }}
      </p>
      <AiScriptEditor
        v-model="editingCode"
        :placeholder="isNewInstall ? '### { name: &quot;my-plugin&quot;, version: &quot;1.0&quot; } ...' : ''"
        :class="$style.codeEditor"
      />
      <div v-if="installError" :class="$style.errorMessage">
        <i class="ti ti-alert-circle" />
        {{ installError }}
      </div>
    </div>

    <!-- Logs tab -->
    <div v-if="!isNewInstall && tab === 'logs'" :class="$style.logsPanel">
      <div v-if="pluginLogs.length > 0" :class="$style.logsList">
        <div
          v-for="log in pluginLogs"
          :key="log.seq"
          :class="[
            $style.logLine,
            {
              [$style.logError]: log.level === 'error',
              [$style.logSystem]: log.level === 'system',
            },
          ]"
        >
          {{ log.message }}
        </div>
      </div>
      <div v-else :class="$style.logsEmpty">
        {{ i18n.ts._pluginsContent.noLogs }}
      </div>
    </div>

    <!-- ソースを触るアクションだけのバーなので、隠れたときは枠ごと出さない -->
    <EditorActionBar
      v-if="barActions.length > 0 || barPrimary"
      :actions="barActions"
      :primary="barPrimary"
      @action="onBarAction"
    />
  </div>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
@use '@/styles/inputs' as *;

.pluginsContent {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

// --- Header ---
.header {
  display: flex;
  gap: 12px;
  padding: 14px 12px;
  border-bottom: 1px solid var(--nd-divider);
  flex-shrink: 0;
}

.headerIcon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  flex-shrink: 0;
  border-radius: var(--nd-radius-sm);
  background: color-mix(in srgb, var(--nd-accent) 12%, transparent);
  color: var(--nd-accentText);
  font-size: 24px;
}

.headerIconImg {
  width: 1em;
  height: 1em;
  background-color: currentColor;
  -webkit-mask: var(--icon-url) center / contain no-repeat;
  mask: var(--icon-url) center / contain no-repeat;
}

.headerMeta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.nameRow {
  display: flex;
  align-items: center;
  gap: 6px;
}

.headerName {
  font-size: var(--nd-font-lg);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fgHighlighted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.renameBtn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  opacity: 0;
  font-size: var(--nd-font-md);
  transition:
    opacity var(--nd-duration-fast),
    background var(--nd-duration-fast);

  .nameRow:hover &,
  .nameRow:focus-within & {
    opacity: 0.5;
  }

  // タッチ環境は hover が無いので常に見せる
  @media (hover: none) {
    opacity: 0.5;
  }

  // hover だけだとキーボードでは「見えないボタン」に Tab することになる
  &:hover,
  &:focus-visible {
    opacity: 1 !important;
    background: var(--nd-buttonHoverBg);
  }
}

.renameRow {
  display: flex;
}

.renameInput {
  flex: 1;
  padding: 2px 6px;
  border: 1px solid var(--nd-accent);
  border-radius: var(--nd-radius-sm);
  background: var(--nd-inputBg, var(--nd-bg));
  color: var(--nd-fgHighlighted);
  font-size: var(--nd-font-lg);
  font-weight: var(--nd-weight-bold);

  &:focus {
    outline: none;
  }
}

.headerSub {
  font-size: var(--nd-font-sm);
  color: var(--nd-fg);
  opacity: 0.6;
  display: flex;
  align-items: center;
  gap: 6px;
}

.statusBadge {
  font-size: var(--nd-font-md);
  padding: 0 6px;
  border-radius: var(--nd-radius-md);
  background: color-mix(in srgb, var(--nd-success) 15%, transparent);
  color: var(--nd-success);
  line-height: 1.6;
}

.statusBadgeInactive {
  background: color-mix(in srgb, var(--nd-fg) 10%, transparent);
  color: var(--nd-fg);
  opacity: 0.5;
}

.headerDesc {
  font-size: var(--nd-font-sm);
  color: var(--nd-fg);
  opacity: 0.45;
  margin-top: 2px;
}

// --- 手元のポートへの接続 (#1293) ---
.loopbackSection {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-top: 1px solid var(--nd-divider);
}

.loopbackRow {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--nd-font-md);
}

.loopbackPort {
  flex: 1;
  min-width: 0;
}

.loopbackState {
  font-size: var(--nd-font-sm);
  opacity: 0.6;
}

.loopbackStateOn {
  color: var(--nd-accentText);
  opacity: 1;
}

.loopbackStale {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--nd-font-sm);
  color: var(--nd-warn);
}

.loopbackBtn {
  @include nd-interactive;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--nd-radius-sm);
  border: 1px solid var(--nd-divider);
  font-size: var(--nd-font-sm);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }
}

.loopbackBtnPrimary {
  background: var(--nd-accent);
  color: var(--nd-fgOnAccent);
  border-color: transparent;

  &:hover {
    background: var(--nd-accentDarken);
  }
}

// --- Config tab ---
.configPanel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-color: var(--nd-scrollbarHandle) transparent;
  scrollbar-width: thin;
  padding: 8px 10px;
  gap: 8px;
}

.configList {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.configItem {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: var(--nd-radius-sm);
  transition: background var(--nd-duration-fast);
}

.configItemCustomized {
  background: color-mix(in srgb, var(--nd-accent) 6%, transparent);
}

.configHeader {
  display: flex;
  align-items: center;
  gap: 4px;
}

.configLabel {
  font-size: var(--nd-font-md);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fgHighlighted);
}

.configResetBtn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  opacity: 0.4;
  font-size: var(--nd-font-sm);
  transition:
    opacity var(--nd-duration-fast),
    background var(--nd-duration-fast);

  &:hover {
    opacity: 1;
    background: var(--nd-buttonHoverBg);
    color: var(--nd-accentText);
  }
}

.configDesc {
  font-size: var(--nd-font-sm);
  color: var(--nd-fg);
  opacity: 0.6;
  margin: 0;
}

.configInput {
  @include input-base;
}

.resetAllBtn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  font-size: var(--nd-font-xs);
  color: var(--nd-fg);
  opacity: 0.5;
  border-radius: var(--nd-radius-sm);
  transition:
    opacity var(--nd-duration-fast),
    background var(--nd-duration-fast),
    color var(--nd-duration-fast);

  &:hover {
    opacity: 0.8;
    background: var(--nd-buttonHoverBg);
  }

  &.confirming {
    color: var(--nd-love);
    opacity: 1;
  }
}

// --- Code tab ---
.codePanel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  flex: 1;
  min-height: 0;
}

.codeEditor {
  flex: 1;
  min-width: 0;
}

.codeHint {
  font-size: var(--nd-font-sm);
  color: var(--nd-fg);
  opacity: 0.4;
  margin: 0;
}

.errorMessage {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-radius: var(--nd-radius-sm);
  background: color-mix(in srgb, var(--nd-love) 10%, transparent);
  color: var(--nd-love);
  font-size: var(--nd-font-md);
}

// --- Logs tab ---
.logsPanel {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-color: var(--nd-scrollbarHandle) transparent;
  scrollbar-width: thin;
}

.logsList {
  background: var(--nd-codeEditorBg);
  font-family: var(--nd-font-mono);
  font-size: var(--nd-font-sm);
  min-height: 100%;
}

.logLine {
  color: var(--nd-fg);
  padding: 2px 8px;
  white-space: pre-wrap;
  word-break: break-all;

  &.logError {
    color: var(--nd-love);
  }

  &.logSystem {
    opacity: 0.6;
    font-style: italic;
  }
}

.logsEmpty {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px;
  color: var(--nd-fg);
  opacity: 0.4;
  font-size: var(--nd-font-md);
}

/* Empty placeholder class for dynamic binding */
.confirming {}
</style>
