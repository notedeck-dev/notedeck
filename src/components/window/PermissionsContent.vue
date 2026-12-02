<script setup lang="ts">
import { json } from '@codemirror/lang-json'
import { type Diagnostic, linter } from '@codemirror/lint'
import JSON5 from 'json5'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import type { ApiTokenMeta, LoopbackConsentRow } from '@/bindings'
import { getCapability } from '@/capabilities/registry'
import CollapseBox from '@/components/common/CollapseBox.vue'
import EditorTabs from '@/components/common/EditorTabs.vue'
import CodeEditor from '@/components/deck/widgets/CodeEditor.vue'
import PermissionProfileEditor from '@/components/window/PermissionProfileEditor.vue'
import PermissionProfileFields from '@/components/window/PermissionProfileFields.vue'
import {
  createApiToken,
  listApiTokens,
  revokeApiToken,
} from '@/composables/httpApiServer'
import {
  useClipboardFeedback,
  writeClipboardText,
} from '@/composables/useClipboardFeedback'
import { useDoubleConfirm } from '@/composables/useDoubleConfirm'
import { useEditorTabs } from '@/composables/useEditorTabs'
import { useLoopbackConsent } from '@/composables/useLoopbackConsent'
import { useVault } from '@/composables/useVault'
import { useWindowExternalFile } from '@/composables/useWindowExternalFile'
import { i18n } from '@/i18n'
import { presetChipLabel } from '@/permissions/labels'
import {
  type ProfiledPrincipalId,
  principalActorLabel,
} from '@/permissions/principal'
import {
  AI_INSTRUCTION_KEYS,
  EXTERNAL_DEFAULT_PROFILE,
  EXTERNAL_READ_FLOOR,
  PERMISSION_KEYS,
  type PermissionKey,
  type PermissionsConfig,
  type PermissionsFileConfig,
  parseTokenScope,
  resolvePermissions,
} from '@/permissions/schema'
import {
  confirmSkipKeyParts,
  defaultPermissionsFile,
  normalizePermissionsFile,
  removeConfirmSkip,
  resolveForProfiled,
  usePermissionsConfig,
} from '@/permissions/store'
import { isExposed } from '@/settings/exposure'
import { useClientLayerStore } from '@/stores/clientLayer'
import { usePluginsStore } from '@/stores/plugins'
import { useToast } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'
import { useWidgetsStore } from '@/stores/widgets'
import { useWindowsStore } from '@/stores/windows'
import { APP_HTTP_PORT } from '@/utils/appHttpPort'

/**
 * 権限ウィンドウ (#712 §8.1)。principal-first — 「誰に」が行、「何を」が
 * 行の中身。ユーザーは説明を読まなくても「行 = 相手」と分かる。
 * 権限の保存先は permissions.json5 (capability から書き換え不能な独立ファイル)。
 */

const props = defineProps<{
  initialTab?: string
}>()

const { file: permissionsFile, save: savePermissions } = usePermissionsConfig()
const vault = useVault()
const windowsStore = useWindowsStore()
const widgetsStore = useWidgetsStore()
const pluginsStore = usePluginsStore()

// タブ (ビジュアル / permissions.json5 raw) — 他の設定ウィンドウと同じ形
// permissions.json5 を直接編集する面は開発者向け (#1034)。他の設定ウィンドウの
// code タブと同じ扱い。認可そのものはビジュアル側で読めるので、隠しても
// 「誰に何を許しているか」は見えなくならない
const editorTabs = computed(() =>
  isExposed('developer')
    ? (['visual', 'json'] as const)
    : (['visual'] as const),
)

const { tab, containerRef: editorRef } = useEditorTabs<'visual' | 'json'>(
  editorTabs,
  props.initialTab === 'json' && !isExposed('developer')
    ? 'visual'
    : ((props.initialTab as 'visual' | 'json') ?? 'visual'),
)

// ヘッダーの「OS 既定エディタで開く」ボタン対象 (DeckWindow が表示する)
useWindowExternalFile(() =>
  isExposed('developer') ? { name: 'permissions.json5' } : null,
)

onMounted(() => {
  void vault.refresh()
})

// 編集は PermissionProfileEditor が permissionsFile を直接書くので、
// ここで debounce 保存する (AI 設定と同じパターン)
let saveTimer: ReturnType<typeof setTimeout> | null = null
function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => savePermissions(), 300)
}

// --- permissions.json5 raw editor ---

const jsonLang = json()
const json5Linter = linter(
  (view) => {
    const diagnostics: Diagnostic[] = []
    const src = view.state.doc.toString()
    if (!src.trim()) return diagnostics
    try {
      JSON5.parse(src)
    } catch (e) {
      diagnostics.push({
        from: 0,
        to: src.length,
        severity: 'error',
        message:
          e instanceof Error ? e.message : i18n.ts._common.json5ParseError,
      })
    }
    return diagnostics
  },
  { delay: 400 },
)

const rawJson = ref<string>('')
const rawError = ref<string | null>(null)
const rawSaved = ref(false)
let rawSyncing = false

function formatRaw(file: PermissionsFileConfig): string {
  return `${JSON5.stringify(file, null, 2)}\n`
}

// ビジュアル編集 → raw に反映 (循環は rawSyncing で防ぐ)
watch(
  permissionsFile,
  (file) => {
    if (rawSyncing) return
    rawJson.value = formatRaw(file)
  },
  { immediate: true, deep: true },
)

let rawSaveTimer: ReturnType<typeof setTimeout> | null = null
watch(rawJson, (v) => {
  if (tab.value !== 'json') return
  if (rawSaveTimer) clearTimeout(rawSaveTimer)
  rawSaveTimer = setTimeout(() => {
    try {
      const parsed = JSON5.parse(v) as Partial<PermissionsFileConfig>
      rawSyncing = true
      permissionsFile.value = normalizePermissionsFile(parsed)
      rawSyncing = false
      rawError.value = null
      rawSaved.value = true
      savePermissions()
      setTimeout(() => {
        rawSaved.value = false
      }, 1500)
    } catch (e) {
      rawError.value =
        e instanceof Error ? e.message : i18n.ts._common.invalidJson5
    }
  }, 500)
})

// --- 手元のポートへの接続 (#1293) の一覧・取り消し ---
// 記録は Rust (loopback_consent) にあり、ここは status の写しを出すだけ。
// 一覧と取り消しは開発者モードを要求しない (一般側)
const loopbackConsent = useLoopbackConsent()
const loopbackRows = ref<LoopbackConsentRow[]>([])
async function loadLoopbackRows() {
  try {
    loopbackRows.value = await loopbackConsent.list()
  } catch {
    loopbackRows.value = []
  }
}
onMounted(() => void loadLoopbackRows())
async function revokeLoopback(pluginId: string, port: number) {
  await loopbackConsent.revoke(pluginId, port)
  await loadLoopbackRows()
}

const expanded = ref<ProfiledPrincipalId | null>(null)
function toggleRow(id: ProfiledPrincipalId) {
  expanded.value = expanded.value === id ? null : id
}

function chipFor(id: ProfiledPrincipalId): string {
  const profile: PermissionsConfig = permissionsFile.value.principals[id] ?? {
    preset: 'readonly',
    custom: {} as never,
  }
  return presetChipLabel(profile)
}

// --- 固定キー (変更できない下限 / 上限) の宣言 (#712 §3.7 / §3.8 / §5.3 / §6.1) ---

const INSTRUCTION_RULE = {
  keys: AI_INSTRUCTION_KEYS,
  get reason() {
    return i18n.ts._permissionsContent.instructionRuleReason
  },
  fixedValue: false,
} as const
const TASKS_RULE = {
  keys: ['tasks.run'],
  get reason() {
    return i18n.ts._permissionsContent.tasksRuleReason
  },
  fixedValue: false,
} as const
const EXTERNAL_FLOOR_RULE = {
  keys: EXTERNAL_READ_FLOOR,
  get reason() {
    return i18n.ts._permissionsContent.externalFloorReason
  },
  fixedValue: true,
} as const
/** トークンの scope で開けないキー: 恒久 deny に加え、外部アプリの権限で許していないもの (#1292) */
const SCOPE_DENY_RULES = [INSTRUCTION_RULE, TASKS_RULE]

const PLUGIN_DISABLED = [INSTRUCTION_RULE, TASKS_RULE]
const EXTERNAL_DISABLED = [INSTRUCTION_RULE, TASKS_RULE, EXTERNAL_FLOOR_RULE]

// --- 状態依存 chip: vault.use 実効 ON かつ開示接続 0 件 (#712 §6.3) ---

const aiVaultChip = computed(() => {
  void permissionsFile.value
  const vaultUse =
    resolveForProfiled('ai.chat')['vault.use'] ||
    resolveForProfiled('ai.heartbeat')['vault.use']
  if (!vaultUse) return false
  return !vault.connections.value.some((c) => c.exposedTo?.includes('ai'))
})
const pluginVaultChip = computed(() => {
  void permissionsFile.value
  if (!resolveForProfiled('plugin')['vault.use']) return false
  return !vault.connections.value.some((c) => c.exposedTo?.includes('plugin'))
})
const externalVaultChip = computed(() => {
  void permissionsFile.value
  if (!resolveForProfiled('external')['vault.use']) return false
  return !vault.connections.value.some((c) => c.exposedTo?.includes('external'))
})

function openConnections() {
  windowsStore.open('connections')
}

// --- 永続 API トークン (#709 — 外部アプリ行に併設 #712 §8.1) ---
// トークン (= 誰) と権限 (= 何を) が同じ場所にあることが principal 概念を
// 「触ればわかる」にする要。「read を遮断したい」の正解 (トークン失効) が
// chip の指す先すぐ下にある。

// shallowRef: scope (JsonValue) の再帰型を ref が深く展開しないように
const apiTokens = shallowRef<ApiTokenMeta[]>([])
// 一覧に出すのは外部アプリ用だけ。手元の CLI 用 (harness) は notemaid が発行・失効する
const externalTokens = computed(() =>
  apiTokens.value.filter((t) => t.kind === 'external'),
)
const newTokenName = ref('')
const createdToken = ref<{ name: string; token: string } | null>(null)
const tokenError = ref('')
const copied = ref(false)

// --- トークンの scope (#1292、GitHub の PAT 式) ---
// 既定は外部アプリの既定と同じ (Misskey read のみ)。実効権限は外部アプリの権限との
// 交差なので、外部アプリ側で許していないキーは disabled + 理由で見せ、表示値も交差
const newTokenScope = ref<PermissionsConfig>({
  preset: 'custom',
  custom: { ...EXTERNAL_DEFAULT_PROFILE.custom },
})
const showScopeEditor = ref(false)
const externalResolved = computed(() => {
  void permissionsFile.value
  return resolveForProfiled('external')
})
const scopeDisabledKeys = computed(() => {
  const ceiling = PERMISSION_KEYS.filter((k) => !externalResolved.value[k])
  return [
    ...SCOPE_DENY_RULES,
    {
      keys: ceiling as readonly PermissionKey[],
      reason: i18n.ts._permissionsContent.scopeCeilingReason,
      fixedValue: false,
    },
  ]
})
const scopeResolved = computed(() => {
  const own = resolvePermissions(newTokenScope.value)
  for (const k of PERMISSION_KEYS) own[k] = own[k] && externalResolved.value[k]
  return own
})
function scopeChipLabel(scope: unknown): string {
  const parsed = parseTokenScope(scope)
  return parsed
    ? presetChipLabel(parsed)
    : i18n.ts._permissionsContent.tokenScopeInherited
}
function tokenLastUsed(t: ApiTokenMeta): string {
  return t.lastUsedAtMs
    ? i18n.tsx._permissionsContent.tokenLastUsed({
        date: new Date(t.lastUsedAtMs).toLocaleDateString(i18n.lang),
      })
    : i18n.ts._permissionsContent.tokenNeverUsed
}

async function refreshApiTokens(): Promise<void> {
  try {
    apiTokens.value = await listApiTokens()
  } catch {
    // 非 Tauri (ブラウザ dev) では invoke 不可 — 空のまま
  }
}

async function createToken(): Promise<void> {
  const name = newTokenName.value.trim()
  if (!name) return
  tokenError.value = ''
  try {
    const created = await createApiToken(name, newTokenScope.value)
    createdToken.value = { name: created.meta.name, token: created.token }
    newTokenName.value = ''
    showScopeEditor.value = false
    await refreshApiTokens()
  } catch (e) {
    tokenError.value = e instanceof Error ? e.message : String(e)
  }
}

async function revokeToken(id: string): Promise<void> {
  tokenError.value = ''
  try {
    await revokeApiToken(id)
    await refreshApiTokens()
  } catch (e) {
    tokenError.value = e instanceof Error ? e.message : String(e)
  }
}

async function copyCreatedToken(): Promise<void> {
  if (!createdToken.value) return
  if (!(await writeClipboardText(createdToken.value.token))) {
    useToast().show(i18n.ts._common.copyFailed, 'error')
    return
  }
  copied.value = true
  setTimeout(() => {
    copied.value = false
  }, 1500)
}

// MCP (#555): 発行したトークンで外部の AI エージェントを繋ぐコマンド。表示は
// 発行直後だけ (トークン本体を含むため)。URL は内蔵 HTTP サーバーの /mcp
const MCP_URL = `http://127.0.0.1:${APP_HTTP_PORT}/mcp`
const mcpCommand = computed(() =>
  createdToken.value
    ? `claude mcp add notedeck --transport http ${MCP_URL} --header "Authorization: Bearer ${createdToken.value.token}"`
    : '',
)
const mcpCopied = ref(false)
async function copyMcpCommand(): Promise<void> {
  if (!mcpCommand.value) return
  if (!(await writeClipboardText(mcpCommand.value))) {
    useToast().show(i18n.ts._common.copyFailed, 'error')
    return
  }
  mcpCopied.value = true
  setTimeout(() => {
    mcpCopied.value = false
  }, 1500)
}

// stdio の MCP (#513): Claude Desktop など stdio が標準のクライアントは、同梱の
// notemaid を `notemaid mcp` で子プロセスにする。設定ファイルに貼る JSON を
// 同梱バイナリの実パスで組む (デスクトップだけ。パスが取れなければ出さない)
const sidecarPath = ref<string | null>(null)
async function loadSidecarPath(): Promise<void> {
  if (!useUiStore().isDesktop) return
  try {
    const clientLayer = useClientLayerStore()
    await clientLayer.refreshResident()
    sidecarPath.value = clientLayer.resident?.sidecar ?? null
  } catch {
    sidecarPath.value = null
  }
}
const mcpStdioConfig = computed(() => {
  if (!createdToken.value || !sidecarPath.value) return ''
  return JSON.stringify(
    {
      mcpServers: {
        notedeck: {
          command: sidecarPath.value,
          args: ['mcp'],
          env: { NOTEDECK_API_TOKEN: createdToken.value.token },
        },
      },
    },
    null,
    2,
  )
})
const mcpStdioCopied = ref(false)
async function copyMcpStdioConfig(): Promise<void> {
  if (!mcpStdioConfig.value) return
  if (!(await writeClipboardText(mcpStdioConfig.value))) {
    useToast().show(i18n.ts._common.copyFailed, 'error')
    return
  }
  mcpStdioCopied.value = true
  setTimeout(() => {
    mcpStdioCopied.value = false
  }, 1500)
}

function formatTokenDate(t: ApiTokenMeta): string {
  return new Date(t.createdAtMs).toLocaleDateString(i18n.lang)
}

onMounted(() => {
  refreshApiTokens()
  loadSidecarPath()
})

const ROWS: readonly {
  id: ProfiledPrincipalId
  icon: string
  label: string
  hint: string
}[] = [
  {
    id: 'ai.chat',
    icon: 'ti-robot',
    get label() {
      return i18n.ts._permissionsContent.aiChat
    },
    get hint() {
      return i18n.ts._permissionsContent.aiChatHint
    },
  },
  {
    id: 'ai.heartbeat',
    icon: 'ti-activity',
    label: 'HEARTBEAT',
    get hint() {
      return i18n.ts._permissionsContent.heartbeatHint
    },
  },
  {
    id: 'plugin',
    icon: 'ti-puzzle',
    label: 'AiScript',
    get hint() {
      return i18n.ts._permissionsContent.pluginHint
    },
  },
  {
    id: 'external',
    icon: 'ti-plug-connected',
    get label() {
      return i18n.ts._permissionsContent.external
    },
    get hint() {
      return i18n.ts._permissionsContent.externalHint
    },
  },
  {
    id: 'scratchpad',
    icon: 'ti-terminal-2',
    get label() {
      return i18n.ts._columns.aiscript
    },
    get hint() {
      return i18n.ts._permissionsContent.scratchpadHint
    },
  },
]

// スクラッチパッドは開発者向けの面 (#1034) なので行も developer 露出の下に置く。
// 露出は入口を隠すだけで、隠れている間もプロファイル (既定 readonly) は効く
const visibleRows = computed(() =>
  ROWS.filter((row) => row.id !== 'scratchpad' || isExposed('developer')),
)

function disabledFor(id: ProfiledPrincipalId) {
  if (id === 'plugin') return PLUGIN_DISABLED
  if (id === 'external') return EXTERNAL_DISABLED
  return undefined
}

// --- 「今後確認しない」の一覧・取り消し (#714) ---
// 記憶は dispatcher が confirmSkips に書く。ここは袋小路にしないための導線 —
// scope (ai.chat / plugin 個体) ごとの記憶を該当 principal 行に出して外せる。

interface ConfirmSkipEntry {
  scope: string
  capabilityId: string
  label: string
  /** 引数ごとに記憶する操作の、引数の部分 (`target=user`) */
  params: string | null
  /** plugin 行のみ: どの個体 (プラグイン / ウィジェット) の記憶か */
  owner: string | null
}

function confirmSkipEntriesFor(id: ProfiledPrincipalId): ConfirmSkipEntry[] {
  const skips = permissionsFile.value.confirmSkips
  const scopes =
    id === 'ai.chat'
      ? ['ai.chat']
      : id === 'plugin'
        ? Object.keys(skips).filter((s) => s.startsWith('plugin:'))
        : []
  return scopes.flatMap((scope) =>
    (skips[scope] ?? []).map((capabilityId) => {
      const parts = confirmSkipKeyParts(capabilityId)
      return {
        scope,
        capabilityId,
        label: getCapability(parts.capabilityId)?.label ?? parts.capabilityId,
        params: parts.params,
        owner:
          id === 'plugin'
            ? pluginOwnerLabel(scope.slice('plugin:'.length))
            : null,
      }
    }),
  )
}

/** plugin scope の個体表示名。installId ではなく配布名 (AtCoder 等) を出す。 */
function pluginOwnerLabel(pluginId: string): string | null {
  const name = pluginId.startsWith('widget:')
    ? widgetsStore.get(pluginId.slice('widget:'.length))?.name
    : pluginsStore.get(pluginId)?.name
  return principalActorLabel({ kind: 'plugin', pluginId, name })
}

// --- Actions (footer — 他の設定ウィンドウと同じ import / export / reset) ---

const {
  copied: copiedMessage,
  importFeedback: importedMessage,
  importError,
  copyToClipboard,
  readFromClipboard,
  showImported,
  showImportError,
} = useClipboardFeedback()

async function exportConfig() {
  await copyToClipboard(formatRaw(permissionsFile.value))
}

async function importConfig() {
  const text = await readFromClipboard()
  if (!text) {
    showImportError()
    return
  }
  try {
    const parsed = JSON5.parse(text) as Partial<PermissionsFileConfig>
    permissionsFile.value = normalizePermissionsFile(parsed)
    savePermissions()
    showImported()
  } catch {
    showImportError()
  }
}

const { confirming: confirmingReset, trigger: triggerReset } =
  useDoubleConfirm()
function handleReset() {
  triggerReset(() => {
    permissionsFile.value = defaultPermissionsFile()
    savePermissions()
  })
}
</script>

<template>
  <div ref="editorRef" :class="$style.wrap">
    <EditorTabs
      v-model="tab"
      :tabs="[
        { value: 'visual', icon: 'adjustments', label: i18n.ts._windows.permissions },
        ...(isExposed('developer')
          ? [{ value: 'json', icon: 'braces', label: 'permissions.json5' }]
          : []),
      ]"
    />

    <!-- ビジュアルタブ -->
    <div
      v-show="tab === 'visual'"
      :class="$style.content"
      @change="scheduleSave"
      @click="scheduleSave"
    >
      <div v-for="row in visibleRows" :key="row.id" :class="$style.principalRow">
      <button class="_button" :class="$style.rowHeader" :aria-expanded="expanded === row.id" @click="toggleRow(row.id)">
        <i :class="'ti ' + row.icon" />
        <span :class="$style.rowLabel">{{ row.label }}</span>
        <span :class="$style.chip">{{ chipFor(row.id) }}</span>
        <i
          class="ti ti-chevron-down nd-chevron"
          :class="[$style.chevron, { 'nd-chevron-closed': expanded !== row.id }]"
        />
      </button>
      <CollapseBox :open="expanded === row.id">
        <div :class="$style.rowBody">
          <p :class="$style.hint">{{ row.hint }}</p>

          <div
            v-if="(row.id === 'ai.chat' && aiVaultChip) || (row.id === 'plugin' && pluginVaultChip) || (row.id === 'external' && externalVaultChip)"
            :class="$style.stateChip"
          >
            <i class="ti ti-info-circle" />
            <span>{{ i18n.ts._permissionsContent.noExposedConnections }}</span>
            <button class="_button" :class="$style.chipAction" @click="openConnections">
              {{ i18n.ts._permissionsContent.openConnections }}
            </button>
          </div>

          <PermissionProfileEditor
            :principal-id="row.id"
            :disabled-keys="disabledFor(row.id)"
          />

          <!-- 「今後確認しない」で記憶した操作の一覧・取り消し (#714) -->
          <div
            v-if="confirmSkipEntriesFor(row.id).length > 0"
            :class="$style.tokenSection"
          >
            <div :class="$style.tokenSectionLabel">{{ i18n.ts._permissionsContent.confirmSkipTitle }}</div>
            <div :class="$style.hint">
              {{ i18n.ts._permissionsContent.confirmSkipHint }}
            </div>
            <div :class="$style.tokenList">
              <div
                v-for="entry in confirmSkipEntriesFor(row.id)"
                :key="entry.scope + '/' + entry.capabilityId"
                :class="$style.tokenRow"
              >
                <i class="ti ti-shield-check" :class="$style.tokenIcon" />
                <span :class="$style.tokenName">{{ entry.label }}</span>
                <span v-if="entry.params" :class="$style.skipOwner">{{ entry.params }}</span>
                <span v-if="entry.owner" :class="$style.skipOwner">{{ entry.owner }}</span>
                <button
                  class="_button"
                  :class="$style.tokenRevoke"
                  :title="i18n.ts._permissionsContent.revoke"
                  @click="removeConfirmSkip(entry.scope, entry.capabilityId)"
                >
                  <i class="ti ti-x" />
                </button>
              </div>
            </div>
          </div>

          <!-- AiScript 行: プラグイン単位で許可した手元のポートへの接続 (#1293) -->
          <div v-if="row.id === 'plugin' && loopbackRows.length > 0" :class="$style.tokenSection">
            <div :class="$style.tokenSectionLabel">{{ i18n.ts._permissionsContent.loopbackTitle }}</div>
            <div :class="$style.hint">
              {{ i18n.ts._permissionsContent.loopbackHint }}
            </div>
            <div :class="$style.tokenList">
              <template v-for="r in loopbackRows" :key="r.pluginId">
                <div
                  v-for="port in r.granted"
                  :key="r.pluginId + ':' + port"
                  :class="$style.tokenRow"
                >
                  <i class="ti ti-plug" :class="$style.tokenIcon" />
                  <span :class="$style.tokenName">{{ r.name }}</span>
                  <span :class="$style.skipOwner">{{ i18n.tsx._permissionsContent.loopbackPort({ port: String(port) }) }}</span>
                  <span :class="$style.tokenDate">{{ r.stale ? i18n.ts._permissionsContent.loopbackStale : i18n.ts._permissionsContent.loopbackActive }}</span>
                  <button
                    class="_button"
                    :class="$style.tokenRevoke"
                    :title="i18n.ts._permissionsContent.revoke"
                    @click="revokeLoopback(r.pluginId, port)"
                  >
                    <i class="ti ti-x" />
                  </button>
                </div>
              </template>
            </div>
          </div>

          <!-- 外部アプリ行: 永続 API トークン管理を併設 (#712 §8.1) -->
          <div v-if="row.id === 'external'" :class="$style.tokenSection">
            <div :class="$style.tokenSectionLabel">{{ i18n.ts._permissionsContent.apiTokens }}</div>
            <div :class="$style.hint">
              {{ i18n.ts._permissionsContent.apiTokensHint }}
            </div>
            <div v-if="externalTokens.length > 0" :class="$style.tokenList">
              <div v-for="t in externalTokens" :key="t.id" :class="$style.tokenRow">
                <i class="ti ti-key" :class="$style.tokenIcon" />
                <span :class="$style.tokenName">{{ t.name }}</span>
                <span :class="$style.tokenScopeChip" :title="i18n.ts._permissionsContent.tokenScopeHint">{{ scopeChipLabel(t.scope) }}</span>
                <span :class="$style.tokenDate" :title="formatTokenDate(t)">{{ tokenLastUsed(t) }}</span>
                <button
                  class="_button"
                  :class="$style.tokenRevoke"
                  :title="i18n.ts._permissionsContent.revokeToken"
                  @click="revokeToken(t.id)"
                >
                  <i class="ti ti-trash" />
                </button>
              </div>
            </div>
            <div :class="$style.tokenCreateRow">
              <input
                v-model="newTokenName"
                :class="$style.input"
                type="text"
                :placeholder="i18n.ts._permissionsContent.tokenNamePlaceholder"
                @keydown.enter="createToken"
              />
              <!-- トークンの権限 (#1292): 既定は Misskey read のみ。押すと下に編集面が開く -->
              <button
                class="_button"
                :class="[$style.tokenCreateButton, { [$style.tokenScopeToggleOpen]: showScopeEditor }]"
                :title="i18n.ts._permissionsContent.tokenScopeHint"
                @click="showScopeEditor = !showScopeEditor"
              >
                <i class="ti ti-shield-lock" />
                {{ presetChipLabel(newTokenScope) }}
                <i :class="['ti', showScopeEditor ? 'ti-chevron-up' : 'ti-chevron-down']" />
              </button>
              <button
                class="_button"
                :class="$style.tokenCreateButton"
                :disabled="!newTokenName.trim()"
                :title="newTokenName.trim() ? undefined : i18n.ts._common.inputRequiredHint"
                @click="createToken"
              >
                {{ i18n.ts._permissionsContent.issueToken }}
              </button>
            </div>
            <div v-if="showScopeEditor" :class="$style.tokenScopeEditor">
              <div :class="$style.tokenSectionLabel">{{ i18n.ts._permissionsContent.tokenScope }}</div>
              <div :class="$style.hint">{{ i18n.ts._permissionsContent.tokenScopeHint }}</div>
              <PermissionProfileFields
                v-model="newTokenScope"
                :resolved="scopeResolved"
                :disabled-keys="scopeDisabledKeys"
              />
            </div>
            <div v-if="createdToken" :class="$style.tokenCreated">
              <div :class="$style.hint">
                <i class="ti ti-alert-triangle" />
                {{ i18n.tsx._permissionsContent.createdTokenNotice({ name: createdToken.name }) }}
              </div>
              <div :class="$style.tokenValueRow">
                <code :class="$style.tokenValue">{{ createdToken.token }}</code>
                <button class="_button" :class="$style.tokenCreateButton" @click="copyCreatedToken">
                  <i class="ti ti-copy" />
                  {{ copied ? i18n.ts._common.copiedToClipboard : i18n.ts._common.copy }}
                </button>
              </div>
              <!-- MCP (#555): このトークンで Claude Code 等から NoteDeck の capability を tool として呼べる -->
              <div :class="$style.hint">{{ i18n.ts._permissionsContent.mcpHint }}</div>
              <div :class="$style.tokenValueRow">
                <code :class="$style.tokenValue">{{ mcpCommand }}</code>
                <button class="_button" :class="$style.tokenCreateButton" @click="copyMcpCommand">
                  <i class="ti ti-copy" />
                  {{ mcpCopied ? i18n.ts._common.copiedToClipboard : i18n.ts._common.copy }}
                </button>
              </div>
              <!-- stdio の MCP (#513): Claude Desktop 等の設定ファイルに貼る JSON -->
              <template v-if="mcpStdioConfig">
                <div :class="$style.hint">{{ i18n.ts._permissionsContent.mcpStdioHint }}</div>
                <div :class="$style.tokenValueRow">
                  <pre :class="[$style.tokenValue, $style.tokenConfig]">{{ mcpStdioConfig }}</pre>
                  <button class="_button" :class="$style.tokenCreateButton" @click="copyMcpStdioConfig">
                    <i class="ti ti-copy" />
                    {{ mcpStdioCopied ? i18n.ts._common.copiedToClipboard : i18n.ts._common.copy }}
                  </button>
                </div>
              </template>
            </div>
            <div v-if="tokenError" :class="$style.errorMessage">
              <i class="ti ti-alert-triangle" />
              {{ tokenError }}
            </div>
          </div>
        </div>
      </CollapseBox>
      </div>
    </div>

    <!-- permissions.json5 raw editor tab -->
    <div v-show="tab === 'json'" :class="$style.codePanel">
      <div :class="$style.codeHint">
        {{ i18n.ts._permissionsContent.codeHint }}
      </div>
      <CodeEditor
        v-model="rawJson"
        :language="jsonLang"
        :linter="json5Linter"
        :class="$style.codeEditorWrap"
        auto-height
      />
      <div :class="$style.codeStatus">
        <div v-if="rawError" :class="$style.errorMessage">
          <i class="ti ti-alert-triangle" />
          {{ rawError }}
        </div>
        <div v-else-if="rawSaved" :class="$style.codeSuccess">
          <i class="ti ti-check" />
          {{ i18n.ts._common.saved }}
        </div>
      </div>
    </div>

    <!-- Actions (footer) -->
    <div :class="$style.actions">
      <div :class="$style.actionGroup">
        <button
          class="_button"
          :class="[$style.actionBtn, $style.secondary, { [$style.feedback]: importedMessage || importError }]"
          @click="importConfig"
        >
          <i class="ti" :class="importError ? 'ti-alert-circle' : 'ti-clipboard-text'" />
          {{ importError ? i18n.ts._common.invalid : importedMessage ? i18n.ts._common.loaded : i18n.ts._common.import }}
        </button>
        <button
          class="_button"
          :class="[$style.actionBtn, $style.secondary, { [$style.feedback]: copiedMessage }]"
          @click="exportConfig"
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

<style module lang="scss">
@use '@/styles/buttons' as *;
@use '@/styles/inputs' as *;

.wrap {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.content {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.codePanel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.codeHint {
  font-size: var(--nd-font-xs);
  color: var(--nd-fg);
  opacity: 0.6;
  line-height: 1.4;
}

.codeEditorWrap {
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-sm);
  flex-shrink: 0; // .principalRow と同じ理由 (overflow: hidden との組合せ)
  overflow: hidden;
}

.codeStatus {
  min-height: 1.2em;
}

.codeSuccess {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--nd-success, var(--nd-link));
  font-size: var(--nd-font-xs);
}

.principalRow {
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-sm);
  // overflow: hidden は flex item の自動最小サイズを 0 にするため、.content が
  // 窓の max-height に達すると行が圧縮されて中身がクリップされる (スクロールも
  // 発火しない)。shrink を止めて超過分を .content の overflow-y に流す
  flex-shrink: 0;
  overflow: hidden;
}

.rowHeader {
  @include nd-interactive;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 10px 12px;
  color: var(--nd-fg);
  font-size: var(--nd-font-md);
  text-align: left;

  &:hover { background: var(--nd-buttonHoverBg); }

  > i:first-child { font-size: 16px; flex-shrink: 0; }
}

.rowLabel {
  font-weight: var(--nd-weight-bold);
}

.chip {
  padding: 1px 8px;
  border-radius: var(--nd-radius-full);
  background: var(--nd-accentedBg);
  color: var(--nd-accentText);
  font-size: var(--nd-font-sm);
  white-space: nowrap;
}

.chevron {
  margin-left: auto;
  opacity: 0.4;
}

.rowBody {
  padding: 4px 12px 12px;
  border-top: 1px solid color-mix(in srgb, var(--nd-divider) 50%, transparent);
}

.hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 6px 0 8px;
  font-size: var(--nd-font-xs);
  color: var(--nd-fg);
  opacity: 0.65;
  line-height: 1.4;
}

.stateChip {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 8px;
  font-size: var(--nd-font-xs);
  color: var(--nd-fg);
  opacity: 0.8;
}

.chipAction {
  color: var(--nd-link);
  font-size: 1em;
  text-decoration: underline;
}

.tokenSection {
  margin-top: 14px;
  padding-top: 10px;
  border-top: 1px solid color-mix(in srgb, var(--nd-divider) 50%, transparent);
}

.tokenSectionLabel {
  font-size: var(--nd-font-sm);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fg);
  margin-bottom: 4px;
}

.tokenList {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
}

.tokenRow {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-sm);
  font-size: var(--nd-font-sm);
}

.tokenIcon {
  opacity: 0.6;
}

.tokenName {
  flex: 1;
  color: var(--nd-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tokenDate {
  color: var(--nd-fg);
  opacity: 0.5;
  font-size: var(--nd-font-body);
  white-space: nowrap;
}

.tokenScopeChip {
  flex-shrink: 0;
  max-width: 40%;
  padding: 1px 6px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  opacity: 0.7;
  font-size: var(--nd-font-2xs);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tokenScopeToggleOpen {
  background: var(--nd-buttonHoverBg);
}

.tokenScopeEditor {
  margin-top: 8px;
  padding: 8px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-sm);
}

.skipOwner {
  color: var(--nd-fg);
  opacity: 0.5;
  font-size: var(--nd-font-body);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 40%;
}

.tokenRevoke {
  @include nd-interactive;
  color: var(--nd-love);
  padding: 2px 4px;

  &:hover { opacity: 0.8; }
}

.tokenCreateRow {
  display: flex;
  gap: 6px;
}

.input {
  @include input-base;
  flex: 1;
  font-size: var(--nd-font-sm);
}

.tokenCreateButton {
  @include nd-interactive;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 6px 12px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  font-size: var(--nd-font-sm);

  &:hover:not(:disabled) { background: var(--nd-buttonHoverBg); }
  &:disabled { opacity: var(--nd-disabled-opacity); }
}

.tokenCreated {
  margin-top: 8px;
}

.tokenValueRow {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
}

.tokenValue {
  flex: 1;
  padding: 6px 8px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-sm);
  background: var(--nd-bg);
  font-size: var(--nd-font-xs);
  overflow-x: auto;
  white-space: nowrap;
}

/* 複数行の設定 JSON (stdio の MCP)。改行を保ち、横は流す */
.tokenConfig {
  margin: 0;
  white-space: pre;
  font-family: var(--nd-font-mono, monospace);
}

.errorMessage {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
  color: var(--nd-love);
  font-size: var(--nd-font-xs);
}

// --- Actions (footer) ---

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
