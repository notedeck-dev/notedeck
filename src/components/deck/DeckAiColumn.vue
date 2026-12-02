<script setup lang="ts">
import {
  computed,
  nextTick,
  onUnmounted,
  ref,
  useTemplateRef,
  watch,
} from 'vue'
import type { CapabilityId } from '@/capabilities/declarations.generated'
import { CAPABILITY_DECLARATIONS } from '@/capabilities/declarations.generated'
import { dispatchCapability } from '@/capabilities/dispatcher'
import AppTime from '@/components/common/AppTime.vue'
import CollapseBox from '@/components/common/CollapseBox.vue'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import type { AiIntent, ChatMessage } from '@/composables/useAiChat'
import {
  normalizeGenerationConfig,
  resolveAiConnection,
  useAiConfig,
} from '@/composables/useAiConfig'
import { useAiConversation } from '@/composables/useAiConversation'
import { useAiHarnesses } from '@/composables/useAiHarnesses'
import {
  buildAiContextBlock,
  projectRecentConversation,
  projectVisibleItems,
} from '@/composables/useAiSystemContext'
import { isAiTurnRunning, useAiTurn } from '@/composables/useAiTurn'
import { useBootstrapPending } from '@/composables/useAiWorkspace'
import { useColumnSetup } from '@/composables/useColumnSetup'
import { isSlashCommand, runSlashCommand } from '@/composables/useSlashCommand'
import { useTutorialStore } from '@/composables/useTutorial'
import { describeAuthType, useVault } from '@/composables/useVault'
import { i18n } from '@/i18n'
import { nativeField } from '@/i18n/native'
import { describeToolUse } from '@/services/aiToolSummary'
import { turnIdOf } from '@/services/aiTurnIds'
import { createRenderCache } from '@/services/renderCache'
import { isTimestampTitle } from '@/services/sessionTitle'
import { useAccountsStore } from '@/stores/accounts'
import { type AiSessionMeta, useAiSessionsStore } from '@/stores/aiSessions'
import { useConfirm } from '@/stores/confirm'
import {
  type DeckColumn,
  TIMELINE_LIKE_COLUMN_TYPES,
  useDeckStore,
} from '@/stores/deck'
import { usePrompt } from '@/stores/prompt'
import { useSkillsStore } from '@/stores/skills'
import { useToast } from '@/stores/toast'
import { useUiStateStore } from '@/stores/uiState'
import { useWindowsStore } from '@/stores/windows'
import { generateSessionTitle, timestampTitle } from '@/utils/aiSessionTitle'
import { highlightCode, highlightRevision } from '@/utils/highlight'
import { resolveIdentity } from '@/utils/identity'
import { isImeComposing } from '@/utils/ime'
import { isProxiable, proxyCssUrl } from '@/utils/mediaProxy'
import { smoothScrollBehavior } from '@/utils/motion'
import { renderSimpleMarkdown } from '@/utils/simpleMarkdown'
import { isWindowExposed } from '@/windows/exposure'
import DeckColumnComponent from './DeckColumn.vue'

const props = defineProps<{
  column: DeckColumn
}>()

const input = ref('')
// `ref="inputRef"` を template で利用しているが、現状 script からの read 利用は無し。
// 将来 focus 制御を再導入したくなった時のため shape は残しておく。
const _inputRef = useTemplateRef<HTMLTextAreaElement>('inputRef')
void _inputRef
const messagesEndRef = ref<HTMLElement | null>(null)
const providerStatus = ref<'connected' | 'disconnected'>('disconnected')

const skillsStore = useSkillsStore()
skillsStore.ensureLoaded()

const sessionsStore = useAiSessionsStore()
const deckStore = useDeckStore()
const accountsStore = useAccountsStore()
// カラムのアカウント解決は共通基盤 (テーマ変数は AI カラムでは使っていない)
const { account } = useColumnSetup(() => props.column)
const vault = useVault()
const harnesses = useAiHarnesses()

void sessionsStore.loadAllMeta()

const { config: aiConfig } = useAiConfig()

// `column.aiCurrentSessionId` を reactive に橋渡し。useAiConversation は
// この ref の変化を購読してメッセージ参照を切り替える。
const currentSessionId = computed(() => props.column.aiCurrentSessionId ?? null)

// Persona (#491) — session 作成時に snapshot された session.personaSkillId
// から解決。aiConfig.personaSkillId は新規 session のデフォルトに過ぎず、
// 過去 session の persona 表示を上書きしない (= Git commit Author 型 immutable)。
// dangling (skill 削除 / isPersona OFF) のときは null。
const currentSession = computed(() =>
  currentSessionId.value
    ? (sessionsStore.get(currentSessionId.value) ?? null)
    : null,
)
const currentPersona = computed(() => {
  const id = currentSession.value?.personaSkillId
  return id ? resolveIdentity(`skill:${id}`) : null
})

const conversation = useAiConversation(currentSessionId)
const messages = conversation.messages

// ターンの投影 (#1133): ループ本体は notecore のターン実行器。ここは session
// store への投影 / 中断 / 再試行コンテキストだけ。tool の実行要求は apiBridge
// の `ai/execute-capability` が受けて dispatcher (確認 UI 込み) を走らせる。
// 進行中のターンはセッション単位でアプリが持つので、このカラムを閉じても
// セッションを切り替えても止まらず、開き直せば続きが見える (#1371)
const turn = useAiTurn({
  sessions: sessionsStore,
  sessionId: () => currentSessionId.value,
  // 生成ストリーミング中、ユーザーが上へスクロールして読んでいる間は追従しない
  onUpdate: () => {
    if (isNearBottom()) followBottom()
  },
})
const isGenerating = turn.isRunning

// セッションを開いたとき: 消えていれば一覧へ戻し、あれば notemaid の内容に揃える。
// 別のウィンドウや閉じたウィンドウで進んだ応答の結果もここで見える (#1371)。
// この窓で応答が進行中のセッションは、投影が写しを持っているので読み直さない
watch(
  [currentSessionId, () => sessionsStore.metaLoaded],
  async ([id, loaded]) => {
    if (!id || !loaded || isAiTurnRunning(id)) return
    if (!sessionsStore.get(id)) {
      deckStore.updateColumn(props.column.id, { aiCurrentSessionId: null })
      return
    }
    await sessionsStore.settled(id)
    if (currentSessionId.value !== id || isAiTurnRunning(id)) return
    await sessionsStore.reload(id)
  },
  { immediate: true },
)

// サイドバーのカラムは閉じると消えるので、開いていたセッションを残して
// 開き直したときに戻す (一覧に戻ってから閉じたなら一覧から)
const uiStateStore = useUiStateStore()
onUnmounted(() => {
  if (!props.column.sidebar) return
  uiStateStore.set('deck.sidebarDrafts', {
    ...uiStateStore.get('deck.sidebarDrafts'),
    aiCurrentSessionId: props.column.aiCurrentSessionId ?? undefined,
  })
})

// HEARTBEAT (#411): App-level singleton daemon が tick / runner を担当する。
// AI カラムからは何も呼ばない (heartbeat session を見たければ session 一覧の
// 「💓 HEARTBEAT」section pin から開く / manual trigger は AI 設定で叩く)。

// view mode は currentSessionId の有無で決まる:
// - sessions = アイコンの一覧 + 「新しいチャット」 (Misskey の DM 一覧と同じ役割)
// - chat = 選択中セッションのメッセージ + 入力欄
const viewMode = computed<'sessions' | 'chat'>(() =>
  currentSessionId.value ? 'chat' : 'sessions',
)

// --- セッション一覧グルーピング ---
interface SessionGroup {
  label: string
  items: AiSessionMeta[]
}

function startOfDay(dt: Date): number {
  const d = new Date(dt)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

// kind 別 icon (session 一覧で各 row に表示、OpenClaw 風の統一見た目)。
// 未知の kind は ti-message-circle (chat) にフォールバック。
const SESSION_KIND_ICON: Record<string, string> = {
  chat: 'ti-message-circle',
  heartbeat: 'ti-activity-heartbeat',
  command: 'ti-terminal-2',
  // タスクカラムの各タスク行 runIcon (default 'ti-player-play') と統一
  task: 'ti-player-play',
}

function sessionKindIcon(kind: string): string {
  return SESSION_KIND_ICON[kind] ?? 'ti-message-circle'
}

const groupedSessions = computed<SessionGroup[]>(() => {
  const sessions = sessionsStore.listSorted()
  const today = startOfDay(new Date())
  const yesterday = today - 24 * 60 * 60 * 1000
  const last7 = today - 7 * 24 * 60 * 60 * 1000

  // HEARTBEAT session は専用 section として最上位 pin (OpenClaw 流)。
  // chat / その他は updatedAt で日付別グルーピング。
  const heartbeatItems: AiSessionMeta[] = []
  const todayItems: AiSessionMeta[] = []
  const yesterdayItems: AiSessionMeta[] = []
  const lastWeekItems: AiSessionMeta[] = []
  const olderItems: AiSessionMeta[] = []

  for (const s of sessions) {
    if (s.kind === 'heartbeat') {
      heartbeatItems.push(s)
      continue
    }
    if (s.updatedAt >= today) todayItems.push(s)
    else if (s.updatedAt >= yesterday) yesterdayItems.push(s)
    else if (s.updatedAt >= last7) lastWeekItems.push(s)
    else olderItems.push(s)
  }

  const groups: SessionGroup[] = []
  if (heartbeatItems.length)
    groups.push({ label: '💓 HEARTBEAT', items: heartbeatItems })
  if (todayItems.length)
    groups.push({ label: i18n.ts._deckAiColumn.today, items: todayItems })
  if (yesterdayItems.length)
    groups.push({
      label: i18n.ts._deckAiColumn.yesterday,
      items: yesterdayItems,
    })
  if (lastWeekItems.length)
    groups.push({
      label: i18n.ts._deckAiColumn.last7Days,
      items: lastWeekItems,
    })
  if (olderItems.length)
    groups.push({ label: i18n.ts._deckAiColumn.older, items: olderItems })
  return groups
})

const totalSessions = computed(() => sessionsStore.listSorted().length)
const searchQuery = ref('')

const filteredGroupedSessions = computed<SessionGroup[]>(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return groupedSessions.value
  return groupedSessions.value
    .map((g) => ({
      label: g.label,
      items: g.items.filter((s) =>
        (nativeField(s, 'title') || i18n.ts._deckAiColumn.untitledChat)
          .toLowerCase()
          .includes(q),
      ),
    }))
    .filter((g) => g.items.length > 0)
})

const hasNoSearchHits = computed(
  () =>
    searchQuery.value.trim().length > 0 &&
    filteredGroupedSessions.value.length === 0,
)

const currentSessionTitle = computed(() => {
  const id = currentSessionId.value
  if (!id) return null
  return sessionsStore.get(id)?.title || i18n.ts._deckAiColumn.untitledChat
})

const headerTitle = computed(() => {
  if (viewMode.value === 'chat' && currentSessionTitle.value) {
    return currentSessionTitle.value
  }
  return props.column.name || 'AI'
})

// --- ナビゲーション ---

function openSession(sessionId: string): void {
  deckStore.updateColumn(props.column.id, { aiCurrentSessionId: sessionId })
}

function backToSessions(): void {
  deckStore.updateColumn(props.column.id, { aiCurrentSessionId: null })
  input.value = ''
}

// --- セッション操作 (rename / delete) ---

const { prompt } = usePrompt()
const { confirm } = useConfirm()
const toast = useToast()

async function onRenameSession(
  e: MouseEvent,
  sessionId: string,
): Promise<void> {
  e.preventDefault()
  e.stopPropagation()
  const cur = sessionsStore.get(sessionId)
  if (!cur) return
  const next = await prompt({
    title: i18n.ts._deckAiColumn.renameTitle,
    defaultValue: cur.title,
    placeholder: i18n.ts._deckAiColumn.renamePlaceholder,
    okLabel: i18n.ts._common.rename,
  })
  if (next == null) return
  sessionsStore.setTitle(sessionId, next.trim())
  toast.show(i18n.ts._deckAiColumn.renamed)
}

async function onDeleteSession(
  e: MouseEvent,
  sessionId: string,
): Promise<void> {
  e.preventDefault()
  e.stopPropagation()
  const cur = sessionsStore.get(sessionId)
  if (!cur) return
  const ok = await confirm({
    title: i18n.ts._deckAiColumn.deleteSessionTitle,
    message: i18n.tsx._deckAiColumn.deleteSessionConfirm({
      title: cur.title || i18n.ts._deckAiColumn.untitledChat,
    }),
    okLabel: i18n.ts._common.delete,
    type: 'danger',
  })
  if (!ok) return
  // 消すセッションで応答が進行中なら止める (開いていないセッションでも)
  void turn.forget(sessionId)
  // 削除対象が現在開いているセッションなら一覧画面に戻す
  if (currentSessionId.value === sessionId) {
    deckStore.updateColumn(props.column.id, { aiCurrentSessionId: null })
  }
  await sessionsStore.deleteSession(sessionId)
  toast.show(i18n.ts._deckAiColumn.sessionDeleted)
}

// --- プロバイダー接続チェック ---
//
// AI プロバイダーは Vault 接続 (#564) に統合済み。activeConnectionId が指す
// 接続が存在し、protocol が設定され、secret が登録され、model が指定済みなら
// 'connected'。
//
// 注意: checkProvider 内で vault.refresh() を呼ばないこと。refresh は
// connections.value を新しい配列で差し替えるため、下の deep watch が
// connections を購読していると無限ループになり (#572 系)、その間ずっと
// providerStatus が揺れ続ける。
// 接続一覧の再取得は mount 時と CRUD 後 (useVault 側) に任せ、ここは
// reactive な connections.value から同期的に判定するだけにする。

function checkProvider(): void {
  const resolved = resolveAiConnection(
    aiConfig.value,
    vault.connections.value,
    harnesses.harnesses.value,
  )
  // 手元の CLI (#1104) は PATH に見つかれば繋がったとみなす (ログイン状態は起動時に分かる)
  const ready =
    resolved !== null &&
    (resolved.kind === 'harness'
      ? (resolved.harness?.available ?? false)
      : resolved.model.length > 0 &&
        // ローカル接続 (#880) は secret 無し (認証なし) で繋がる
        ((resolved.connection.slots?.length ?? 0) > 0 ||
          resolved.connection.local === true))
  providerStatus.value = ready ? 'connected' : 'disconnected'
  // 設定が済んだら導線は用済み
  if (ready) needsAiSetup.value = false
}

/** API キー未設定で AI 応答を断った直後か (= 設定チュートリアルへ誘導する) */
const needsAiSetup = ref(false)

/** AI 設定チュートリアル (「使いこなす」カテゴリ) を開く (#1071) */
function startAiSetupTutorial(): void {
  useTutorialStore().startCategory('mastery')
}

// --- 初回の挨拶 (#1162) ---
//
// notemaid は新品のワークスペースに BOOTSTRAP.md (first-run ritual) を置き、人格か
// 記憶が変わるか「あなたのことを覚える」が OFF になると消す。それがある間だけ、
// セッション一覧の空状態に AI を呼ばずに出せるローカル文の挨拶と「呼び方を教える」
// を出す。儀式そのものは BOOTSTRAP.md を読んだ AI が進めるので、ボタンは最初の
// 一言を普通の送信経路で送るだけ (新規セッションは sendMessage が作る)。
const { pending: bootstrapPending, refresh: refreshBootstrap } =
  useBootstrapPending()

const showBootstrapGreeting = computed(
  () => bootstrapPending.value && providerStatus.value === 'connected',
)

function startBootstrap(): void {
  void sendMessage(i18n.ts._deckAiColumn.bootstrapKickoff)
}

// 接続が後から整った (起動直後の Vault 読込待ち) ときに拾い直す
watch(providerStatus, (s) => {
  if (s === 'connected') void refreshBootstrap()
})

/** 「この応答に送った指示」(#1162、開発者モード): そのターンの system prompt を窓で開く */
function openTurnPrompt(msg: ChatMessage): void {
  const turnId = turnIdOf(msg.id)
  if (!turnId) return
  useWindowsStore().open('ai-turn-prompt', { turnId })
}

// カラム表示時に接続一覧を最新化する (watch が connections.value の変化を
// 拾って checkProvider を再評価する)。
void vault.refresh()
void harnesses.refresh()

watch(
  () => [
    aiConfig.value.activeConnectionId,
    aiConfig.value.models[aiConfig.value.activeConnectionId],
    vault.connections.value,
    harnesses.harnesses.value,
  ],
  () => {
    checkProvider()
  },
  { immediate: true, deep: true },
)

// --- スクロール ---

function scrollToBottom(behavior: ScrollBehavior = smoothScrollBehavior()) {
  nextTick(() => {
    messagesEndRef.value?.scrollIntoView({ behavior })
  })
}

// 生成ストリーミング中の追従。トークンごとに smooth スクロールを掛け直すと
// 毎回途中から再開してガタつくので、フレームにまとめて末尾へ瞬時に張り付ける
let followFrame = 0
function followBottom() {
  if (followFrame) return
  followFrame = requestAnimationFrame(() => {
    followFrame = 0
    const el = aiMessagesRef.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

/** 最下部から 160px 以内なら追従スクロールしてよい (過去ログ閲覧中は維持) */
function isNearBottom(): boolean {
  const el = aiMessagesRef.value
  if (!el) return true
  return el.scrollHeight - el.scrollTop - el.clientHeight < 160
}

// セッションを切り替えたら最初から末尾を見せる (smooth だと履歴の先頭から
// 末尾まで流れ落ちるのが見える)
watch(currentSessionId, () => {
  scrollToBottom('instant')
})

// deep link `notedeck://ai?prompt=` の初期値 (#512)。入力欄に入れるだけで送信はしない
watch(
  () => props.column.aiInitialInput,
  (seed) => {
    if (!seed) return
    input.value = seed
    deckStore.updateColumn(props.column.id, { aiInitialInput: undefined })
  },
  { immediate: true },
)

const canRetry = computed(
  () =>
    turn.retryContext.value !== null &&
    turn.retryContext.value.sessionId === currentSessionId.value &&
    !turn.isRunning.value,
)

/**
 * 失敗ターンの再試行 (#508 / #737)。
 * - resend: user + placeholder を取り除いて同じ内容を通常送信で再走行
 * - continue: 実行済み tool_use / tool_result を残したまま続きを生成
 *   (write capability を再実行しない継続モード)
 */
async function retryLastSend(): Promise<void> {
  const retry = turn.prepareRetry(currentSessionId.value)
  if (!retry) return
  await sendMessage(retry.text, { continuation: retry.mode === 'continue' })
}

// --- 送信 ---

/** 必要なら新規セッションを作って ID を返す。 */
function ensureSession(): string {
  if (currentSessionId.value) return currentSessionId.value
  // Persona (#491): 新規 session 作成時に aiConfig.personaSkillId を snapshot。
  // 後で global 設定を変更しても過去 session の persona は固定されたまま
  // (= Git commit の Author header と同じ immutable semantic)。
  const resolved = resolveAiConnection(aiConfig.value, vault.connections.value)
  const session = sessionsStore.createNew({
    model: resolved?.model ?? '',
    connectionId: aiConfig.value.activeConnectionId,
    personaSkillId: aiConfig.value.personaSkillId || undefined,
  })
  deckStore.updateColumn(props.column.id, {
    aiCurrentSessionId: session.id,
  })
  return session.id
}

async function sendMessage(
  presetText?: string | Event,
  opts?: { continuation?: boolean },
) {
  // template の @click からは Event が渡るので string のみ preset 扱いにする。
  // preset は retryLastSend からの再送で、入力欄のドラフトには触れない。
  const preset = typeof presetText === 'string' ? presetText : undefined
  const text = (preset ?? input.value).trim()
  if (!text || turn.isRunning.value) return
  turn.retryContext.value = null
  // 継続 (#737): user メッセージを追加せず失敗ターンの続きを生成する
  const continuation = opts?.continuation === true

  // Slash コマンドは AI を経由せず capability を直接実行する経路。
  // provider 未接続でも動くので、provider check より先に分岐する。
  if (isSlashCommand(text)) {
    input.value = ''
    await runSlashAndAppend(text)
    return
  }

  // AI が必要な入力は、API キー未設定なら黙って捨てずにエラーとして返し、
  // AI 設定チュートリアルへの導線を出す (#1070 / #1071)。
  if (providerStatus.value !== 'connected') {
    if (!preset) input.value = ''
    await appendAiSetupRequiredError(text)
    return
  }

  // ensureSession の戻り値 (sessionId) を以降のすべての store 更新に直接使う。
  // currentSessionId は computed(props.column.aiCurrentSessionId) で、
  // updateColumn 直後の再評価タイミングに依存したくないため。
  const sessionId = ensureSession()

  const resolved = resolveAiConnection(aiConfig.value, vault.connections.value)
  if (!resolved) return

  const before = sessionsStore.get(sessionId)
  if (!before) return
  if (!preset) input.value = ''

  // 初期プレースホルダーは Zettelkasten 形式の日時タイトル。
  // 初回応答完了後に AI 生成タイトルが届けば上書きされる (失敗時は残る)。
  if (!before.title) {
    sessionsStore.setTitle(sessionId, timestampTitle(new Date()))
  }
  // AI 生成タイトル (Rust 側で初回応答後に生成) が届く前にユーザーが手動
  // rename していたら上書きしない
  const titleBefore = sessionsStore.get(sessionId)?.title ?? ''

  // mode='trigger' な skill のうち、今回の user 入力に triggers が部分一致した
  // ものをセッションへ累積し、以降のターンはトリガー語なしでも維持する
  // (#725 session-sticky)。本文の注入と persona (session の snapshot) の解決は
  // notemaid が行う (#1162)。削除済み skill の dangling id は notemaid が無視する
  const triggerIds = skillsStore.triggerMatchingSkillIds(text)
  sessionsStore.addTriggeredSkillIds(sessionId, triggerIds)
  const sessionTriggerIds =
    sessionsStore.get(sessionId)?.triggeredSkillIds ?? []
  // ユーザーが Timeline をクリックしていないケースに備えて、fallback として
  // 画面上に存在する最初の TIMELINE_LIKE カラムを使う。
  const focusedColumnId =
    deckStore.lastFocusedTimelineColumnId ??
    deckStore.columns.find((c) => TIMELINE_LIKE_COLUMN_TYPES.has(c.type))?.id ??
    null
  const focusedColumn = focusedColumnId
    ? deckStore.getColumn(focusedColumnId)
    : null
  const visibleNotesRaw = focusedColumnId
    ? deckStore.visibleNotesByColumn[focusedColumnId]
    : undefined
  const visibleItems = projectVisibleItems(visibleNotesRaw, focusedColumn?.type)

  const outcome = await turn.run({
    sessionId,
    text,
    principal: 'ai.chat',
    // per-account の AI カラムはそのアカウントを呼び出し文脈にする。全アカウント
    // のカラムは文脈なし = capability 側で accountId を明示させる (#941)
    accountId: props.column.accountId ?? null,
    connectionId: resolved.connectionId,
    model: resolved.model,
    continuation,
    // 入力途中の空欄・範囲外がそのまま送られないよう、使う直前に必ず通す
    generation: normalizeGenerationConfig(aiConfig.value.generation),
    // 可視ノート (他人の投稿) を文脈に入れるなら、このセッションは tainted (#1103)。
    // ラベル付き skill は notemaid が見る
    contextUntrusted: () => visibleItems.length > 0,
    triggerSkillIds: sessionTriggerIds,
    generateTitle: true,
    // 見ていない間に終わったら、アプリの通知に残して押せばこのセッションを開く。
    // このカラムが閉じられた後に呼ばれうるので、store だけを触る
    onFinishUnseen: (outcome) => {
      const title =
        sessionsStore.get(sessionId)?.title ||
        i18n.ts._deckAiColumn.untitledChat
      toast.show(
        outcome.status === 'error'
          ? i18n.tsx._deckAiColumn.turnFailedNotice({ title })
          : i18n.tsx._deckAiColumn.turnDoneNotice({ title }),
        outcome.status === 'error' ? 'warning' : 'info',
        { source: 'AI', onClick: () => deckStore.openAiSession(sessionId) },
      )
    },
    onTitle: (title) => {
      const cur = sessionsStore.get(sessionId)
      if (cur && cur.title === titleBefore)
        sessionsStore.setTitle(sessionId, title)
    },
    // デバイス文脈 (可視ノート / vault 開示状態) はターン開始時の
    // スナップショット。history は turn が組み立てた wire history
    buildSystem: async (history) => {
      // Secret Vault (#564): Ai クラスに開示された接続を AI に見せる (#712 §6.1)。
      // secret / id は渡さず name / baseUrl / auth のみ projection する。
      await vault.refresh()
      const availableConnections = vault.connections.value
        .filter((c) => c.exposedTo?.includes('ai'))
        .map((c) => ({
          name: c.name,
          baseUrl: c.baseUrl,
          auth: describeAuthType(c.authType),
        }))

      const contextBlock = buildAiContextBlock(aiConfig.value, {
        currentAccount: account.value ?? null,
        currentColumn: focusedColumn ?? props.column,
        visibleNotes: visibleItems,
        recentConversation: projectRecentConversation(history),
        accounts: accountsStore.accounts,
        availableConnections,
      })
      return contextBlock || undefined
    },
  })

  if (
    (outcome.status === 'error' || outcome.status === 'cancelled') &&
    outcome.wasFirstRound
  ) {
    // ストリーム例外・中断で抜けた初回 round はタイトル生成も走らないため、
    // ユーザー入力から決定論的に fallback タイトルを付ける (#484)。
    // ユーザーが手動 rename している場合 (= timestamp 形式でない) は触らない。
    const cur = sessionsStore.get(sessionId)
    if (cur && isTimestampTitle(cur.title)) {
      sessionsStore.setTitle(sessionId, generateSessionTitle(text))
    }
  }
  scrollToBottom()
}

/**
 * API キー未設定のまま AI への質問が送られたときの応答 (#1070 / #1071)。
 *
 * 入力欄はガードせず (= `/help` などの slash は打てる必要がある)、AI が要る
 * 入力だけをここでエラーとして返す。返した後は入力欄の上に AI 設定チュートリアル
 * への導線を出す。
 */
async function appendAiSetupRequiredError(text: string): Promise<void> {
  const sessionId = ensureSession()
  const before = sessionsStore.get(sessionId)
  if (!before) return

  const now = Date.now()
  const userMsg: ChatMessage = {
    id: `msg-${now}-u`,
    role: 'user',
    content: text,
    timestamp: now,
  }
  const errorMsg: ChatMessage = {
    id: `msg-${now}-e`,
    role: 'assistant',
    content: i18n.tsx._deckAiColumn.setupRequiredMessage({
      button: i18n.ts._deckAiColumn.aiSetupGuide,
    }),
    timestamp: now,
  }
  sessionsStore.appendMessages(sessionId, [userMsg, errorMsg])
  if (!before.title) {
    sessionsStore.setTitle(sessionId, timestampTitle(new Date(now)))
  }
  needsAiSetup.value = true
  scrollToBottom()
}

/**
 * `/cmd ...` を AI を経由せず直接実行し、tool_use 風の 2 メッセージで履歴に残す。
 * - user message: 入力文字列そのまま
 * - assistant message: toolUseId/toolUseName/toolUseInput を埋めて UI で展開可能に
 * - user (tool_result) message: dispatch 結果 / エラー文字列
 */
async function runSlashAndAppend(text: string): Promise<void> {
  const sessionId = ensureSession()
  const before = sessionsStore.get(sessionId)
  if (!before) return

  const now = Date.now()
  const userMsg: ChatMessage = {
    id: `msg-${now}-u`,
    role: 'user',
    content: text,
    timestamp: now,
  }
  sessionsStore.appendMessages(sessionId, [userMsg])
  if (!before.title) {
    sessionsStore.setTitle(sessionId, timestampTitle(new Date(now)))
  }
  scrollToBottom()

  const result = await runSlashCommand(text)

  const ts = Date.now()
  const params = 'params' in result && result.params ? result.params : undefined
  const resultText = result.ok
    ? typeof result.result === 'string'
      ? result.result
      : JSON.stringify(result.result, null, 2)
    : `Error (${result.kind}): ${result.error}`

  const assistantToolUse: ChatMessage = {
    id: `msg-${ts}-a`,
    role: 'assistant',
    content: '',
    timestamp: ts,
    toolUseId: result.slashUseId,
    toolUseName: result.displayName,
    toolUseInput: params,
  }
  const toolResultMsg: ChatMessage = {
    id: `msg-${ts}-r`,
    role: 'user',
    content: resultText,
    timestamp: ts,
    toolResultFor: result.slashUseId,
  }

  if (!sessionsStore.get(sessionId)) return
  sessionsStore.appendMessages(sessionId, [assistantToolUse, toolResultMsg])
  // Slash 専用セッションには「/<cmd> の実行」形式でタイトルを付ける (#484)。
  // AI を呼ばないので入力テキスト先頭トークン (= /cmd 部分) から決定論的に命名。
  // ユーザーが手動 rename している場合 (= timestamp 形式でない) は触らない。
  const afterRun = sessionsStore.get(sessionId)
  if (afterRun && isTimestampTitle(afterRun.title)) {
    const cmdToken = text.split(/\s+/)[0] ?? text
    sessionsStore.setTitle(
      sessionId,
      i18n.tsx._deckAiColumn.slashRunTitle({ command: cmdToken }),
    )
  }
  scrollToBottom()
}

// --- Tool message UI ---
// 折りたたみ状態: msg.id → 展開中か。明示的に展開されたものだけが詳細を見せる。
const expandedToolDetails = ref<Record<string, boolean>>({})

function toggleToolDetail(msgId: string) {
  expandedToolDetails.value = {
    ...expandedToolDetails.value,
    [msgId]: !expandedToolDetails.value[msgId],
  }
}

// --- 受信箱カード (無人実行の書込意図, #1133) ---
const intentBusy = ref<string | null>(null)

function intentLabel(intent: AiIntent): string {
  return (
    CAPABILITY_DECLARATIONS[intent.capabilityId as CapabilityId]?.label ??
    intent.capabilityId
  )
}

function intentStatusLabel(intent: AiIntent): string {
  switch (intent.status) {
    case 'drafted':
      return i18n.ts._deckAiColumn.intentDrafted
    case 'executed':
      return i18n.ts._deckAiColumn.intentExecuted
    case 'dismissed':
      return i18n.ts._deckAiColumn.intentDismissed
    default:
      return i18n.ts._deckAiColumn.intentPending
  }
}

function updateIntent(msg: ChatMessage, patch: Partial<AiIntent>): void {
  if (!currentSessionId.value || !msg.intent) return
  sessionsStore.replaceMessage(currentSessionId.value, {
    ...msg,
    intent: { ...msg.intent, ...patch },
  })
}

/** 人がボタンを押した時点で、生成元と汚染を添えた確認を経てから走る */
async function runIntent(msg: ChatMessage): Promise<void> {
  const intent = msg.intent
  if (!intent || intentBusy.value) return
  intentBusy.value = msg.id
  try {
    const note = intent.untrusted
      ? i18n.ts._deckAiColumn.intentConfirmNoteUntrusted
      : i18n.ts._deckAiColumn.intentConfirmNote
    const res = await dispatchCapability(
      intent.capabilityId as CapabilityId,
      intent.params,
      { principal: { kind: 'user' } },
      { forceConfirm: true, confirmNote: note, tainted: intent.untrusted },
    )
    if (res.ok) {
      updateIntent(msg, { status: 'executed' })
    } else if (res.code !== 'user_cancelled') {
      toast.show(
        i18n.tsx._deckAiColumn.intentRunFailed({ error: res.error }),
        'warning',
      )
    }
  } finally {
    intentBusy.value = null
  }
}

function dismissIntent(msg: ChatMessage): void {
  updateIntent(msg, { status: 'dismissed' })
}

function isToolUseMessage(msg: ChatMessage): boolean {
  return msg.role === 'assistant' && Boolean(msg.toolUseId && msg.toolUseName)
}

function isToolResultMessage(msg: ChatMessage): boolean {
  return msg.role === 'user' && Boolean(msg.toolResultFor)
}

const TOOL_RESULT_PREVIEW_LIMIT = 120

function truncateToolPreview(s: string): string {
  if (s.length <= TOOL_RESULT_PREVIEW_LIMIT) return s
  return `${s.slice(0, TOOL_RESULT_PREVIEW_LIMIT)}…`
}

function formatToolInput(input: Record<string, unknown> | undefined): string {
  if (!input || Object.keys(input).length === 0) return '(no arguments)'
  return JSON.stringify(input, null, 2)
}

/** tool 結果文字列が JSON-shaped か判定 (`{` / `[` 始まりなら highlight 対象) */
function looksLikeJson(s: string): boolean {
  if (!s) return false
  const t = s.trimStart()
  return t.startsWith('{') || t.startsWith('[')
}

// --- コピー ---

const copiedMessageId = ref<string | null>(null)

async function copyMessage(msg: ChatMessage) {
  try {
    await navigator.clipboard.writeText(nativeField(msg, 'content'))
    copiedMessageId.value = msg.id
    setTimeout(() => {
      if (copiedMessageId.value === msg.id) copiedMessageId.value = null
    }, 1500)
  } catch (e) {
    console.warn('[ai-chat] copy failed:', e)
  }
}

/**
 * 描画結果のキャッシュ (assistant 本文 / ツールの入力・結果で共有)。
 *
 * 上限はセッションを跨いだ蓄積への蓋。1 セッションのメッセージ数を十分
 * 上回るので、表示中の枠が押し出されることは実質ない。
 */
const renderCache = createRenderCache(400)

/**
 * assistant 本文を HTML に。`highlightRevision` は本文以外に出力を変える要因
 * (ハイライトのテーマ切り替え・遅延ロードされた文法の到着) を表し、進めば
 * 全メッセージが描き直される (従来どおり)。
 */
function renderAssistant(id: string, content: string): string {
  return renderCache.render(`md:${id}`, content, highlightRevision.value, () =>
    renderSimpleMarkdown(content),
  )
}

/** ツールの入力 / 結果の JSON を色付けして HTML に。 */
function renderToolJson(key: string, code: string): string {
  return renderCache.render(key, code, highlightRevision.value, () =>
    highlightCode(code, 'json'),
  )
}

function onAssistantContentClick(e: MouseEvent) {
  const target = e.target
  if (!(target instanceof HTMLElement)) return
  const btn = target.closest('button[data-md-copy]')
  if (!(btn instanceof HTMLButtonElement)) return
  const pre = btn.closest('pre')
  const code = pre?.querySelector('code')
  if (!code) return
  const text = code.textContent ?? ''
  navigator.clipboard
    .writeText(text)
    .then(() => {
      // 表示はメッセージ単位のコピーボタンと同じアイコン切替に揃える
      const icon = btn.querySelector('i')
      if (icon) icon.className = 'ti ti-check'
      btn.title = i18n.ts._common.copiedToClipboard
      window.setTimeout(() => {
        if (icon) icon.className = 'ti ti-copy'
        btn.title = i18n.ts._common.copy
      }, 1500)
    })
    .catch((err) => {
      console.warn('[ai-chat] code copy failed:', err)
    })
}

// 入力欄の自動高さ調整は textarea の `field-sizing: content` (CSS) に委ねる。

/**
 * 送信ボタンを押せる条件: 入力非空のみ。
 *
 * API キー未設定でも入力欄はガードしない (#1070)。`/help` などの slash は
 * AI 抜きで動くし、AI が要る入力は送信後にエラーとして返して設定へ誘導する
 * (= 打てないまま理由がわからない、を避ける)。
 */
const canSubmit = computed(() => input.value.trim().length > 0)

const aiMessagesRef = useTemplateRef<HTMLElement>('aiMessagesRef')

const sessionsListRef = useTemplateRef<HTMLElement>('sessionsListRef')

function scrollToTop() {
  if (viewMode.value === 'chat') {
    aiMessagesRef.value?.scrollTo({ top: 0, behavior: 'smooth' })
  } else {
    sessionsListRef.value?.scrollTo({ top: 0, behavior: 'smooth' })
  }
}

function onKeydown(e: KeyboardEvent) {
  if (isImeComposing(e)) return
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    sendMessage()
  }
}
</script>

<template>
  <DeckColumnComponent
    :column-id="column.id"
    :title="headerTitle"
    @header-click="scrollToTop"
  >
    <template #header-icon>
      <i class="ti ti-brain" />
    </template>

    <template v-if="viewMode === 'chat'" #header-meta>
      <div
        v-if="currentPersona"
        :class="[$style.headerAction, $style.personaIndicator]"
        :title="i18n.tsx._deckAiColumn.personaIndicator({ name: currentPersona.displayName })"
      >
        <span
          v-if="isProxiable(currentPersona.avatarUrl)"
          :class="$style.personaIndicatorAvatar"
          :style="{ '--icon-url': proxyCssUrl(currentPersona.avatarUrl, 48) }"
          aria-hidden="true"
        />
        <i v-else class="ti ti-user-circle" />
      </div>
      <button
        class="_button"
        :class="$style.headerAction"
        :title="i18n.ts._deckAiColumn.backToSessions"
        @click="backToSessions"
      >
        <i class="ti ti-arrow-left" />
      </button>
    </template>

    <template v-if="viewMode === 'sessions'" #header-extra>
      <div :class="$style.searchBar">
        <i :class="$style.searchIcon" class="ti ti-search" />
        <input
          v-model="searchQuery"
          :class="$style.searchInput"
          type="text"
          :placeholder="i18n.ts._deckAiColumn.searchSessions"
        />
      </div>
    </template>

    <!-- View: sessions list (master) -->
    <!-- 一覧 ⇄ チャットの切替は差し替わった側をフェードで出す -->
    <div v-if="viewMode === 'sessions'" :class="[$style.sessionsBody, 'nd-fade-appear']">
      <!-- 初回の挨拶 (#1162): BOOTSTRAP.md がある間だけ。AI は呼ばないローカル文 -->
      <ColumnEmptyState
        v-if="totalSessions === 0 && showBootstrapGreeting"
        :message="i18n.ts._deckAiColumn.bootstrapGreeting"
        fallback-kind="info"
        :cta-label="i18n.ts._deckAiColumn.bootstrapCta"
        cta-icon="ti-message-circle"
        @cta="startBootstrap"
      />
      <ColumnEmptyState
        v-else-if="totalSessions === 0"
        :message="i18n.ts._deckAiColumn.noSessions"
        fallback-kind="info"
      />
      <ColumnEmptyState
        v-else-if="hasNoSearchHits"
        :message="i18n.ts._deckAiColumn.noMatchingSessions"
        fallback-kind="info"
      />
      <div v-else ref="sessionsListRef" :class="$style.sessionsList">
        <div
          v-for="group in filteredGroupedSessions"
          :key="group.label"
          :class="$style.group"
        >
          <div :class="$style.groupLabel">{{ group.label }}</div>
          <div
            v-for="session in group.items"
            :key="session.id"
            :class="[
              $style.row,
              {
                [$style.rowActive]: session.id === currentSessionId,
                [$style.rowHeartbeat]: session.kind === 'heartbeat',
              },
            ]"
            role="button"
            tabindex="0"
            @click="openSession(session.id)"
            @keydown.enter="openSession(session.id)"
            @keydown.space.self.prevent="openSession(session.id)"
          >
            <div :class="$style.rowAvatar">
              <i
                v-if="isAiTurnRunning(session.id)"
                class="ti ti-loader-2 nd-spin"
                :title="i18n.ts._deckAiColumn.sessionRunning"
              />
              <i
                v-else
                :class="['ti', sessionKindIcon(session.kind)]"
                aria-hidden="true"
              />
            </div>
            <div :class="$style.rowMain">
              <div :class="$style.rowTitle">
                {{ nativeField(session, 'title') || i18n.ts._deckAiColumn.untitledChat }}
              </div>
              <div v-if="session.lastMessagePreview" :class="$style.rowPreview">
                {{ session.lastMessagePreview }}
              </div>
            </div>
            <div :class="$style.rowRight">
              <AppTime :class="$style.rowTime" :at="session.updatedAt" />
              <div :class="$style.rowActions">
                <button
                  class="_button"
                  :class="$style.rowActionBtn"
                  :title="i18n.ts._common.rename"
                  @click="onRenameSession($event, session.id)"
                >
                  <i class="ti ti-edit" />
                </button>
                <button
                  class="_button"
                  :class="[$style.rowActionBtn, $style.rowActionBtnDanger]"
                  :title="i18n.ts._common.delete"
                  @click="onDeleteSession($event, session.id)"
                >
                  <i class="ti ti-trash" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Quick-start input: 一覧から直接送信すると新規セッション自動生成 -->
      <div :class="$style.chatInput">
        <div :class="$style.chatInputRow">
          <textarea
            ref="inputRef"
            v-model="input"
            :class="$style.chatTextarea"
            :placeholder="providerStatus === 'connected'
              ? i18n.ts._deckAiColumn.inputPlaceholder
              : i18n.ts._deckAiColumn.inputPlaceholderNoApiKey"
            rows="1"
            @keydown="onKeydown"
          />
          <button
            :aria-label="i18n.ts._common.send"
            :class="$style.chatSend"
            :disabled="!canSubmit"
            @click="sendMessage"
          >
            <i class="ti ti-send" />
          </button>
        </div>
      </div>
    </div>

    <!-- View: chat (detail) -->
    <div v-else :class="[$style.aiColumnBody, 'nd-fade-appear']">
      <ColumnEmptyState
        v-if="messages.length === 0 && providerStatus !== 'connected'"
        :message="i18n.ts._deckAiColumn.apiKeyRequired"
        fallback-kind="info"
        :cta-label="i18n.ts._deckAiColumn.aiSetupGuide"
        cta-icon="ti-key"
        @cta="startAiSetupTutorial"
      />

      <div v-else-if="messages.length > 0" ref="aiMessagesRef" :class="$style.aiMessages">
        <template v-for="(msg, msgIndex) in messages" :key="msg.id">
          <!-- AI が呼び出した tool (assistant + tool_use) -->
          <div
            v-if="isToolUseMessage(msg)"
            :class="$style.toolEvent"
          >
            <button
              class="_button"
              :class="$style.toolEventHeader"
              :title="expandedToolDetails[msg.id] ? i18n.ts._deckAiColumn.hideDetails : i18n.ts._deckAiColumn.showDetails"
              @click="toggleToolDetail(msg.id)"
            >
              <i class="ti ti-tool" :class="$style.toolIcon" />
              <span :class="$style.toolEventLabel">{{ i18n.ts._deckAiColumn.toolCall }}</span>
              <code :class="$style.toolEventName">{{ msg.toolUseName }}</code>
              <!-- 記憶 / 人格の更新は引数 JSON の代わりに人間語の差分 1 行 (#1162) -->
              <span v-if="describeToolUse(msg.toolUseName, msg.toolUseInput)" :class="$style.toolEventSummary">{{ describeToolUse(msg.toolUseName, msg.toolUseInput) }}</span>
              <i
                class="ti ti-chevron-down nd-chevron"
                :class="[
                  $style.toolEventChevron,
                  expandedToolDetails[msg.id] && $style.toolEventChevronOpen,
                ]"
              />
            </button>
            <div v-if="msg.content" :class="$style.toolEventCommentary">{{ msg.content }}</div>
            <CollapseBox :open="!!expandedToolDetails[msg.id]">
              <div
                :key="`tool-input-${msg.id}-${highlightRevision}`"
                :class="$style.toolEventBody"
                v-html="renderToolJson(`ti:${msg.id}`, formatToolInput(msg.toolUseInput))"
              />
            </CollapseBox>
          </div>

          <!-- ツール実行結果 (user + tool_result) -->
          <div
            v-else-if="isToolResultMessage(msg)"
            :class="$style.toolEvent"
          >
            <button
              class="_button"
              :class="$style.toolEventHeader"
              :title="expandedToolDetails[msg.id] ? i18n.ts._deckAiColumn.hideDetails : i18n.ts._deckAiColumn.showDetails"
              @click="toggleToolDetail(msg.id)"
            >
              <i class="ti ti-arrow-back-up" :class="$style.toolIcon" />
              <span :class="$style.toolEventLabel">{{ i18n.ts._deckAiColumn.toolResult }}</span>
              <span v-if="!expandedToolDetails[msg.id]" :class="$style.toolEventPreview">{{ truncateToolPreview(msg.content) }}</span>
              <i
                class="ti ti-chevron-down nd-chevron"
                :class="[
                  $style.toolEventChevron,
                  expandedToolDetails[msg.id] && $style.toolEventChevronOpen,
                ]"
              />
            </button>
            <CollapseBox :open="!!expandedToolDetails[msg.id]">
              <div
                v-if="looksLikeJson(msg.content)"
                :key="`tool-result-${msg.id}-${highlightRevision}`"
                :class="$style.toolEventBody"
                v-html="renderToolJson(`tr:${msg.id}`, msg.content)"
              />
              <pre v-else :class="$style.toolEventBody">{{ msg.content }}</pre>
            </CollapseBox>
          </div>

          <!-- 受信箱カード: 無人実行 (HEARTBEAT) の書込意図 (#1133) -->
          <div v-else-if="msg.intent" :class="[$style.toolEvent, $style.intentCard]">
            <div :class="$style.intentHeader">
              <i class="ti ti-inbox" :class="$style.toolIcon" />
              <span :class="$style.toolEventLabel">{{ i18n.ts._deckAiColumn.intent }}</span>
              <span :class="$style.intentTitle">{{ intentLabel(msg.intent) }}</span>
              <span :class="[$style.intentStatus, $style[`intentStatus_${msg.intent.status}`]]">{{ intentStatusLabel(msg.intent) }}</span>
            </div>
            <div :class="$style.intentNotes">
              <div>{{ i18n.ts._deckAiColumn.intentNote }}</div>
              <div v-if="msg.intent.untrusted" :class="$style.intentWarn">{{ i18n.ts._deckAiColumn.intentUntrusted }}</div>
              <div v-if="msg.intent.error" :class="$style.intentWarn">{{ i18n.tsx._deckAiColumn.intentDraftFailed({ error: nativeField(msg.intent, 'error') }) }}</div>
            </div>
            <div
              :key="`intent-${msg.id}-${highlightRevision}`"
              :class="$style.toolEventBody"
              v-html="renderToolJson(`in:${msg.id}`, formatToolInput(msg.intent.params))"
            />
            <div v-if="msg.intent.status === 'pending' || msg.intent.status === 'drafted'" :class="$style.intentActions">
              <button class="_button" :class="$style.intentRun" :disabled="intentBusy === msg.id" @click="runIntent(msg)">
                <i class="ti ti-player-play" /> {{ i18n.ts._common.run }}
              </button>
              <button class="_button" :class="$style.intentDismiss" :disabled="intentBusy === msg.id" @click="dismissIntent(msg)">
                {{ i18n.ts._deckAiColumn.dismiss }}
              </button>
            </div>
          </div>

          <!-- 通常メッセージ -->
          <div
            v-else
            :class="[
              $style.chatMsg,
              { [$style.mine]: msg.role === 'user', [$style.heartbeat]: msg.heartbeat },
            ]"
          >
            <div :class="$style.chatBubbleWrapper">
              <div v-if="msg.heartbeat" :class="$style.heartbeatLabel">
                <i class="ti ti-activity-heartbeat" />
                <span>HEARTBEAT</span>
              </div>
              <div :class="$style.chatBubble">
                <!-- typing indicator はストリーム対象 (常に末尾に追加される placeholder)
                     のみ。履歴中に残った空 assistant を光らせない (#770) -->
                <div
                  v-if="msg.role === 'assistant' && !msg.content && isGenerating && msgIndex === messages.length - 1"
                  :class="$style.messageTyping"
                >
                  <span :class="$style.typingDot" />
                  <span :class="$style.typingDot" />
                  <span :class="$style.typingDot" />
                </div>
                <div
                  v-else-if="msg.role === 'assistant'"
                  :key="`md-${msg.id}-${highlightRevision}`"
                  :class="$style.markdownContent"
                  v-html="renderAssistant(msg.id, nativeField(msg, 'content'))"
                  @click="onAssistantContentClick"
                />
                <div v-else :class="$style.chatText">{{ nativeField(msg, 'content') }}</div>
              </div>
              <button
                v-if="msg.content && (msg.role === 'user' || (msg.role === 'assistant' && !isGenerating))"
                class="_button"
                :class="$style.copyBtn"
                :title="copiedMessageId === msg.id ? i18n.ts._common.copiedToClipboard : i18n.ts._common.copy"
                @click="copyMessage(msg)"
              >
                <i :class="copiedMessageId === msg.id ? 'ti ti-check' : 'ti ti-copy'" />
              </button>
              <!-- 「この応答に送った指示」(#1162): 開発者モードのときだけ、hover で出す -->
              <button
                v-if="msg.role === 'assistant' && !isGenerating && isWindowExposed('ai-turn-prompt') && turnIdOf(msg.id)"
                class="_button"
                :class="$style.copyBtn"
                :title="i18n.ts._windows.aiTurnPrompt"
                @click="openTurnPrompt(msg)"
              >
                <i class="ti ti-file-text" />
              </button>
            </div>
          </div>
        </template>

        <div ref="messagesEndRef" />
      </div>

      <!-- ストリーム切断 (#508) からの再試行導線。tool 実行済みターンは
           実行済み結果を保持したまま続きを生成する継続モードで再試行する (#737) -->
      <div v-if="canRetry" :class="$style.retryBar">
        <button class="_button" :class="$style.retryBtn" @click="retryLastSend">
          <i class="ti ti-refresh" />
          <span>{{ i18n.ts._common.retry }}</span>
        </button>
      </div>

      <!-- API キー未設定で AI 応答を断った直後の誘導 (#1071) -->
      <div v-if="needsAiSetup" :class="$style.retryBar">
        <button
          class="_button"
          :class="$style.retryBtn"
          @click="startAiSetupTutorial"
        >
          <i class="ti ti-key" />
          <span>{{ i18n.ts._deckAiColumn.aiSetupGuide }}</span>
        </button>
      </div>

      <div :class="$style.chatInput">
        <div :class="$style.chatInputRow">
          <textarea
            ref="inputRef"
            v-model="input"
            :class="$style.chatTextarea"
            :placeholder="providerStatus === 'connected'
              ? i18n.ts._deckAiColumn.inputPlaceholder
              : i18n.ts._deckAiColumn.inputPlaceholderNoApiKey"
            rows="1"
            @keydown="onKeydown"
          />
          <button
            v-if="isGenerating"
            :class="[$style.chatSend, $style.chatStop]"
            :title="i18n.ts._deckAiColumn.stop"
            @click="turn.cancel()"
          >
            <i class="ti ti-player-stop" />
          </button>
          <button
            v-else
            :class="$style.chatSend"
            :disabled="!canSubmit"
            :title="i18n.ts._common.send"
            @click="sendMessage"
          >
            <i class="ti ti-send" />
          </button>
        </div>
      </div>
    </div>

  </DeckColumnComponent>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
.headerAction {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  line-height: 1;
  border-radius: var(--nd-radius-sm);
  opacity: 0.5;
  flex-shrink: 0;

  &:hover {
    background: var(--nd-buttonHoverBg);
    opacity: 0.8;
  }
}

// Persona indicator — チャットヘッダに「現在の persona」を表示する read-only
// バッジ。スキルカラムのアイテムアイコンと同型の `mask + currentColor` パターン
// で SVG をテーマアクセント色で着色する。
//
// hover 時はプロファイル切替インディケーターの UI 慣例に従い、背景にアクセント色を
// 敷いて SVG 側を「抜く」形に反転 (= color: var(--nd-bg) に切り替え、SVG 部分が
// 背景色で打ち抜かれて見える)。
.personaIndicator {
  width: 22px;
  height: 22px;
  margin-right: 4px;
  overflow: hidden;
  padding: 0;
  opacity: 1;
  cursor: default;
  color: var(--nd-accentText);
  background: transparent;
  transition: background var(--nd-duration-base), color var(--nd-duration-base);

  &:hover {
    background: var(--nd-accent);
    color: var(--nd-bg);
  }
}

.personaIndicatorAvatar {
  width: 100%;
  height: 100%;
  background-color: currentColor;
  -webkit-mask: var(--icon-url) center / contain no-repeat;
  mask: var(--icon-url) center / contain no-repeat;
}

// --- セッション一覧ビュー ---

.searchBar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--nd-divider);
  background: var(--nd-bg);
}

.searchIcon {
  flex-shrink: 0;
  opacity: 0.4;
}

.searchInput {
  flex: 1;
  min-width: 0;
  background: var(--nd-buttonBg);
  border: none;
  border-radius: var(--nd-radius-sm);
  padding: 6px 10px;
  font-size: var(--nd-font-md);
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

.sessionsBody {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.sessionsList {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 0;
  scrollbar-color: var(--nd-scrollbarHandle) transparent;
  scrollbar-width: thin;
}

.group {
  padding: 4px 0;
}

.groupLabel {
  padding: 6px 12px 4px;
  font-size: var(--nd-font-2xs);
  font-weight: var(--nd-weight-bold);
  opacity: 0.5;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

// 通常チャットカラム (DeckChatColumn.vue の .historyItem) と揃えた行レイアウト:
// 36px circular avatar (kind icon 入り) / name + sub-label / 右に time
.row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 12px;
  text-align: left;
  cursor: pointer;
  transition: background var(--nd-duration-base);
  border-bottom: 1px solid var(--nd-divider);

  &:hover,
  &:focus-visible {
    background: var(--nd-panelHighlight);

    .rowActions {
      opacity: 1;
    }
  }
}

.rowActive {
  background: color-mix(in srgb, var(--nd-accent) 15%, transparent);

  &:hover {
    background: color-mix(in srgb, var(--nd-accent) 22%, transparent);
  }
}

// HEARTBEAT (#411): kind 別 icon を avatar 風 36px 円で統一表示
// (chat / heartbeat / command / task のすべて同じ shape)
.rowAvatar {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--nd-buttonBg);
  color: var(--nd-fg);
  opacity: 0.6;
  font-size: var(--nd-font-lg);
}

// kind=heartbeat は accent カラーで強調 (avatar 背景 + アイコン + 左の線)。
// 線は box-shadow で引く (border だと他の行より中身が 2px 右へずれる)
.rowHeartbeat {
  box-shadow: inset 2px 0 0 var(--nd-accent);

  .rowAvatar {
    background: color-mix(in srgb, var(--nd-accent) 20%, transparent);
    color: var(--nd-accentText);
    opacity: 1;
  }
}

.rowMain {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.rowTitle {
  font-size: var(--nd-font-body);
  font-weight: var(--nd-weight-bold);
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rowPreview {
  font-size: var(--nd-font-sm);
  opacity: 0.5;
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rowRight {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  flex-shrink: 0;
  gap: 2px;
}

.rowTime {
  font-size: var(--nd-font-xs);
  opacity: 0.5;
}

// スキルカラムの行アクションと同じパターン: hover で出現するインラインボタン群。
.rowActions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  opacity: 0;
  transition: opacity var(--nd-duration-base);

  // タッチ環境では常時表示（hover が無いため）
  @media (hover: none) {
    opacity: 1;
  }
}

.rowActionBtn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border-radius: var(--nd-radius-xs);
  color: var(--nd-fg);
  font-size: var(--nd-font-body);
  opacity: 0.7;
  transition: background var(--nd-duration-fast), opacity var(--nd-duration-fast), color var(--nd-duration-fast);

  &:hover {
    opacity: 1;
    background: var(--nd-buttonHoverBg);
  }
}

// 危険操作（削除）— hover で赤くする。`--nd-love` / `--nd-love-hover` は
// global.css で定義されたシステムカラー。
.rowActionBtnDanger:hover {
  color: var(--nd-love);
  background: var(--nd-love-hover);
}

// --- チャットビュー (旧来) ---

.aiColumnBody {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.aiMessages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px 0;
  scrollbar-color: var(--nd-scrollbarHandle) transparent;
  scrollbar-width: thin;
}

// MkChatMessage.vue (DM チャット) のバブルレイアウトに揃える。
.chatMsg {
  display: flex;
  align-items: flex-start;
  padding: 4px 12px;

  &.mine {
    flex-direction: row-reverse;

    .chatBubbleWrapper {
      flex-direction: row-reverse;
    }

    .chatBubble {
      background: var(--nd-accentedBg);
      border-bottom-right-radius: 4px;
    }
  }

  &:not(.mine) .chatBubble {
    border-bottom-left-radius: 4px;
  }

  // HEARTBEAT (#411): chat bubble ではなく full-width card として描画する。
  // OpenClaw WebUI に近い「自律応答 = システム由来の節 / カード」表現で、
  // ユーザー対話の bubble と視覚的に明確に区別する。
  &.heartbeat {
    padding: 6px 12px;

    .chatBubbleWrapper {
      max-width: 100%;
      width: 100%;
      flex-direction: column;
      align-items: stretch;
      gap: 0;
    }

    .chatBubble {
      width: 100%;
      max-width: 100%;
      padding: 8px 12px 10px;
      border-radius: var(--nd-radius-sm);
      background: color-mix(in srgb, var(--nd-accent) 5%, transparent);
      border: 1px solid color-mix(in srgb, var(--nd-accent) 20%, transparent);
      border-left: 3px solid var(--nd-accent);
      opacity: 1;
    }

    .copyBtn {
      position: absolute;
      top: 4px;
      right: 4px;
    }
  }
}

.heartbeatLabel {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 2px 4px;
  font-size: var(--nd-font-2xs);
  font-weight: var(--nd-weight-bold);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--nd-accentText);

  i {
    font-size: 1em;
  }
}

.chatBubbleWrapper {
  max-width: 85%;
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 4px;

  &:hover .copyBtn,
  &:focus-within .copyBtn {
    opacity: 0.5;
  }
}

.chatBubble {
  padding: 8px 12px;
  border-radius: 14px;
  background: var(--nd-panelHighlight);
  font-size: var(--nd-font-body);
  line-height: 1.5;
  word-break: break-word;
  min-width: 0;
}

.chatText {
  white-space: pre-wrap;
}

.copyBtn {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: var(--nd-radius-sm);
  opacity: 0;
  font-size: var(--nd-font-md);
  transition: opacity var(--nd-duration-base);

  // タッチ環境では常時表示（hover が無いため）
  @media (hover: none) {
    opacity: 0.5;
  }

  &:hover {
    background: var(--nd-buttonHoverBg);
    opacity: 1 !important;
  }
}

// --- Tool call / result event (中央寄せの控えめバブル) ---

// 受信箱カード (無人の書込意図, #1133)
.intentCard {
  border-left: 3px solid var(--accent);
}

.intentHeader {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  font-size: var(--nd-font-md);
}

.intentTitle {
  font-weight: var(--nd-weight-bold);
}

.intentStatus {
  margin-left: auto;
  font-size: var(--nd-font-sm);
  opacity: 0.75;
}

.intentStatus_executed {
  color: var(--success, var(--accent));
}

.intentNotes {
  padding: 0 8px 6px;
  font-size: var(--nd-font-sm);
  opacity: 0.85;
}

.intentWarn {
  color: var(--warn, var(--accent));
}

.intentActions {
  display: flex;
  gap: 8px;
  padding: 6px 8px 8px;
}

.intentRun,
.intentDismiss {
  padding: 4px 10px;
  border-radius: var(--nd-radius-sm);
  font-size: var(--nd-font-md);
}

.intentRun {
  background: var(--accent);
  color: var(--fgOnAccent);
}

.intentDismiss {
  background: var(--buttonBg);
}

.toolEvent {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 4px 12px;
  padding: 6px 10px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-sm);
  background: color-mix(in srgb, var(--nd-fg) 4%, transparent);
  font-size: var(--nd-font-xs);
  opacity: 0.8;
  transition: opacity var(--nd-duration-base);

  &:hover {
    opacity: 1;
  }
}

.toolEventHeader {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  text-align: left;
  cursor: pointer;
}

.toolIcon {
  flex-shrink: 0;
  color: var(--nd-accentText);
  opacity: 0.9;
}

.toolEventLabel {
  flex-shrink: 0;
  opacity: 0.7;
  font-weight: var(--nd-weight-medium);
}

.toolEventName {
  flex-shrink: 0;
  font-family: var(--nd-font-mono);
  font-size: var(--nd-font-body);
  padding: 1px 6px;
  border-radius: var(--nd-radius-sm);
  background: color-mix(in srgb, var(--nd-accent) 12%, transparent);
  color: var(--nd-accentText);
}

.toolEventSummary {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--nd-font-md);
  color: var(--nd-fgMuted);
}

.toolEventPreview {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: 0.6;
  font-family: var(--nd-font-mono);
  font-size: var(--nd-font-body);
}

.toolEventChevronOpen {
  rotate: 180deg;
}

.toolEventChevron {
  flex-shrink: 0;
  margin-left: auto;
  opacity: 0.5;
  font-size: var(--nd-font-body);
}

.toolEventCommentary {
  padding-left: 22px;
  white-space: pre-wrap;
  opacity: 0.85;
}

.toolEventBody {
  margin: 0;
  padding: 8px;
  border-radius: var(--nd-radius-sm);
  // 面はハイライトの有無とテーマに関係なく揃える (トークン色がダーク固定)
  background: var(--nd-codeEditorBg);
  color: var(--nd-codeEditorFg);
  font-family: var(--nd-font-mono);
  font-size: var(--nd-font-body);
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-all;
  overflow-x: auto;
  scrollbar-width: thin;

  // shiki が <pre class="shiki"><code>...</code></pre> を埋め込むので、
  // 内側 pre の browser default margin / padding を打ち消して toolEventBody の
  // padding にだけ依存させる。background は親のコード面をそのまま使うため透過に。
  :global(pre.shiki) {
    margin: 0;
    padding: 0;
    background: transparent;
    white-space: pre-wrap;
    word-break: break-all;
  }
  :global(pre.shiki code) {
    font-family: inherit;
  }
}

.markdownContent {
  white-space: normal;

  :global(p) {
    margin: 0;
  }
  :global(p + p) {
    margin-top: 0.4em;
  }
  // コードブロックの面はハイライトの有無とテーマに関係なく揃える。
  // トークン色が dark-plus 準拠でダーク固定なので、面だけ明るいと潰れる
  :global(pre) {
    position: relative;
    margin: 0.5em 0;
    padding: 8px 10px;
    padding-right: 28px;
    background: var(--nd-codeEditorBg);
    color: var(--nd-codeEditorFg);
    border-radius: var(--nd-radius-sm);
    overflow-x: auto;
    font-size: var(--nd-font-md);
  }
  // ブロック内の code は面を持たない (インライン code の装飾を打ち消す)
  :global(pre code) {
    padding: 0;
    background: transparent;
    color: inherit;
    font-family: var(--nd-font-mono);
  }
  // diff フェンスは確認ダイアログの diff と同じ色トークンで行を塗る
  // (Shiki の淡い前景色 1 色では吹き出しの中で増減が読み取れない)
  :global(.nd-md-diff-line) {
    display: block;
    // 空行が潰れないように 1 行分の高さを保証する
    min-height: 1.45em;
    margin: 0 -10px;
    padding: 0 10px;
  }
  :global(.nd-md-diff-add) {
    background: var(--nd-diffInsertBg);
  }
  :global(.nd-md-diff-del) {
    background: var(--nd-diffDeleteBg);
  }
  :global(.nd-md-diff-meta) {
    opacity: 0.6;
  }
  :global(pre button[data-md-copy]) {
    position: absolute;
    top: 4px;
    right: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border: none;
    background: transparent;
    color: inherit;
    opacity: 0.3;
    border-radius: var(--nd-radius-sm);
    cursor: pointer;
    font-size: 13px;
  }
  :global(pre:hover button[data-md-copy]) {
    opacity: 0.7;
  }
  :global(pre button[data-md-copy]:hover) {
    opacity: 1;
    background: var(--nd-buttonHoverBg);
  }
  :global(code) {
    font-family: var(--nd-font-mono);
    background: var(--nd-inlineCodeBg, rgba(0, 0, 0, 0.15));
    padding: 1px 4px;
    border-radius: var(--nd-radius-xs);
    font-size: var(--nd-font-md);
  }
  :global(pre code) {
    background: transparent;
    padding: 0;
  }
  :global(ul),
  :global(ol) {
    margin: 0.4em 0;
    padding-left: 1.4em;
  }
  :global(li) {
    margin: 0.15em 0;
  }
  :global(strong) {
    font-weight: var(--nd-weight-bold);
  }
  :global(em) {
    font-style: italic;
  }
  :global(a) {
    color: var(--nd-accentText);
    text-decoration: underline;
  }
}

.messageTyping {
  display: flex;
  gap: 4px;
  padding: 10px 12px;
  background: var(--nd-buttonBg);
  border-radius: var(--nd-radius);
}

.typingDot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.4;
  animation: typing 1.4s infinite;
}
.typingDot:nth-child(2) {
  animation-delay: 0.2s;
}
.typingDot:nth-child(3) {
  animation-delay: 0.4s;
}

@keyframes typing {
  0%, 60%, 100% {
    opacity: 0.3;
    transform: translateY(0);
  }
  30% {
    opacity: 1;
    transform: translateY(-3px);
  }
}

// Chat カラム (DeckChatColumn.vue) の入力欄スタイルに揃える。
.retryBar {
  display: flex;
  justify-content: center;
  padding: 4px 8px;
  flex-shrink: 0;

  // _button 併用のため特異度 (0,2,0) に上げる (WebView2 の flex 崩れ対策)
  .retryBtn {
    @include nd-interactive;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 14px;
    border-radius: var(--nd-radius-full);
    font-size: var(--nd-font-md);
    color: var(--nd-fg);
    background: var(--nd-panel);
    border: 1px solid var(--nd-divider);

    &:hover {
      background: var(--nd-panelHighlight);
    }
  }
}

.chatInput {
  display: flex;
  flex-direction: column;
  padding: 6px 8px 8px;
  border-top: 1px solid var(--nd-divider);
  background: var(--nd-panel);
  position: relative;
  flex-shrink: 0;
}

.chatInputRow {
  display: flex;
  align-items: flex-end;
  gap: 6px;
}

.chatTextarea {
  flex: 1;
  resize: none;
  border: none;
  background: var(--nd-panelHighlight);
  color: var(--nd-fg);
  border-radius: var(--nd-radius-lg);
  padding: 8px 12px;
  font-size: var(--nd-font-body);
  font-family: inherit;
  line-height: 1.4;
  max-height: 120px;
  outline: none;
  field-sizing: content;

  &:focus {
    box-shadow: 0 0 0 2px var(--nd-accent);
  }

  &::placeholder {
    opacity: 0.4;
  }

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
}

.chatSend {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: none;
  background: var(--nd-accent);
  color: var(--nd-fgOnAccent);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  font-size: 1em;
  transition: filter var(--nd-duration-base);

  &:disabled {
    opacity: 0.3;
    cursor: default;
  }

  &:not(:disabled):hover {
    filter: brightness(1.1);
  }
}
</style>
