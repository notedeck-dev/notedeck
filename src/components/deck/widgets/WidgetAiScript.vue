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
import AccountAvatar from '@/components/common/AccountAvatar.vue'
import AiScriptDialog from '@/components/common/AiScriptDialog.vue'
import CollapseBox from '@/components/common/CollapseBox.vue'
import { usePortal } from '@/composables/usePortal'
import { i18n } from '@/i18n'
import { useToast } from '@/stores/toast'
import { proxyThumbUrl } from '@/utils/mediaProxy'
import { readSafeMode } from '@/utils/safeMode'

const MkPostForm = defineAsyncComponent(
  () => import('@/components/common/MkPostForm.vue'),
)

import {
  legacyWidgetStoragePrefix,
  widgetStoragePrefix,
} from '@/services/widgetPlacement'
import {
  accountScopeKey,
  getAccountAvatarUrl,
  getAccountLabel,
  useAccountsStore,
} from '@/stores/accounts'
import { useAiScriptLogsStore } from '@/stores/aiscriptLogs'
import { useWidgetsStore, type WidgetItem } from '@/stores/widgets'
import { useWindowsStore } from '@/stores/windows'
import { isWindowExposed } from '@/windows/exposure'
import type { PostFormRequest } from './AiScriptUiRenderer.vue'
import AiScriptUiRenderer from './AiScriptUiRenderer.vue'

const props = defineProps<{
  widget: WidgetItem
  columnId: string
  /** 配置の実行アカウント (配置の指定 → カラムの順で親が解いた値) */
  accountId: string | null
  isSidebar?: boolean
}>()

const emit = defineEmits<{
  remove: []
  'drag-start': [event: PointerEvent]
}>()

const widgetsStore = useWidgetsStore()

const displayName = computed(() => {
  const name = props.widget.name?.trim()
  if (!name || /^Widget [0-9a-z]{4,}$/i.test(name)) return 'AiScript'
  return name
})
const accountsStore = useAccountsStore()
const serverUrl = computed(() => {
  if (!props.accountId) return ''
  const account = accountsStore.accounts.find((a) => a.id === props.accountId)
  return account ? `https://${account.host}` : ''
})
const ownAccount = computed(() =>
  props.accountId
    ? accountsStore.accounts.find((a) => a.id === props.accountId)
    : undefined,
)
/**
 * Mk:save の名前空間は実行アカウントで分ける (#1202 決定 (h))。アカウントが
 * 決まらない配置は旧来の鍵。名前空間化の前の状態は Mk:load の fallback で読む
 */
const storagePrefix = computed(() =>
  widgetStoragePrefix(
    props.widget.id,
    ownAccount.value ? accountScopeKey(ownAccount.value) : undefined,
  ),
)
// src の正本は widgetsStore (widget-edit window / AI 経由で更新される)。
const code = computed(() => props.widget.content ?? '')
const uiComponents = ref<UiComponent[]>([])
const output = ref<{ text: string; isError: boolean }[]>([])
// interpreter を 1 回のエラーで止めない (#1294) ので、失敗し続ける Async:interval
// がエラー行を積み続ける。上限を超えた分は古い行から捨てる (#987 の不変条件)
const MAX_OUTPUT_LINES = 200
function pushOutput(line: { text: string; isError: boolean }) {
  output.value.push(line)
  if (output.value.length > MAX_OUTPUT_LINES) {
    output.value.splice(0, output.value.length - MAX_OUTPUT_LINES)
  }
}
const outputOpen = ref(false)
const error = ref<string | null>(null)
const running = ref(false)
const interpreter = ref<Interpreter | null>(null)
const { show: showToast } = useToast()
const dialogRef = ref<InstanceType<typeof AiScriptDialog> | null>(null)
let currentSandbox: AiScriptSandbox | null = null

const postFormPortalRef = useTemplateRef<HTMLElement>('postFormPortalRef')
usePortal(postFormPortalRef)

const showPostForm = ref(false)
const postFormData = ref<PostFormRequest>({})

function handlePost(form: PostFormRequest) {
  if (!props.accountId) return
  postFormData.value = form
  showPostForm.value = true
}

function closePostForm() {
  showPostForm.value = false
  postFormData.value = {}
}

// コード編集は widget-edit ウィンドウで行う (#765)
const windowsStore = useWindowsStore()
function openEditor() {
  windowsStore.open('widget-edit', {
    widgetId: props.widget.id,
    accountId: props.accountId,
  })
}

// 走っているインタプリタ (＝Async:interval などのタイマー) を止め、
// Nd:* で登録したコマンド/購読も解放する。再実行前とアンマウント時に呼ぶ。
function stop() {
  interpreter.value = null
  currentSandbox?.dispose()
  currentSandbox = null
}

onBeforeUnmount(() => {
  stop()
  widgetsStore.unregisterMounted(props.widget.id)
})

// AI 経由の widgets.update (#744): 新しい src で再実行する。
watch(
  () => widgetsStore.rerunSignal(props.widget.id),
  (sig, prev) => {
    if (sig <= (prev ?? 0)) return
    run()
  },
)

async function run() {
  if (running.value) return
  // セーフモード (#794) — ウィジェットも AiScript なのでプラグインと同格に止める。
  // 自動実行 / 再実行シグナル / 手動実行が全部ここを通る。
  // 無言の空白にせず理由を出す (silent no-op はユーザーが原因を追えない)
  if (readSafeMode()) {
    error.value = i18n.ts._widgetAiScript.safeModeBlocked
    return
  }
  running.value = true
  error.value = null
  uiComponents.value = []
  output.value = []

  const runLog = useAiScriptLogsStore().beginRun(
    'widget',
    props.widget.id,
    props.widget.name,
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

  // 再実行時は前のインタプリタ (残った Async:interval 等) を確実に止める。
  stop()
  const sandbox = createAiScriptSandbox({
    // ウィジェットも MisStore 由来の第三者コードになり得るため plugin と同格
    principal: {
      kind: 'plugin',
      pluginId: `widget:${props.widget.id}`,
      name: props.widget.name,
    },
    storeId: props.widget.store?.id,
    accountId: props.accountId,
    storagePrefix: storagePrefix.value,
    legacyStoragePrefix: legacyWidgetStoragePrefix(props.widget.id),
    globals: {
      THIS_ID: props.widget.id,
      THIS_URL: '',
      USER_ID:
        accountsStore.accounts.find((a) => a.id === props.accountId)?.userId ??
        '',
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
        // 描き直せた = 立ち直った。前の tick の失敗の帯を残すと、直ったのに
        // 壊れて見える (帯は再実行するまで消えなかった、#1255)
        error.value = null
      },
    },
    io: {
      onOutput: (text) => {
        pushOutput({ text, isError: false })
        runLog.print(text)
      },
      onError: (err) => {
        error.value = err.message
        pushOutput({ text: err.message, isError: true })
        runLog.error(err.message)
      },
      onNotice: (text) => runLog.system(text),
    },
    // ウィジェットもプラグインと同じく長寿命の interpreter 1 つに Async:interval /
    // Ui の handler を登録する構造。共通値の abortOnError: true だと Nd:http の
    // 通信断など handler の 1 回の throw (AiScript には try/catch が無い) で
    // interpreter ごと止まり、以後の tick も「更新」ボタンも死ぬ (#1294)。
    // エラーは従来どおり onError でログと表示に出す
    abortOnError: false,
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

// autoRun=true な widget は mount のたびに自動実行する。
// (フラグを下げない: カラム再表示・ナビバートグル・他カラム参照のたびに UI を出すため)
onMounted(() => {
  widgetsStore.registerMounted(props.widget.id)
  if (props.widget.extra.autoRun && code.value) {
    run()
  }
})
</script>

<template>
  <div :class="$style.widgetApp">
    <div :class="$style.widgetHeader">
      <span :class="$style.widgetLabel" :title="displayName">
        <!-- ウィジェット固有の実行アカウント (#1018)。全アカウントのカラムでは
             ウィジェットごとに動く先が違うので、ここに出さないと見分けが付かない。
             ラベルと同じ塊に入れる — 外に出すと余白を挟んで右のボタン群まで
             流れていく -->
        <AccountAvatar
          v-if="ownAccount"
          :src="getAccountAvatarUrl(ownAccount)"
          :host="ownAccount.host"
          :size="18"
          show-server
          :title="getAccountLabel(ownAccount)"
        />
        <i class="ti ti-layout-dashboard" />
        <span :class="$style.widgetLabelText">{{ displayName }}</span>
      </span>
      <div :class="$style.headerActions">
        <button
          v-if="isWindowExposed('widget-edit')"
          :class="$style.toolBtn"
          :title="i18n.ts._widgetAiScript.editCode"
          @click="openEditor"
        >
          <i class="ti ti-code" />
        </button>
        <button
          :class="[$style.toolBtn, $style.run]"
          :disabled="running"
          :title="running ? i18n.ts._widgetAiScript.running : i18n.ts._common.run"
          @click="run"
        >
          <i class="ti ti-player-play" />
        </button>
      </div>
      <div
        :class="$style.dragHandle"
        :title="i18n.ts._widgetAiScript.dragToReorder"
        @pointerdown="emit('drag-start', $event)"
      >
        <i class="ti ti-grip-vertical" />
      </div>
      <button
        :class="$style.widgetRemove"
        :title="isSidebar ? i18n.ts._widgetAiScript.removeFromSidebar : i18n.ts._widgetAiScript.removeFromColumn"
        @click="emit('remove')"
      >
        <i class="ti ti-circle-minus" />
      </button>
    </div>

    <div :class="$style.widgetBody">
      <AiScriptDialog ref="dialogRef" />

      <div v-if="error" :class="$style.appError">{{ error }}</div>

      <AiScriptUiRenderer
        v-if="uiComponents.length"
        :components="uiComponents"
        :interpreter="(interpreter as Interpreter | null)"
        :server-url="serverUrl"
        @post="handlePost"
      />

      <div v-if="output.length" :class="$style.outputPanel">
        <button
          class="_button"
          :class="$style.outputSummary"
          :aria-expanded="outputOpen"
          @click="outputOpen = !outputOpen"
        >
          <i class="ti ti-chevron-down nd-chevron" :class="{ 'nd-chevron-closed': !outputOpen }" />
          {{ i18n.tsx._widgetAiScript.outputCount({ n: output.length }) }}
        </button>
        <CollapseBox :open="outputOpen">
          <div
            v-for="(line, i) in output"
            :key="i"
            :class="[$style.outputLine, { [$style.error]: line.isError }]"
          >
            {{ line.text }}
          </div>
        </CollapseBox>
      </div>
    </div>
  </div>

  <div v-if="showPostForm && props.accountId" ref="postFormPortalRef">
    <MkPostForm
      :account-id="props.accountId"
      :initial-text="postFormData.text"
      :initial-cw="postFormData.cw"
      :initial-visibility="postFormData.visibility"
      :initial-local-only="postFormData.localOnly"
      @close="closePostForm"
      @posted="closePostForm"
    />
  </div>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;

.widgetApp {
  display: flex;
  flex-direction: column;
}

.widgetHeader {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--nd-divider);
  font-size: var(--nd-font-md);
  background: var(--nd-panelHeaderBg);
  color: var(--nd-panelHeaderFg);
}

.widgetLabel {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-right: auto;
  min-width: 0;
  font-weight: var(--nd-weight-medium);
  opacity: 0.8;
}

.widgetLabelText {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}


.headerActions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.widgetRemove {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  background: none;
  color: var(--nd-fg);
  cursor: pointer;
  border-radius: var(--nd-radius-sm);
  opacity: var(--nd-icon-opacity-dim);
  transition: opacity var(--nd-duration-base), background var(--nd-duration-base);

  &:hover {
    opacity: 1;
    color: var(--nd-love);
    background: var(--nd-love-subtle);
  }

  @include touch-target(24px, 2px);
}

.dragHandle {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 24px;
  color: var(--nd-fg);
  border-radius: var(--nd-radius-sm);
  cursor: grab;
  opacity: 0.35;
  touch-action: none;
  transition: opacity var(--nd-duration-base), background var(--nd-duration-base);

  &:hover {
    opacity: 0.85;
    background: var(--nd-buttonHoverBg);
  }

  &:active {
    cursor: grabbing;
  }
}

.widgetBody {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
}

.toolBtn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: var(--nd-radius-sm);
  background: var(--nd-buttonBg);
  color: var(--nd-fg);
  cursor: pointer;
  font-size: var(--nd-font-md);
  opacity: var(--nd-icon-opacity);
  transition: opacity var(--nd-duration-base), background var(--nd-duration-base);

  &:hover {
    opacity: 1;
    background: var(--nd-buttonHoverBg);
  }

  &.run {
    background: var(--nd-accent);
    color: var(--nd-fgOnAccent);
    opacity: 1;

    &:hover:not(:disabled) {
      background: var(--nd-accentDarken);
    }

    &:disabled {
      opacity: var(--nd-disabled-opacity);
      cursor: not-allowed;
    }
  }

  @include touch-target(24px, 2px);
}

.appError {
  padding: 6px 8px;
  border-radius: var(--nd-radius-sm);
  background: var(--nd-love-subtle);
  color: var(--nd-love);
  font-size: var(--nd-font-sm);
  white-space: pre-wrap;
}

// Keep for dynamic binding
.run {}

.outputPanel {
  padding: 6px 10px;
  border-radius: var(--nd-radius-sm);
  background: var(--nd-bg);
  font-family: var(--nd-font-mono);
  font-size: var(--nd-font-sm);
  line-height: 1.6;
  max-height: 200px;
  overflow-y: auto;
}

.outputSummary {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  cursor: pointer;
  opacity: 0.6;
  font-size: var(--nd-font-body);
  user-select: none;
}

.outputLine {
  white-space: pre-wrap;
  word-break: break-all;

  &.error {
    color: var(--nd-love);
  }
}

// Keep for dynamic binding
.error {}
</style>
