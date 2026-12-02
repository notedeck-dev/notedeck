<script setup lang="ts">
import { type Ast, type Interpreter, Parser } from '@syuilo/aiscript'
import {
  computed,
  defineAsyncComponent,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from 'vue'
import { type AiScriptSandbox, createAiScriptSandbox } from '@/aiscript/sandbox'
import { sanitizeCode } from '@/aiscript/sanitize'
import type { UiComponent } from '@/aiscript/ui'
import AiScriptDialog from '@/components/common/AiScriptDialog.vue'
import CollapseBox from '@/components/common/CollapseBox.vue'
import EditorTabs from '@/components/common/EditorTabs.vue'
import AiScriptEditor from '@/components/deck/widgets/AiScriptEditor.vue'
import AiScriptUiRenderer, {
  type PostFormRequest,
} from '@/components/deck/widgets/AiScriptUiRenderer.vue'
import type {
  EditorAction,
  EditorActionStatus,
} from '@/components/window/EditorActionBar.vue'
import EditorActionBar from '@/components/window/EditorActionBar.vue'
import {
  historyBasename,
  openEditHistoryWindow,
} from '@/composables/useEditHistoryWindow'
import { useEditorTabs } from '@/composables/useEditorTabs'
import { useExternalEditSync } from '@/composables/useExternalEditSync'
import { usePortal } from '@/composables/usePortal'
import { useWindowEditAction } from '@/composables/useWindowEditAction'
import { i18n } from '@/i18n'
import { readOnlyReason } from '@/services/sidecarFileCollection'
import {
  legacyWidgetStoragePrefix,
  widgetStoragePrefix,
} from '@/services/widgetPlacement'
import { isExposed } from '@/settings/exposure'
import { accountScopeKey, useAccountsStore } from '@/stores/accounts'
import { useAiScriptLogsStore } from '@/stores/aiscriptLogs'
import { useToast } from '@/stores/toast'
import { useWidgetsStore } from '@/stores/widgets'
import { isProxiable, proxyCssUrl } from '@/utils/mediaProxy'

const MkPostForm = defineAsyncComponent(
  () => import('@/components/common/MkPostForm.vue'),
)

const props = defineProps<{
  widgetId: string
  accountId?: string | null
}>()

defineEmits<{
  close: []
}>()

const widgetsStore = useWidgetsStore()
widgetsStore.ensureLoaded()
const accountsStore = useAccountsStore()
const { show: showToast } = useToast()

const widget = computed(() => widgetsStore.get(props.widgetId))

const activeAccountId = computed(() => props.accountId ?? null)
const activeAccount = computed(() => {
  const id = activeAccountId.value
  return id ? accountsStore.accounts.find((acc) => acc.id === id) : undefined
})
const serverUrl = computed(() =>
  activeAccount.value ? `https://${activeAccount.value.host}` : '',
)

const code = ref(widget.value?.content ?? '')

// debounce save (= WidgetAiScript と同じ仕組み)
let saveTimer: ReturnType<typeof setTimeout> | null = null
const dirty = ref(false)
const saved = ref(false)

async function commitSave(src: string) {
  if (!widget.value) return
  if (!(await widgetsStore.update(widget.value.id, { content: src }))) {
    // 読取専用 (ソース欠損) は保存されない。「保存しました」を出さない (#1111)
    showToast(readOnlyReason(), 'warning')
    return
  }
  dirty.value = false
  saved.value = true
  setTimeout(() => {
    saved.value = false
  }, 1500)
}

function flushPendingSave() {
  if (saveTimer && widget.value) {
    clearTimeout(saveTimer)
    saveTimer = null
    void commitSave(code.value)
  }
}
watch(code, (val) => {
  if (!widget.value) return
  if (isSyncing()) return
  dirty.value = true
  saved.value = false
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    void commitSave(val)
  }, 500)
})
onBeforeUnmount(flushPendingSave)

/**
 * 外部からの src 変更 (履歴からの revert / AI 編集 / 外部エディタ) を編集
 * バッファへ取り込む。無いと表示が開いた瞬間のままで、次の打鍵で古い内容が
 * 書き戻される。規則は useExternalEditSync 側にある。
 */
const { isSyncing } = useExternalEditSync<string>({
  source: () => widget.value?.content,
  current: () => code.value,
  isDirty: () => dirty.value,
  apply: (src) => {
    code.value = src
  },
})

/**
 * 自動保存の状態。デバウンス保存なので「いま保存されているか」が
 * 見えないと不安になる。明示保存ボタンは同じバーの右端に置く。
 */
/** AI が過去に何を変えたかを diff で追う (#981)。 */
function openHistory() {
  const w = widget.value
  if (!w) return
  openEditHistoryWindow({
    kind: 'widget',
    basename: historyBasename(w.fileBase, w.name, w.id),
    itemId: w.id,
    name: w.name,
  })
}

// 履歴は開発者向けの面 (#1034)。入口だけ隠す
const historyActions = computed<EditorAction[]>(() =>
  isExposed('developer')
    ? [
        {
          key: 'history',
          label: i18n.ts._common.history,
          icon: 'history',
        },
      ]
    : [],
)

const barStatus = computed<EditorActionStatus | null>(() => {
  if (saved.value)
    return { text: i18n.ts._common.saved, icon: 'check', tone: 'ok' }
  if (dirty.value)
    return { text: i18n.ts._widgetEditContent.unsaved, icon: 'pencil' }
  return null
})

// --- Tabs ---
const tabs = ['code', 'visual'] as const
const { tab, containerRef } = useEditorTabs(tabs, 'code')
const tabDefs = computed(() => [
  { value: 'code', icon: 'code', label: i18n.ts._common.code },
  { value: 'visual', icon: 'eye', label: i18n.ts._common.visual },
])

// --- Run ---
const interpreter = ref<Interpreter | null>(null)
const uiComponents = ref<UiComponent[]>([])
const output = ref<{ text: string; isError: boolean }[]>([])
const outputOpen = ref(false)
const error = ref<string | null>(null)
const running = ref(false)
const dialogRef = ref<InstanceType<typeof AiScriptDialog> | null>(null)
let currentSandbox: AiScriptSandbox | null = null

const postFormPortalRef = useTemplateRef<HTMLElement>('postFormPortalRef')
usePortal(postFormPortalRef)
const showPostForm = ref(false)
const postFormData = ref<PostFormRequest>({})

function handlePost(form: PostFormRequest) {
  if (!activeAccountId.value) return
  postFormData.value = form
  showPostForm.value = true
}

function closePostForm() {
  showPostForm.value = false
  postFormData.value = {}
}

async function run() {
  if (running.value || !widget.value) return
  flushPendingSave()
  running.value = true
  error.value = null
  uiComponents.value = []
  output.value = []
  tab.value = 'visual'

  const runLog = useAiScriptLogsStore().beginRun(
    'widget',
    props.widgetId,
    widget.value.name,
  )

  const parser = new Parser()
  let ast: Ast.Node[]
  try {
    ast = parser.parse(sanitizeCode(code.value))
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    runLog.system(`parse error: ${error.value}`)
    running.value = false
    return
  }

  currentSandbox?.dispose()
  const sandbox = createAiScriptSandbox({
    // 編集プレビューも実行するコードは同一なので widget と同じ principal
    principal: {
      kind: 'plugin',
      pluginId: `widget:${props.widgetId}`,
      name: widget.value.name,
    },
    storeId: widget.value.store?.id,
    accountId: activeAccountId.value,
    // 編集プレビューも配置と同じ名前空間 (実行アカウント) で Mk:save を見る
    storagePrefix: widgetStoragePrefix(
      widget.value.id,
      activeAccount.value ? accountScopeKey(activeAccount.value) : undefined,
    ),
    legacyStoragePrefix: legacyWidgetStoragePrefix(widget.value.id),
    globals: {
      THIS_ID: widget.value.id,
      THIS_URL: '',
      USER_ID:
        accountsStore.accounts.find((a) => a.id === activeAccountId.value)
          ?.userId ?? '',
      USER_NAME: '',
      USER_USERNAME: '',
      LOCALE: i18n.lang,
      SERVER_URL: serverUrl.value,
    },
    onDialog: (title, text, type) =>
      dialogRef.value?.showDialog(title, text, type) ?? Promise.resolve(),
    onConfirm: (title, text) =>
      dialogRef.value?.showConfirm(title, text) ?? Promise.resolve(false),
    onToast: (text, type) => showToast(text, type),
    ui: {
      onRender: (components) => {
        uiComponents.value = components
      },
    },
    io: {
      onOutput: (text) => {
        output.value.push({ text, isError: false })
        runLog.print(text)
      },
      onError: (err) => {
        error.value = err.message
        output.value.push({ text: err.message, isError: true })
        runLog.error(err.message)
      },
      onNotice: (text) => runLog.system(text),
    },
  })
  currentSandbox = sandbox
  interpreter.value = sandbox.interpreter

  try {
    await sandbox.exec(ast)
    runLog.system('run completed')
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    runLog.system(`run aborted: ${error.value}`)
  }

  running.value = false
}

onBeforeUnmount(() => {
  currentSandbox?.dispose()
})

onMounted(() => {
  if (widget.value?.extra.autoRun && code.value) run()
})

// --- Window header の「実行」ボタン (= editAction として登録) ---
useWindowEditAction(() =>
  widget.value
    ? {
        onClick: () => run(),
        title: i18n.ts._common.run,
        icon: 'player-play',
        disabled: running.value,
      }
    : null,
)

// --- Rename ---
const isRenaming = ref(false)
const renamingValue = ref('')
function startRename() {
  if (!widget.value) return
  renamingValue.value = widget.value.name
  isRenaming.value = true
}
async function commitRename() {
  if (!widget.value) return
  const v = renamingValue.value.trim()
  isRenaming.value = false
  if (v && v !== widget.value.name) {
    if (!(await widgetsStore.update(widget.value.id, { name: v }))) {
      showToast(readOnlyReason(), 'warning')
    }
  }
}
function cancelRename() {
  isRenaming.value = false
}

function toggleAutoRun() {
  if (!widget.value) return
  void widgetsStore.setAutoRun(widget.value.id, !widget.value.extra.autoRun)
}
</script>

<template>
  <div ref="containerRef" :class="$style.root">
    <!-- Header (= PluginsContent と同型) -->
    <div v-if="widget" :class="$style.header">
      <div :class="$style.headerIcon">
        <span
          v-if="isProxiable(widget.iconUrl)"
          :class="$style.headerIconImg"
          :style="{ '--icon-url': proxyCssUrl(widget.iconUrl, 48) }"
          aria-hidden="true"
        />
        <i v-else class="ti ti-layout-dashboard" />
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
          <span :class="$style.headerName">{{ widget.name }}</span>
          <button class="_button" :class="$style.renameBtn" :title="i18n.ts._common.rename" @click="startRename">
            <i class="ti ti-edit" />
          </button>
        </div>
        <div :class="$style.headerSub">
          <span v-if="widget.store" :class="$style.statusBadge">{{ i18n.ts._common.store }}</span>
          <span v-else :class="[$style.statusBadge, $style.statusBadgeLocal]">{{ i18n.ts._common.local }}</span>
          <button
            class="_button"
            :class="[$style.autoRunBtn, widget.extra.autoRun && $style.autoRunBtnActive]"
            :title="widget.extra.autoRun ? i18n.ts._widgetEditContent.autoRunOnTitle : i18n.ts._widgetEditContent.autoRunOffTitle"
            @click="toggleAutoRun"
          >
            <i :class="widget.extra.autoRun ? 'ti ti-clock-play' : 'ti ti-clock-off'" />
            <span>{{ widget.extra.autoRun ? i18n.ts._widgetEditContent.autoRunOn : i18n.ts._widgetEditContent.autoRunOff }}</span>
          </button>
        </div>
      </div>
    </div>
    <div v-else :class="$style.notFound">
      <i class="ti ti-alert-circle" />
      {{ i18n.ts._widgetEditContent.notFound }}
    </div>

    <EditorTabs v-if="widget" v-model="tab" :tabs="tabDefs" />

    <AiScriptDialog ref="dialogRef" />

    <div v-if="widget" :class="$style.tabBody">
      <template v-if="tab === 'code'">
        <AiScriptEditor v-model="code" placeholder="AiScript App code..." :class="$style.codeEditor" />
      </template>
      <template v-else>
        <div v-if="error" :class="$style.appError">{{ error }}</div>
        <AiScriptUiRenderer
          v-if="uiComponents.length"
          :components="uiComponents"
          :interpreter="(interpreter as Interpreter | null)"
          :server-url="serverUrl"
          @post="handlePost"
        />
        <div v-else-if="!error" :class="$style.visualEmpty">
          <i class="ti ti-player-play" :class="$style.visualEmptyIcon" />
          <span>{{ i18n.ts._widgetEditContent.runHint }}</span>
        </div>
        <div v-if="output.length" :class="$style.outputPanel">
          <button
            class="_button"
            :class="$style.outputSummary"
            :aria-expanded="outputOpen"
            @click="outputOpen = !outputOpen"
          >
            <i class="ti ti-chevron-down nd-chevron" :class="{ 'nd-chevron-closed': !outputOpen }" />
            {{ i18n.tsx._widgetEditContent.output({ n: output.length }) }}
          </button>
          <CollapseBox :open="outputOpen">
            <div
              v-for="(line, i) in output"
              :key="i"
              :class="[$style.outputLine, { [$style.outputError]: line.isError }]"
            >
              {{ line.text }}
            </div>
          </CollapseBox>
        </div>
      </template>
    </div>

    <EditorActionBar
      v-if="widget"
      :status="barStatus"
      :actions="historyActions"
      :primary="{
        key: 'save',
        label: i18n.ts._common.save,
        icon: 'device-floppy',
        disabled: !dirty,
      }"
      @action="(key) => (key === 'history' ? openHistory() : flushPendingSave())"
    />

    <div v-if="showPostForm && activeAccountId" ref="postFormPortalRef">
      <MkPostForm
        :account-id="activeAccountId"
        :initial-text="postFormData.text"
        :initial-cw="postFormData.cw"
        :initial-visibility="postFormData.visibility"
        :initial-local-only="postFormData.localOnly"
        @close="closePostForm"
        @posted="closePostForm"
      />
    </div>
  </div>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;

.root {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  background: var(--nd-panel);
  color: var(--nd-fg);
}

.notFound {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 60px 20px;
  color: var(--nd-fg);
  opacity: 0.5;
  font-size: 13px;
}

// --- Header (PluginsContent 模倣) ---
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

  @include touch-target(22px, 3px);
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
  background: color-mix(in srgb, var(--nd-accent) 15%, transparent);
  color: var(--nd-accentText);
  line-height: 1.6;
}

.statusBadgeLocal {
  background: color-mix(in srgb, var(--nd-fg) 12%, transparent);
  color: var(--nd-fg);
  opacity: 0.85;
}

.autoRunBtn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
  height: 18px;
  border-radius: var(--nd-radius-md);
  border: 1px solid var(--nd-divider);
  background: transparent;
  color: var(--nd-fg);
  font-size: var(--nd-font-md);
  opacity: 0.7;
  transition: opacity var(--nd-duration-fast), background var(--nd-duration-fast);

  &:hover {
    opacity: 1;
    background: var(--nd-buttonHoverBg);
  }
}

.autoRunBtnActive {
  opacity: 1;
  border-color: var(--nd-accent);
  color: var(--nd-accentText);
  background: color-mix(in srgb, var(--nd-accent) 10%, transparent);
}

// --- Body ---
.tabBody {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.codeEditor {
  flex: 1;
  min-width: 0;
}

.appError {
  margin: 8px 12px;
  padding: 8px 10px;
  border-radius: var(--nd-radius-xs);
  background: color-mix(in srgb, var(--nd-love) 10%, transparent);
  color: var(--nd-love);
  font-size: 12px;
  white-space: pre-wrap;
}

.visualEmpty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 60px 20px;
  color: var(--nd-fg);
  opacity: 0.45;
  font-size: 12px;
  text-align: center;
}

.visualEmptyIcon {
  font-size: 28px;
  opacity: 0.4;
}

.outputPanel {
  margin: 8px 12px;
  padding: 6px 8px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-xs);
  background: var(--nd-bg);
  font-size: 11px;
}

.outputSummary {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  cursor: pointer;
  opacity: 0.7;
}

.outputLine {
  font-family: var(--nd-font-mono);
  white-space: pre-wrap;
  padding: 2px 4px;
}

.outputError {
  color: var(--nd-love);
}
</style>
