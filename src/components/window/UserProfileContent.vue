<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  onMounted,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue'
import { renoteVisibilityFor } from '@/adapters/misskey-tempura/semiPublic'
import type {
  NormalizedNote,
  NormalizedUserDetail,
  ServerAdapter,
} from '@/adapters/types'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import EditorTabs from '@/components/common/EditorTabs.vue'
import LoadingSpinner from '@/components/common/LoadingSpinner.vue'
import MkAvatar from '@/components/common/MkAvatar.vue'
import MkEmoji from '@/components/common/MkEmoji.vue'
import MkNote from '@/components/common/MkNote.vue'
import RawJsonView from '@/components/common/RawJsonView.vue'
import UserProfileFileGrid from '@/components/window/UserProfileFileGrid.vue'
import UserProfileAchievementsPane from '@/components/window/user-profile/UserProfileAchievementsPane.vue'
import UserProfileClipsPane from '@/components/window/user-profile/UserProfileClipsPane.vue'
import UserProfileGalleryPane from '@/components/window/user-profile/UserProfileGalleryPane.vue'
import UserProfileHero from '@/components/window/user-profile/UserProfileHero.vue'
import UserProfileListsPane from '@/components/window/user-profile/UserProfileListsPane.vue'
import UserProfileMenu from '@/components/window/user-profile/UserProfileMenu.vue'
import UserProfileNotesList from '@/components/window/user-profile/UserProfileNotesList.vue'
import UserProfilePagesPane from '@/components/window/user-profile/UserProfilePagesPane.vue'
import UserProfilePlayPane from '@/components/window/user-profile/UserProfilePlayPane.vue'
import UserProfileQrCode from '@/components/window/user-profile/UserProfileQrCode.vue'
import { i18n } from '@/i18n'
import { isExposed } from '@/settings/exposure'

const MkPostForm = defineAsyncComponent(
  () => import('@/components/common/MkPostForm.vue'),
)

// Activity tab は chart.js + matrix + date-fns で ~100KB の bundle を伴うため
// 他タブと違い v-if による遅延 mount とする。タブ未選択時は chunk を取得しない。
const UserActivityHeatmap = defineAsyncComponent(
  () => import('@/components/window/UserActivityHeatmap.vue'),
)
const UserActivityNotesChart = defineAsyncComponent(
  () => import('@/components/window/UserActivityNotesChart.vue'),
)
const UserActivityFollowingChart = defineAsyncComponent(
  () => import('@/components/window/UserActivityFollowingChart.vue'),
)
const UserActivityPvChart = defineAsyncComponent(
  () => import('@/components/window/UserActivityPvChart.vue'),
)

import { useEditorTabs } from '@/composables/useEditorTabs'
import { useEmojiMute } from '@/composables/useEmojiMute'
import { useEmojiResolver } from '@/composables/useEmojiResolver'
import { useMultiAccountAdapters } from '@/composables/useMultiAccountAdapters'
import { useNavigation } from '@/composables/useNavigation'
import { useNoteVisibility } from '@/composables/useNoteVisibility'
import { usePaginatedList } from '@/composables/usePaginatedList'
import { usePortal } from '@/composables/usePortal'
import { useSensitiveMask } from '@/composables/useSensitiveMask'
import { useWindowEditAction } from '@/composables/useWindowEditAction'
import { useWindowExternalLink } from '@/composables/useWindowExternalLink'
import { webUiUrl } from '@/services/safeUrl'
import {
  fetchUserDetail,
  getCachedUserDetail,
} from '@/services/userDetailCache'
import { useAccountsStore } from '@/stores/accounts'
import { useNoteStore } from '@/stores/notes'
import { useServersStore } from '@/stores/servers'
import { useToast } from '@/stores/toast'
import { AppError } from '@/utils/errors'
import { formatDate } from '@/utils/format'
import { proxyEmojiUrl, proxyUrl } from '@/utils/mediaProxy'
import { toggleReaction } from '@/utils/toggleReaction'
import { openSafeUrl } from '@/utils/url'

const props = defineProps<{
  accountId: string
  userId: string
}>()

const { forView, apiFor } = useMultiAccountAdapters()

const { navigateToUser: navToUser } = useNavigation()
const portalRef = useTemplateRef<HTMLElement>('portalRef')
usePortal(portalRef)
const accountsStore = useAccountsStore()
const noteStore = useNoteStore()
const serversStore = useServersStore()
const toast = useToast()

// Declared up-front because `topTabs` (below) reads `isOwnProfile` / `user`
// inside its computed getter, and `useEditorTabs` triggers an immediate getter
// call via its internal watch when wiring up tabIndex — accessing the const
// before its declaration would throw a TDZ ReferenceError at mount time.
const account = computed(() =>
  accountsStore.accounts.find((a) => a.id === props.accountId),
)
const isOwnProfile = computed(() => account.value?.userId === props.userId)
const user = ref<NormalizedUserDetail | null>(null)

// Top-level editor-style tabs (overview / notes / files grid / ... /
// achievements / reactions / raw JSON). `reactions` is only surfaced when the user has
// opted-in via Misskey's publicReactions privacy setting (own profile always
// exposes it regardless).
type TopTab =
  | 'overview'
  | 'notes'
  | 'files'
  | 'activity'
  | 'reactions'
  | 'pages'
  | 'play'
  | 'gallery'
  | 'lists'
  | 'clips'
  | 'achievements'
  | 'raw'
interface TopTabDef {
  value: TopTab
  icon: string
  label: string
}
// Driven by users/show `publicReactions`; populated after the raw profile
// fetch completes. Defaults to false so the tab stays hidden until we know.
const publicReactions = ref(false)
const topTabDefs = computed<TopTabDef[]>(() => {
  const defs: TopTabDef[] = [
    { value: 'overview', icon: 'home', label: i18n.ts._common.overview },
    {
      value: 'notes',
      icon: 'pencil',
      label: i18n.ts._common.notes,
    },
    {
      value: 'files',
      icon: 'photo',
      label: i18n.ts._userProfileContent.tabFiles,
    },
    {
      value: 'activity',
      icon: 'chart-line',
      label: i18n.ts._userProfileContent.tabActivity,
    },
  ]
  defs.push({
    value: 'pages',
    icon: 'note',
    label: i18n.ts._userProfileContent.tabPages,
  })
  defs.push({ value: 'play', icon: 'player-play', label: 'Play' })
  defs.push({
    value: 'gallery',
    icon: 'icons',
    label: i18n.ts._userProfileContent.tabGallery,
  })
  // users/lists/list はリモートユーザーの userId を渡すと
  // REMOTE_USER_NOT_ALLOWED を返すため、リモートユーザーではタブごと出さない。
  if (!user.value?.host) {
    defs.push({
      value: 'lists',
      icon: 'list',
      label: i18n.ts._userProfileContent.tabLists,
    })
  }
  defs.push({
    value: 'clips',
    icon: 'paperclip',
    label: i18n.ts._userProfileContent.tabClips,
  })
  defs.push({
    value: 'achievements',
    icon: 'medal',
    label: i18n.ts._userProfileContent.tabAchievements,
  })
  // 公開設定 (publicReactions) は 2 回目の users/show で分かるので後から
  // 現れる。途中に差し込むと後ろのタブがずれるので、後ろ寄せにしておく
  if (publicReactions.value || isOwnProfile.value) {
    defs.push({
      value: 'reactions',
      icon: 'mood-smile',
      label: i18n.ts._common.reactions,
    })
  }
  // Raw JSON はプロトコルが見える面 (#1034)
  if (isExposed('developer')) {
    defs.push({ value: 'raw', icon: 'code', label: 'Raw' })
  }
  return defs
})
const topTabs = computed<readonly TopTab[]>(() =>
  topTabDefs.value.map((t) => t.value),
)
const { tab: topTab, containerRef: profileRef } = useEditorTabs<TopTab>(
  topTabs,
  'overview',
)

// User memo (#458) の編集 UI は UserProfileHero が所有する。ここでは表示可否と
// 保存成功時の user への反映 (prop 直接変異を避ける) のみ持つ。
const canEditMemo = computed(
  () => !isOwnProfile.value && (account.value?.hasToken ?? false),
)

function handleMemoSaved(memo: string) {
  if (user.value) user.value.memo = memo
}

// ヘッダー「Web UIで開く」— 自他問わず公開ページ (Page/Play detail と同じ 2 ボタン構成)
useWindowExternalLink(() => {
  const u = user.value
  const host = account.value?.host
  if (!u || !host) return null
  const suffix = u.host ? `@${u.host}` : ''
  return { url: webUiUrl(host, `/@${u.username}${suffix}`) }
})

// 自プロフィールの編集ボタン — アプリ内編集は非サポートなので WebUI 設定に委譲
useWindowEditAction(() => {
  const host = account.value?.host
  if (!isOwnProfile.value || !host) return null
  return {
    onClick: () => openSafeUrl(webUiUrl(host, '/settings/profile')),
    title: i18n.ts._userProfileContent.editProfile,
  }
})

const MAX_PROFILE_NOTES = 500
const pinnedNotes = shallowRef<NormalizedNote[]>([])
const pinnedNoteIds = ref<string[]>([])
const isLoading = ref(true)
const error = ref<AppError | null>(null)

// Files top-tab (image/video grid). 内タブの activeTab='files' とは別物。
const {
  items: filesNotes,
  isLoading: isLoadingFiles,
  appError: filesError,
  load: loadFilesTab,
  loadMore: loadMoreFilesTab,
  retry: retryFilesTab,
} = usePaginatedList<NormalizedNote>({
  fetch: (untilId) =>
    adapter.value
      ? adapter.value.api.getUserNotes(props.userId, {
          limit: 20,
          untilId,
          withFiles: true,
        })
      : Promise.resolve([]),
  maxItems: MAX_PROFILE_NOTES,
})
// 明示的に開いた対象なので、対象由来の材料（ミュート・凍結）は貫通させる（#606）
const { filterVisible } = useNoteVisibility()
const visibleFilesNotes = computed(() =>
  filterVisible(filesNotes.value, { ignoreSubject: true }),
)
// ゲスト時は withFiles フィルタが無視されて全ノートが返るため、
// filesNotes.length === 0 ではなく実際のファイル有無で判定する
const hasFilesContent = computed(() =>
  visibleFilesNotes.value.some((n) => n.files.length > 0),
)

// Reactions top-tab. Each entry pairs a reaction type with the note it was
// attached to. Loaded on first tab activation and paginated via scroll.
// note は adapter 経由で正規化済みの NormalizedNote を持つので bindings の
// UserReaction (notecli の生レスポンス用) とは別の型として扱う。
interface UserReactionEntry {
  id: string
  createdAt: string
  type: string
  note: NormalizedNote
}
// users/reactions は削除済みノートをスキップするため件数でページ末尾を
// 判定できない — pageSize なし (空ページが返るまで続ける)
const {
  items: reactionEntries,
  isLoading: isLoadingReactions,
  appError: reactionsError,
  load: loadReactionsTab,
  loadMore: loadMoreReactions,
  retry: retryReactionsTab,
} = usePaginatedList<UserReactionEntry>({
  fetch: (untilId) => fetchUserReactions(untilId),
})
const REACTIONS_PAGE_SIZE = 20
const { reactionUrl: reactionUrlRaw } = useEmojiResolver()
const { isEmojiMuted } = useEmojiMute()

function getReactionEntryUrl(entry: UserReactionEntry): string | null {
  return reactionUrlRaw(
    entry.type,
    entry.note.emojis,
    entry.note.reactionEmojis,
    entry.note._serverHost,
  )
}

// 空状態・エラー状態で表示する Misskey サーバーのブランディング画像。
// ensureServer 経由でキャッシュされた後はリアクティブに反映される。
const serverInfo = computed(() =>
  account.value?.host ? serversStore.getServer(account.value.host) : undefined,
)
const serverInfoImageUrl = computed(() => serverInfo.value?.infoImageUrl)
const serverErrorImageUrl = computed(
  () => serverInfo.value?.serverErrorImageUrl,
)

// Raw tab: unmodified users/show API response.
// When viewing own profile, Misskey returns MeDetailed schema which includes
// sensitive fields (email, mutedWords, 2FA status, etc.). Mask them by default
// and expose a reveal toggle so copy/screenshots stay safe unless opted in.
const SENSITIVE_RAW_KEYS = new Set<string>([
  // Account / security
  'email',
  'emailVerified',
  'twoFactorEnabled',
  'twoFactorBackupCodesStock',
  'securityKeys',
  'securityKeysList',
  'usePasswordLessLogin',
  // Mute / block preferences
  'mutedWords',
  'hardMutedWords',
  'mutedInstances',
  'mutingNotificationTypes',
  // Notification / email preferences
  'emailNotificationTypes',
  'receiveAnnouncementEmail',
  // Role / policies
  'policies',
  // Unread counters (behavior inference)
  'hasUnreadAnnouncement',
  'hasUnreadAntenna',
  'hasUnreadChannel',
  'hasUnreadMentions',
  'hasUnreadNotification',
  'hasUnreadSpecifiedNotes',
  'unreadAnnouncements',
  'unreadNotificationsCount',
  // Personal content preferences
  'alwaysMarkNsfw',
  'autoSensitive',
  'noCrawle',
  'preventAiLearning',
  'injectFeaturedNote',
  'loggedInDays',
  'hasPendingReceivedFollowRequest',
  'achievements',
])

const { showSensitive, formatJson: formatRawJson } =
  useSensitiveMask(SENSITIVE_RAW_KEYS)

const rawUserObj = shallowRef<unknown>(null)
const isLoadingRaw = ref(false)
const rawError = ref<string | null>(null)

const displayedRawJson = computed(() => {
  if (rawUserObj.value == null) return ''
  // Only mask when viewing own profile
  if (!isOwnProfile.value) return JSON.stringify(rawUserObj.value, null, 2)
  return formatRawJson(rawUserObj.value)
})
const remoteProfileUrl = computed(() => {
  if (!user.value?.host) return null
  return user.value.url || `https://${user.value.host}/@${user.value.username}`
})

function openRemoteProfile() {
  openSafeUrl(remoteProfileUrl.value)
}

// メニュー子コンポーネントにも渡すため reactive に持つ (代入は onMounted の 1 回のみ)
const adapter = shallowRef<ServerAdapter | null>(null)

async function loadProfile() {
  isLoading.value = true
  error.value = null
  const account = accountsStore.accounts.find((a) => a.id === props.accountId)
  if (!account) {
    error.value = new AppError(
      'ACCOUNT_NOT_FOUND',
      i18n.ts._common.accountNotFound,
    )
    isLoading.value = false
    return
  }

  try {
    const a = await forView(account.id)
    if (!a) throw new Error(i18n.ts._common.accountNotFound)
    adapter.value = a
    // ポップアップ等で取得済みなら先に描き、取り直したもので差し替える (#1212)。
    // スピナー → プロフィール → ノート一覧の 2 段を、ヒーローとノート一覧の
    // 読み込みが同時に始まる 1 段にする (ノート一覧は user があれば mount される)
    const cached = getCachedUserDetail(props.accountId, props.userId)
    if (cached) {
      applyUserDetail(cached)
      isLoading.value = false
    }
    const userDetail = await fetchUserDetail(
      props.accountId,
      props.userId,
      () => a.api.getUserDetail(props.userId),
    ).catch((e: unknown) => {
      // 手元の詳細を出せていれば、取り直しの失敗で画面ごとエラーにしない
      if (cached) return cached
      throw e
    })
    applyUserDetail(userDetail)

    // 内タブのノート一覧は UserProfileNotesList が mount 時に自律ロードする
    // Kick off users/show in the background to discover the publicReactions
    // privacy flag (and prime the Raw tab cache). Skip for own profile since
    // we always expose the tab there and the fetch will happen lazily if the
    // user opens Raw.
    if (!isOwnProfile.value) {
      loadRawUserJson()
    }
  } catch (e) {
    error.value = AppError.from(e)
  } finally {
    isLoading.value = false
  }
}

onMounted(loadProfile)

function applyUserDetail(userDetail: NormalizedUserDetail) {
  user.value = userDetail

  // Prefetch banner image so it appears instantly when DOM renders.
  // 実描画 (UserProfileHero) と同じプロキシ URL を温める (#814)
  if (userDetail.bannerUrl) {
    new Image().src = proxyUrl(userDetail.bannerUrl) ?? userDetail.bannerUrl
  }

  // ピン留めは users/show 応答に同梱されたものを notecli が normalize して
  // 返す (#632)。従来の users/show 二度打ち + notes/show × 件数の追加往復は
  // 不要になり、プロフィール全体が 1 リクエストで確定する。
  pinnedNoteIds.value = userDetail.pinnedNoteIds ?? []
  pinnedNotes.value = userDetail.pinnedNotes ?? []
}

async function loadRawUserJson() {
  if (rawUserObj.value != null) return
  isLoadingRaw.value = true
  rawError.value = null
  try {
    const raw = await (await apiFor(props.accountId)).getUserRaw({
      userId: props.userId,
    })
    rawUserObj.value = raw
    // Mirror the privacy flag so the reactions tab can appear without a
    // second users/show round-trip.
    if (raw && typeof raw === 'object' && 'publicReactions' in raw) {
      publicReactions.value =
        (raw as { publicReactions?: unknown }).publicReactions === true
    }
  } catch (e) {
    rawError.value = AppError.from(e).message
  } finally {
    isLoadingRaw.value = false
  }
}

async function fetchUserReactions(
  untilId?: string,
): Promise<UserReactionEntry[]> {
  const a = adapter.value
  if (!a) return []
  const raw = await a.api.getUserReactions(props.userId, {
    limit: REACTIONS_PAGE_SIZE,
    untilId,
  })

  // users/reactions returns NoteReaction-with-note objects; normalize each
  // note via the adapter so MkNote can render them like any other feed item.
  const entries: UserReactionEntry[] = []
  for (const item of raw) {
    try {
      const normalized = await a.api.getNote(item.note.id)
      entries.push({
        id: item.id,
        createdAt: item.createdAt,
        type: item.type,
        note: normalized,
      })
    } catch {
      // Note may have been deleted — skip silently so the list keeps flowing.
    }
  }
  return entries
}

// Auto-reset the sensitive-reveal flag when leaving the Raw tab so a casual
// screen share / screenshot later can't accidentally leak secrets.
watch(topTab, (tab) => {
  if (tab === 'raw') {
    loadRawUserJson()
  } else if (tab === 'files') {
    loadFilesTab()
  } else if (tab === 'reactions') {
    loadReactionsTab()
    showSensitive.value = false
  } else {
    // pages/play/gallery/lists/clips/achievements は各ペインが active prop で
    // 自律ロードする (UserProfile*Pane.vue)
    showSensitive.value = false
  }
})

// If the visible tab set shrinks (e.g. publicReactions resolved to false
// after the user was lingering on the speculative 'reactions' tab) drop back
// to overview so we never render a hidden-tab state.
watch(topTabs, (tabs) => {
  if (!tabs.includes(topTab.value)) {
    topTab.value = 'overview'
  }
})

// スクロール連動の loadMore 用ペイン参照 (スクロールコンテナは親が持つ)
const notesListRef = ref<InstanceType<typeof UserProfileNotesList>>()
const pagesPaneRef = ref<InstanceType<typeof UserProfilePagesPane>>()
const playPaneRef = ref<InstanceType<typeof UserProfilePlayPane>>()
const galleryPaneRef = ref<InstanceType<typeof UserProfileGalleryPane>>()
const clipsPaneRef = ref<InstanceType<typeof UserProfileClipsPane>>()

let lastScrollCheck = 0
function onScroll(e: Event) {
  const now = Date.now()
  if (now - lastScrollCheck < 200) return
  lastScrollCheck = now
  const el = e.target as HTMLElement
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 300) {
    if (topTab.value === 'files') {
      loadMoreFilesTab()
    } else if (topTab.value === 'reactions') {
      loadMoreReactions()
    } else if (topTab.value === 'pages') {
      pagesPaneRef.value?.loadMore()
    } else if (topTab.value === 'play') {
      playPaneRef.value?.loadMore()
    } else if (topTab.value === 'gallery') {
      galleryPaneRef.value?.loadMore()
    } else if (topTab.value === 'clips') {
      clipsPaneRef.value?.loadMore()
    } else if (topTab.value === 'overview' || topTab.value === 'notes') {
      notesListRef.value?.loadMore()
    }
  }
}

// Post form state
const showPostForm = ref(false)
const postFormReplyTo = ref<NormalizedNote | undefined>()
const postFormRenoteId = ref<string | undefined>()
const postFormEditNote = ref<NormalizedNote | undefined>()
const postFormInitialText = ref<string | undefined>()
const postFormInitialNote = ref<NormalizedNote | undefined>()

// User action menu (mute/block/report/list/antenna 等) は
// UserProfileMenu.vue に分離した。ここでは開閉の ref と compose 連携のみ持つ。
const userMenuRef = ref<InstanceType<typeof UserProfileMenu>>()
const qrCodeRef = ref<InstanceType<typeof UserProfileQrCode>>()

/** メニューの「ユーザー指定ノートを作成」— 投稿フォームは親が所有する */
function handleComposeToUser(acct: string) {
  postFormReplyTo.value = undefined
  postFormRenoteId.value = undefined
  postFormEditNote.value = undefined
  postFormInitialText.value = `${acct} `
  showPostForm.value = true
}

/**
 * 楽観的更新の差分を全タブへ反映する。各面とも shallowRef 保持
 * (非 reactive オブジェクト) なので、新オブジェクトへの差し替えで反映する。
 * note がどの面から来たかは追わず、全面を id で差し替える
 * (リノートに包まれた表示も含む)。差分は各面が持つ最新のノートから計算する
 * — 開始時の note で丸ごと置き換えると、API を待つ間に届いた更新が巻き戻る
 * (#904)
 */
function applyNotePatch(
  note: NormalizedNote,
  compute: (current: NormalizedNote) => Partial<NormalizedNote>,
) {
  const swap = (n: NormalizedNote) =>
    n.id === note.id
      ? { ...n, ...compute(n) }
      : n.renote?.id === note.id
        ? { ...n, renote: { ...n.renote, ...compute(n.renote) } }
        : n
  pinnedNotes.value = pinnedNotes.value.map(swap)
  filesNotes.value = filesNotes.value.map(swap)
  reactionEntries.value = reactionEntries.value.map((e) =>
    e.note.id === note.id
      ? { ...e, note: { ...e.note, ...compute(e.note) } }
      : e,
  )
  notesListRef.value?.patchNote(note.id, compute)
}

async function handleReaction(reaction: string, note: NormalizedNote) {
  if (!adapter.value) return
  try {
    await toggleReaction(adapter.value.api, note, reaction, (compute) =>
      applyNotePatch(note, compute),
    )
  } catch (e) {
    const err = AppError.from(e)
    console.error('[reaction]', err.code, err.message)
    toast.show(
      i18n.tsx._useColumnSetup.reactionFailed({ code: err.displayCode }),
      'error',
    )
  }
}

async function handleVote(choice: number, target: NormalizedNote) {
  if (!adapter.value) return
  const { votePoll } = await import('@/utils/votePoll')
  try {
    await votePoll(adapter.value.api, target, choice, (compute) =>
      applyNotePatch(target, compute),
    )
  } catch (e) {
    const err = AppError.from(e)
    console.error('[vote]', err.code, err.message)
    toast.show(
      i18n.tsx._useColumnSetup.voteFailed({ code: err.displayCode }),
      'error',
    )
  }
}

async function handleRenote(target: NormalizedNote) {
  if (!adapter.value) return
  try {
    await adapter.value.api.createNote({
      renoteId: target.id,
      visibility: await renoteVisibilityFor(target, props.accountId),
    })
  } catch (e) {
    const err = AppError.from(e)
    console.error('[renote]', err.code, err.message)
    toast.show(
      i18n.tsx._useColumnSetup.renoteFailed({ code: err.displayCode }),
      'error',
    )
  }
}

function handleReply(target: NormalizedNote) {
  postFormReplyTo.value = target
  postFormRenoteId.value = undefined
  postFormInitialText.value = undefined
  postFormInitialNote.value = undefined
  showPostForm.value = true
}

function handleQuote(target: NormalizedNote) {
  postFormReplyTo.value = undefined
  postFormRenoteId.value = target.id
  postFormInitialText.value = undefined
  postFormInitialNote.value = undefined
  showPostForm.value = true
}

function handleEdit(target: NormalizedNote) {
  postFormReplyTo.value = undefined
  postFormRenoteId.value = undefined
  postFormEditNote.value = target
  postFormInitialText.value = undefined
  postFormInitialNote.value = undefined
  showPostForm.value = true
}

async function handlePin(target: NormalizedNote) {
  if (!adapter.value) return
  try {
    const isPinned = pinnedNoteIds.value.includes(target.id)
    if (isPinned) {
      await adapter.value.api.unpinNote(target.id)
      pinnedNoteIds.value = pinnedNoteIds.value.filter((id) => id !== target.id)
      pinnedNotes.value = pinnedNotes.value.filter((n) => n.id !== target.id)
    } else {
      await adapter.value.api.pinNote(target.id)
      pinnedNoteIds.value = [...pinnedNoteIds.value, target.id]
      pinnedNotes.value = [...pinnedNotes.value, target]
    }
  } catch (e) {
    const err = AppError.from(e)
    console.error('[pin]', err.code, err.message)
    toast.show(
      i18n.tsx._userProfileContent.pinFailed({ code: err.displayCode }),
      'error',
    )
  }
}

/**
 * 削除成功後: 他の面 (カラム / 束ねる面 / 通知 / SQLite キャッシュ) へ伝える
 * tombstone (#1124) + このウィンドウが手元に持つ 3 系統の配列から落とす
 */
function dropDeleted(target: NormalizedNote) {
  noteStore.markDeleted(target)
  notesListRef.value?.removeNote(target.id)
  pinnedNotes.value = pinnedNotes.value.filter(
    (n) => n.id !== target.id && n.renoteId !== target.id,
  )
  pinnedNoteIds.value = pinnedNoteIds.value.filter((id) => id !== target.id)
  reactionEntries.value = reactionEntries.value.filter(
    (e) => e.note.id !== target.id && e.note.renoteId !== target.id,
  )
}

async function handleDelete(target: NormalizedNote) {
  if (!adapter.value) return
  try {
    await adapter.value.api.deleteNote(target.id)
    dropDeleted(target)
  } catch (e) {
    const err = AppError.from(e)
    console.error('[delete]', err.code, err.message)
    toast.show(
      i18n.tsx._useColumnSetup.deleteFailed({ code: err.displayCode }),
      'error',
    )
  }
}

async function handleDeleteAndEdit(target: NormalizedNote) {
  if (!adapter.value) return
  try {
    await adapter.value.api.deleteNote(target.id)
    dropDeleted(target)
    postFormReplyTo.value = target.replyId
      ? await adapter.value.api.getNote(target.replyId).catch(() => undefined)
      : undefined
    // 引用・添付・アンケート等を引き継ぐ (#944)
    postFormRenoteId.value = target.renoteId ?? undefined
    postFormEditNote.value = undefined
    postFormInitialText.value = undefined
    postFormInitialNote.value = target
    showPostForm.value = true
  } catch (e) {
    const err = AppError.from(e)
    console.error('[delete]', err.code, err.message)
    toast.show(
      i18n.tsx._useColumnSetup.deleteFailed({ code: err.displayCode }),
      'error',
    )
  }
}

function closePostForm() {
  showPostForm.value = false
  postFormReplyTo.value = undefined
  postFormRenoteId.value = undefined
  postFormEditNote.value = undefined
  postFormInitialNote.value = undefined
}

async function handlePosted(editedNoteId?: string) {
  closePostForm()
  if (editedNoteId && adapter.value) {
    try {
      const updated = await adapter.value.api.getNote(editedNoteId)
      notesListRef.value?.replaceNote(editedNoteId, updated)
    } catch {
      // note may have been deleted
    }
  }
}
</script>

<template>
  <div :class="$style.userProfileContent">
    <div v-if="isLoading" :class="$style.stateMessage"><LoadingSpinner /></div>

    <ColumnEmptyState
      v-else-if="error"
      :error="error"
      :account-id="accountId"
      is-error
      :image-url="serverErrorImageUrl"
      :cta-label="i18n.ts._common.retry"
      cta-icon="ti-refresh"
      @cta="loadProfile"
    />

    <template v-else-if="user">
      <EditorTabs v-model="topTab" :tabs="topTabDefs" />

      <div ref="profileRef" :class="$style.tabContent" @scroll.passive="onScroll">
        <div v-show="topTab === 'overview' || topTab === 'notes'">
      <!-- Remote user caution -->
      <div v-if="user.host && topTab === 'overview'" :class="$style.remoteCaution">
        <i class="ti ti-alert-triangle" style="margin-right: 8px;" />
        {{ i18n.ts._userProfileContent.remoteCaution }}
        <a v-if="remoteProfileUrl" :class="$style.remoteCautionLink" href="#" @click.prevent="openRemoteProfile">
          {{ i18n.ts._userProfileContent.showOnRemote }}
        </a>
      </div>

      <div :class="$style.profileContainer">
        <!-- Profile details (overview only) — hero 面は UserProfileHero が所有 -->
        <UserProfileHero
          v-show="topTab === 'overview'"
          :user="user"
          :adapter="adapter"
          :account-id="accountId"
          :account-host="account?.host"
          :is-own-profile="isOwnProfile"
          :can-edit-memo="canEditMemo"
          @open-menu="userMenuRef?.open($event)"
          @open-qr="qrCodeRef?.open()"
          @memo-saved="handleMemoSaved"
        />

        <!-- Pinned notes (overview only) -->
        <div v-if="pinnedNotes.length > 0 && topTab === 'overview'" :class="$style.pinnedSection">
          <div :class="$style.pinnedHeader">
            <i class="ti ti-pin" />
            {{ i18n.ts._userProfileContent.pinned }}
          </div>
          <MkNote
            v-for="note in pinnedNotes"
            :key="'pinned-' + note.id"
            :note="note"
            :pinned-note-ids="pinnedNoteIds"
            @react="handleReaction"
            @reply="handleReply"
            @renote="handleRenote"
            @quote="handleQuote"
            @delete="handleDelete"
            @edit="handleEdit"
            @delete-and-edit="handleDeleteAndEdit"
            @pin="handlePin"
            @vote="handleVote"
          />
        </div>

        <!-- Notes (内タブ + ページングは UserProfileNotesList が所有) -->
        <UserProfileNotesList
          ref="notesListRef"
          :adapter="adapter"
          :account-id="accountId"
          :user-id="userId"
          :pinned-note-ids="pinnedNoteIds"
          :info-image-url="serverInfoImageUrl"
          :error-image-url="serverErrorImageUrl"
          @react="handleReaction"
          @reply="handleReply"
          @renote="handleRenote"
          @quote="handleQuote"
          @delete="handleDelete"
          @edit="handleEdit"
          @delete-and-edit="handleDeleteAndEdit"
          @pin="handlePin"
          @vote="handleVote"
        />
      </div>
        </div>

        <div v-show="topTab === 'files'" :class="$style.filesPane">
          <UserProfileFileGrid :account-id="accountId" :notes="visibleFilesNotes" />
          <div v-if="isLoadingFiles" :class="$style.stateMessage">
            <LoadingSpinner />
          </div>
          <ColumnEmptyState
            v-else-if="filesError"
            :error="filesError"
            :account-id="accountId"
            is-error
            :image-url="serverErrorImageUrl"
            :cta-label="i18n.ts._common.retry"
            cta-icon="ti-refresh"
            @cta="retryFilesTab"
          />
          <ColumnEmptyState
            v-else-if="!hasFilesContent"
            :message="i18n.ts._userProfileContent.noFiles"
            :image-url="serverInfoImageUrl"
          />
        </div>

        <!--
          Activity タブは chart.js バンドルが大きいため v-if で遅延 mount。
          タブ未選択時は async chunk 自体を取得しない。
        -->
        <div v-if="topTab === 'activity'" :class="$style.activityPane">
          <UserActivityHeatmap :account-id="accountId" :user-id="userId" />
          <UserActivityNotesChart :account-id="accountId" :user-id="userId" />
          <UserActivityFollowingChart :account-id="accountId" :user-id="userId" />
          <UserActivityPvChart :account-id="accountId" :user-id="userId" />
        </div>

        <div v-show="topTab === 'reactions'" :class="$style.reactionsPane">
          <div
            v-for="entry in reactionEntries"
            :key="entry.id"
            :class="$style.reactionItem"
          >
            <div :class="$style.reactionItemHeader">
              <MkAvatar
                :avatar-url="user.avatarUrl"
                :size="24"
                :is-cat="user.isCat"
                :class="$style.reactionItemAvatar"
              />
              <span :class="$style.reactionItemEmoji">
                <span
                  v-if="isEmojiMuted(entry.type)"
                  class="_emojiMuted"
                  role="img"
                  :aria-label="entry.type"
                  :title="i18n.tsx._common.mutedReaction({ reaction: entry.type })"
                />
                <img
                  v-else-if="getReactionEntryUrl(entry)"
                  :src="proxyEmojiUrl(getReactionEntryUrl(entry)!)"
                  :alt="entry.type"
                  :title="entry.type"
                  decoding="async"
                  loading="lazy"
                />
                <MkEmoji v-else :emoji="entry.type" />
              </span>
              <span :class="$style.reactionItemTime">
                {{ formatDate(entry.createdAt) }}
              </span>
            </div>
            <MkNote
              :note="entry.note"
              :pinned-note-ids="pinnedNoteIds"
              @react="handleReaction"
              @reply="handleReply"
              @renote="handleRenote"
              @quote="handleQuote"
              @delete="handleDelete"
              @edit="handleEdit"
              @delete-and-edit="handleDeleteAndEdit"
              @pin="handlePin"
              @vote="handleVote"
            />
          </div>

          <div v-if="isLoadingReactions" :class="$style.stateMessage">
            <LoadingSpinner />
          </div>
          <ColumnEmptyState
            v-else-if="reactionsError"
            :error="reactionsError"
            :account-id="accountId"
            is-error
            :image-url="serverErrorImageUrl"
            :cta-label="i18n.ts._common.retry"
            cta-icon="ti-refresh"
            @cta="retryReactionsTab"
          />
          <ColumnEmptyState
            v-else-if="reactionEntries.length === 0"
            :message="i18n.ts._userProfileContent.noReactions"
            :image-url="serverInfoImageUrl"
          />
        </div>

        <UserProfilePagesPane
          ref="pagesPaneRef"
          :account-id="accountId"
          :user-id="userId"
          :active="topTab === 'pages'"
          :info-image-url="serverInfoImageUrl"
          :error-image-url="serverErrorImageUrl"
        />

        <UserProfilePlayPane
          ref="playPaneRef"
          :account-id="accountId"
          :user-id="userId"
          :active="topTab === 'play'"
          :info-image-url="serverInfoImageUrl"
          :error-image-url="serverErrorImageUrl"
        />

        <UserProfileGalleryPane
          ref="galleryPaneRef"
          :account-id="accountId"
          :user-id="userId"
          :active="topTab === 'gallery'"
          :info-image-url="serverInfoImageUrl"
          :error-image-url="serverErrorImageUrl"
        />

        <UserProfileListsPane
          :account-id="accountId"
          :user-id="userId"
          :is-own-profile="isOwnProfile"
          :active="topTab === 'lists'"
          :info-image-url="serverInfoImageUrl"
          :error-image-url="serverErrorImageUrl"
        />

        <UserProfileClipsPane
          ref="clipsPaneRef"
          :account-id="accountId"
          :user-id="userId"
          :is-own-profile="isOwnProfile"
          :active="topTab === 'clips'"
          :info-image-url="serverInfoImageUrl"
          :error-image-url="serverErrorImageUrl"
        />

        <UserProfileAchievementsPane
          :account-id="accountId"
          :user-id="userId"
          :active="topTab === 'achievements'"
          :info-image-url="serverInfoImageUrl"
          :error-image-url="serverErrorImageUrl"
        />

        <div v-show="topTab === 'raw'" :class="$style.rawPane">
          <RawJsonView
            v-model:show-sensitive="showSensitive"
            :json="displayedRawJson"
            :loading="isLoadingRaw"
            :error="rawError"
            :can-reveal="isOwnProfile"
          />
        </div>
      </div>
    </template>

    <div ref="portalRef">
      <MkPostForm
        v-if="showPostForm"
        :account-id="accountId"
        :reply-to="postFormReplyTo"
        :renote-id="postFormRenoteId"
        :edit-note="postFormEditNote"
        :initial-note="postFormInitialNote"
        :initial-text="postFormInitialText"
        @close="closePostForm"
        @posted="handlePosted"
      />

      <!-- User action menu (mute/block/report 等は UserProfileMenu が所有) -->
      <UserProfileMenu
        ref="userMenuRef"
        :adapter="adapter"
        :account-id="accountId"
        :user="user"
        :account-host="account?.host"
        :has-token="account?.hasToken ?? false"
        :is-own-profile="isOwnProfile"
        @compose="handleComposeToUser"
      />

      <UserProfileQrCode ref="qrCodeRef" :user="user" :account-host="account?.host" />
    </div>
  </div>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
.userProfileContent {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--nd-bg);
}

.tabContent {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.profileContainer {
  max-width: 800px;
  margin: 0 auto;
  container-type: inline-size;
}

.remoteCaution {
  font-size: var(--nd-font-sm);
  padding: 16px;
  background: var(--nd-infoWarnBg);
  color: var(--nd-infoWarnFg);
  border-radius: var(--nd-radius);
  overflow: clip;
}

.remoteCautionLink {
  margin-left: 4px;
  color: var(--nd-accentText);

  &:hover {
    text-decoration: underline;
  }
}

.pinnedSection {
  border-top: solid 0.5px var(--nd-divider);
}

.pinnedHeader {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 24px;
  font-size: var(--nd-font-md);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fg);
  opacity: 0.7;

  .ti {
    font-size: 1em;
  }
}

.stateMessage {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2rem;
  color: var(--nd-fg);
  opacity: 0.6;
  font-size: var(--nd-font-body);
}

.rawPane {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
}


.reactionsPane {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px;
  max-width: 720px;
  margin: 0 auto;
  width: 100%;
  box-sizing: border-box;
}

.reactionItem {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: 12px;
  border-bottom: solid 0.5px var(--nd-divider);

  &:last-child {
    border-bottom: none;
  }
}

.reactionItemHeader {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 4px;
}

.reactionItemAvatar {
  flex-shrink: 0;
}

.reactionItemEmoji {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  font-size: 24px;
  line-height: 1;

  img {
    width: 28px;
    height: 28px;
    object-fit: contain;
  }

  :global(.twemoji) {
    width: 24px;
    height: 24px;
  }
}

.reactionItemTime {
  margin-left: auto;
  font-size: var(--nd-font-sm);
  color: var(--nd-fg);
  opacity: 0.6;
}

.filesPane {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  max-width: 1100px;
  margin: 0 auto;
  width: 100%;
  box-sizing: border-box;
}

.activityPane {
  max-width: 1100px;
  margin: 0 auto;
  width: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 16px;
}



</style>
