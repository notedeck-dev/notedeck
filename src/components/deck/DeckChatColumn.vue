<script setup lang="ts">
import type { UnlistenFn } from '@tauri-apps/api/event'
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue'
import {
  createQuerySubscription,
  queryItemAsChatMessage,
} from '@/adapters/misskey/query'
import type {
  ChatAvailability,
  ChatMessage,
  ChatRoomDetail,
  ChatRoomInvitation,
  NormalizedDriveFile,
  NormalizedUser,
} from '@/adapters/types'
import type { ChatReactionUser } from '@/bindings'
import AccountAvatar from '@/components/common/AccountAvatar.vue'
import AppTime from '@/components/common/AppTime.vue'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import LoadingSpinner from '@/components/common/LoadingSpinner.vue'
import MkAvatar from '@/components/common/MkAvatar.vue'
import MkChatMessage from '@/components/common/MkChatMessage.vue'
import MkDrivePicker from '@/components/common/MkDrivePicker.vue'
import MkMfm from '@/components/common/MkMfm.vue'
import MkUserListItem from '@/components/common/MkUserListItem.vue'
import NoteScroller from '@/components/common/NoteScroller.vue'
import {
  listenChatReactionEvents,
  markChatRead,
} from '@/composables/chatStream'
import {
  openChatRoomQuery,
  openChatUserQuery,
} from '@/composables/querySubscriptions'
import {
  type ChatThreadTarget,
  useChatThread,
} from '@/composables/useChatThread'
import {
  type PrefetchTarget,
  useChatThreadPrefetch,
} from '@/composables/useChatThreadPrefetch'
import { useChatVisibility } from '@/composables/useChatVisibility'
import { useColumnSetup } from '@/composables/useColumnSetup'
import { showLoginPrompt } from '@/composables/useLoginPrompt'
import { useMultiAccountAdapters } from '@/composables/useMultiAccountAdapters'
import { useNewChatMessages } from '@/composables/useNewChatMessages'
import type { NoteScrollerExpose } from '@/composables/useNoteScrollerRef'
import { useNoteSound } from '@/composables/useNoteSound'
import { useUserSearch } from '@/composables/useUserSearch'
import { useVaporTransition } from '@/composables/useVaporTransition'
import { getStreamHealth } from '@/core/streamHealth'
import { i18n } from '@/i18n'
import { chatDateSeparators } from '@/services/chatDateSeparators'
import {
  chatDraftKey,
  loadChatDraft,
  saveChatDraft,
} from '@/services/chatDrafts'
import {
  buildCrossAccountHistoryEntries,
  buildPerAccountHistoryEntries,
  buildPerAccountPrefetchTargets,
  chatMessageMatchesSearch,
  type CrossAccountChatHistoryEntry as HistoryEntry,
  isChatHistoryUnread,
  isChatMessageInThread,
  matchesChatSearch,
  newChatMessageForHistory,
  type PerAccountChatHistoryEntry as PerAccountHistoryEntry,
  withLatestChatMessage,
  withLatestCrossAccountMessage,
} from '@/services/chatHistoryEntries'
import { type VariantKey, variantKeyOf } from '@/services/noteKey'
import {
  getAccountAvatarUrl,
  getAccountLabel,
  useAccountsStore,
} from '@/stores/accounts'
import { useChatMessageStore } from '@/stores/chatMessageStore'
import { useConfirm } from '@/stores/confirm'
import { type DeckColumn as DeckColumnType, useDeckStore } from '@/stores/deck'
import { useOfflineModeStore } from '@/stores/offlineMode'
import { usePrompt } from '@/stores/prompt'
import { useServersStore } from '@/stores/servers'
import { useToast } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'
import { AppError } from '@/utils/errors'
import { isImeComposing } from '@/utils/ime'
import { proxyThumbUrl } from '@/utils/mediaProxy'
import type { ColumnTabDef } from './ColumnTabs.vue'
import ColumnTabs from './ColumnTabs.vue'
import ChatInvitations from './chat/ChatInvitations.vue'
import ChatRoomInfo from './chat/ChatRoomInfo.vue'
import ChatRoomMembers from './chat/ChatRoomMembers.vue'
import ChatRooms from './chat/ChatRooms.vue'
import DeckColumn from './DeckColumn.vue'

const MkReactionPicker = defineAsyncComponent(
  () => import('@/components/common/MkReactionPicker.vue'),
)

const props = defineProps<{
  column: DeckColumnType
}>()

const isCrossAccount = computed(() => props.column.accountId == null)

const {
  account,
  columnThemeVars,
  serverIconUrl,
  serverInfoImageUrl,
  serverNotFoundImageUrl,
  serverErrorImageUrl,
  isLoading,
  error,
  initAdapter,
  getAdapter,
} = useColumnSetup(() => props.column)

const accountsStore = useAccountsStore()
const deckStore = useDeckStore()
const offlineModeStore = useOfflineModeStore()
const multiAdapters = useMultiAccountAdapters()

/**
 * 操作先アカウントの adapter。全アカウント面は共有キャッシュ、per-account は
 * カラムの adapter (まだ無ければ作る)
 */
async function adapterFor(accountId: string) {
  if (isCrossAccount.value) return multiAdapters.getOrCreate(accountId)
  return getAdapter() ?? (await initAdapter())
}

async function apiFor(accountId: string) {
  const adapter = await adapterFor(accountId)
  if (!adapter) throw new Error(`account not found: ${accountId}`)
  return adapter.api
}
const chatMessageStore = useChatMessageStore()
const serversStore = useServersStore()
const { prefetch: prefetchThreads } = useChatThreadPrefetch()

/** cross-account history entry のサーバー favicon URL を解決する。 */
function resolveEntryServerIcon(host: string): string {
  const url =
    serversStore.servers.get(host)?.iconUrl || `https://${host}/favicon.ico`
  return proxyThumbUrl(url, 28) ?? url
}

/** 2 アカウント以上ログイン中の cross-account view でのみサーバーバッジを出す。 */
const showServerBadge = computed(
  () => isCrossAccount.value && accountsStore.accounts.length >= 2,
)

function entryBadgeTitle(entry: HistoryEntry): string {
  const acc = accountsStore.accounts.find((a) => a.id === entry.accountId)
  if (!acc) return entry.serverHost
  return `@${acc.username}@${acc.host}`
}

/**
 * 操作対象アカウントが投稿可能 (token 保持) かをチェックする (#460)。
 * ログアウト中・ゲストアカウントでチャットカラムを開けるようになったので、
 * リアクションピッカーを開く / 送信 / 添付など auth 必須操作の **ボタン押下直後** に
 * 呼んで早期 return する。トーストは TL カラム等と同じ共通 `showLoginPrompt()` を使う。
 */
function ensureActiveAccountAuth(): boolean {
  const accId = activeAccountId.value
  const acc = accountsStore.accounts.find((a) => a.id === accId)
  if (!acc?.hasToken) {
    showLoginPrompt()
    return false
  }
  return true
}

/**
 * 投稿/リアクション/添付などの auth 必須操作時の **遅延エラーハンドリング** (#460)。
 * 通常は `ensureActiveAccountAuth` で先回り誘導しているが、ネットワーク経由で
 * token 失効が判明するケースもある (サーバ BAN / 別端末でログアウト等) ので保険として残す。
 */
function handleActionError(e: unknown) {
  const err = AppError.from(e)
  if (err.isAuth) {
    showLoginPrompt()
    return
  }
  error.value = err
}

const chatSound = useNoteSound(() => account.value?.host, 'syuilo/waon')

// ミュートユーザーのチャットを「存在ごと」隠す（#575、本家にない独自仕様）
const { isPartnerMuted, isMessageHidden } = useChatVisibility()

const viewMode = ref<'history' | 'conversation' | 'start'>('history')

// 会話 thread の状態機械 (#707): cache hydrate → API reconcile → ライブ購読の
// ladder (#460 B-1/B-2) と message id 管理 (B-5) は useChatThread に抽出済み。
// ここは port (Tauri commands / adapter 解決 / WS 購読) を束ねるだけ。
const thread = useChatThread({
  store: chatMessageStore,
  getCached: async (accountId, threadId, untilId, limit) => {
    const adapter = await adapterFor(accountId)
    if (!adapter) return []
    return adapter.api.getCachedChatThreadMessages(threadId, { untilId, limit })
  },
  resolveApi: async (accountId) => {
    // cross-account は multiAdapters、per-account はカラムの adapter
    const adapter = isCrossAccount.value
      ? await multiAdapters.getOrCreate(accountId)
      : getAdapter()
    if (!adapter) return null
    return {
      fetch: (target, opts) =>
        target.kind === 'room'
          ? adapter.api.getChatRoomMessages(target.roomId, opts)
          : adapter.api.getChatUserMessages(target.otherId, opts),
    }
  },
  subscribe: async (accountId, target, handlers) => {
    // cross-account は共有 adapter の WS を明示的に張る
    // (per-account はカラムの adapter が接続済み)
    if (isCrossAccount.value) {
      const adapter = await multiAdapters.getOrCreate(accountId)
      adapter?.stream.connect()
    }
    const sub = createQuerySubscription({
      open: () =>
        target.kind === 'room'
          ? openChatRoomQuery(accountId, target.roomId)
          : openChatUserQuery(accountId, target.otherId),
      onInsert: (item) => {
        const msg = queryItemAsChatMessage(item)
        if (msg) handlers.onInsert(msg)
      },
      onDelete: (id) => handlers.onDelete(id),
    })
    return {
      dispose: () => sub.dispose(),
      markRead: (messageId) => {
        const subscriptionId = sub.subscriptionId
        if (!subscriptionId) return
        markChatRead(accountId, subscriptionId, messageId).catch((e) =>
          console.warn('[chat] read failed:', e),
        )
      },
    }
  },
  onIncoming: (msg) => onNewMessage(msg),
  getMyUserId: (accountId) => getUserIdForAccount(accountId),
  isViewing: () => document.visibilityState === 'visible',
})

const { messages } = thread
const currentRoomId = computed(() =>
  thread.target.value?.kind === 'room' ? thread.target.value.roomId : null,
)
const currentOtherId = computed(() =>
  thread.target.value?.kind === 'user' ? thread.target.value.otherId : null,
)
const conversationTitle = ref('')
const conversationOtherAvatarUrl = ref<string | null>(null)
const conversationAccountId = ref<string | null>(null)
const conversationServerHost = ref<string | null>(null)
const messageText = ref('')
const isSending = ref(false)
const showEmojiPicker = ref(false)
const showDrivePicker = ref(false)
// ピッカーの退場は _popup.scss の panelLeave (--nd-duration-base) と同じ時間
const PICKER_LEAVE_MS = 150
const emojiPickerT = useVaporTransition(showEmojiPicker, {
  leaveDuration: PICKER_LEAVE_MS,
})
const drivePickerT = useVaporTransition(showDrivePicker, {
  leaveDuration: PICKER_LEAVE_MS,
})
const attachedFile = ref<NormalizedDriveFile | null>(null)
const textareaRef = ref<HTMLTextAreaElement | null>(null)

// --- Cross-account history ---
// entry 構築ロジックは utils/chatHistoryEntries.ts に抽出済み (#707)
const historyEntries = shallowRef<HistoryEntry[]>([])

/** entry 構築時にアカウント id から自分の userId を引く (自分発信の DM 判定用)。 */
function getUserIdForAccount(accountId: string): string | undefined {
  return accountsStore.accounts.find((a) => a.id === accountId)?.userId
}

// 履歴 view (#483) の絞り込み。AI カラム ([DeckAiColumn.vue]) と同じ
// header-extra 入力 + 大文字小文字無視の substring match パターン。
// 検索対象は thread 名 (`entry.name`) + 直近メッセージのプレビュー本文
// (`entry.message.text`)。
const searchQuery = ref('')

// サーバー検索 (本家 home.home.vue / room.search.vue の chat/messages/search)。
// 入力中は手元の絞り込み、Enter でサーバーに聞いて結果に差し替える。
// 入力を変えたら手元の絞り込みに戻る
const homeServerHits = ref<
  { msg: ChatMessage; accountId: string; host: string }[] | null
>(null)
// 会話内の結果はストアのキーで持つ (リアクション・削除が通常表示と同じ経路で反映される)
const convServerHitKeys = ref<VariantKey[] | null>(null)
const isServerSearching = ref(false)
watch(searchQuery, () => {
  homeServerHits.value = null
})

function searchFailed(e: unknown) {
  toast.show(
    i18n.tsx._deckChatColumn.failed({ hint: AppError.from(e).hint }),
    'error',
  )
}

async function runHomeServerSearch(e: KeyboardEvent) {
  const q = searchQuery.value.trim()
  if (isImeComposing(e) || !q || isServerSearching.value) return
  isServerSearching.value = true
  const results = await Promise.allSettled(
    invitationAccounts.value.map(async (acc) =>
      (await (await apiFor(acc.id)).searchChatMessages(q)).map((msg) => ({
        msg,
        accountId: acc.id,
        host: acc.host,
      })),
    ),
  )
  isServerSearching.value = false
  // 待っている間に入力が変わっていたら捨てる
  if (searchQuery.value.trim() !== q) return
  const failed = results.find((r) => r.status === 'rejected')
  if (failed && results.every((r) => r.status === 'rejected')) {
    searchFailed(failed.reason)
    return
  }
  homeServerHits.value = results.flatMap((r) =>
    r.status === 'fulfilled' ? r.value : [],
  )
}

async function runConvServerSearch(e: KeyboardEvent) {
  const q = convSearchQuery.value.trim()
  const accId = activeAccountId.value
  // 待つ前に対象の会話を固定する (待っている間に別の会話へ移ることがある)
  const conversation = draftKey.value
  const scope = { userId: currentOtherId.value, roomId: currentRoomId.value }
  if (isImeComposing(e) || !q || !accId || isServerSearching.value) return
  isServerSearching.value = true
  try {
    const hits = await (await apiFor(accId)).searchChatMessages(q, scope)
    // 待っている間に入力か会話が変わっていたら捨てる
    if (convSearchQuery.value.trim() !== q || draftKey.value !== conversation)
      return
    chatMessageStore.put(hits)
    // 会話は古い順に並べる
    convServerHitKeys.value = [...hits]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(variantKeyOf)
  } catch (err) {
    searchFailed(err)
  } finally {
    isServerSearching.value = false
  }
}

const filteredHistoryEntries = computed<HistoryEntry[]>(() =>
  homeServerHits.value
    ? buildCrossAccountHistoryEntries(
        homeServerHits.value,
        getUserIdForAccount,
      ).filter((e) => !(!e.isRoom && isPartnerMuted(e.accountId, e.otherId)))
    : historyEntries.value.filter(
        (e) =>
          !(!e.isRoom && isPartnerMuted(e.accountId, e.otherId)) &&
          matchesChatSearch(searchQuery.value, e.name, e.message.text),
      ),
)

// 会話 view 内検索 (#483 v1)。トグル式で、有効時は messages を本文 + 送信者名で
// 大文字小文字無視 substring filter する。loadOlder と scrollToBottom は
// searchQuery 非空時に抑止して、検索中の自動スクロール / 履歴継ぎ足しを止める。
const showConvSearch = ref(false)
const convSearchQuery = ref('')
watch(convSearchQuery, () => {
  convServerHitKeys.value = null
})
const convSearchInputRef = ref<HTMLInputElement | null>(null)
// ヘッダーのボタンから下りてくるので、メニューと同じ登場 / 退場にする
// (退場は _popup.scss の menuLeave = --nd-duration-base)
const convSearchT = useVaporTransition(showConvSearch, {
  leaveDuration: PICKER_LEAVE_MS,
})

function toggleConvSearch() {
  showConvSearch.value = !showConvSearch.value
  if (showConvSearch.value) {
    nextTick(() => convSearchInputRef.value?.focus())
  } else {
    convSearchQuery.value = ''
  }
}

function closeConvSearch() {
  showConvSearch.value = false
  convSearchQuery.value = ''
}

const filteredMessages = computed(() => {
  // ミュート送信者の発言は常に隠す（room 内個別発言にも適用）。検索の前段。
  const acc = activeAccountId.value
  const visible = (
    convServerHitKeys.value
      ? chatMessageStore.resolve(convServerHitKeys.value)
      : messages.value
  ).filter((m) => !isMessageHidden(acc, m))
  if (convServerHitKeys.value) return visible
  const q = convSearchQuery.value
  if (!q.trim()) return visible
  return visible.filter((m) => chatMessageMatchesSearch(q, m))
})

// 日付が変わる所に区切りを出す (#1207)。表示している並びで判定する
const dateSeparators = computed(() =>
  chatDateSeparators(filteredMessages.value),
)

const hasNoConvSearchHits = computed(
  () =>
    convSearchQuery.value.trim() !== '' && filteredMessages.value.length === 0,
)

const isConvSearching = computed(() => convSearchQuery.value.trim() !== '')

// Per-account: chatHistory も store のキー参照で resolve する (B-5 / #1270)。
const chatHistoryKeys = ref<VariantKey[]>([])
const chatHistory = computed(() =>
  chatMessageStore.resolve(chatHistoryKeys.value),
)

const myUserId = computed(() => {
  if (isCrossAccount.value) {
    if (!conversationAccountId.value) return undefined
    return accountsStore.accounts.find(
      (a) => a.id === conversationAccountId.value,
    )?.userId
  }
  if (!account.value) return undefined
  return account.value.userId
})

// 1on1 リアクションの reactor 逆算 (本家準拠) 用の自分のアバター。
const myAvatarUrl = computed(() => {
  const acc = isCrossAccount.value
    ? accountsStore.accounts.find((a) => a.id === conversationAccountId.value)
    : account.value
  return acc?.avatarUrl ?? null
})

// --- Active account for conversation (cross-account or per-account) ---
const activeAccountId = computed(() =>
  isCrossAccount.value ? conversationAccountId.value : props.column.accountId,
)
const activeServerHost = computed(() => {
  if (isCrossAccount.value) return conversationServerHost.value
  return account.value?.host ?? null
})

/**
 * オフラインで履歴の取得を見送った。解除されたら (会話を開いていたなら履歴に
 * 戻ったときに) 取り直す。見送ったその場で立てる: 読み込みの途中でオフラインに
 * 入ることがある
 */
const connectSkippedOffline = ref(false)
/** オフライン中にキャッシュだけで開いた会話。解除されたら開き直して購読を張る */
let conversationOpenedOffline:
  | HistoryEntry
  | PerAccountHistoryEntry
  | ConversationTarget
  | null = null

async function connect() {
  error.value = null
  isLoading.value = true
  connectSkippedOffline.value = false

  if (isCrossAccount.value) {
    await connectCrossAccount()
  } else {
    await connectPerAccount()
  }
}

/**
 * ログアウト中 / API エラー時のキャッシュ fallback (#460)。
 * `apiGetCachedChatHistory` はトークンを要求しないので、ログアウト後でも
 * `chat_messages_cache` に残っている履歴を表示できる。
 */
async function loadCachedHistory(accountId: string): Promise<ChatMessage[]> {
  try {
    const adapter = await adapterFor(accountId)
    return adapter ? await adapter.api.getCachedChatHistory(100) : []
  } catch {
    return []
  }
}

async function connectPerAccount() {
  if (!account.value) {
    isLoading.value = false
    return
  }

  // 1. キャッシュから先に読み込んで即時 render (B-2 hydrate)。これにより
  //    「起動直後/タブ切替直後にチャット履歴が瞬時に出る」体感を実現する。
  if (props.column.accountId) {
    const cached = await loadCachedHistory(props.column.accountId)
    if (cached.length > 0) {
      setChatHistory(cached)
      isLoading.value = false
    }
  }

  // ログアウト中はキャッシュだけで終わり (B-1)。「ログアウト中」バナーは
  // DeckColumn が自動表示する。オフライン中も同じ (#1350)
  if (!account.value.hasToken || offlineModeStore.isOfflineMode) {
    if (offlineModeStore.isOfflineMode) connectSkippedOffline.value = true
    isLoading.value = false
    return
  }

  if (props.column.accountId) newChatMessages.watch([props.column.accountId])

  // 2. 並行で API fetch して reconcile (server is source of truth で完全置換)
  try {
    const adapter = await initAdapter()
    if (!adapter) return

    const userHistory = await adapter.api.getChatHistory()

    let roomHistory: ChatMessage[] = []
    if (props.column.accountId) {
      roomHistory = await adapter.api.getChatRoomHistory(100)
    }

    setChatHistory(
      [...userHistory, ...roomHistory].sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      ),
    )

    // B-6: 各 thread の messages を裏で prefetch (UI 変更なし)。
    // `chat/history` API は thread あたり最新 1 件しか返さないため、
    // history view を表示しただけでは過去に開いたことのない thread が
    // 最新 1 件しか cache に入らない。これを埋める。
    if (props.column.accountId) {
      void prefetchThreads(
        buildPerAccountPrefetchTargets(
          props.column.accountId,
          account.value.userId,
          [...userHistory, ...roomHistory],
        ),
      )
    }
  } catch (e) {
    // 取得の途中でオフラインモードに入って止まった。解除で取り直す (#1350)
    if (offlineModeStore.isOfflineMode) connectSkippedOffline.value = true
    // キャッシュで既に hydrate 済みならエラー表示しない (B-1 fallback と同じ判断)。
    // 「オフライン」表示は DeckColumn の offlineBanner に任せる。
    if (chatHistoryKeys.value.length === 0) {
      error.value = AppError.from(e)
    }
  } finally {
    isLoading.value = false
  }
}

/**
 * Per-account history を store + IDs に流す (B-5)。`chatMessageStore.put` で
 * 実体を入れ、`chatHistoryKeys` に id を持たせて UI には computed `chatHistory`
 * から resolve させる。
 */
function setChatHistory(msgs: ChatMessage[]) {
  chatMessageStore.put(msgs)
  chatHistoryKeys.value = msgs.map(variantKeyOf)
}

async function connectCrossAccount() {
  // ログアウト中のアカウントもキャッシュから履歴を出す (#460)。`hasToken` filter を外す。
  const accounts = accountsStore.accounts
  if (accounts.length === 0) {
    isLoading.value = false
    return
  }

  // 1. 全アカウントのキャッシュを並列取得して即時 render (B-2 hydrate)
  const cachedResults = await Promise.all(
    accounts.map(async (acc) => {
      const cached = await loadCachedHistory(acc.id)
      return cached.map((msg) => ({
        msg,
        accountId: acc.id,
        host: acc.host,
      }))
    }),
  )
  const cachedAll = cachedResults.flat()
  if (cachedAll.length > 0) {
    chatMessageStore.put(cachedAll.map((x) => x.msg))
    historyEntries.value = buildCrossAccountHistoryEntries(
      cachedAll,
      getUserIdForAccount,
    )
    isLoading.value = false
  }

  // オフライン中はキャッシュだけで終わり (取得も先読みもしない、#1350)
  if (offlineModeStore.isOfflineMode) {
    connectSkippedOffline.value = true
    isLoading.value = false
    return
  }

  // 2. 並行で API fetch して reconcile。ログイン中アカウントは fresh、
  //    ログアウト中は引き続き cache (上の hydrate と同じ結果)、API エラー時は cache fallback。
  const results = await Promise.allSettled(
    accounts.map(async (acc) => {
      if (!acc.hasToken) {
        const cached = await loadCachedHistory(acc.id)
        return cached.map((msg) => ({
          msg,
          accountId: acc.id,
          host: acc.host,
        }))
      }

      const adapter = await multiAdapters.getOrCreate(acc.id)
      if (!adapter) return []
      try {
        const userHistory = await adapter.api.getChatHistory()
        let roomHistory: ChatMessage[] = []
        try {
          roomHistory = await adapter.api.getChatRoomHistory(100)
        } catch {
          // room chat not supported
        }
        return [...userHistory, ...roomHistory].map((msg) => ({
          msg,
          accountId: acc.id,
          host: acc.host,
        }))
      } catch {
        // API エラー → キャッシュ fallback
        const cached = await loadCachedHistory(acc.id)
        return cached.map((msg) => ({
          msg,
          accountId: acc.id,
          host: acc.host,
        }))
      }
    }),
  )

  const allMessages: { msg: ChatMessage; accountId: string; host: string }[] =
    []
  for (const r of results) {
    if (r.status === 'fulfilled') allMessages.push(...r.value)
  }
  chatMessageStore.put(allMessages.map((x) => x.msg))
  historyEntries.value = buildCrossAccountHistoryEntries(
    allMessages,
    getUserIdForAccount,
  )
  isLoading.value = false

  // B-6: ログイン中アカウントの thread を裏で prefetch (UI 変更なし)。
  const tokenAccountIds = new Set(
    accounts.filter((a) => a.hasToken).map((a) => a.id),
  )
  const prefetchTargets: PrefetchTarget[] = []
  for (const e of historyEntries.value) {
    if (!tokenAccountIds.has(e.accountId)) continue
    const tid = e.isRoom ? e.roomId : e.otherId
    if (!tid) continue
    prefetchTargets.push({
      accountId: e.accountId,
      isRoom: e.isRoom,
      targetId: tid,
    })
  }
  // 取得の途中でオフラインモードに入ると、各口座はキャッシュに落ちて終わる。解除で
  // 取り直す (#1350)
  if (offlineModeStore.isOfflineMode) {
    connectSkippedOffline.value = true
    return
  }
  void prefetchThreads(prefetchTargets)
}

/**
 * 履歴を経由せず直接会話を開くための軽量ターゲット (プロフィールからの DM 起動、
 * 通知からのルーム)。`message` を持たないため `openConversation` 内の
 * `entry.message` 参照は `'message' in entry` でガードする。
 */
type ConversationTarget = {
  name: string
  avatarUrl?: string
  accountId: string
  serverHost: string | null
} & ({ isRoom: false; otherId: string } | { isRoom: true; roomId: string })

const perAccountHistoryEntries = computed<PerAccountHistoryEntry[]>(() =>
  buildPerAccountHistoryEntries(chatHistory.value, myUserId.value),
)

const filteredPerAccountEntries = computed<PerAccountHistoryEntry[]>(() =>
  homeServerHits.value
    ? buildPerAccountHistoryEntries(
        homeServerHits.value
          .map((h) => h.msg)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        myUserId.value,
      ).filter(
        (e) =>
          !(!e.isRoom && isPartnerMuted(props.column.accountId, e.otherId)),
      )
    : perAccountHistoryEntries.value.filter(
        (e) =>
          !(!e.isRoom && isPartnerMuted(props.column.accountId, e.otherId)) &&
          matchesChatSearch(searchQuery.value, e.name, e.message.text),
      ),
)

// 開いた会話の未読の点は、履歴を取り直すまで手元で消しておく
// (会話を開くと本家側で既読になるが、履歴の entry は取り直さないと変わらない)
const openedMessageKeys = ref(new Set<VariantKey>())

/** 履歴の未読の点 (#1207)。判定は isChatHistoryUnread */
function isUnread(
  message: ChatMessage,
  accountId: string | null,
  myId: string | undefined,
): boolean {
  const acc = accountsStore.accounts.find((a) => a.id === accountId)
  return isChatHistoryUnread(message, myId, {
    loggedOut: !acc?.hasToken,
    openedKeys: openedMessageKeys.value,
  })
}

const hasNoSearchHits = computed(() => {
  if (!searchQuery.value.trim()) return false
  return isCrossAccount.value
    ? filteredHistoryEntries.value.length === 0 &&
        (historyEntries.value.length > 0 || homeServerHits.value !== null)
    : filteredPerAccountEntries.value.length === 0 &&
        (perAccountHistoryEntries.value.length > 0 ||
          homeServerHits.value !== null)
})

async function openConversation(
  entry: HistoryEntry | PerAccountHistoryEntry | ConversationTarget,
) {
  // 検索 state は thread をまたいで持ち越さない。
  showConvSearch.value = false
  convSearchQuery.value = ''
  showNewIndicator.value = false
  convTab.value = 'chat'
  roomDetail.value = null

  if ('message' in entry) {
    openedMessageKeys.value = new Set(openedMessageKeys.value).add(
      variantKeyOf(entry.message),
    )
  }
  // 通知から開いたルームは名前を持たない。開いた後で会話のメッセージから埋める (#1357)
  conversationTitle.value = entry.name || i18n.ts._deckChatColumn.room
  conversationOtherAvatarUrl.value = entry.avatarUrl ?? null
  isLoading.value = true
  error.value = null

  // Determine accountId and serverHost
  const entryAccountId =
    'accountId' in entry ? entry.accountId : props.column.accountId
  const entryServerHost =
    'serverHost' in entry ? entry.serverHost : account.value?.host
  conversationAccountId.value = entryAccountId ?? null
  conversationServerHost.value = entryServerHost ?? null

  if (!entryAccountId) {
    isLoading.value = false
    return
  }

  // ログアウト判定 (cross-account では entry のアカウント、per-account では現アカウント)
  const entryAccount = accountsStore.accounts.find(
    (a) => a.id === entryAccountId,
  )
  const isLoggedOut = !entryAccount?.hasToken

  const target: ChatThreadTarget = entry.isRoom
    ? {
        kind: 'room',
        roomId:
          ('roomId' in entry ? entry.roomId : undefined) ??
          ('message' in entry ? (entry.message.toRoomId ?? '') : ''),
      }
    : {
        kind: 'user',
        otherId:
          'otherId' in entry && entry.otherId
            ? entry.otherId
            : 'message' in entry
              ? entry.message.fromUserId === myUserId.value
                ? (entry.message.toUserId ?? '')
                : entry.message.fromUserId
              : '',
      }

  conversationOpenedOffline = offlineModeStore.isOfflineMode ? entry : null
  if (
    target.kind === 'room' &&
    !isLoggedOut &&
    !offlineModeStore.isOfflineMode
  ) {
    void loadRoomDetail(entryAccountId, target.roomId)
  }
  try {
    const outcome = await thread.open(entryAccountId, target, {
      // オフライン中もログアウト中と同じくキャッシュだけで開く (#1350)
      loggedOut: isLoggedOut || offlineModeStore.isOfflineMode,
      // cache hydrate できた時点で即表示する (B-2)
      onHydrated: () => {
        viewMode.value = 'conversation'
        isLoading.value = false
        scrollToBottom()
      },
    })
    if (outcome === 'aborted') return
    if (!entry.name) {
      const roomName = messages.value.find((m) => m.toRoom?.name)?.toRoom?.name
      if (roomName) conversationTitle.value = roomName
    }
    viewMode.value = 'conversation'
    scrollToBottom()
  } catch (e) {
    error.value = AppError.from(e)
  } finally {
    isLoading.value = false
  }
}

function onNewMessage(msg: ChatMessage) {
  if (thread.has(msg)) return
  // ミュート送信者の着信は存在ごと無視（append もサウンドもしない）
  if (isMessageHidden(activeAccountId.value, msg)) return
  // append で DOM が伸びる前に「最下部付近にいたか」を測る
  const wasNearBottom = isNearBottom()
  thread.append(msg)
  // 全アカウント面はカラムにアカウントが無いので、会話のアカウントのサーバーで鳴らす
  if (!props.column.soundMuted) {
    chatSound.play(activeServerHost.value ?? undefined)
  }
  // 検索中・過去ログ閲覧中は表示位置を維持する (強制スクロールで読書位置を失わない)。
  if (!isConvSearching.value && wasNearBottom) scrollToBottom()
  else if (!wasNearBottom) showNewIndicator.value = true
}

// 下端から離れて読んでいる間に新着が来たら「新しいメッセージ」を出す
// (本家 room.vue の showIndicator)。押すか下端まで戻ると消える
const showNewIndicator = ref(false)

function onNewIndicatorClick() {
  showNewIndicator.value = false
  scrollToBottom()
}

// --- メッセージを送る相手を選ぶ (本家 home.home.vue の startChat、1 対 1 だけ) ---
/** 送る側のアカウントの候補。全アカウント面でだけ選ばせる */
const startAccounts = computed(() =>
  isCrossAccount.value ? accountsStore.accounts.filter((a) => a.hasToken) : [],
)
const canStartChat = computed(() =>
  isCrossAccount.value
    ? startAccounts.value.length > 0
    : !!account.value?.hasToken,
)
const startAccountId = ref<string | null>(null)
const {
  query: startQuery,
  results: startResults,
  searching: startSearching,
  error: startError,
  retry: retryStartSearch,
} = useUserSearch(() => startAccountId.value)
// チャットは同じサーバーのユーザーとしかできない (本家の chatNotAvailableInOtherAccount)。
// 自分自身も相手にはできない
const startCandidates = computed(() => {
  const myId = startAccountId.value
    ? getUserIdForAccount(startAccountId.value)
    : undefined
  return startResults.value.filter((u) => !u.host && u.id !== myId)
})
watch(startAccountId, () => {
  if (startQuery.value.trim()) void retryStartSearch()
})

function openStartChat() {
  startAccountId.value =
    props.column.accountId ?? startAccounts.value[0]?.id ?? null
  startQuery.value = ''
  viewMode.value = 'start'
}

function startChatWith(user: NormalizedUser) {
  const acc = accountsStore.accounts.find((a) => a.id === startAccountId.value)
  if (!acc) return
  void openConversation({
    name: user.name || user.username,
    avatarUrl: user.avatarUrl ?? undefined,
    accountId: acc.id,
    serverHost: acc.host,
    isRoom: false,
    otherId: user.id,
  })
}

// --- 履歴のタブ (ホーム / 招待) とルームのタブ (メッセージ / メンバー / 情報) ---
// 本家 pages/chat/home.vue / room.vue の headerTabs。検索は見出しのボタンに既にある
const { confirm } = useConfirm()
const { prompt } = usePrompt()
const toast = useToast()

type HistoryTab = 'home' | 'invitations' | 'joining' | 'owned'
const historyTab = ref<HistoryTab>('home')
const historyTabDefs = computed<ColumnTabDef[]>(() => [
  { value: 'home', label: i18n.ts._deckChatColumn.tabHome, icon: 'home' },
  {
    value: 'invitations',
    label: i18n.ts._deckChatColumn.invitations,
    icon: 'ticket',
  },
  {
    value: 'joining',
    label: i18n.ts._deckChatColumn.joiningRooms,
    icon: 'users-group',
  },
  {
    value: 'owned',
    label: i18n.ts._deckChatColumn.yourRooms,
    icon: 'settings',
  },
])
/** 招待を取りに行くアカウント (ログイン中のものだけ) */
const invitationAccounts = computed(() =>
  isCrossAccount.value
    ? startAccounts.value.map((a) => ({ id: a.id, host: a.host }))
    : account.value?.hasToken
      ? [{ id: account.value.id, host: account.value.host }]
      : [],
)

function onInvitationJoined(
  accountId: string,
  host: string,
  invitation: ChatRoomInvitation,
) {
  const room = invitation.room
  if (!room) return
  historyTab.value = 'home'
  void openConversation({
    name: room.name ?? '',
    accountId,
    serverHost: host,
    isRoom: true,
    roomId: room.id,
  })
}

function openRoom(accountId: string, host: string, room: ChatRoomDetail) {
  historyTab.value = 'home'
  void openConversation({
    name: room.name ?? '',
    accountId,
    serverHost: host,
    isRoom: true,
    roomId: room.id,
  })
}

/** 「メッセージを送る」の画面からルームを作る (本家 home.home.vue の createRoom) */
async function createRoom() {
  const acc = accountsStore.accounts.find((a) => a.id === startAccountId.value)
  if (!acc) return
  const name = (
    await prompt({ title: i18n.ts._deckChatColumn.createRoom })
  )?.trim()
  if (!name) return
  try {
    const room = await (await apiFor(acc.id)).createChatRoom(name)
    openRoom(acc.id, acc.host, room)
  } catch (e) {
    toast.show(
      i18n.tsx._deckChatColumn.failed({ hint: AppError.from(e).hint }),
      'error',
    )
  }
}

type ConvTab = 'chat' | 'members' | 'info'
const convTab = ref<ConvTab>('chat')
const convTabDefs = computed<ColumnTabDef[]>(() => [
  { value: 'chat', label: i18n.ts._deckChatColumn.messages, icon: 'messages' },
  { value: 'members', label: i18n.ts._deckChatColumn.members, icon: 'users' },
  { value: 'info', label: i18n.ts._deckChatColumn.info, icon: 'info-circle' },
])
/** 開いているルームの詳細。取れるまで (と DM では) タブを出さない */
const roomDetail = ref<ChatRoomDetail | null>(null)
const showConvTabs = computed(
  () => viewMode.value === 'conversation' && roomDetail.value !== null,
)

async function loadRoomDetail(accountId: string, roomId: string) {
  try {
    const detail = await (await apiFor(accountId)).getChatRoom(roomId)
    // 取得中に別の会話へ移っていたら捨てる
    if (currentRoomId.value !== roomId) return
    // 招待は届いているが未参加のルーム (通知などから直接開いた)。本家 room.vue と同じく
    // 参加するか尋ね、断ったら履歴に戻す
    if (detail.invitationExists) {
      const ok = await confirm({
        title: detail.name ?? i18n.ts._deckChatColumn.room,
        message: i18n.ts._deckChatColumn.confirmAcceptInvitation,
        okLabel: i18n.ts._deckChatColumn.join,
      })
      if (currentRoomId.value !== roomId) return
      if (!ok) {
        goBack()
        return
      }
      try {
        await (await apiFor(accountId)).joinChatRoom(roomId)
      } catch (e) {
        toast.show(
          i18n.tsx._deckChatColumn.failed({ hint: AppError.from(e).hint }),
          'error',
        )
        if (currentRoomId.value === roomId) goBack()
        return
      }
      if (currentRoomId.value !== roomId) return
      const host = conversationServerHost.value
      if (host)
        openRoom(accountId, host, { ...detail, invitationExists: false })
      return
    }
    // タブの段が出るぶん会話が縮むので、下端を見ていたら下端に戻す
    const wasNearBottom = isNearBottom()
    roomDetail.value = detail
    if (detail.name) conversationTitle.value = detail.name
    if (wasNearBottom) scrollToBottom()
  } catch {
    // 詳細が取れなくても会話は使える (タブが出ないだけ)
  }
}

function onRoomUpdated(room: ChatRoomDetail) {
  roomDetail.value = room
  if (room.name) conversationTitle.value = room.name
}

/** 退出・削除でルームから居なくなった。履歴に戻って取り直す */
function onRoomGone() {
  goBack()
  void connect()
}

watch(convTab, (tab) => {
  if (tab === 'chat') scrollToBottom()
})

function goBack() {
  convTab.value = 'chat'
  roomDetail.value = null
  if (viewMode.value === 'start') {
    viewMode.value = 'history'
    return
  }
  reflectLatestIntoHistory()
  thread.close()
  conversationOpenedOffline = null
  viewMode.value = 'history'
  conversationAccountId.value = null
  conversationServerHost.value = null
  // 検索 state は view ごとに独立。view 切替時に持ち越さない。
  searchQuery.value = ''
  showConvSearch.value = false
  convSearchQuery.value = ''
}

/**
 * 会話で見た最新メッセージ (受信・送信) を履歴の並びとプレビューに反映する
 * (#1216)。履歴は購読していないので、取り直すまで古いままになっていた。
 * 見た会話なので未読の点も出さない
 */
function reflectLatestIntoHistory() {
  const latest = messages.value.at(-1)
  if (!latest) return
  openedMessageKeys.value = new Set(openedMessageKeys.value).add(
    variantKeyOf(latest),
  )
  if (isCrossAccount.value) {
    const accountId = conversationAccountId.value
    const host =
      conversationServerHost.value ??
      accountsStore.accounts.find((a) => a.id === accountId)?.host
    if (!accountId || !host) return
    chatMessageStore.put([latest])
    historyEntries.value = withLatestCrossAccountMessage(
      historyEntries.value,
      { msg: latest, accountId, host },
      getUserIdForAccount,
    )
  } else {
    setChatHistory(withLatestChatMessage(chatHistory.value, latest))
  }
}

// 別の会話に来た新着を履歴の並び・プレビュー・未読の点に反映する。会話を
// 開いている間も履歴は裏で直しておき、戻ったときに古い並びを見せない
const newChatMessages = useNewChatMessages((accountId, received) => {
  if (isCrossAccount.value) {
    if (!accountsStore.accounts.some((a) => a.id === accountId)) return
  } else if (accountId !== props.column.accountId) {
    return
  }
  const msg = newChatMessageForHistory(received)
  const myId = getUserIdForAccount(accountId)
  // 開いている会話の分も来ることがある (ウィンドウが裏で既読を送らなかった分)。
  // 会話にはもう出ていて、履歴へは戻るときに reflectLatestIntoHistory が足す。
  // ここで store に入れると、届くまでの 3 秒に付いたリアクションを古い本文で潰す
  if (
    viewMode.value === 'conversation' &&
    activeAccountId.value === accountId &&
    isChatMessageInThread(msg, thread.target.value, myId)
  ) {
    return
  }
  if (isCrossAccount.value) {
    const host = accountsStore.accounts.find((a) => a.id === accountId)?.host
    if (!host) return
    chatMessageStore.put([msg])
    historyEntries.value = withLatestCrossAccountMessage(
      historyEntries.value,
      { msg, accountId, host },
      getUserIdForAccount,
    )
  } else {
    setChatHistory(withLatestChatMessage(chatHistory.value, msg))
  }
})
// 全アカウントのカラムは、開いた後に追加 / 再ログインしたアカウントの新着も受ける (#1223)
if (isCrossAccount.value) {
  // オフラインの間は張らない。解除で一覧が戻り、張り直される (#1350)
  newChatMessages.follow(() =>
    offlineModeStore.isOfflineMode
      ? []
      : accountsStore.accounts.filter((a) => a.hasToken).map((a) => a.id),
  )
}

const canSend = computed(() => {
  if (isSending.value || isUploadingFile.value) return false
  return messageText.value.trim().length > 0 || attachedFile.value !== null
})

async function sendMessage() {
  if (!canSend.value) return
  const accId = activeAccountId.value
  if (!accId) return
  if (!ensureActiveAccountAuth()) return

  // Misskey v2025 で legacy `messaging/messages/create` (`apiCreateMessagingMessage`) は
  // 削除済みなので、新 Chat API #15686 の `chat/messages/create-to-{user,room}`
  // (`apiCreateChatMessage`) に統一する。text / fileId のいずれか一方でも送信可能。
  isSending.value = true
  // 待つ前に送り先の会話を固定する (待っている間に別の会話へ移ることがある)
  const conversation = draftKey.value
  try {
    const text = messageText.value.trim() || null
    const fileId = attachedFile.value?.id ?? null
    const sent = await (await apiFor(accId)).createChatMessage({
      userId: currentOtherId.value,
      roomId: currentRoomId.value,
      text,
      fileId,
    })
    if (draftKey.value !== conversation) {
      // 送った会話はもう開いていない。移動先の入力には触れず、送った側の下書きだけ消す
      if (conversation) saveChatDraft(conversation, { text: '', file: null })
      return
    }
    messageText.value = ''
    attachedFile.value = null
    if (!thread.has(sent)) {
      thread.append(sent)
      scrollToBottom()
    }
  } catch (e) {
    handleActionError(e)
  } finally {
    isSending.value = false
  }
}

function handleKeydown(e: KeyboardEvent) {
  if (isImeComposing(e)) return
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    sendMessage()
  }
}

function pickEmoji(reaction: string) {
  const textarea = textareaRef.value
  if (textarea) {
    const start = textarea.selectionStart
    const end = textarea.selectionEnd
    messageText.value =
      messageText.value.slice(0, start) +
      reaction +
      messageText.value.slice(end)
    nextTick(() => {
      const pos = start + reaction.length
      textarea.setSelectionRange(pos, pos)
      textarea.focus()
    })
  } else {
    messageText.value += reaction
  }
  showEmojiPicker.value = false
}

/**
 * 通常ノートの投稿フォーム ([MkPostForm.vue]) と同じ MkDrivePicker フローに統一する。
 * Drive 上の既存ファイルを選ぶ操作と新規アップロードの両方が picker 内で完結する。
 */
function toggleDrivePicker() {
  if (!ensureActiveAccountAuth()) return
  showDrivePicker.value = !showDrivePicker.value
}

function onDrivePicked(files: NormalizedDriveFile[]) {
  // Misskey の chat/messages/create は fileId を 1 つしか受け付けないので先頭のみ採用する。
  if (files.length > 0 && files[0]) attachedFile.value = files[0]
  showDrivePicker.value = false
}

function removeAttachment() {
  attachedFile.value = null
}

// --- チャットが使えないときの案内 (本家 room.vue / home.home.vue の MkInfo) ---
const chatAvailability = ref<Record<string, ChatAvailability | null>>({})
/** 開いている DM の相手の受け付け状態。取れるまで (とルームでは) null */
const otherChatState = ref<{
  otherId: string
  canChat: boolean
  chatScope: string | null
} | null>(null)

async function loadChatAvailability(accountId: string) {
  if (accountId in chatAvailability.value) return
  try {
    const value = await (await apiFor(accountId)).getChatAvailability()
    chatAvailability.value = { ...chatAvailability.value, [accountId]: value }
  } catch {
    // 取れなければ案内を出さない (送信時のエラーで分かる)
  }
}

// ログイン状態とオフラインの解除でも取り直す (最初に取れなかったまま残さない)
const canQueryChatState = computed(
  () =>
    !!accountsStore.accounts.find((a) => a.id === activeAccountId.value)
      ?.hasToken && !offlineModeStore.isOfflineMode,
)
watch(
  [activeAccountId, currentOtherId, canQueryChatState],
  async ([accountId, otherId, canQuery]) => {
    otherChatState.value = null
    if (!accountId || !canQuery) return
    void loadChatAvailability(accountId)
    if (!otherId) return
    try {
      const user = await (await apiFor(accountId)).getUserDetail(otherId)
      // canChat は「このアカウントから送れるか」なので、相手だけでなく操作アカウントも照合する
      if (
        currentOtherId.value !== otherId ||
        activeAccountId.value !== accountId
      )
        return
      otherChatState.value = {
        otherId,
        // canChat を返さない (チャット非対応の) サーバーでは判定しない
        canChat: user.canChat !== false && !user.host,
        chatScope: user.chatScope ?? null,
      }
    } catch {
      // 相手の状態が取れなくても会話は使える
    }
  },
  { immediate: true },
)

/** 入力欄の上に出す警告。無ければ null */
const chatWarning = computed(() => {
  if (otherChatState.value && !otherChatState.value.canChat)
    return i18n.ts._deckChatColumn.otherCannotChat
  const availability = activeAccountId.value
    ? chatAvailability.value[activeAccountId.value]
    : null
  if (availability === 'readonly') return i18n.ts._deckChatColumn.chatReadOnly
  if (availability === 'unavailable')
    return i18n.ts._deckChatColumn.chatUnavailable
  return null
})

/** まだ何も話していない会話の案内。相手が受け付ける範囲を絞っていれば添える */
const emptyConversationMessage = computed(() => {
  const reason = currentRoomId.value
    ? i18n.ts._deckChatColumn.inviteUserToChat
    : {
        followers: i18n.ts._deckChatColumn.scopeFollowers,
        following: i18n.ts._deckChatColumn.scopeFollowing,
        mutual: i18n.ts._deckChatColumn.scopeMutual,
        none: i18n.ts._deckChatColumn.scopeNone,
      }[otherChatState.value?.chatScope ?? '']
  return reason
    ? `${i18n.ts._deckChatColumn.noMessagesYet}\n${reason}`
    : i18n.ts._deckChatColumn.noMessagesYet
})

// --- 貼り付け / ドロップでの添付 (本家 room.form.vue の onPaste / onDrop) ---
const isUploadingFile = ref(false)

/** 添付は 1 メッセージに 1 つ (chat/messages/create は fileId を 1 つしか取らない) */
async function attachUpload(
  count: number,
  upload: (
    api: Awaited<ReturnType<typeof apiFor>>,
  ) => Promise<NormalizedDriveFile>,
) {
  if (viewMode.value !== 'conversation' || isUploadingFile.value) return
  if (count > 1) {
    toast.show(i18n.ts._deckChatColumn.onlyOneFile, 'error')
    return
  }
  const accId = activeAccountId.value
  if (!accId || !ensureActiveAccountAuth()) return
  isUploadingFile.value = true
  // 待つ前に添付先の会話を固定する (待っている間に別の会話へ移ることがある)
  const conversation = draftKey.value
  try {
    const file = await upload(await apiFor(accId))
    if (draftKey.value === conversation) attachedFile.value = file
    // 添付先の会話はもう開いていない。そちらの下書きに付けておく
    else if (conversation)
      saveChatDraft(conversation, {
        text: loadChatDraft(conversation)?.text ?? '',
        file,
      })
  } catch (e) {
    toast.show(
      i18n.tsx._deckChatColumn.failed({ hint: AppError.from(e).hint }),
      'error',
    )
  } finally {
    isUploadingFile.value = false
  }
}

function onPaste(e: ClipboardEvent) {
  const files = Array.from(e.clipboardData?.files ?? [])
  const file = files[0]
  if (!file) return
  e.preventDefault()
  void attachUpload(files.length, async (api) =>
    api.uploadFile(
      file.name,
      [...new Uint8Array(await file.arrayBuffer())],
      file.type || 'application/octet-stream',
    ),
  )
}

// --- 下書き (会話ごとに書きかけを残す。本家 room.form.vue の chatMessageDrafts) ---
const draftKey = computed(() =>
  activeAccountId.value
    ? chatDraftKey(activeAccountId.value, {
        otherId: currentOtherId.value,
        roomId: currentRoomId.value,
      })
    : null,
)
watch(draftKey, (key) => {
  // 検索結果は会話をまたいで持ち越さない
  convServerHitKeys.value = null
  const draft = key ? loadChatDraft(key) : null
  messageText.value = draft?.text ?? ''
  attachedFile.value = draft?.file ?? null
})
watch([messageText, attachedFile], ([text, file]) => {
  if (draftKey.value) saveChatDraft(draftKey.value, { text, file })
})

// --- Reactions ---
const reactionTargetId = ref<string | null>(null)
const showReactionPicker = ref(false)
const reactionPickerT = useVaporTransition(showReactionPicker, {
  leaveDuration: PICKER_LEAVE_MS,
})

async function handleReact(messageId: string, reaction: string) {
  const accId = activeAccountId.value
  if (!accId) return
  // ピッカーを開く前に auth チェック (#460)。ログアウト中なら早期にトースト誘導。
  if (!ensureActiveAccountAuth()) return

  if (!reaction) {
    // Empty reaction = open picker
    reactionTargetId.value = messageId
    showReactionPicker.value = true
    return
  }

  try {
    await (await apiFor(accId)).reactChatMessage(messageId, reaction)
    // Optimistically add reaction to local state
    updateMessageReaction(messageId, reaction, true)
  } catch (e) {
    handleActionError(e)
  }
}

async function handleUnreact(messageId: string, reaction: string) {
  const accId = activeAccountId.value
  if (!accId) return
  if (!ensureActiveAccountAuth()) return

  try {
    await (await apiFor(accId)).unreactChatMessage(messageId, reaction)
    updateMessageReaction(messageId, reaction, false)
  } catch (e) {
    handleActionError(e)
  }
}

/**
 * チャットメッセージを Misskey 側から削除する (#468)。
 * 削除成功後 WS `chat:deleted` event が配信され、QuerySubscription の
 * `onDelete` 経由で UI から自動的に消える。先回りで `removeMessage()`
 * しても dedup window で吸収されるが、楽観更新は不要なのでここでは行わない。
 */
async function handleDelete(messageId: string) {
  const accId = activeAccountId.value
  if (!accId) return
  if (!ensureActiveAccountAuth()) return

  try {
    await (await apiFor(accId)).deleteChatMessage(messageId)
  } catch (e) {
    handleActionError(e)
  }
}

function pickReaction(reaction: string) {
  if (reactionTargetId.value) {
    handleReact(reactionTargetId.value, reaction)
  }
  closeReactionPicker()
}

function closeReactionPicker() {
  showReactionPicker.value = false
  showEmojiPicker.value = false
  reactionTargetId.value = null
}

/**
 * 楽観的な reaction/unreaction 更新を chatMessageStore.applyUpdate() 経由に
 * 統一する (B-3 + B-5)。WS event と同じ経路で in-place 更新するため、後続で
 * 流れてくる WS `react`/`unreact` event は dedup window で吸収される。
 */
function updateMessageReaction(
  messageId: string,
  reaction: string,
  add: boolean,
) {
  const accId = activeAccountId.value
  const acc = isCrossAccount.value
    ? accountsStore.accounts.find((a) => a.id === accId)
    : account.value
  if (!acc) return

  // 1on1 の WS react/unreact は本家仕様で reactor を含まない (ChatService の
  // publishChatUserStream 分岐。room 側だけ pack(userId) を載せる)。ここで自分を
  // reactor に入れると dedup sig (type × userId × reaction) が WS 側と食い違い、
  // 同じリアクションが二重に載る。1on1 は reactor を伏せて sig を揃える
  // (表示は MkChatMessage がメッセージ送信者から逆算する)。
  const reactor: ChatReactionUser | null =
    currentRoomId.value === null
      ? null
      : {
          id: acc.userId ?? '',
          username: acc.username ?? '',
          name: acc.displayName ?? null,
          host: acc.host ?? null,
          avatarUrl: acc.avatarUrl ?? null,
        }
  const userId = reactor?.id ?? null
  chatMessageStore.applyUpdate(
    add
      ? {
          type: 'reacted',
          accountId: acc.id,
          messageId,
          userId,
          reaction,
          reactor,
        }
      : {
          type: 'unreacted',
          accountId: acc.id,
          messageId,
          userId,
          reaction,
          reactor,
        },
  )
}

const chatScroller = ref<NoteScrollerExpose | null>(null)

/** 最下部から 120px 以内なら「追従してよい」とみなす */
function isNearBottom(): boolean {
  const el = chatScroller.value?.getElement?.()
  if (!el) return true
  return el.scrollHeight - el.scrollTop - el.clientHeight < 120
}

// 位置は NoteScroller に渡している filteredMessages の添字で指す。ミュートした
// 相手の発言を含む messages の添字で指すと、隠した件数だけずれる (#1216)
function scrollToBottom() {
  requestAnimationFrame(() => {
    const count = filteredMessages.value.length
    if (count === 0) return
    chatScroller.value?.scrollToIndex(count - 1, {
      align: 'end',
      behavior: 'instant',
    })
  })
}

async function loadOlder() {
  if (isLoading.value || messages.value.length === 0) return

  const accId = conversationAccountId.value ?? props.column.accountId
  if (!accId) return
  const conversationAccount = accountsStore.accounts.find((a) => a.id === accId)
  const isLoggedOut = !conversationAccount?.hasToken

  isLoading.value = true
  try {
    const prevFirstId = filteredMessages.value[0]?.id
    const added = await thread.loadOlder(accId, {
      loggedOut: isLoggedOut || offlineModeStore.isOfflineMode,
    })
    // Restore scroll position to the previously first message after prepend
    if (added && prevFirstId) {
      await nextTick()
      const newIndex = filteredMessages.value.findIndex(
        (m) => m.id === prevFirstId,
      )
      if (newIndex >= 0) {
        chatScroller.value?.scrollToIndex(newIndex, {
          align: 'start',
          behavior: 'instant',
        })
      }
    }
  } catch (e) {
    error.value = AppError.from(e)
  } finally {
    isLoading.value = false
  }
}

let lastScrollCheck = 0

function handleScroll() {
  if (showNewIndicator.value && isNearBottom()) showNewIndicator.value = false
  const now = Date.now()
  if (now - lastScrollCheck < 200) return
  lastScrollCheck = now
  // 検索中はフィルタ後配列の上端で fetch すると、検索対象を後方に拡張する意味と
  // 検索結果に新規挿入する意味が混ざって UX が予測不能になるので抑止する。
  if (isConvSearching.value) return
  const el = chatScroller.value?.getElement()
  if (!el) return
  if (el.scrollTop < 100) {
    loadOlder()
  }
}

function scrollToTop(smooth = false) {
  chatScroller.value?.scrollToIndex(0, {
    align: 'start',
    behavior: smooth ? 'smooth' : 'instant',
  })
}

// B-5: 表示中のメッセージのキーを chatMessageStore に登録して eviction から保護する。
// view mode に応じて conversation の messageKeys、history view の chatHistoryKeys と
// historyEntries 内のメッセージを返す。
let unregisterRoot: (() => void) | null = null

// B-3: WS reaction event を `chatMessageStore.applyUpdate()` に流して UI 反映する。
// 楽観的更新と同じ経路なので chatMessageStore の dedup window で重複を吸収する。
const reactionUnlisteners: UnlistenFn[] = []

async function subscribeReactionEvents() {
  reactionUnlisteners.push(await listenChatReactionEvents(chatMessageStore))
}

// プロフィールや通知から会話 (DM / ルーム) を開く合図が来たら開く。sidebar チャットカラムのみ
// が consume する (singleton)。immediate で「合図 → カラム生成」順にも対応する。
watch(
  () => deckStore.pendingChatTarget,
  (t) => {
    if (!t || !props.column.sidebar) return
    const target = deckStore.consumePendingChatTarget()
    if (!target) return
    const base = {
      name: target.name,
      avatarUrl: target.avatarUrl ?? undefined,
      accountId: target.accountId,
      serverHost: target.serverHost,
    }
    void openConversation(
      'roomId' in target
        ? { ...base, isRoom: true, roomId: target.roomId }
        : { ...base, isRoom: false, otherId: target.userId },
    )
  },
  { immediate: true },
)

// アカウントの追加・削除・ログイン状態の変化に追随する (全アカウント面)。
// 通知・TL と同じ。会話を開いている間は履歴に戻ったときに取り直す
watch(
  () => accountsStore.accounts.map((a) => `${a.id}:${a.hasToken}`).join(','),
  () => {
    if (isCrossAccount.value && viewMode.value === 'history') {
      void connectCrossAccount()
    }
  },
)

// オフラインが解除されたら、見送った分を取り直す (#1350)。
// - 履歴: 見送っていたら取り直す。会話を開いている間は、履歴に戻ったときに取り直す
// - 会話: キャッシュだけで開いていたら開き直す (購読を張り、新しい分を取る)
watch(
  [
    () => offlineModeStore.isOfflineMode,
    viewMode,
    connectSkippedOffline,
  ] as const,
  ([offline, mode, skipped]) => {
    if (offline) return
    if (mode === 'history' && skipped) {
      void connect()
    } else if (mode === 'conversation' && conversationOpenedOffline) {
      const entry = conversationOpenedOffline
      conversationOpenedOffline = null
      void openConversation(entry)
    }
  },
)

// 復帰・再接続のたびに、切断中に届いた分を取り直す (#1482)。会話の購読も
// 履歴の main チャンネルも切断中の新着は運ばないので、取り直さないと通知を
// 押して戻っても新着が出ない。通知カラムの resumeBackfill と同じ
async function resumeBackfill() {
  if (offlineModeStore.isOfflineMode) return
  if (viewMode.value === 'conversation') {
    const wasNearBottom = isNearBottom()
    const added = await thread.refresh()
    if (added && !isConvSearching.value && wasNearBottom) scrollToBottom()
  } else {
    await connect()
  }
}
const uiStore = useUiStore()
watch(
  () => uiStore.chatFileDrop,
  (drop) => {
    const path = drop.paths[0]
    if (drop.columnId !== props.column.id || !path) return
    void attachUpload(drop.paths.length, (api) => api.uploadFileFromPath(path))
  },
)

watch(
  () => uiStore.deckResumeSignal,
  () => void resumeBackfill(),
)
watch(
  () => {
    const ids = props.column.accountId
      ? [props.column.accountId]
      : accountsStore.accounts.filter((a) => a.hasToken).map((a) => a.id)
    return Object.fromEntries(ids.map((id) => [id, getStreamHealth(id)?.state]))
  },
  (states, prev) => {
    const recovered = Object.entries(states).some(
      ([id, state]) =>
        state === 'connected' &&
        (prev?.[id] === 'reconnecting' || prev?.[id] === 'disconnected'),
    )
    if (recovered) void resumeBackfill()
  },
)

onMounted(() => {
  unregisterRoot = chatMessageStore.registerRoot(() => {
    if (viewMode.value === 'conversation')
      return convServerHitKeys.value
        ? [...thread.messageKeys.value, ...convServerHitKeys.value]
        : thread.messageKeys.value
    // history view: per-account の chatHistoryKeys + cross-account historyEntries
    const keys: VariantKey[] = [...chatHistoryKeys.value]
    for (const e of historyEntries.value) keys.push(variantKeyOf(e.message))
    return keys
  })
  subscribeReactionEvents()
  connect()
})

onBeforeUnmount(() => {
  thread.close()
  for (const unlisten of reactionUnlisteners) unlisten()
  reactionUnlisteners.length = 0
  unregisterRoot?.()
  unregisterRoot = null
})
</script>

<template>
  <DeckColumn
    :column-id="column.id"
    :title="viewMode === 'conversation' ? conversationTitle : viewMode === 'start' ? i18n.ts._deckChatColumn.startChat : (column.name || i18n.ts._columns.chat)"
    :theme-vars="columnThemeVars"
    sound-enabled
    require-account
    @header-click="scrollToTop(true)"
  >
    <template #header-icon>
      <button
        v-if="viewMode !== 'history'"
        type="button"
        :class="$style.headerActionBtn"
        :title="i18n.ts._common.back"
        :aria-label="i18n.ts._common.back"
        @click.stop="goBack"
      >
        <i class="ti ti-arrow-left" />
      </button>
      <i v-else class="ti ti-messages" :class="$style.tlHeaderIcon" />
    </template>

    <template #header-meta>
      <!-- Conversation view: 検索トグル (#483 v2) はタイトル行に置く -->
      <button
        v-if="viewMode === 'conversation'"
        :class="[$style.headerActionBtn, { [$style.active]: showConvSearch }]"
        :title="showConvSearch ? i18n.ts._deckChatColumn.closeSearch : i18n.ts._deckChatColumn.searchMessages"
        @click.stop="toggleConvSearch"
      >
        <i :class="showConvSearch ? 'ti ti-x' : 'ti ti-search'" />
      </button>

    </template>

    <!-- History view: タブと常設検索バー (#483 v1) はサブヘッダーに置く。ルームの会話ではタブだけ -->
    <template v-if="viewMode === 'history' || showConvTabs" #header-extra>
      <template v-if="viewMode === 'history'">
        <ColumnTabs
          v-if="invitationAccounts.length > 0"
          :tabs="historyTabDefs"
          :model-value="historyTab"
          compact
          @update:model-value="historyTab = $event as HistoryTab"
        />
        <div v-if="historyTab === 'home'" :class="$style.searchBar">
          <i :class="$style.searchIcon" class="ti ti-search" />
          <input
            v-model="searchQuery"
            :class="$style.searchInput"
            type="text"
            :placeholder="i18n.ts._deckChatColumn.searchChatsPlaceholder"
            @keydown.enter="runHomeServerSearch"
          />
        </div>
      </template>
      <ColumnTabs
        v-else
        :tabs="convTabDefs"
        :model-value="convTab"
        @update:model-value="convTab = $event as ConvTab"
      />
    </template>

    <ColumnEmptyState
      v-if="error && viewMode === 'history'"
      :error="error"
      :account-id="column.accountId"
      :image-url="serverErrorImageUrl"
      is-error
      :cta-label="i18n.ts._common.retry"
      cta-icon="ti-refresh"
      @cta="connect"
    />

    <!-- History View: 届いた招待 -->
    <div v-else-if="viewMode === 'history' && historyTab === 'invitations'" :class="[$style.chatBody, 'nd-fade-appear']">
      <ChatInvitations
        :accounts="invitationAccounts"
        :show-server="isCrossAccount"
        :image-url="serverInfoImageUrl"
        :resolve-api="apiFor"
        @joined="onInvitationJoined"
      />
    </div>

    <!-- History View: 参加中のルーム / 自分のルーム -->
    <div v-else-if="viewMode === 'history' && (historyTab === 'joining' || historyTab === 'owned')" :class="[$style.chatBody, 'nd-fade-appear']">
      <ChatRooms
        :mode="historyTab"
        :accounts="invitationAccounts"
        :show-server="isCrossAccount"
        :image-url="serverInfoImageUrl"
        :resolve-api="apiFor"
        @open="openRoom"
      />
    </div>

    <!-- History View: Cross-account -->
    <!-- 履歴 ⇄ 会話の切替は差し替わった側をフェードで出す (AI カラムと同じ) -->
    <div v-else-if="isCrossAccount && viewMode === 'history'" :class="[$style.chatBody, 'nd-fade-appear']">
      <button v-if="canStartChat" type="button" :class="$style.startChatBtn" @click="openStartChat">
        <i class="ti ti-plus" /> {{ i18n.ts._deckChatColumn.startChat }}
      </button>
      <ColumnEmptyState
        v-if="historyEntries.length === 0 && !isLoading"
        :message="i18n.ts._deckChatColumn.noConversations"
        :image-url="serverInfoImageUrl"
      />
      <ColumnEmptyState
        v-else-if="hasNoSearchHits"
        :message="homeServerHits ? i18n.ts._deckChatColumn.noMatchingChats : `${i18n.ts._deckChatColumn.noMatchingChats}\n${i18n.ts._deckChatColumn.searchServerHint}`"
        :image-url="serverInfoImageUrl"
      />

      <div v-else :class="$style.historyList">
        <button
          v-for="entry in filteredHistoryEntries"
          :key="entry.key"
          :class="[$style.historyItem, { [$style.historyRead]: !isUnread(entry.message, entry.accountId, getUserIdForAccount(entry.accountId)) }]"
          @click="openConversation(entry)"
        >
          <span
            v-if="isUnread(entry.message, entry.accountId, getUserIdForAccount(entry.accountId))"
            :class="$style.historyUnreadDot"
            :title="i18n.ts._deckChatColumn.unread"
            :aria-label="i18n.ts._deckChatColumn.unread"
          />
          <div :class="$style.historyAvatarWrap">
            <MkAvatar
              v-if="entry.avatarUrl"
              :avatar-url="entry.avatarUrl"
              :decorations="entry.avatarDecorations ?? []"
              :size="50"
            />
            <div v-else :class="$style.historyAvatarPlaceholder">
              <i :class="entry.isRoom ? 'ti ti-users' : 'ti ti-user'" />
            </div>
            <img
              v-if="showServerBadge"
              :src="resolveEntryServerIcon(entry.serverHost)"
              :class="$style.historyServerBadge"
              :title="entryBadgeTitle(entry)"
              @error="($event.target as HTMLImageElement).src = '/server-icon-error.svg'"
            />
          </div>
          <div :class="$style.historyBody">
            <header :class="$style.historyHeader">
              <span :class="$style.historyName">
                <i v-if="entry.isRoom" class="ti ti-users" />
                <MkMfm
                  v-if="entry.hasName"
                  :text="entry.name"
                  :emojis="entry.emojis"
                  :server-host="entry.serverHost"
                  plain
                  nowrap
                />
                <template v-else>{{ entry.name }}</template>
              </span>
              <span v-if="entry.acct" :class="$style.historyAcct">{{ entry.acct }}</span>
              <AppTime :class="$style.historyTime" :at="entry.message.createdAt" />
            </header>
            <div :class="$style.historyText">
              <span v-if="entry.message.fromUserId === getUserIdForAccount(entry.accountId)" :class="$style.youSaid">{{ i18n.ts._deckChatColumn.you }}:</span>
              <MkMfm v-if="entry.message.text" :text="entry.message.text" :server-host="entry.serverHost" plain />
              <template v-else>{{ i18n.ts._deckChatColumn.fileOnly }}</template>
            </div>
          </div>
        </button>
      </div>
    </div>

    <!-- History View: Per-account -->
    <div v-else-if="!isCrossAccount && viewMode === 'history'" :class="[$style.chatBody, 'nd-fade-appear']">
      <!-- 本家 home.home.vue: チャットが使えないアカウントでは、始めるボタンの代わりに理由を出す -->
      <div v-if="chatWarning" :class="[$style.chatWarning, $style.chatWarningTop]">
        <i class="ti ti-alert-triangle" />{{ chatWarning }}
      </div>
      <button v-else-if="canStartChat" type="button" :class="$style.startChatBtn" @click="openStartChat">
        <i class="ti ti-plus" /> {{ i18n.ts._deckChatColumn.startChat }}
      </button>
      <ColumnEmptyState
        v-if="chatHistory.length === 0 && !isLoading"
        :message="i18n.ts._deckChatColumn.noConversations"
        :image-url="serverInfoImageUrl"
      />
      <ColumnEmptyState
        v-else-if="hasNoSearchHits"
        :message="homeServerHits ? i18n.ts._deckChatColumn.noMatchingChats : `${i18n.ts._deckChatColumn.noMatchingChats}\n${i18n.ts._deckChatColumn.searchServerHint}`"
        :image-url="serverInfoImageUrl"
      />

      <div v-else :class="$style.historyList">
        <button
          v-for="entry in filteredPerAccountEntries"
          :key="entry.key"
          :class="[$style.historyItem, { [$style.historyRead]: !isUnread(entry.message, column.accountId, myUserId) }]"
          @click="openConversation(entry)"
        >
          <span
            v-if="isUnread(entry.message, column.accountId, myUserId)"
            :class="$style.historyUnreadDot"
            :title="i18n.ts._deckChatColumn.unread"
            :aria-label="i18n.ts._deckChatColumn.unread"
          />
          <MkAvatar
            v-if="entry.avatarUrl"
            :avatar-url="entry.avatarUrl"
            :decorations="entry.avatarDecorations ?? []"
            :size="50"
          />
          <div v-else :class="$style.historyAvatarPlaceholder">
            <i :class="entry.isRoom ? 'ti ti-users' : 'ti ti-user'" />
          </div>
          <div :class="$style.historyBody">
            <header :class="$style.historyHeader">
              <span :class="$style.historyName">
                <i v-if="entry.isRoom" class="ti ti-users" />
                <MkMfm
                  v-if="entry.hasName"
                  :text="entry.name"
                  :emojis="entry.emojis"
                  :server-host="account?.host"
                  plain
                  nowrap
                />
                <template v-else>{{ entry.name }}</template>
              </span>
              <span v-if="entry.acct" :class="$style.historyAcct">{{ entry.acct }}</span>
              <AppTime :class="$style.historyTime" :at="entry.message.createdAt" />
            </header>
            <div :class="$style.historyText">
              <span v-if="entry.message.fromUserId === myUserId" :class="$style.youSaid">{{ i18n.ts._deckChatColumn.you }}:</span>
              <MkMfm v-if="entry.message.text" :text="entry.message.text" :server-host="account?.host" plain />
              <template v-else>{{ i18n.ts._deckChatColumn.fileOnly }}</template>
            </div>
          </div>
        </button>
      </div>
    </div>

    <!-- Start View: メッセージを送る相手を選ぶ -->
    <div v-else-if="viewMode === 'start'" :class="[$style.chatBody, 'nd-fade-appear']">
      <div v-if="startAccounts.length > 1" :class="$style.startAccounts">
        <button
          v-for="acc in startAccounts"
          :key="acc.id"
          type="button"
          :class="[$style.startAccount, { [$style.active]: acc.id === startAccountId }]"
          :title="getAccountLabel(acc)"
          :aria-label="getAccountLabel(acc)"
          :aria-pressed="acc.id === startAccountId"
          @click="startAccountId = acc.id"
        >
          <AccountAvatar :src="getAccountAvatarUrl(acc) ?? ''" :host="acc.host" :size="32" show-server />
        </button>
      </div>
      <div :class="$style.searchBar">
        <i :class="$style.searchIcon" class="ti ti-search" />
        <input
          v-model="startQuery"
          :class="$style.searchInput"
          type="text"
          :placeholder="i18n.ts._deckChatColumn.searchUsersPlaceholder"
        />
      </div>
      <ColumnEmptyState
        v-if="startError"
        :error="startError"
        :account-id="startAccountId"
        :image-url="serverErrorImageUrl"
        is-error
        :cta-label="i18n.ts._common.retry"
        cta-icon="ti-refresh"
        @cta="retryStartSearch"
      />
      <template v-else-if="!startQuery.trim()">
        <button type="button" :class="$style.createRoomBtn" @click="createRoom">
          <i class="ti ti-users-group" /> {{ i18n.ts._deckChatColumn.createRoom }}
        </button>
        <ColumnEmptyState
          :message="i18n.ts._deckChatColumn.startChatHint"
          :image-url="serverInfoImageUrl"
        />
      </template>
      <div v-else-if="startSearching && startCandidates.length === 0" :class="$style.loadingMore"><LoadingSpinner /></div>
      <ColumnEmptyState
        v-else-if="startCandidates.length === 0"
        :message="i18n.ts._deckChatColumn.noUsers"
        :image-url="serverInfoImageUrl"
      />
      <div v-else :class="$style.startUserList">
        <MkUserListItem
          v-for="user in startCandidates"
          :key="user.id"
          :user="user"
          :server-host="accountsStore.accounts.find((a) => a.id === startAccountId)?.host"
          :click-to-navigate="false"
          :hover-popup="false"
          :class="$style.startUser"
          role="button"
          tabindex="0"
          @click="startChatWith(user)"
          @keydown.enter="startChatWith(user)"
        />
      </div>
    </div>

    <!-- Conversation View: ルームのメンバー / 情報 -->
    <div v-else-if="viewMode === 'conversation' && convTab !== 'chat' && roomDetail && activeAccountId" :class="[$style.chatBody, 'nd-fade-appear']">
      <ChatRoomMembers
        v-if="convTab === 'members'"
        :room="roomDetail"
        :account-id="activeAccountId"
        :server-host="activeServerHost"
        :my-user-id="myUserId"
        :resolve-api="apiFor"
      />
      <ChatRoomInfo
        v-else
        :room="roomDetail"
        :account-id="activeAccountId"
        :my-user-id="myUserId"
        :resolve-api="apiFor"
        @updated="onRoomUpdated"
        @gone="onRoomGone"
      />
    </div>

    <!-- Conversation View -->
    <div v-else-if="viewMode === 'conversation'" :class="[$style.chatBody, $style.conversation, 'nd-fade-appear']" @click="closeReactionPicker">
      <!-- メッセージ検索バー (#483 v2: showConvSearch toggle) -->
      <div
        v-if="convSearchT.visible.value"
        :class="[$style.searchBar, convSearchT.leaving.value ? $style.menuLeave : $style.menuEnter]"
      >
        <i :class="$style.searchIcon" class="ti ti-search" />
        <input
          ref="convSearchInputRef"
          v-model="convSearchQuery"
          :class="$style.searchInput"
          type="text"
          :placeholder="i18n.ts._deckChatColumn.searchMessagesPlaceholder"
          @keydown.escape="closeConvSearch"
          @keydown.enter="runConvServerSearch"
        />
      </div>

      <ColumnEmptyState
        v-if="hasNoConvSearchHits"
        :message="convServerHitKeys ? i18n.ts._deckChatColumn.noMatchingMessages : `${i18n.ts._deckChatColumn.noMatchingMessages}\n${i18n.ts._deckChatColumn.searchServerHint}`"
        :image-url="serverInfoImageUrl"
      />
      <ColumnEmptyState
        v-else-if="!isLoading && !error && messages.length === 0 && !isConvSearching"
        :message="emptyConversationMessage"
        :image-url="serverInfoImageUrl"
      />

      <NoteScroller
        v-else
        ref="chatScroller"
        :items="filteredMessages"
        :estimated-height="96"
        :class="$style.messagesContainer"
        @scroll="handleScroll"
      >
        <template #prepend>
          <div v-if="isLoading" :class="$style.loadingMore"><LoadingSpinner /></div>
        </template>
        <template #default="{ item: msg }">
          <div :class="$style.chatMsgGap">
            <div v-if="dateSeparators.get(msg.id)" :class="$style.dateDivider">
              <span><i class="ti ti-chevron-up" /> {{ dateSeparators.get(msg.id)!.prevText }}</span>
              <span :class="$style.dateDividerBar" />
              <span>{{ dateSeparators.get(msg.id)!.nextText }} <i class="ti ti-chevron-down" /></span>
            </div>
            <MkChatMessage
              :message="msg"
              :my-user-id="myUserId"
              :account-id="activeAccountId ?? undefined"
              :server-host="activeServerHost ?? undefined"
              :my-avatar-url="currentRoomId ? undefined : myAvatarUrl ?? undefined"
              :other-avatar-url="currentRoomId ? undefined : conversationOtherAvatarUrl ?? undefined"
              :show-sender-name="!!currentRoomId"
              @react="handleReact"
              @unreact="handleUnreact"
              @delete="handleDelete"
            />
          </div>
        </template>
      </NoteScroller>

      <div v-if="error" :class="$style.chatError">{{ i18n.tsx._deckChatColumn.failed({ hint: error.hint }) }}</div>

      <!-- Reaction picker popup -->
      <div
        v-if="reactionPickerT.visible.value && activeAccountId && activeServerHost"
        :class="[$style.chatReactionPicker, reactionPickerT.leaving.value ? $style.panelLeave : $style.panelEnter]"
        @click.stop
      >
        <MkReactionPicker
          :server-host="activeServerHost"
          :account-id="activeAccountId"
          full-width
          @pick="pickReaction"
        />
      </div>

      <div v-if="chatWarning" :class="$style.chatWarning">
        <i class="ti ti-alert-triangle" />{{ chatWarning }}
      </div>
      <div :class="$style.chatInput">
        <div v-if="showNewIndicator" :class="[$style.newIndicator, 'nd-fade-appear']">
          <button type="button" :class="$style.newIndicatorBtn" @click.stop="onNewIndicatorClick">
            <i class="ti ti-circle-arrow-down" />{{ i18n.ts._deckChatColumn.newMessage }}
          </button>
        </div>
        <!-- File attachment preview -->
        <div v-if="isUploadingFile" :class="$style.chatAttachment"><LoadingSpinner /></div>
        <div v-else-if="attachedFile" :class="$style.chatAttachment">
          <img
            v-if="attachedFile.type.startsWith('image/')"
            :src="attachedFile.thumbnailUrl || attachedFile.url"
            :class="$style.chatAttachmentThumb"
          />
          <span v-else :class="$style.chatAttachmentName">{{ attachedFile.name }}</span>
          <button :aria-label="i18n.ts._common.delete" :class="$style.chatAttachmentRemove" @click="removeAttachment">
            <i class="ti ti-x" />
          </button>
        </div>
        <textarea
          ref="textareaRef"
          v-model="messageText"
          :class="$style.chatTextarea"
          :placeholder="i18n.ts._deckChatColumn.messagePlaceholder"
          @keydown="handleKeydown"
          @paste="onPaste"
        />
        <div :class="$style.chatInputButtons">
          <button
            :class="[$style.chatActionBtn, { [$style.active]: showDrivePicker }]"
            :title="i18n.ts._columns.drive"
            @click.stop="toggleDrivePicker"
          >
            <i class="ti ti-photo-plus" />
          </button>
          <button :class="$style.chatActionBtn" :title="i18n.ts._common.emoji" @click.stop="showEmojiPicker = !showEmojiPicker">
            <i class="ti ti-mood-happy" />
          </button>
          <button
            :aria-label="i18n.ts._common.send"
            :title="i18n.ts._common.send"
            :class="[$style.chatActionBtn, $style.chatSend]"
            :disabled="!canSend"
            @click="sendMessage"
          >
            <i class="ti ti-send" />
          </button>
        </div>
        <!-- Emoji picker popup -->
        <div
          v-if="emojiPickerT.visible.value && activeAccountId && activeServerHost"
          :class="[$style.chatEmojiPopup, emojiPickerT.leaving.value ? $style.panelLeave : $style.panelEnter]"
          @click.stop
        >
          <MkReactionPicker
            :server-host="activeServerHost"
            :account-id="activeAccountId"
            full-width
            @pick="pickEmoji"
          />
        </div>
        <!-- Drive picker (below input row) -->
        <div
          v-if="drivePickerT.visible.value && activeAccountId"
          :class="[$style.chatDrivePopup, drivePickerT.leaving.value ? $style.panelLeave : $style.panelEnter]"
          @click.stop
        >
          <MkDrivePicker
            :account-id="activeAccountId"
            @pick="onDrivePicked"
            @close="showDrivePicker = false"
          />
        </div>
      </div>
    </div>
  </DeckColumn>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
@use './column-common.module.scss';
@use '@/styles/popup';

.chatBody {
  composes: tlBody from './column-common.module.scss';
}

.searchBar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--nd-divider);
  background: var(--nd-bg);
  flex-shrink: 0;
}

.headerActionBtn {
  width: 28px;
  height: 28px;
  border: none;
  background: none;
  color: inherit;
  opacity: var(--nd-icon-opacity-soft);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  padding: 0;
  line-height: 1;
  border-radius: var(--nd-radius-sm);
  font-size: 1em;

  &:hover {
    opacity: 0.8;
    background: var(--nd-buttonHoverBg);
  }

  &.active {
    opacity: 1;
    color: var(--nd-accentText);
  }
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

// 本家 home.home.vue の「メッセージを送る」(primary / rounded、中央)
.startChatBtn {
  @include btn-primary-fill;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: center;
  margin: 12px 0 4px;
  padding: 8px 14px;
  border: none;
  border-radius: var(--nd-radius-full);
  font-size: 1em;
  cursor: pointer;
}

.chatWarning {
  flex-shrink: 0;
  display: flex;
  gap: 8px;
  margin: 0 8px 8px;
  padding: 10px 12px;
  border-radius: var(--nd-radius-md);
  background: var(--nd-infoWarnBg);
  color: var(--nd-infoWarnFg);
  font-size: var(--nd-font-body);
  line-height: 1.5;

  > i {
    flex-shrink: 0;
    margin-top: 2px;
  }
}

.chatWarningTop {
  margin-top: 8px;
}

.createRoomBtn {
  @include btn-secondary;
  align-self: center;
  flex-shrink: 0;
  margin-top: 12px;
  border: none;
  cursor: pointer;
}

.startAccounts {
  display: flex;
  flex-wrap: wrap;
  flex-shrink: 0;
  gap: 8px;
  padding: 8px 12px 0;
}

.startAccount {
  padding: 2px;
  border: 2px solid transparent;
  border-radius: 50%;
  background: none;
  line-height: 0;
  cursor: pointer;
  opacity: 0.6;

  &.active {
    border-color: var(--nd-accent);
    opacity: 1;
  }
}

.startUserList {
  flex: 1;
  overflow-y: auto;
}

.startUser {
  cursor: pointer;

  &:hover {
    background: var(--nd-panelHighlight);
  }
}

// 本家 MkChatHistories と同じ、背景の上に並ぶパネルのカード (#1207)
.historyList {
  --chat-history-avatar: 50px;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 8px;
  overflow-y: auto;
}

.historyItem {
  position: relative;
  display: flex;
  flex-shrink: 0;
  gap: 16px;
  width: 100%;
  padding: 16px 24px;
  border: none;
  border-radius: var(--nd-radius);
  background: var(--nd-panel);
  color: var(--nd-fg);
  text-align: left;
  cursor: pointer;
  contain: layout style paint;
  content-visibility: auto;
  contain-intrinsic-size: auto 75px;

  &:hover {
    background: var(--nd-panelHighlight);
  }

  // 既読と自分の発言は少し沈める (本家と同じ)
  &.historyRead {
    opacity: 0.8;
  }

  :global(.mk-avatar) {
    flex-shrink: 0;
    width: var(--chat-history-avatar);
    height: var(--chat-history-avatar);
  }

  :global(.mk-avatar:hover) {
    transform: none;
  }
}

.historyAvatarWrap {
  position: relative;
  flex-shrink: 0;
  width: var(--chat-history-avatar);
  height: var(--chat-history-avatar);
}

.historyAvatarPlaceholder {
  flex-shrink: 0;
  width: var(--chat-history-avatar);
  height: var(--chat-history-avatar);
  border-radius: 50%;
  background: var(--nd-buttonBg);
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0.5;
}

.historyServerBadge {
  position: absolute;
  top: -2px;
  right: -4px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  object-fit: contain;
  background: var(--nd-panel);
  box-shadow: 0 0 0 2px var(--nd-panel);
  user-select: none;
  -webkit-user-select: none;
}

.historyBody {
  flex: 1;
  min-width: 0;
}

.historyHeader {
  display: flex;
  align-items: center;
  margin-bottom: 2px;
  white-space: nowrap;
  overflow: clip;
}

.historyName {
  display: flex;
  align-items: center;
  gap: 0.25em;
  min-width: 0;
  font-size: 1em;
  font-weight: var(--nd-weight-bold);
  overflow: hidden;
  text-overflow: ellipsis;
}

// 狭いカラムでは名前より先に縮める (本家は縮めず切れるので、名前が読めなくなる)
.historyAcct {
  flex-shrink: 9999;
  min-width: 0;
  margin: 0 8px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.historyTime {
  flex-shrink: 0;
  margin-left: auto;
  padding-left: 8px;
}

// 本家は本文を全文出すが、長文 1 件で一覧が埋まるので 2 行で切る
.historyText {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  overflow-wrap: break-word;
  font-size: var(--nd-font-lg);
}

.youSaid {
  font-weight: var(--nd-weight-bold);
  margin-right: 0.5em;
}

.historyUnreadDot {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--nd-accent);
}

// 本家 MkChatHistories と同じく、カラム幅で余白とアバターを詰める (#1207)。
// 本家は字も 80% に縮めるが、読みにくくなるので合わせない
@container (max-width: 450px) {
  .historyList {
    --chat-history-avatar: 40px;
  }

  .historyItem {
    padding: 12px 16px;
  }
}

.messagesContainer {
  flex: 1;
  overflow-x: clip;
}

.chatMsgGap {
  // メッセージ間は本家と同じく広い段 16px / 狭い段 12px (#1207)
  padding: 8px 0;
}

// 本家 room.vue の dateDivider と同じ中央のピル
.dateDivider {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5em;
  width: fit-content;
  margin: 0 auto 16px;
  padding: 0.5em 1em;
  border: solid 0.5px var(--nd-divider);
  border-radius: var(--nd-radius-full);
  font-size: 85%;
  opacity: 0.75;
}

.dateDividerBar {
  width: 1px;
  height: 1em;
  background: var(--nd-divider);
}

@container (max-width: 450px) {
  .chatMsgGap {
    padding: 6px 0;
  }

  .dateDivider {
    margin-bottom: 12px;
  }
}

.chatError {
  padding: 4px 12px;
  font-size: var(--nd-font-sm);
  color: var(--nd-love);
}

// 本家 room.form.vue と同じ、上の角を丸めたパネルに入力欄とボタンの段を重ねる形。
// ピッカーをこの外へ出すので overflow では切らず、角は中身の側で丸める
.chatInput {
  display: flex;
  flex-direction: column;
  margin: 8px 8px 0;
  border-radius: var(--nd-radius) var(--nd-radius) 0 0;
  background: var(--nd-panel);
  position: relative;

  // 入力欄は枠を持たないので、フォーカスはパネルの側で示す
  &:focus-within {
    box-shadow: 0 0 0 2px var(--nd-accent);
  }
}

// 本家 room.vue の「新しいメッセージ」。入力欄のすぐ上に重ねる (会話の高さは変えない)
.newIndicator {
  position: absolute;
  bottom: 100%;
  left: 0;
  right: 0;
  padding-bottom: 8px;
  text-align: center;
  pointer-events: none;
}

.newIndicatorBtn {
  @include btn-primary-fill;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 0 12px;
  border: none;
  border-radius: var(--nd-radius-full);
  line-height: 32px;
  font-size: 12px;
  cursor: pointer;
  pointer-events: auto;
}

.chatAttachment {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  margin: 8px 8px 0;
  background: var(--nd-panelHighlight);
  border-radius: var(--nd-radius-md);
}

.chatAttachmentThumb {
  width: 48px;
  height: 48px;
  border-radius: var(--nd-radius-sm);
  object-fit: cover;
}

.chatAttachmentName {
  font-size: var(--nd-font-sm);
  opacity: 0.7;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.chatAttachmentRemove {
  background: none;
  border: none;
  color: var(--nd-fg);
  opacity: 0.5;
  cursor: pointer;
  padding: 4px;
  font-size: var(--nd-font-body);

  &:hover {
    opacity: 1;
  }
}

.chatTextarea {
  display: block;
  width: 100%;
  min-height: 80px;
  max-height: 160px;
  margin: 0;
  padding: 16px 16px 0;
  resize: none;
  border: none;
  border-radius: var(--nd-radius) var(--nd-radius) 0 0;
  background: none;
  color: var(--nd-fg);
  font-size: 1em;
  font-family: inherit;
  outline: none;
  box-sizing: border-box;
  field-sizing: content;

  &::placeholder {
    opacity: 0.4;
  }
}

.chatInputButtons {
  display: flex;
}

.chatActionBtn {
  height: 50px;
  aspect-ratio: 1;
  border: none;
  background: none;
  color: var(--nd-fg);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 1em;

  &:hover,
  &.active {
    color: var(--nd-accentText);
  }
}

.chatSend {
  margin-left: auto;
  color: var(--nd-accentText);

  &:disabled {
    opacity: var(--nd-disabled-opacity);
    cursor: default;
  }
}

.chatEmojiPopup {
  position: absolute;
  bottom: 100%;
  left: 0;
  right: 0;
  display: flex;
  flex-direction: column;
  max-height: 320px;
  overflow: hidden;
  background: var(--nd-popup);
  border-radius: var(--nd-radius) var(--nd-radius) 0 0;
  box-shadow: var(--nd-shadow-sheet);
  z-index: var(--nd-z-menu);
}

.chatDrivePopup {
  position: absolute;
  bottom: 100%;
  left: 0;
  right: 0;
  background: var(--nd-popup);
  border-radius: var(--nd-radius) var(--nd-radius) 0 0;
  box-shadow: var(--nd-shadow-sheet);
  z-index: var(--nd-z-menu);
}

.chatReactionPicker {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  max-height: 280px;
  overflow: hidden;
  border-top: 1px solid var(--nd-divider);
  background: var(--nd-panel);
}

/* Empty placeholder classes for dynamic binding */
.done {}
</style>
