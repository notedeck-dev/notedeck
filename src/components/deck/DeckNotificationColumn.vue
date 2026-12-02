<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  onMounted,
  onScopeDispose,
  onUnmounted,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue'
import {
  createQuerySubscription,
  queryItemAsNotification,
} from '@/adapters/misskey/query'
import type {
  ApiAdapter,
  ChannelSubscription,
  ManagedChannelSubscription,
  NormalizedNote,
  NormalizedNotification,
  NormalizedUser,
} from '@/adapters/types'
import AppTime from '@/components/common/AppTime.vue'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import CrossAccountEndMarker from '@/components/common/CrossAccountEndMarker.vue'
import CrossAccountProgress from '@/components/common/CrossAccountProgress.vue'
import I18n from '@/components/common/I18n.vue'
import LoadingSpinner from '@/components/common/LoadingSpinner.vue'
import MkAvatar from '@/components/common/MkAvatar.vue'
import MkEmoji from '@/components/common/MkEmoji.vue'
import MkMfm from '@/components/common/MkMfm.vue'
import MkNote from '@/components/common/MkNote.vue'
import NoteScroller from '@/components/common/NoteScroller.vue'
import PopupMenu from '@/components/common/PopupMenu.vue'
import ReadMarkerDivider from '@/components/common/ReadMarkerDivider.vue'
import { openNotificationsQuery } from '@/composables/querySubscriptions'
import { useColumnPullScroller } from '@/composables/useColumnPullScroller'
import { useColumnSetup } from '@/composables/useColumnSetup'
import type { CrossEndState } from '@/composables/useCrossAccountNotes'
import { useEmojiMute } from '@/composables/useEmojiMute'
import { useEmojiResolver } from '@/composables/useEmojiResolver'
import { USER_POPUP_HOVER, useHoverPopup } from '@/composables/useHoverPopup'
import { useMultiAccountAdapters } from '@/composables/useMultiAccountAdapters'
import { useNavigation } from '@/composables/useNavigation'
import { provideNoteFrame } from '@/composables/useNoteFrame'
import { useNoteSound } from '@/composables/useNoteSound'
import { useNoteVisibility } from '@/composables/useNoteVisibility'
import { useNotificationReadOnView } from '@/composables/useNotificationReadOnView'
import { usePortal } from '@/composables/usePortal'
import { useReadMarker } from '@/composables/useReadMarker'
import { useTabSlide } from '@/composables/useTabSlide'
import { useTutorialStore } from '@/composables/useTutorial'
import { getStreamHealth } from '@/core/streamHealth'
import { i18n } from '@/i18n'
import { createBoundedCache } from '@/services/boundedCache'
import { mapWithConcurrency, type SettleProgress } from '@/services/concurrency'
import {
  type AccountCursor,
  advanceCursor,
  horizonOf,
  initialCursor,
  markFailed,
  nextHorizon,
  pickNextAccount,
  resetCursor,
} from '@/services/crossAccountPaging'
import { dateSeparator } from '@/services/dateSeparator'
import { parseVariantKey, variantKey } from '@/services/noteKey'
import { getNoteSummary } from '@/services/noteSummary'
import { mergeNotifications as mergeNotificationLists } from '@/services/notificationMerge'
import {
  dropDeletedNote,
  syncNotificationNotes,
} from '@/services/notificationNoteSync'
import { rateLimitRetryAfter } from '@/services/rateLimit'
import { TUTORIAL_ACHIEVEMENT_LABELS } from '@/services/tutorialAchievements'
import {
  isTutorialNotificationId,
  mergeTutorialNotifications,
} from '@/services/tutorialNotifications'
import { getAccountAvatarUrl, useAccountsStore } from '@/stores/accounts'
import { type DeckColumn as DeckColumnType, useDeckStore } from '@/stores/deck'
import { useNoteStore } from '@/stores/notes'
import { useOfflineModeStore } from '@/stores/offlineMode'
import { usePerformanceStore } from '@/stores/performance'
import { useRealtimeModeStore } from '@/stores/realtimeMode'
import { useServersStore } from '@/stores/servers'
import { useStreamInspectorStore } from '@/stores/streamInspector'
import { useSuspensionsStore } from '@/stores/suspensions'
import { useToast } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'
import { useWindowsStore } from '@/stores/windows'
import { ACHIEVEMENT_LABELS } from '@/utils/achievementLabels'
import { onCustomEmojiImgError } from '@/utils/emojiImgError'
import { AppError } from '@/utils/errors'
import { proxyEmojiUrl, proxyThumbUrl } from '@/utils/mediaProxy'
import { scrollToTopSmart } from '@/utils/motion'
import {
  CROSS_ACCOUNT_NOTIFICATION_KEY,
  loadNotificationCache,
  saveNotificationCache,
} from '@/utils/notificationCache'
import { isWindowExposed } from '@/windows/exposure'
import ColumnCrossPostForm from './ColumnCrossPostForm.vue'
import type { ColumnTabDef } from './ColumnTabs.vue'
import ColumnTabs from './ColumnTabs.vue'
import DeckColumn from './DeckColumn.vue'

const MkPostForm = defineAsyncComponent(
  () => import('@/components/common/MkPostForm.vue'),
)
const MkUserPopup = defineAsyncComponent(
  () => import('@/components/common/MkUserPopup.vue'),
)

const noteStore = useNoteStore()
/** 通知の行キー。通知 ID はサーバー内でしか一意でない (#1010) */
const notificationKey = (n: { _accountId: string; id: string }) =>
  variantKey(n._accountId, n.id)
const toast = useToast()

const userPopupPortalRef = useTemplateRef<HTMLElement>('userPopupPortalRef')
usePortal(userPopupPortalRef)
const postFormPortalRef = useTemplateRef<HTMLElement>('postFormPortalRef')
usePortal(postFormPortalRef)

const props = defineProps<{
  column: DeckColumnType
}>()

const isCrossAccount = computed(() => props.column.accountId == null)
// 全アカウント面ではノートの基準サーバーを絶対にする (#1059)
provideNoteFrame(isCrossAccount)
const accountsStore = useAccountsStore()
// 既読は「見たとき」だけ (#330 §3.2): 可視になったら取得で、可視中の新着は WS で既読にする
const readOnView = useNotificationReadOnView(props.column.id, () =>
  isCrossAccount.value
    ? accountsStore.accounts.filter((a) => a.hasToken).map((a) => a.id)
    : props.column.accountId
      ? [props.column.accountId]
      : [],
)
const serversStore = useServersStore()
const multiAdapters = useMultiAccountAdapters()

const { reactionUrl: reactionUrlRaw } = useEmojiResolver()
const { isEmojiMuted } = useEmojiMute()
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
  setSubscription,
  disconnect,
  postForm,
  handlers,
  scroller,
  onScroll,
  setOnNotesMutated,
} = useColumnSetup(() => props.column)

const isLoggedOut = computed(() => account.value?.hasToken === false)

// ポーリング中はライブ更新の供給元が定期取得であることを示す (#1003)。
// オフラインモード中も isRealtime は false になるが、それはポーリング
// ではないので出さない
const realtimeModeStore = useRealtimeModeStore()
const offlineModeStore = useOfflineModeStore()
const isPollingMode = computed(
  () => !realtimeModeStore.isRealtime && !offlineModeStore.isOfflineMode,
)
// そもそも取得しに行く先があるか。cross-account は account が常に undefined
// なので isLoggedOut では判定できない (全アカウントがログアウトでも false)
const hasAuthenticatedAccount = computed(() =>
  isCrossAccount.value
    ? accountsStore.accounts.some((a) => a.hasToken)
    : account.value?.hasToken === true,
)

const crossSubscriptions: ChannelSubscription[] = []
/** connectCrossAccount の並行実行を識別する世代番号 (#1005) */
let crossReconnectGeneration = 0

const { navigateToUser: navToUser, navigateToNote: navToNote } = useNavigation()
const noteSound = useNoteSound(() => account.value?.host, 'syuilo/n-ea')

// User hover popup for notification avatars
const userPopup = useHoverPopup(USER_POPUP_HOVER)
const hoveredUserId = ref('')
const hoveredAccountId = ref('')

// --- Notification context menu ---
const notifMenuRef = ref<InstanceType<typeof PopupMenu>>()
const notifMenuTarget = ref<NormalizedNotification | null>(null)

function openNotifMenu(notif: NormalizedNotification, e: MouseEvent) {
  notifMenuTarget.value = notif
  notifMenuRef.value?.open(e)
}
function closeNotifMenu() {
  notifMenuRef.value?.close()
}

function notifMenuOpenUser() {
  const notif = notifMenuTarget.value
  if (!notif?.user) return
  navToUser(notif._accountId, notif.user.id)
  closeNotifMenu()
}
function notifMenuOpenNote() {
  const notif = notifMenuTarget.value
  if (!notif?.note) return
  navToNote(notif._accountId, notif.note.id)
  closeNotifMenu()
}
function notifMenuOpenNoteInspector() {
  const notif = notifMenuTarget.value
  if (!notif?.note) return
  useWindowsStore().open('note-inspector', {
    accountId: notif._accountId,
    noteId: notif.note.id,
    noteUri: notif.note._identity,
    serverHost: notif._serverHost,
  })
  closeNotifMenu()
}
function notifMenuOpenNotifInspector() {
  const notif = notifMenuTarget.value
  if (!notif) return
  useWindowsStore().open('notification-inspector', {
    accountId: notif._accountId,
    notificationId: notif.id,
    notification: { ...notif },
  })
  closeNotifMenu()
}

function onAvatarClick(accountId: string, userId: string, e: MouseEvent) {
  e.stopPropagation()
  navToUser(accountId, userId)
}

function onAvatarMouseEnter(accountId: string, userId: string, e: MouseEvent) {
  hoveredUserId.value = userId
  hoveredAccountId.value = accountId
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  userPopup.show({ x: rect.right + 8, y: rect.top })
}

function onNotifAvatarMouseLeave() {
  userPopup.hide()
}

// O(1) account lookup map for cross-account columns
const accountById = computed(() => {
  const map = new Map<string, (typeof accountsStore.accounts)[number]>()
  for (const a of accountsStore.accounts) map.set(a.id, a)
  return map
})

/** Resolve the account that owns a notification (for cross-account support) */
function resolveNotifAccount(notif: NormalizedNotification) {
  if (!isCrossAccount.value) return account.value
  return accountById.value.get(notif._accountId)
}

/** Get the server favicon URL for a notification's account */
function resolveNotifServerIcon(notif: NormalizedNotification): string | null {
  const acc = resolveNotifAccount(notif)
  if (!acc) return null
  const info = serversStore.servers.get(acc.host)
  const url = info?.iconUrl || `https://${acc.host}/favicon.ico`
  return proxyThumbUrl(url, 28) ?? url
}

/** Whether to show the server badge on a notification (cross-account columns with 2+ accounts) */
function shouldShowServerBadge(notif: NormalizedNotification): boolean {
  if (!isCrossAccount.value) return false
  if (accountsStore.accounts.length < 2) return false
  return resolveNotifAccount(notif) != null
}

/** Tooltip shown on the server badge: `@username@host` */
function resolveNotifBadgeTitle(
  notif: NormalizedNotification,
): string | undefined {
  const acc = resolveNotifAccount(notif)
  if (!acc) return undefined
  return `@${acc.username}@${acc.host}`
}

function closeUserPopup() {
  userPopup.forceClose()
}

const perfStore = usePerformanceStore()
const deckStore = useDeckStore()
const notifications = shallowRef<NormalizedNotification[]>([])

// --- ページングの位置 (#1184) ---
// 遡りの位置は列に残っている行ではなく「取得した生ページの最古」で持つ (#831 §1.4)。
// 列の行から取ると、上限の切り詰めで行が消えたとき位置を失って同じページを取り直す
/** per-account の到達点 */
let perAccountCursor: { id: string; createdAt: string } | null = null
function oldestOf(
  page: readonly NormalizedNotification[],
): { id: string; createdAt: string } | null {
  let oldest: NormalizedNotification | null = null
  for (const n of page) {
    if (!oldest || n.createdAt < oldest.createdAt) oldest = n
  }
  return oldest ? { id: oldest.id, createdAt: oldest.createdAt } : null
}
/** 全アカウント: アカウント別カーソルと水平線 (全アカウント TL と同じ規則) */
const crossCursors = new Map<string, AccountCursor>()
const crossCursorsVersion = ref(0)
function setCrossCursor(cursor: AccountCursor) {
  crossCursors.set(cursor.key, cursor)
  crossCursorsVersion.value++
}
/** 表示の下限。これより古い通知は列に載せたまま表示に出さない。接続中は単調に下がるだけ */
const crossHorizon = shallowRef<string | null>(null)
function resetCrossPaging() {
  crossCursors.clear()
  crossCursorsVersion.value++
  crossHorizon.value = null
}

// リアクション等の楽観的更新 (handlers.reaction) は noteStore に入るが、
// このカラムは notification.note を独自保持しているため store の変更が
// 表示に届かない。mutation のたびに store 側の最新オブジェクトへ差し替えて
// 反映する (shallowRef なので配列ごと新しくする)
setOnNotesMutated(() => {
  notifications.value = syncNotificationNotes(
    notifications.value,
    (accountId, id) => noteStore.get(variantKey(accountId, id)),
  )
})

// 他所 (削除して編集 / 別カラムの削除 / ストリーミングの deleted) で消えた
// ノートの通知は自前配列にもキャッシュにも残るので、tombstone を購読して落とす
// (#1123)。Renote 通知は落とさず、配列を差し替えて述語 (isNotificationHidden)
// に再評価させる。tombstone なしの除去 (整合検査のミス) は「消えた」ではない
onScopeDispose(
  noteStore.onDelete((key, tombstone) => {
    if (!tombstone) return
    const { accountId, noteId } = parseVariantKey(key)
    const current = notifications.value
    const hit = current.some(
      (n) =>
        n._accountId === accountId &&
        (n.note?.id === noteId || n.note?.renoteId === noteId),
    )
    if (!hit) return
    const next = dropDeletedNote(current, accountId, noteId)
    notifications.value = next.length === current.length ? [...current] : next
    if (next.length !== current.length) saveCache()
  }),
)

// 前回読了位置マーカー (#750) — タイムラインと同じ localStorage 方式
const { viewMarkerId } = useReadMarker(props.column.id, () => {
  const top = notifications.value[0]
  return top ? notificationKey(top) : null
})

/**
 * 前回読了位置より上に「実際の通知」があるか。合成した実績 (#1029) は
 * 数えない — 実績が marker より新しいだけで、新着ゼロでも「ここから未読」の
 * 線が出てしまう。
 */
const hasUnreadAboveMarker = computed(() => {
  const id = viewMarkerId.value
  if (!id) return false
  const list = filteredNotifications.value
  const idx = list.findIndex((n) => notificationKey(n) === id)
  if (idx <= 0) return false
  return list.slice(0, idx).some((n) => !isTutorialNotificationId(n.id))
})

const suspensionsStore = useSuspensionsStore()
watch(notifications, (items) => probeSuspensions(items), { immediate: true })

/**
 * 凍結 probe の供給点（#828）。通知リストへの全挿入（キャッシュ復元・fetch・
 * merge・ストリーミング到着）はこの ref を通るので、ここ 1 点で notifier /
 * grouped のユーザーを拾える（TTL・dedupe はストア側）。
 */
function probeSuspensions(items: NormalizedNotification[]) {
  const byAccount = new Map<string, Set<string>>()
  for (const n of items) {
    let set = byAccount.get(n._accountId)
    if (!set) {
      set = new Set()
      byAccount.set(n._accountId, set)
    }
    if (n.user?.id) set.add(n.user.id)
    for (const r of n.reactions ?? []) if (r.user?.id) set.add(r.user.id)
    for (const u of n.users ?? []) if (u?.id) set.add(u.id)
  }
  for (const [accountId, ids] of byAccount) {
    suspensionsStore.probe(accountId, ids)
  }
}
const followRequestStates = ref<Record<string, 'accepted' | 'rejected'>>({})
/** 行ごとの処理中の操作 (二度押し防止とスピナー) */
const followRequestPending = ref<Record<string, 'accepted' | 'rejected'>>({})
/** 全アカウント取得の進捗 (#1095)。取得中以外は null */
const crossProgress = ref<SettleProgress | null>(null)

// --- Notification cache helpers ---

/** Merge fresh notifications with cached ones (dedup by ID, sort by createdAt DESC) */
function mergeNotifications(
  fresh: NormalizedNotification[],
  cached: NormalizedNotification[],
): NormalizedNotification[] {
  // 全アカウント面の水平線より古い通知は上限に数えず、落とさない (#1184)
  return mergeNotificationLists(
    fresh,
    cached,
    perfStore.get('maxNotifications'),
    { floor: crossHorizon.value },
  )
}

/** Debounced cache save — flushes on unmount */
let saveCacheTimer: ReturnType<typeof setTimeout> | null = null
function saveCache() {
  if (saveCacheTimer) clearTimeout(saveCacheTimer)
  saveCacheTimer = setTimeout(flushCache, 500)
}
function flushCache() {
  if (saveCacheTimer) {
    clearTimeout(saveCacheTimer)
    saveCacheTimer = null
  }
  saveNotificationCache(cacheAccountKey(), notifications.value)
}

function loadCache(): NormalizedNotification[] {
  return loadNotificationCache(cacheAccountKey())
}

const NOTIFICATION_FILTERS = [
  {
    key: 'all',
    get label() {
      return i18n.ts._deckNotificationColumn.filterAll
    },
    icon: 'ti ti-bell',
  },
  {
    key: 'reaction',
    get label() {
      return i18n.ts._common.reactions
    },
    icon: 'ti ti-mood-plus',
  },
  {
    key: 'reply',
    get label() {
      return i18n.ts._deckNotificationColumn.filterReply
    },
    icon: 'ti ti-arrow-back-up',
  },
  {
    key: 'renote',
    get label() {
      return i18n.ts._common.renotes
    },
    icon: 'ti ti-repeat',
  },
  {
    key: 'quote',
    get label() {
      return i18n.ts._deckNotificationColumn.filterQuote
    },
    icon: 'ti ti-quote',
  },
  {
    key: 'mention',
    get label() {
      return i18n.ts._deckNotificationColumn.filterMention
    },
    icon: 'ti ti-at',
  },
  {
    key: 'follow',
    get label() {
      return i18n.ts._deckNotificationColumn.filterFollow
    },
    icon: 'ti ti-plus',
  },
  {
    key: 'pollEnded',
    get label() {
      return i18n.ts._deckNotificationColumn.filterPollEnded
    },
    icon: 'ti ti-chart-arrows',
  },
  {
    key: 'achievementEarned',
    get label() {
      return i18n.ts._deckNotificationColumn.filterAchievementEarned
    },
    icon: 'ti ti-medal',
  },
  {
    key: 'createToken',
    get label() {
      return i18n.ts._deckNotificationColumn.filterCreateToken
    },
    icon: 'ti ti-key',
  },
] as const

type NotifFilterKey = (typeof NOTIFICATION_FILTERS)[number]['key']
const activeFilter = ref<NotifFilterKey>('all')

const filterTabDefs: ColumnTabDef[] = NOTIFICATION_FILTERS.map((f) => ({
  value: f.key,
  get label() {
    return f.label
  },
  icon: f.icon.replace(/^ti ti-/, ''),
}))

function onFilterChange(value: string) {
  activeFilter.value = value as NotifFilterKey
}

// ミュートした notifier / 削除ノートの通知を表示時に隠す（#606）。
// grouped 通知はミュート済みリアクター/リノーターを除外し、全員ミュートなら
// 通知ごと隠す（#575）。一部のみなら当該ユーザーを除いて表示する。
const { isNotificationHidden, visibleReactions, visibleGroupedUsers } =
  useNoteVisibility()

const tutorial = useTutorialStore()
void tutorial.loadProgress()

/** サーバー実績と NoteDeck 独自実績のどちらのラベルも引く */
function achievementLabel(name: string): string {
  return TUTORIAL_ACHIEVEMENT_LABELS[name] ?? ACHIEVEMENT_LABELS[name] ?? name
}
const visibleNotifications = computed(() =>
  notifications.value
    .filter(
      (n) =>
        !isNotificationHidden(n) &&
        (crossHorizon.value === null || n.createdAt >= crossHorizon.value),
    )
    .map((n) => {
      if (n.type === 'reaction:grouped' && n.reactions) {
        return { ...n, reactions: visibleReactions(n) }
      }
      if (n.type === 'renote:grouped' && n.users) {
        return { ...n, users: visibleGroupedUsers(n) }
      }
      return n
    }),
)

// 「見えているもの」の下流供給は述語適用後を渡す（AI / インスペクタ /
// 監査ログが隠したはずの通知を読めてしまわないように）
watch(
  visibleNotifications,
  (items) => {
    deckStore.reportVisibleItems(props.column.id, items)
  },
  { immediate: true },
)

const filteredNotifications = computed(() => {
  const base =
    activeFilter.value === 'all'
      ? visibleNotifications.value
      : visibleNotifications.value.filter(
          (n) => baseType(n.type) === activeFilter.value,
        )
  // NoteDeck 独自実績 (#1029) は達成記録から表示時に合成する。notifications
  // 本体には入れない — 続き読み込みの cursor (untilId) にこの id が渡ると
  // サーバーが解釈できないため
  if (
    activeFilter.value !== 'all' &&
    activeFilter.value !== 'achievementEarned'
  ) {
    return base
  }
  return mergeTutorialNotifications(base, tutorial.progress)
})

/** 各行の上に出す日付の区切り。前の行 (新しい側) と日付が違うときだけ */
const dateSeparators = computed(() => {
  const list = filteredNotifications.value
  return list.map((n, i) =>
    i > 0 ? dateSeparator(list[i - 1]?.createdAt, n.createdAt) : null,
  )
})

const noteScrollerRef = ref<{
  getElement: () => HTMLElement | null
  scrollToTop: () => void
  scrollToIndex: (
    index: number,
    opts?: {
      align?: 'auto' | 'start' | 'center' | 'end'
      behavior?: ScrollBehavior
    },
  ) => void
} | null>(null)
watch(
  noteScrollerRef,
  () => {
    scroller.value = noteScrollerRef.value?.getElement() ?? null
  },
  { flush: 'post' },
)

// rAF batching for streaming notifications
let rafBuffer: NormalizedNotification[] = []
let rafId: number | null = null

function scrollToTop() {
  if (noteScrollerRef.value) {
    noteScrollerRef.value.scrollToTop()
  } else {
    scrollToTopSmart(scroller.value)
  }
}

function flushRafBuffer() {
  rafId = null
  if (rafBuffer.length === 0) return
  const batch = rafBuffer
  rafBuffer = []
  // 単純 prepend だと、復帰時に resumeBackfill の REST 補完で取り込み済みの
  // 通知がストリーム再配信からも届いたとき重複表示になる (#1006)。
  // REST 経路と同じマージ規則 (ID 一意) を通す
  notifications.value = mergeNotifications(batch, notifications.value)
  saveCache()
}

// Cache reaction URLs per notification to avoid double-call in template (v-if + :src)
// キーは通知 ID を含むので、流れてきた通知の数だけ増える。通知カラムは
// 開きっぱなしにされる面なので上限を持たせる (#987)。保持している通知の
// 数を超えて覚えていても引かれることはない
const reactionUrlLookup = createBoundedCache<string, string | null>(
  () => perfStore.get('maxNotifications'),
  'notification:reaction-url',
)

function getCachedReactionUrl(
  reaction: string,
  notification: NormalizedNotification,
): string | null {
  const key = `${notification._accountId}:${notification.id}:${reaction}`
  const cached = reactionUrlLookup.get(key)
  // 返却時にプロキシへ通す (キャッシュには生 URL を保持 — proxyEmojiUrl を
  // render 中に呼ぶことで二段階配信の再読込世代がリアクティブに効く)
  if (cached) return proxyEmojiUrl(cached) ?? cached
  const note = notification.note
  const url = reactionUrlRaw(
    reaction,
    note?.emojis ?? {},
    note?.reactionEmojis ?? {},
    notification._serverHost,
  )
  if (url) reactionUrlLookup.set(key, url)
  return url ? (proxyEmojiUrl(url) ?? url) : null
}

// Unicode 絵文字は MkEmoji に任せ、同梱 Twemoji に無い新しい絵文字の 404 を
// アプリ全体の記憶 (failedTwemojiUrls) で一度きりにする (#1219)
function isUnicodeReaction(reaction: string): boolean {
  return !(reaction.startsWith(':') && reaction.endsWith(':'))
}

// 解決済み URL のロード失敗 (リモート鯖ダウン・プロキシ 502 等) は unknown 表示に
// 落とし、バックオフ再試行を申告する (#844)
const onReactionImgError = onCustomEmojiImgError

// 種類の対応表は本家 MkNotification と揃える (#1210)。新しい投稿 (note) は
// 本家と同じくバッジを出さない
const NOTIFICATION_ICONS: Record<string, string> = {
  reaction: 'mood-plus',
  reply: 'arrow-back-up',
  renote: 'repeat',
  quote: 'quote',
  mention: 'at',
  follow: 'plus',
  followRequestAccepted: 'check',
  receiveFollowRequest: 'clock',
  pollEnded: 'chart-arrows',
  scheduledNotePosted: 'send',
  scheduledNotePostFailed: 'alert-triangle',
  achievementEarned: 'medal',
  exportCompleted: 'archive',
  roleAssigned: 'badges',
  chatRoomInvitationReceived: 'messages',
  app: 'apps',
  login: 'login-2',
  createToken: 'key',
}

/**
 * 見出しに種類の文言を出す種類。ユーザー起点の通知 (リアクション・フォロー等)
 * はここに無く、見出しは名前だけにして種類はバッジで伝える (本家と同じ)
 */
const NOTIFICATION_LABELS: Record<string, string> = {
  get pollEnded() {
    return i18n.ts._deckNotificationColumn.labelPollEnded
  },
  get scheduledNotePosted() {
    return i18n.ts._deckNotificationColumn.labelScheduledNotePosted
  },
  get scheduledNotePostFailed() {
    return i18n.ts._deckNotificationColumn.labelScheduledNotePostFailed
  },
  get achievementEarned() {
    return i18n.ts._deckNotificationColumn.labelAchievementEarned
  },
  get exportCompleted() {
    return i18n.ts._deckNotificationColumn.labelExportCompleted
  },
  get roleAssigned() {
    return i18n.ts._deckNotificationColumn.labelRoleAssigned
  },
  get chatRoomInvitationReceived() {
    return i18n.ts._deckNotificationColumn.labelChatRoomInvitationReceived
  },
  get login() {
    return i18n.ts._deckNotificationColumn.labelLogin
  },
  get createToken() {
    return i18n.ts._deckNotificationColumn.labelCreateToken
  },
  get test() {
    return i18n.ts._deckNotificationColumn.labelTest
  },
}

const NOTIFICATION_COLORS: Record<string, string> = {
  reaction: 'var(--nd-eventReaction)',
  reply: 'var(--nd-eventReply)',
  renote: 'var(--nd-eventRenote)',
  quote: 'var(--nd-eventRenote)',
  mention: 'var(--nd-eventOther)',
  follow: 'var(--nd-eventFollow)',
  followRequestAccepted: 'var(--nd-eventFollow)',
  receiveFollowRequest: 'var(--nd-eventFollow)',
  pollEnded: 'var(--nd-eventOther)',
  achievementEarned: 'var(--nd-eventAchievement)',
  roleAssigned: 'var(--nd-eventAchievement)',
  login: 'var(--nd-eventLogin)',
  createToken: 'var(--nd-eventOther)',
}

/** Strip `:grouped` suffix for map lookups */
function baseType(type: string): string {
  return type.replace(':grouped', '')
}

function isGrouped(notif: NormalizedNotification): boolean {
  return notif.type === 'reaction:grouped' || notif.type === 'renote:grouped'
}

/** いいねだけを受け付けるノートへのリアクションは、ハートで見せる (本家と同じ) */
function isLikeOnly(notif: NormalizedNotification): boolean {
  return notif.note?.reactionAcceptance === 'likeOnly'
}

function groupIcon(notif: NormalizedNotification): string {
  if (notif.type === 'renote:grouped') return 'repeat'
  return isLikeOnly(notif) ? 'heart' : 'plus'
}

function groupIconColor(notif: NormalizedNotification): string {
  if (notif.type === 'renote:grouped') return 'var(--nd-eventRenote)'
  return isLikeOnly(notif) ? 'var(--nd-love)' : 'var(--nd-eventReaction)'
}

function groupedUsers(notif: NormalizedNotification): NormalizedUser[] {
  let users: NormalizedUser[]
  if (notif.type === 'reaction:grouped' && notif.reactions) {
    users = notif.reactions.map((r) => r.user)
  } else if (notif.type === 'renote:grouped' && notif.users) {
    users = notif.users
  } else {
    return []
  }
  const seen = new Set<string>()
  return users.filter((u) => {
    if (seen.has(u.id)) return false
    seen.add(u.id)
    return true
  })
}

/** まとめ通知の見出し。人数は同じ人の複数リアクションを 1 人と数える */
function groupedTitle(notif: NormalizedNotification): string {
  const count = groupedUsers(notif).length
  if (notif.type === 'renote:grouped') {
    return i18n.tsx._deckNotificationColumn.renotedBy_plural({ count })
  }
  return isLikeOnly(notif)
    ? i18n.tsx._deckNotificationColumn.likedBy_plural({ count })
    : i18n.tsx._deckNotificationColumn.reactedBy_plural({ count })
}

interface AvatarEntry {
  user: NormalizedUser
  reaction?: string
}

/**
 * まとめ通知に並べるアバターの上限。本家は全員並べるが、数百人のまとめが
 * 来るとアバターの数だけ要素が増えるので、超えた分は「+N」にする
 */
const GROUPED_AVATAR_LIMIT = 30

function groupedAvatarEntries(notif: NormalizedNotification): AvatarEntry[] {
  if (notif.type === 'reaction:grouped' && notif.reactions) {
    const seen = new Set<string>()
    return notif.reactions
      .filter((r) => {
        const key = `${r.user.id}\0${r.reaction}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      .map((r) => ({ user: r.user, reaction: r.reaction }))
  }
  return groupedUsers(notif).map((u) => ({ user: u }))
}

/** 先頭のアバターに出すユーザー。新しい投稿と投票終了は投稿者 (本家と同じ) */
function headUser(notif: NormalizedNotification): NormalizedUser | undefined {
  if (notif.user) return notif.user
  if (notif.type === 'note' || notif.type === 'pollEnded') {
    return notif.note?.user
  }
  return undefined
}

function notificationIcon(type: string): string | null {
  if (type === 'note') return null
  return NOTIFICATION_ICONS[baseType(type)] || 'bell'
}

function notificationColor(type: string): string {
  return NOTIFICATION_COLORS[baseType(type)] || 'var(--nd-eventOther)'
}

function hasTypeLabel(type: string): boolean {
  return baseType(type) in NOTIFICATION_LABELS
}

/** 知らない種類でも種類名をそのまま出さず「通知」にする */
function notificationLabel(type: string): string {
  return (
    NOTIFICATION_LABELS[baseType(type)] ??
    i18n.ts._deckNotificationColumn.labelApp
  )
}

/** 引用符付きの要約にする種類 (本家と同じ)。新しい投稿は引用符なし */
const QUOTED_SUMMARY_TYPES = new Set([
  'reaction',
  'renote',
  'pollEnded',
  'scheduledNotePosted',
])

interface NoteSummaryView {
  note: NormalizedNote
  /** title に出す全文 */
  text: string
  /** 1 行に詰めた表示用 */
  line: string
  quoted: boolean
}

/**
 * リアクション・リノート・投票終了などは対象ノートを埋め込まず、要約 1 行で
 * 見せる (#1210)。リノートは自分のノート (リノートされた側) を要約する。
 * 返信・メンション・引用は null (ノートをそのまま出す)
 */
// 1 件の描画で何度も引くので通知オブジェクトごとに覚える (ノートが更新されると
// 通知オブジェクトごと差し替わるので古い要約は残らない)
const summaryCache = new WeakMap<
  NormalizedNotification,
  NoteSummaryView | null
>()
function summaryOf(notif: NormalizedNotification): NoteSummaryView | null {
  if (summaryCache.has(notif)) return summaryCache.get(notif) ?? null
  const view = buildSummary(notif)
  summaryCache.set(notif, view)
  return view
}
function buildSummary(notif: NormalizedNotification): NoteSummaryView | null {
  const type = baseType(notif.type)
  const quoted = QUOTED_SUMMARY_TYPES.has(type)
  if (!quoted && type !== 'note') return null
  const note = type === 'renote' ? notif.note?.renote : notif.note
  if (!note) return null
  const text = getNoteSummary(note)
  return { note, text, line: text.replace(/\s*\n\s*/g, ' '), quoted }
}

// 外部アプリが notifications/create で飛ばす app 通知は user を持たず、
// header / body / icon で内容を伝える (#900)。header はアプリ名を含むので
// ユーザー名の位置に出し、汎用ラベル「通知」は抑える。
function appHeader(notif: NormalizedNotification): string | null {
  return notif.type === 'app' ? (notif.header ?? null) : null
}

/** エクスポートの対象の名前。対応表は本家 MkNotification の exportEntityName と揃える */
const EXPORTED_ENTITY_NAMES: Record<string, string> = {
  get antenna() {
    return i18n.ts._deckNotificationColumn.exportedEntity.antenna
  },
  get blocking() {
    return i18n.ts._deckNotificationColumn.exportedEntity.blocking
  },
  get clip() {
    return i18n.ts._deckNotificationColumn.exportedEntity.clip
  },
  get customEmoji() {
    return i18n.ts._deckNotificationColumn.exportedEntity.customEmoji
  },
  get favorite() {
    return i18n.ts._deckNotificationColumn.exportedEntity.favorite
  },
  get following() {
    return i18n.ts._deckNotificationColumn.exportedEntity.following
  },
  get muting() {
    return i18n.ts._deckNotificationColumn.exportedEntity.muting
  },
  get note() {
    return i18n.ts._deckNotificationColumn.exportedEntity.note
  },
  get userList() {
    return i18n.ts._deckNotificationColumn.exportedEntity.userList
  },
}

/**
 * エクスポート完了の見出しに何をエクスポートしたかを入れる (本家と同じ、#1217)。
 * 知らない種類は汎用の「エクスポートが完了しました」に任せる
 */
function exportLabel(notif: NormalizedNotification): string | null {
  if (notif.type !== 'exportCompleted' || !notif.exportedEntity) return null
  const x = EXPORTED_ENTITY_NAMES[notif.exportedEntity]
  return x
    ? i18n.tsx._deckNotificationColumn.labelExportOfXCompleted({ x })
    : null
}

/** エクスポートで出来上がったファイルをドライブのファイル詳細で開く (#1217) */
function openExportedFile(notif: NormalizedNotification) {
  if (!notif.fileId) return
  useWindowsStore().open('drive-file-detail', {
    accountId: notif._accountId,
    fileId: notif.fileId,
  })
}

function cacheAccountKey() {
  return props.column.accountId ?? CROSS_ACCOUNT_NOTIFICATION_KEY
}

// アカウント削除に追随して表示中の通知からも該当アカウント分を落とす。
// これが無いと debounced save が削除済みアカウントの通知を localStorage に
// 書き戻す (cross-account カラムはアカウント削除で unmount されない)
watch(
  () => accountsStore.accounts.length,
  () => {
    if (!isCrossAccount.value) return
    const alive = new Set(accountsStore.accounts.map((a) => a.id))
    const filtered = notifications.value.filter((n) => alive.has(n._accountId))
    if (filtered.length !== notifications.value.length) {
      notifications.value = filtered
    }
  },
)

// cross-account: アカウントの追加/削除で購読を張り直す (#1005)。
// 追加分は購読が無く、カラムを開き直すまでストリームされなかった。
// connectCrossAccount は全購読を dispose して作り直すので、削除で残る
// 死に購読の掃除も兼ねる
watch(
  () =>
    accountsStore.accounts
      .filter((a) => a.hasToken)
      .map((a) => a.id)
      .join(','),
  () => {
    if (!isCrossAccount.value) return
    // connect を通す: オフライン中は取得も購読もしない (#1350)
    void connect(true)
  },
)

// When account loses token (logout with keep-data), switch to cache display
watch(
  () => account.value?.hasToken,
  (hasToken, prev) => {
    if (prev && hasToken === false) {
      disconnect()
      try {
        const cached = loadCache()
        if (cached.length > 0) notifications.value = cached
      } catch {
        /* non-critical */
      }
      isLoading.value = false
    }
  },
)

function supportsGroupedNotifications(host?: string): boolean {
  if (!host) return false
  const server = serversStore.getServer(host)
  return server?.features.groupedNotifications === true
}

function fetchNotifications(
  api: Pick<ApiAdapter, 'getNotifications' | 'getNotificationsGrouped'>,
  host: string | undefined,
  opts?: { untilId?: string },
) {
  return supportsGroupedNotifications(host)
    ? api.getNotificationsGrouped(opts)
    : api.getNotifications(opts)
}

async function connectPerAccount(useCache = false) {
  error.value = null
  isLoading.value = true
  noMoreData.value = false

  const cached = loadCache()
  if (useCache && cached.length > 0) {
    notifications.value = cached
  }

  // Logged-out: show cached notifications in read-only mode
  if (account.value && !account.value.hasToken) {
    isLoading.value = false
    return
  }

  try {
    const adapter = await initAdapter()
    if (!adapter) return

    const fetched = await fetchNotifications(adapter.api, account.value?.host)
    perAccountCursor = oldestOf(fetched)
    notifications.value = mergeNotifications(fetched, cached)
    saveCache()

    adapter.stream.connect()
    noteSound.warmup()
    // biome-ignore lint/style/noNonNullAssertion: per-account 経路は !isCrossAccount かつ adapter 取得成功 → accountId 必須
    const accountId = props.column.accountId!
    setSubscription(
      createQuerySubscription({
        open: async () => openNotificationsQuery(accountId),
        onInsert: (item) => {
          const notification = queryItemAsNotification(item)
          if (!notification) return
          readOnView.onArrival(accountId)
          if (!props.column.soundMuted) noteSound.play()
          rafBuffer.push(notification)
          if (rafId === null) {
            rafId = requestAnimationFrame(flushRafBuffer)
          }
        },
      }),
    )
  } catch (e) {
    if (notifications.value.length === 0) {
      if (cached.length > 0) {
        notifications.value = cached
      } else {
        error.value = AppError.from(e)
      }
    }
  } finally {
    isLoading.value = false
  }
}

/** Stream Inspector 用 (debug 観測のみ)。全アカウント面はアカウントごとに 1 行 */
function reportCrossRuntime(accountId: string, sub: ChannelSubscription) {
  const report = () => {
    const managed = sub as Partial<ManagedChannelSubscription>
    useStreamInspectorStore().reportRuntimeState({
      columnId: props.column.id,
      accountId,
      columnType: 'notification',
      subscriptionId: managed.subscriptionId ?? null,
      state: 'live',
      ts: Date.now(),
    })
  }
  report()
  // subscriptionId は open 解決後に確定するので、確定したら再通知
  ;(sub as Partial<ManagedChannelSubscription>).whenReady?.().then(report)
}

async function connectCrossAccount(useCache = false) {
  // この呼び出しの世代。#1005 でアカウント集合の変化と復帰補完の両方から
  // 呼ばれるようになり、並行実行が現実的になった。古い呼び出しが新しい
  // 呼び出しの購読を dispose して旧アカウント集合で張り直すのを防ぐため、
  // await をまたいだあとは自分が最新でなければ何も書かずに降りる
  const generation = ++crossReconnectGeneration
  const isStale = () => generation !== crossReconnectGeneration

  error.value = null
  isLoading.value = true
  noMoreData.value = false
  resetCrossPaging()
  const accounts = accountsStore.accounts.filter((a) => a.hasToken)
  // 削除済みアカウントの通知を永続キャッシュから復活させない。
  // 表示中リストの filter (下の watch) だけでは localStorage に残った分が
  // ここでマージされて戻ってしまう
  const aliveAccountIds = new Set(accountsStore.accounts.map((a) => a.id))
  const cached = loadCache().filter((n) => aliveAccountIds.has(n._accountId))

  if (useCache && cached.length > 0) {
    notifications.value = cached
  }

  try {
    crossProgress.value = { done: 0, total: accounts.length }
    const allNotifs: NormalizedNotification[] = []
    await mapWithConcurrency(
      accounts,
      async (acc) => {
        const adapter = await multiAdapters.getOrCreate(acc.id)
        if (!adapter) return []
        return fetchNotifications(adapter.api, acc.host)
      },
      accounts.length,
      (r, acc, progress) => {
        if (isStale()) return
        crossProgress.value = progress
        if (r.status !== 'fulfilled' || !r.value) {
          if (r.status === 'rejected') {
            setCrossCursor(
              markFailed(
                initialCursor(acc.id),
                Date.now(),
                rateLimitRetryAfter(r.reason),
              ),
            )
          }
          return
        }
        // 到達点は生ページの最古で決める
        setCrossCursor(resetCursor(initialCursor(acc.id), r.value))
        allNotifs.push(...r.value)
        // 何も出ていなければ最初に返った分で描画する (#1095)。既に何か出て
        // いれば全部揃ってから 1 回で並べ直す (画面が動くのを 1 回に抑える)
        if (
          notifications.value.length === 0 &&
          r.value.length > 0 &&
          progress.done < progress.total
        ) {
          notifications.value = mergeNotifications(r.value, cached)
        }
      },
    )
    if (isStale()) return

    // 列の底はいちばん浅いアカウントの到達点で揃える。切り詰めは見えている分で数える
    crossHorizon.value = horizonOf([...crossCursors.values()])
    notifications.value = mergeNotificationLists(
      allNotifs,
      cached,
      perfStore.get('maxNotifications'),
      { floor: crossHorizon.value },
    )
    saveCache()

    // Dispose previous cross-account subscriptions before re-subscribing
    for (const sub of crossSubscriptions) {
      sub.dispose()
    }
    crossSubscriptions.length = 0

    // Set up streaming for each account
    for (const acc of accounts) {
      const adapter = await multiAdapters.getOrCreate(acc.id)
      if (isStale()) return
      if (!adapter) continue
      adapter.stream.connect()
      const sub = createQuerySubscription({
        open: async () => openNotificationsQuery(acc.id),
        onInsert: (item) => {
          const notification = queryItemAsNotification(item)
          if (!notification) return
          readOnView.onArrival(acc.id)
          // 全アカウント面はカラムにアカウントが無いので、取得元のサーバーで鳴らす
          if (!props.column.soundMuted) noteSound.play(acc.host)
          rafBuffer.push(notification)
          if (rafId === null) {
            rafId = requestAnimationFrame(flushRafBuffer)
          }
        },
      })
      crossSubscriptions.push(sub)
      reportCrossRuntime(acc.id, sub)
    }
  } catch (e) {
    if (isStale()) return
    if (cached.length > 0) {
      notifications.value = cached
    } else {
      error.value = AppError.from(e)
    }
  } finally {
    // 新しい呼び出しがロード中なら、その表示状態を奪わない
    if (!isStale()) {
      isLoading.value = false
      crossProgress.value = null
    }
  }
}

/** オフライン中に接続を見送った。解除されたら繋ぎ直す */
let connectSkippedOffline = false

async function connect(useCache = false) {
  // オフライン中はキャッシュだけ見せ、取得も購読もしない (#1350)
  if (offlineModeStore.isOfflineMode) {
    connectSkippedOffline = true
    const aliveAccountIds = new Set(accountsStore.accounts.map((a) => a.id))
    const cached = loadCache().filter((n) => aliveAccountIds.has(n._accountId))
    if (cached.length > 0) notifications.value = cached
    isLoading.value = false
    return
  }
  connectSkippedOffline = false
  if (isCrossAccount.value) {
    await connectCrossAccount(useCache)
  } else {
    await connectPerAccount(useCache)
  }
}

const noMoreData = ref(false)

async function loadMorePerAccount() {
  const adapter = getAdapter()
  if (!adapter || isLoading.value || noMoreData.value) return
  if (notifications.value.length === 0) return
  const last = notifications.value.at(-1)
  if (!last) return
  isLoading.value = true
  try {
    const older = await fetchNotifications(adapter.api, account.value?.host, {
      untilId: (perAccountCursor ?? last).id,
    })
    if (older.length === 0) {
      noMoreData.value = true
      return
    }
    const oldest = oldestOf(older)
    if (
      oldest &&
      (!perAccountCursor || oldest.createdAt < perAccountCursor.createdAt)
    ) {
      perAccountCursor = oldest
    }
    // 下方向のページングは新しい側を捨てる。古い側を捨てると足した分が即消えて
    // 位置も進まず、同じページを取り続ける
    notifications.value = mergeNotificationLists(
      older,
      notifications.value,
      perfStore.get('maxNotifications'),
      { trim: 'newest' },
    )
    saveCache()
  } catch (e) {
    error.value = AppError.from(e)
  } finally {
    isLoading.value = false
  }
}

async function loadMoreCrossAccount() {
  if (isLoading.value || noMoreData.value) return
  if (notifications.value.length === 0) return
  // 水平線を決めているアカウントだけ 1 ページ遡る (#1184)。全アカウントを各自の
  // 最古行から遡ると、通知の少ないアカウントだけ何か月も進んで塊になる。
  // バックオフ中なら何も取らない (他のアカウントで底を掘り進めない)
  const now = Date.now()
  const cursorsNow = [...crossCursors.values()]
  const pick = pickNextAccount(cursorsNow, now)
  if (!pick) {
    if (cursorsNow.length > 0 && cursorsNow.every((c) => c.exhausted)) {
      noMoreData.value = true
    }
    return
  }
  const acc = accountsStore.accountMap.get(pick)
  const cursor = crossCursors.get(pick)
  if (!acc || !cursor) return
  // connectCrossAccount と世代を共有する。追加取得中にアカウント集合が変わって
  // 張り直しが始まったら、削除済みアカウントの通知を戻さず、表示状態も奪わない
  const generation = crossReconnectGeneration
  const isStale = () => generation !== crossReconnectGeneration
  isLoading.value = true

  try {
    const adapter = await multiAdapters.getOrCreate(acc.id)
    if (!adapter) throw new Error(`no adapter for ${acc.id}`)
    const page = await fetchNotifications(
      adapter.api,
      acc.host,
      cursor.oldest ? { untilId: cursor.oldest.id } : undefined,
    )
    if (isStale()) return
    setCrossCursor(advanceCursor(cursor, page))
    // 切り詰めは見えている分で数えるので、載せる前に水平線を下げる
    crossHorizon.value = nextHorizon(crossHorizon.value, [
      ...crossCursors.values(),
    ])
    if (page.length > 0) {
      notifications.value = mergeNotificationLists(
        page,
        notifications.value,
        perfStore.get('maxNotifications'),
        { trim: 'newest', floor: crossHorizon.value },
      )
      saveCache()
    }
  } catch (e) {
    if (isStale()) return
    // 1 アカウントの失敗で列ごとエラー画面に替えない。末尾の区切り行が示す
    setCrossCursor(markFailed(cursor, now, rateLimitRetryAfter(e)))
    if (import.meta.env.DEV) console.debug('[cross-account loadMore]', e)
  } finally {
    if (!isStale()) isLoading.value = false
  }
}

/**
 * 列の末尾の区切り行の材料 (#1184)。取得できていないアカウントがあればそれを、
 * 無ければ水平線の下に隠れている最初の通知を返す。何も無ければ null (通常の終端)
 */
const crossEndState = computed<CrossEndState | null>(() => {
  if (!isCrossAccount.value) return null
  void crossCursorsVersion.value
  const label = (accountId: string) => {
    const a = accountsStore.accountMap.get(accountId)
    return a ? `@${a.username}@${a.host}` : accountId
  }
  const failing = [...crossCursors.values()].filter(
    (c) => c.failures > 0 && !c.exhausted,
  )
  if (failing.length > 0) {
    return { kind: 'failing', accounts: failing.map((c) => label(c.key)) }
  }
  const floor = crossHorizon.value
  if (floor === null) return null
  const next = notifications.value.find((n) => n.createdAt < floor)
  if (next) {
    return {
      kind: 'aligned',
      account: label(next._accountId),
      createdAt: next.createdAt,
    }
  }
  return null
})

async function loadMore() {
  if (isCrossAccount.value) {
    await loadMoreCrossAccount()
  } else {
    await loadMorePerAccount()
  }
}

async function removeNote(note: NormalizedNote) {
  // handlers.delete が取得元アカウントで消して tombstone を積む。自前配列と
  // キャッシュからの除去は上の onDelete 購読が受ける
  await handlers.delete(note)
}

async function handlePosted(editedNoteId?: string) {
  postForm.close()
  if (editedNoteId) {
    let adapter: Awaited<ReturnType<typeof multiAdapters.getOrCreate>> = null
    if (isCrossAccount.value) {
      // Find the account that owns this note
      const notif = notifications.value.find((n) => n.note?.id === editedNoteId)
      if (notif) adapter = await multiAdapters.getOrCreate(notif._accountId)
    } else {
      adapter = getAdapter()
    }
    if (!adapter) return
    try {
      const updated = await adapter.api.getNote(editedNoteId)
      notifications.value = notifications.value.map((x) => {
        if (!x.note) return x
        if (x.note.id === editedNoteId) return { ...x, note: updated }
        if (x.note.renoteId === editedNoteId)
          return { ...x, note: { ...x.note, renote: updated } }
        return x
      })
      saveCache()
    } catch {
      // note may have been deleted
    }
  }
}

async function handleFollowRequest(
  notif: NormalizedNotification,
  action: 'accepted' | 'rejected',
) {
  if (!notif.user) return
  let adapter: Awaited<ReturnType<typeof multiAdapters.getOrCreate>> = null
  if (isCrossAccount.value) {
    adapter = await multiAdapters.getOrCreate(notif._accountId)
  } else {
    adapter = getAdapter()
  }
  if (!adapter) return
  const key = notificationKey(notif)
  if (followRequestPending.value[key]) return
  followRequestPending.value = { ...followRequestPending.value, [key]: action }
  try {
    if (action === 'accepted')
      await adapter.api.acceptFollowRequest(notif.user.id)
    else await adapter.api.rejectFollowRequest(notif.user.id)
    followRequestStates.value = {
      ...followRequestStates.value,
      [notificationKey(notif)]: action,
    }
  } catch (e) {
    const appErr = AppError.from(e)
    // リクエストが既に無い (following/requests/accept の NO_FOLLOW_REQUEST)
    if (appErr.apiCode === 'NO_FOLLOW_REQUEST') {
      followRequestStates.value = {
        ...followRequestStates.value,
        [notificationKey(notif)]: action,
      }
    } else {
      toast.show(
        i18n.tsx._deckNotificationColumn.followRequestFailed({
          code: appErr.displayCode,
        }),
        'error',
      )
    }
  } finally {
    const { [key]: _, ...rest } = followRequestPending.value
    followRequestPending.value = rest
  }
}

function handleScroll() {
  onScroll(loadMore)
}

async function pullRefresh() {
  if (offlineModeStore.isOfflineMode) return
  if (isCrossAccount.value) {
    await connectCrossAccount()
    scrollToTop()
  } else {
    const adapter = getAdapter()
    if (!adapter) return
    const fetched = await adapter.api.getNotifications()
    notifications.value = mergeNotifications(fetched, notifications.value)
    saveCache()
    scrollToTop()
  }
}

// 復帰時 backlog 補填 (#506): 背景化中にリスナーが死んでいた間の通知を
// REST で埋める。pull-refresh と同じ経路だがスクロール位置は動かさない。
const uiStoreForResume = useUiStore()
let lastResumeBackfill = 0
async function resumeBackfill() {
  if (offlineModeStore.isOfflineMode) return
  // オフライン中に開いたカラムは購読も張っていないので、補填ではなく繋ぎ直す (#1350)
  if (connectSkippedOffline) {
    await connect(true)
    return
  }
  if (Date.now() - lastResumeBackfill < 3000) return
  lastResumeBackfill = Date.now()
  try {
    if (isCrossAccount.value) {
      await connectCrossAccount(true)
    } else {
      const adapter = getAdapter()
      if (!adapter) return
      const fetched = await fetchNotifications(adapter.api, account.value?.host)
      notifications.value = mergeNotifications(fetched, notifications.value)
      saveCache()
    }
  } catch {
    // 補填は best-effort (手動 pull-refresh で回復できる)
  }
}
watch(
  () => uiStoreForResume.deckResumeSignal,
  () => void resumeBackfill(),
)

// WS 瞬断からの再接続でも切断中に欠けた通知を埋める (#704 K)。
// cross-account は全アカウントの health を見て、どれか 1 つでも
// 切断→復帰したら補完する (#1005)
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

useColumnPullScroller(scroller)

// Tab slide animation
const notifTabIndex = computed(() =>
  NOTIFICATION_FILTERS.findIndex((f) => f.key === activeFilter.value),
)
useTabSlide(notifTabIndex, scroller)

onMounted(() => {
  connect(true)
})

onUnmounted(() => {
  flushCache()
  for (const sub of crossSubscriptions) {
    sub.dispose()
  }
  crossSubscriptions.length = 0
  disconnect()
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
  reactionUrlLookup.clear()
})
</script>

<template>
  <DeckColumn
    :column-id="column.id"
    :title="i18n.ts._columns.notifications"
    :theme-vars="columnThemeVars"
    sound-enabled
    require-account
    :pull-refresh="pullRefresh"
    @header-click="scrollToTop"
  >
    <template #header-icon>
      <i :class="$style.tlHeaderIcon" class="ti ti-bell" />
    </template>

    <template #header-meta>
    </template>

    <template #header-extra>
      <ColumnTabs
        :tabs="filterTabDefs"
        :model-value="activeFilter"
        :swipe-target="scroller"
        compact
        scrollable
        @update:model-value="onFilterChange"
      />
    </template>

    <ColumnEmptyState
      v-if="error && !isLoggedOut"
      :error="error"
      :account-id="column.accountId"
      :image-url="serverErrorImageUrl"
      is-error
      :cta-label="i18n.ts._common.retry"
      cta-icon="ti-refresh"
      @cta="pullRefresh"
    />

    <div v-else :class="$style.notifBody">
      <div v-if="isPollingMode && hasAuthenticatedAccount" :class="$style.pollingBanner">
        <i class="ti ti-bolt-off" />{{ i18n.ts._common.polling }}
      </div>

      <div v-if="isLoading && notifications.length === 0" :class="$style.columnLoading">
        <CrossAccountProgress v-if="crossProgress" :progress="crossProgress" />
        <LoadingSpinner v-else />
      </div>

      <ColumnEmptyState
        v-if="!isLoading && filteredNotifications.length === 0"
        :message="i18n.ts._deckNotificationColumn.empty"
        :image-url="serverInfoImageUrl"
      />

      <NoteScroller
        v-if="!(isLoading && notifications.length === 0) && filteredNotifications.length > 0"
        ref="noteScrollerRef"
        :items="filteredNotifications"
        :estimated-height="80"
        :class="[$style.notifScroller, 'nd-fade-appear']"
        @scroll="handleScroll"
      >
        <template #default="{ item: notif, index, nearViewport }">
          <div>
            <!-- 日付の区切り (本家 MkStreamingNotificationsTimeline と同じ: 上が新しい日、下が古い日) -->
            <div
              v-if="dateSeparators[index]"
              :class="$style.dateSeparator"
              role="separator"
              :aria-label="i18n.tsx._deckNotificationColumn.dateSeparator({ newer: dateSeparators[index]!.newerText, older: dateSeparators[index]!.olderText })"
            >
              <span><i class="ti ti-chevron-up" /> {{ dateSeparators[index]!.newerText }}</span>
              <span :class="$style.dateSeparatorBar" />
              <span>{{ dateSeparators[index]!.olderText }} <i class="ti ti-chevron-down" /></span>
            </div>
            <ReadMarkerDivider
              v-if="viewMarkerId && hasUnreadAboveMarker && notificationKey(notif) === viewMarkerId"
            />
            <div
              :class="$style.notifItem"
              @contextmenu.prevent="openNotifMenu(notif, $event)"
            >
              <div :class="$style.notifLayout">
                <!-- Head: アバター + 右下に種類のバッジ。まとめ通知は種類の色の円 -->
                <div :class="$style.notifHead">
                  <div
                    v-if="isGrouped(notif)"
                    :class="$style.notifGroupIcon"
                    :style="{ background: groupIconColor(notif) }"
                  >
                    <i :class="`ti ti-${groupIcon(notif)}`" />
                  </div>
                  <MkAvatar
                    v-else-if="headUser(notif)"
                    :avatar-url="headUser(notif)!.avatarUrl"
                    :decorations="headUser(notif)!.avatarDecorations"
                    :size="42"
                    :alt="headUser(notif)!.username ?? undefined"
                    :is-cat="headUser(notif)!.isCat"
                    :class="$style.notifUserAvatar"
                    @click="onAvatarClick(notif._accountId, headUser(notif)!.id, $event)"
                    @mouseenter="onAvatarMouseEnter(notif._accountId, headUser(notif)!.id, $event)"
                    @mouseleave="onNotifAvatarMouseLeave"
                  />
                  <template v-else>
                    <img v-if="notif.type === 'app' && notif.icon" :src="notif.icon" :class="[$style.notifFallbackAvatar, $style.notifAppIcon]" alt="" />
                    <img v-else-if="isTutorialNotificationId(notif.id)" src="/favicon.svg" :class="[$style.notifFallbackAvatar, $style.notifAppIcon]" alt="NoteDeck" />
                    <img v-else-if="resolveNotifAccount(notif)?.avatarUrl" :src="proxyThumbUrl(resolveNotifAccount(notif)!.avatarUrl!, 56)" :class="$style.notifFallbackAvatar" />
                  </template>
                  <img
                    v-if="shouldShowServerBadge(notif) && resolveNotifServerIcon(notif)"
                    :src="resolveNotifServerIcon(notif)!"
                    :class="$style.notifServerBadge"
                    :title="resolveNotifBadgeTitle(notif)"
                  />
                  <template v-if="notif.type === 'reaction' && notif.reaction">
                    <span v-if="isEmojiMuted(notif.reaction)" :class="$style.notifSubIconMuted" role="img" :aria-label="notif.reaction" :title="i18n.tsx._common.mutedReaction({ reaction: notif.reaction })" />
                    <img v-else-if="getCachedReactionUrl(notif.reaction, notif)" :src="getCachedReactionUrl(notif.reaction, notif)!" :alt="notif.reaction" :title="notif.reaction" :class="$style.notifSubIconEmoji" loading="lazy" @error="onReactionImgError" />
                    <span v-else-if="isUnicodeReaction(notif.reaction)" :class="[$style.notifSubIconEmoji, $style.notifSubIconTwemoji]" :title="notif.reaction"><MkEmoji :emoji="notif.reaction" ignore-muted /></span>
                    <i v-else :class="[`ti ti-${notificationIcon(notif.type)}`, $style.notifSubIcon]" :style="{ background: notificationColor(notif.type) }" />
                  </template>
                  <i v-else-if="!isGrouped(notif) && notificationIcon(notif.type)" :class="[`ti ti-${notificationIcon(notif.type)}`, $style.notifSubIcon]" :style="{ background: notificationColor(notif.type) }" />
                </div>

                <!-- Tail: 見出し (名前 / まとめの文 / 種類) + 本文 -->
                <div :class="$style.notifTail">
                  <div :class="$style.notifHeader">
                    <span :class="$style.notifTitle">
                      <template v-if="isGrouped(notif)">{{ groupedTitle(notif) }}</template>
                      <I18n v-else-if="notif.type === 'note' && notif.note" :src="i18n.ts._deckNotificationColumn.labelNewNote">
                        <template #user>
                          <span :class="$style.notifUserName">
                            <MkMfm v-if="notif.note.user.name" :text="notif.note.user.name" :emojis="notif.note.user.emojis" :server-host="notif._serverHost" plain />
                            <template v-else>{{ notif.note.user.username }}</template>
                          </span>
                        </template>
                      </I18n>
                      <template v-else-if="appHeader(notif)">{{ appHeader(notif) }}</template>
                      <template v-else-if="exportLabel(notif)">{{ exportLabel(notif) }}</template>
                      <template v-else-if="hasTypeLabel(notif.type) || !notif.user">{{ notificationLabel(notif.type) }}</template>
                      <span v-else :class="$style.notifUserName">
                        <MkMfm v-if="notif.user.name" :text="notif.user.name" :emojis="notif.user.emojis" :server-host="notif._serverHost" plain />
                        <template v-else>{{ notif.user.username }}</template>
                      </span>
                    </span>
                    <AppTime :class="$style.notifTime" :at="notif.createdAt" />
                  </div>

                  <!-- 対象ノートの要約 1 行 (リアクション / リノート / 投票終了 / 予約投稿 / 新しいノート)。全体がノートへのリンク。
                       MFM は fn の装飾を外して文字と絵文字だけ 1 行に畳む (本家の通知は plain で構文が生のまま出る。
                       描画したまま畳むと MFM アートが崩れる、#1279) -->
                  <button
                    v-if="summaryOf(notif)"
                    type="button"
                    :class="$style.notifSummary"
                    :title="summaryOf(notif)!.text"
                    @click.stop="navToNote(notif._accountId, summaryOf(notif)!.note.id)"
                  >
                    <i v-if="summaryOf(notif)!.quoted" class="ti ti-quote" :class="[$style.quote, $style.quoteOpen]" />
                    <span :class="$style.notifSummaryText">
                      <MkMfm :text="summaryOf(notif)!.line" :emojis="summaryOf(notif)!.note.emojis" :server-host="notif._serverHost" nowrap />
                    </span>
                    <i v-if="summaryOf(notif)!.quoted" class="ti ti-quote" :class="$style.quote" />
                  </button>

                  <!-- フォロー系の本文 -->
                  <div v-if="notif.type === 'follow'" :class="$style.notifFaint">{{ i18n.ts._deckNotificationColumn.bodyFollow }}</div>
                  <template v-if="notif.type === 'followRequestAccepted'">
                    <div :class="$style.notifFaint">{{ i18n.ts._deckNotificationColumn.bodyFollowRequestAccepted }}</div>
                    <div v-if="notif.message" :class="[$style.notifFaint, $style.notifFollowMessage]">
                      <i class="ti ti-quote" :class="[$style.quote, $style.quoteOpen]" />
                      <span>{{ notif.message }}</span>
                      <i class="ti ti-quote" :class="$style.quote" />
                    </div>
                  </template>
                  <div v-if="notif.type === 'receiveFollowRequest'" :class="$style.notifFaint">{{ i18n.ts._deckNotificationColumn.bodyReceiveFollowRequest }}</div>

                  <!-- Achievement name -->
                  <div v-if="notif.type === 'achievementEarned' && notif.achievement" :class="$style.notifAchievement">
                    {{ achievementLabel(notif.achievement) }}
                  </div>

                  <!-- App notification body (外部アプリの notifications/create) -->
                  <div v-if="notif.type === 'app' && notif.body" :class="$style.notifAppBody">
                    <MkMfm :text="notif.body" :server-host="notif._serverHost" />
                  </div>

                  <!-- Assigned role -->
                  <div v-if="notif.type === 'roleAssigned' && notif.role" :class="$style.notifRole">
                    <img v-if="notif.role.iconUrl" :src="notif.role.iconUrl" :alt="notif.role.name" :class="$style.notifRoleIcon" loading="lazy" />
                    <span :class="$style.notifRoleName" :style="notif.role.color ? { color: notif.role.color } : undefined">{{ notif.role.name }}</span>
                  </div>

                  <!-- 招待されたルームの名前 -->
                  <div v-if="notif.type === 'chatRoomInvitationReceived' && notif.invitation?.room.name" :class="$style.notifDetail">
                    {{ notif.invitation.room.name }}
                  </div>

                  <!-- エクスポートで出来上がったファイルへの導線 -->
                  <button
                    v-if="notif.type === 'exportCompleted' && notif.fileId"
                    type="button"
                    :class="$style.notifSummary"
                    @click.stop="openExportedFile(notif)"
                  >
                    <span :class="$style.notifSummaryText">{{ i18n.ts._deckNotificationColumn.showFile }}</span>
                  </button>

                  <!-- Follow request actions -->
                  <div
                    v-if="notif.type === 'receiveFollowRequest' && notif.user"
                    :class="$style.followRequestActions"
                  >
                    <template v-if="followRequestStates[notificationKey(notif)]">
                      <span :class="$style.followRequestDone">
                        {{ followRequestStates[notificationKey(notif)] === 'accepted' ? i18n.ts._deckNotificationColumn.accepted : i18n.ts._deckNotificationColumn.rejected }}
                      </span>
                    </template>
                    <template v-else>
                      <button :class="[$style.followRequestBtn, $style.acceptBtn]" :disabled="!!followRequestPending[notificationKey(notif)]" @click="handleFollowRequest(notif, 'accepted')">
                        <i :class="followRequestPending[notificationKey(notif)] === 'accepted' ? 'ti ti-loader-2 nd-spin' : 'ti ti-check'" /> {{ i18n.ts._deckNotificationColumn.accept }}
                      </button>
                      <button :class="[$style.followRequestBtn, $style.rejectBtn]" :disabled="!!followRequestPending[notificationKey(notif)]" @click="handleFollowRequest(notif, 'rejected')">
                        <i :class="followRequestPending[notificationKey(notif)] === 'rejected' ? 'ti ti-loader-2 nd-spin' : 'ti ti-x'" /> {{ i18n.ts._deckNotificationColumn.reject }}
                      </button>
                    </template>
                  </div>

                  <!-- createToken warning -->
                  <div v-if="notif.type === 'createToken'" :class="$style.notifMessage">
                    <I18n :src="i18n.ts._deckNotificationColumn.createTokenWarning">
                      <template #link><a :href="`https://${notif._serverHost}/settings/connect`" target="_blank" rel="noopener noreferrer" :class="$style.notifMessageLink">{{ i18n.ts._deckNotificationColumn.manageAccessTokens }}</a></template>
                    </I18n>
                  </div>

                  <!-- まとめ通知: 全員のアバターを横並び (リアクションは各自のバッジ付き) -->
                  <div v-if="isGrouped(notif)" :class="$style.notifGroupedUsers">
                    <div
                      v-for="entry in groupedAvatarEntries(notif).slice(0, GROUPED_AVATAR_LIMIT)"
                      :key="`${entry.user.id}-${entry.reaction ?? ''}`"
                      :class="$style.notifGroupedUser"
                    >
                      <MkAvatar
                        :avatar-url="entry.user.avatarUrl"
                        :decorations="entry.user.avatarDecorations"
                        :size="38"
                        :alt="entry.user.username ?? undefined"
                        :is-cat="entry.user.isCat"
                        :class="$style.notifUserAvatar"
                        @click="onAvatarClick(notif._accountId, entry.user.id, $event)"
                        @mouseenter="onAvatarMouseEnter(notif._accountId, entry.user.id, $event)"
                        @mouseleave="onNotifAvatarMouseLeave"
                      />
                      <template v-if="entry.reaction">
                        <span v-if="isEmojiMuted(entry.reaction)" :class="$style.notifSubIconMuted" role="img" :aria-label="entry.reaction" :title="i18n.tsx._common.mutedReaction({ reaction: entry.reaction })" />
                        <img v-else-if="getCachedReactionUrl(entry.reaction, notif)" :src="getCachedReactionUrl(entry.reaction, notif)!" :alt="entry.reaction" :title="entry.reaction" :class="$style.notifSubIconEmoji" loading="lazy" @error="onReactionImgError" />
                        <span v-else-if="isUnicodeReaction(entry.reaction)" :class="[$style.notifSubIconEmoji, $style.notifSubIconTwemoji]" :title="entry.reaction"><MkEmoji :emoji="entry.reaction" ignore-muted /></span>
                      </template>
                    </div>
                    <span
                      v-if="groupedAvatarEntries(notif).length > GROUPED_AVATAR_LIMIT"
                      :class="$style.notifGroupedMore"
                    >{{ i18n.tsx._deckNotificationColumn.moreUsers_plural({ count: groupedAvatarEntries(notif).length - GROUPED_AVATAR_LIMIT }) }}</span>
                  </div>

                  <!-- 返信・メンション・引用 (と要約を持たない種類) はノートをそのまま -->
                  <div v-if="notif.note && !summaryOf(notif)" :class="$style.notifNoteWrap">
                    <MkNote
                      :near-viewport="nearViewport"
                      :note="notif.note"
                      embedded
                      compact
                      @react="handlers.reaction"
                      @reply="handlers.reply"
                      @renote="handlers.renote"
                      @quote="handlers.quote"
                      @delete="removeNote"
                      @edit="handlers.edit"
                      @bookmark="handlers.bookmark"
                      @delete-and-edit="handlers.deleteAndEdit"
                      @vote="handlers.vote"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </template>

        <template #append>
          <div v-if="isLoading && notifications.length > 0" :class="$style.loadingMore">
            <CrossAccountProgress v-if="crossProgress" :progress="crossProgress" :size="20" />
            <LoadingSpinner v-else />
          </div>
          <CrossAccountEndMarker v-else-if="crossEndState" :state="crossEndState" />
        </template>
      </NoteScroller>
    </div>
  </DeckColumn>

  <div v-if="userPopup.isVisible.value" ref="userPopupPortalRef">
    <MkUserPopup
      :user-id="hoveredUserId"
      :account-id="hoveredAccountId"
      :x="userPopup.position.value.x"
      :y="userPopup.position.value.y"
      @close="closeUserPopup"
    />
  </div>

  <div v-if="postForm.show.value && column.accountId" ref="postFormPortalRef">
    <MkPostForm
      :account-id="column.accountId"
      :reply-to="postForm.replyTo.value"
      :renote-id="postForm.renoteId.value"
      :edit-note="postForm.editNote.value"
      :initial-note="postForm.initialNote.value"
      :initial-text="postForm.initialText.value"
      :initial-cw="postForm.initialCw.value"
      :initial-visibility="postForm.initialVisibility.value"
      @close="postForm.close"
      @posted="handlePosted"
    />
  </div>
  <ColumnCrossPostForm v-if="isCrossAccount" :post-form="postForm" @posted="handlePosted" />

  <!-- Notification context menu -->
  <PopupMenu ref="notifMenuRef">
    <button v-if="notifMenuTarget?.user" class="_popupItem" @click="notifMenuOpenUser">
      <i class="ti ti-user" />
      {{ i18n.ts._deckNotificationColumn.openUserProfile }}
    </button>
    <button v-if="notifMenuTarget?.note" class="_popupItem" @click="notifMenuOpenNote">
      <i class="ti ti-message" />
      {{ i18n.ts._deckNotificationColumn.openNote }}
    </button>
    <button v-if="notifMenuTarget?.note && isWindowExposed('note-inspector')" class="_popupItem" @click="notifMenuOpenNoteInspector">
      <i class="ti ti-code" />
      {{ i18n.ts._deckNotificationColumn.noteRawJson }}
    </button>
    <button v-if="isWindowExposed('notification-inspector')" class="_popupItem" @click="notifMenuOpenNotifInspector">
      <i class="ti ti-code" />
      {{ i18n.ts._deckNotificationColumn.notificationRawJson }}
    </button>
  </PopupMenu>
</template>

<style lang="scss" module>
@use './column-common.module.scss';



.notifBody {
  composes: tlBody from './column-common.module.scss';
}

.notifScroller {
  flex: 1;
  overflow-x: clip;
  scrollbar-color: var(--nd-scrollbarHandle) transparent;
  scrollbar-width: thin;
}

.notifItem {
  border-bottom: 0.5px solid var(--nd-divider);
  font-size: var(--nd-font-body);
}

// 余白・文字サイズはカラム幅に追随させる (本家 MkNotification と同じ段階)
.notifLayout {
  display: flex;
  padding: 24px 32px;
  gap: 8px;
}

@container (max-width: 600px) {
  .notifLayout { padding: 16px; }
}

@container (max-width: 500px) {
  .notifItem { font-size: var(--nd-font-md); }
  .notifLayout { padding: 12px; }
}

.notifHead {
  position: relative;
  flex-shrink: 0;
  width: 42px;
  height: 42px;
}

.notifUserAvatar {
  cursor: pointer;
}

.notifFallbackAvatar {
  width: 42px;
  height: 42px;
  border-radius: 50%;
  object-fit: cover;
  user-select: none;
  -webkit-user-select: none;
}

/* アプリのロゴは円形トリミングだと欠けるので角丸 + contain で収める */
.notifAppIcon {
  border-radius: var(--nd-radius-md);
  object-fit: contain;
}

.notifServerBadge {
  position: absolute;
  top: -2px;
  right: -4px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  object-fit: contain;
  background: var(--nd-panel);
  box-shadow: 0 0 0 3px var(--nd-panel);
  user-select: none;
  -webkit-user-select: none;
}

.headerFavicon {
  user-select: none;
  -webkit-user-select: none;
}

.notifSubIcon {
  position: absolute;
  z-index: 2;
  bottom: -2px;
  right: -2px;
  font-size: 11px;
  width: 20px;
  height: 20px;
  line-height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--nd-panel);
  box-shadow: 0 0 0 3px var(--nd-panel);
  color: #fff;
  text-align: center;
}

.notifSubIconEmoji {
  position: absolute;
  z-index: 2;
  bottom: -2px;
  right: -2px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  object-fit: contain;
  background: var(--nd-panel);
  box-shadow: 0 0 0 3px var(--nd-panel);
}

/*
 * ミュート絵文字のサブアイコン (#612)。_emojiMuted は background を mask の
 * 塗りに使うため、バッジの台紙 (background: panel) と両立できない。台紙は
 * 残したまま glyph を疑似要素で描く。
 */
.notifSubIconMuted {
  composes: notifSubIconEmoji;
}

/* MkEmoji を台紙の中に収める。読めなかった新しい絵文字は文字で出る */
.notifSubIconTwemoji {
  display: flex;
  align-items: center;
  justify-content: center;
  /* MkEmoji の文字は 1.25em なので台紙 (20px) に収まる大きさにする */
  font-size: 11px;
  line-height: 1;

  > img {
    width: 100%;
    height: 100%;
    vertical-align: top;
  }
}

.notifSubIconMuted::before {
  content: '';
  position: absolute;
  inset: 3px;
  background: currentcolor;
  opacity: 0.6;
  -webkit-mask: url('/emoji-muted.svg') center / contain no-repeat;
  mask: url('/emoji-muted.svg') center / contain no-repeat;
}

.notifTail {
  flex: 1;
  min-width: 0;
}

.notifHeader {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

/* 見出し 1 行: 名前 / まとめの文 / 種類の文言。あふれたら省略する */
.notifTitle {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* まとめ通知の左の円 (本家と同じくアバター枠の 8 割) */
.notifGroupIcon {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  margin: 4px;
  border-radius: 50%;
  font-size: 15px;
  color: #fff;
}

/* 対象ノートの要約 1 行。全体がノートへのリンク */
.notifSummary {
  appearance: none;
  display: flex;
  width: 100%;
  min-width: 0;
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  color: var(--nd-fg);
  text-align: start;
  cursor: pointer;

  &:hover .notifSummaryText {
    text-decoration: underline;
  }
}

.notifSummaryText {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  /* MFM のリンクやメンションは押せないようにする (行全体がノートへのリンク、#1279) */
  * {
    pointer-events: none;
  }
}

/* 小さく薄い引用符で挟む (本家と同じ)。開き側は上下を返す */
.quote {
  flex-shrink: 0;
  align-self: flex-start;
  font-size: 50%;
  opacity: 0.5;
  margin-left: 4px;
}

.quoteOpen {
  margin-left: 0;
  margin-right: 4px;
  transform: rotate(180deg);
}

.notifFaint {
  opacity: 0.6;
}

.notifFollowMessage {
  display: flex;
  font-style: oblique;
}

/* まとめ通知の全員のアバター。各アバターの右下にリアクションのバッジ */
.notifGroupedUsers {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.notifGroupedUser {
  position: relative;
  width: 38px;
  height: 38px;
}

.notifGroupedMore {
  font-size: var(--nd-font-md);
  opacity: 0.6;
}

/* 日付の区切り (本家 MkStreamingNotificationsTimeline と同じ形) */
.dateSeparator {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 1em;
  padding: 8px;
  font-size: var(--nd-font-md);
  border-bottom: 0.5px solid var(--nd-divider);
}

.dateSeparatorBar {
  width: 1px;
  height: 1em;
  background: var(--nd-divider);
}

.notifUserName {
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fgHighlighted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.notifAchievement {
  font-size: var(--nd-font-md);
  color: var(--nd-fg);
  opacity: 0.7;
  margin-top: 2px;
}

.notifDetail {
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.notifAppBody {
  margin-top: 2px;
  font-size: var(--nd-font-body);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.notifRole {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 2px;
}

.notifRoleIcon {
  width: 1.2em;
  height: 1.2em;
  object-fit: contain;
}

.notifRoleName {
  font-size: var(--nd-font-body);
  font-weight: var(--nd-weight-bold);
}

.notifTime {
  flex-shrink: 0;
  font-size: var(--nd-font-body);
  opacity: 0.5;
  margin-left: auto;
}

.notifMessage {
  margin-top: 4px;
  font-size: var(--nd-font-md);
  opacity: 0.7;
  line-height: 1.5;
}

.notifMessageLink {
  color: var(--nd-link);
  text-decoration: none;

  &:hover {
    text-decoration: underline;
  }
}

/* Attached note in notification — compact style */
.notifNoteWrap {
  margin-top: 4px;
}

.followRequestActions {
  display: flex;
  gap: 8px;
  max-width: 300px;
  padding: 8px 0 0;
}

.followRequestBtn {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 100px;
  padding: 8px 14px;
  font-weight: var(--nd-weight-bold);
  font-size: var(--nd-font-md);
  border: none;
  border-radius: var(--nd-radius-full);
  cursor: pointer;
  transition: background var(--nd-duration-fast) ease, filter var(--nd-duration-base);

  &:disabled {
    opacity: 0.5;
    cursor: default;
  }
}

.acceptBtn {
  background: var(--nd-link);
  color: #fff;

  &:hover {
    filter: brightness(1.1);
  }
}

.rejectBtn {
  background: transparent;
  color: var(--nd-love);

  &:hover {
    background: var(--nd-love-subtle);
  }
}

.followRequestDone {
  font-size: var(--nd-font-md);
  opacity: 0.6;
  font-style: italic;
}


</style>
