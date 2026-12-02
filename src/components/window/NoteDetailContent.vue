<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from 'vue'
import { renoteVisibilityFor } from '@/adapters/misskey-tempura/semiPublic'
import type {
  NormalizedNote,
  NoteReaction,
  ServerAdapter,
} from '@/adapters/types'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import LoadingSpinner from '@/components/common/LoadingSpinner.vue'
import MkAvatar from '@/components/common/MkAvatar.vue'
import MkEmoji from '@/components/common/MkEmoji.vue'
import MkMfm from '@/components/common/MkMfm.vue'
import MkNote from '@/components/common/MkNote.vue'
import type {
  NoteTreeHandlers,
  NoteTreeNode,
} from '@/components/common/MkNoteTree.vue'
import MkNoteTree from '@/components/common/MkNoteTree.vue'
import { i18n } from '@/i18n'

const MkPostForm = defineAsyncComponent(
  () => import('@/components/common/MkPostForm.vue'),
)

import { useEmojiMute } from '@/composables/useEmojiMute'
import { useEmojiResolver } from '@/composables/useEmojiResolver'
import { useMultiAccountAdapters } from '@/composables/useMultiAccountAdapters'
import { useNavigation } from '@/composables/useNavigation'
import { useNoteCapture } from '@/composables/useNoteCapture'
import { useNoteVisibility } from '@/composables/useNoteVisibility'
import { usePortal } from '@/composables/usePortal'
import { useVisibleReactionCounts } from '@/composables/useVisibleReactionCounts'
import { useWindowExternalLink } from '@/composables/useWindowExternalLink'
import { variantKey } from '@/services/noteKey'
import { webUiUrl } from '@/services/safeUrl'
import { useAccountsStore } from '@/stores/accounts'
import { useNoteStore } from '@/stores/notes'
import { useSuspensionsStore } from '@/stores/suspensions'
import { useToast } from '@/stores/toast'
import { useIsCompactLayout } from '@/stores/ui'
import { AppError } from '@/utils/errors'
import { proxyEmojiUrl } from '@/utils/mediaProxy'
import { toggleReaction } from '@/utils/toggleReaction'

const props = defineProps<{
  accountId: string
  noteId: string
}>()

const emit = defineEmits<{ close: [] }>()

const noteStore = useNoteStore()
const toast = useToast()
const accountsStore = useAccountsStore()
const { forView } = useMultiAccountAdapters()
const isCompact = useIsCompactLayout()
const { navigateToUser: navToUser } = useNavigation()
const { reactionUrl: reactionUrlRaw } = useEmojiResolver()
const { isEmojiMuted } = useEmojiMute()

const note = ref<NormalizedNote | null>(null)
const ancestors = ref<NormalizedNote[]>([])
const children = ref<NormalizedNote[]>([])
/** 祖先・返信の取得中 (返信タブに「返信はありません」を先に出さない) */
const isLoadingThread = ref(true)
const detailScrollRef = useTemplateRef<HTMLElement>('detailScrollRef')
const focalRef = useTemplateRef<HTMLElement>('focalRef')

/**
 * 祖先ノートを上に差し込んでも、見ている注目ノートの位置を動かさない
 * (差し込んだ高さの分だけ scrollTop を足す。祖先は上へスクロールして読む)
 */
async function setAncestorsKeepingFocal(list: NormalizedNote[]) {
  const scroller = detailScrollRef.value
  const focal = focalRef.value
  const before = scroller && focal ? focal.offsetTop - scroller.scrollTop : null
  ancestors.value = list
  if (before == null) return
  await nextTick()
  const s = detailScrollRef.value
  const f = focalRef.value
  if (s && f) s.scrollTop = f.offsetTop - before
}
const renotes = ref<NormalizedNote[]>([])
const quotes = ref<NormalizedNote[]>([])
/** 引用一覧を持つ adapter (tempura) でだけ「引用」タブを出す (#1263) */
const hasQuotesTab = ref(false)
const reactionUsers = ref<NoteReaction[]>([])
// 本家準拠: リアクション種別チップで絞り込んでユーザー一覧を表示する
const reactionTab = ref<string | null>(null)
// #575: ミュート・凍結ユーザーのリアクションを抹消した表示用カウント。
// 保留マスク (#1081) は composable 側で一元適用される (MkNote と共通)
const { displayCounts: visibleReactionCounts, pending: recountPending } =
  useVisibleReactionCounts(() => note.value)
const reactionTypes = computed(() => Object.keys(visibleReactionCounts.value))
const isLoading = ref(true)
const error = ref<AppError | null>(null)
const myUserId = ref<string | undefined>()

// ヘッダー「Web UIで開く」— 委譲目的 (自アカウントで操作できる) なので所属サーバーで開く
const noteWebUrl = computed(() => {
  const host = accountsStore.accounts.find(
    (a) => a.id === props.accountId,
  )?.host
  return host ? webUiUrl(host, `/notes/${props.noteId}`) : undefined
})

useWindowExternalLink(() =>
  noteWebUrl.value ? { url: noteWebUrl.value } : null,
)

// Note Capture: 投票・リアクション等の pollVoted/reacted イベントを受けて
// 表示中のノートをリアルタイム更新する。カラムと違い詳細ウィンドウは
// channel auto-capture の対象外のため明示的に購読する。
const { sync: syncCapture } = useNoteCapture(
  () => adapter?.stream,
  (event) => {
    noteStore.applyUpdate(event, () => myUserId.value)
    const latest = noteStore.get(variantKey(event.accountId, event.noteId))
    if (note.value?.id === event.noteId) {
      note.value = latest ?? null
    }
    ancestors.value = ancestors.value.map((n) =>
      n.id === event.noteId && latest
        ? latest
        : n.renoteId === event.noteId && latest
          ? { ...n, renote: latest }
          : n,
    )
    children.value = children.value.map((n) =>
      n.id === event.noteId && latest
        ? latest
        : n.renoteId === event.noteId && latest
          ? { ...n, renote: latest }
          : n,
    )
  },
)

type DetailTab = 'replies' | 'renotes' | 'quotes' | 'reactions'
const activeTab = ref<DetailTab>('replies')

const ALL_DETAIL_TABS: { key: DetailTab; label: string; icon: string }[] = [
  {
    key: 'replies',
    get label() {
      return i18n.ts._noteDetailContent.replies
    },
    icon: 'ti ti-arrow-back-up',
  },
  {
    key: 'renotes',
    get label() {
      return i18n.ts._common.renotes
    },
    icon: 'ti ti-repeat',
  },
  {
    key: 'quotes',
    get label() {
      return i18n.ts._common.quote
    },
    icon: 'ti ti-quote',
  },
  {
    key: 'reactions',
    get label() {
      return i18n.ts._common.reactions
    },
    icon: 'ti ti-mood-happy',
  },
]
const DETAIL_TABS = computed(() =>
  ALL_DETAIL_TABS.filter((t) => t.key !== 'quotes' || hasQuotesTab.value),
)

let adapter: ServerAdapter | null = null

async function loadNote() {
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
  myUserId.value = account.userId
  // Show cached note immediately (skip skeleton) while fetching fresh data
  const cached = noteStore.get(variantKey(props.accountId, props.noteId))
  if (cached) {
    note.value = cached
    isLoading.value = false
  }

  try {
    const a = await forView(account.id)
    if (!a) throw new Error(i18n.ts._common.accountNotFound)
    adapter = a
    hasQuotesTab.value = typeof adapter.api.getNoteQuotes === 'function'
    // adapter は非リアクティブなローカル変数なので、キャッシュ即描画の窓で
    // 初期化前に選ばれたタブ・種別は watch では拾えない。ここで拾い直す
    // (PR #1086 レビュー)
    void loadTabContent(activeTab.value)
    void loadReactionUsers(reactionTab.value)
    note.value = await adapter.api.getNote(props.noteId)

    const [conv, replies] = await Promise.all([
      adapter.api
        .getNoteConversation(props.noteId)
        .catch(() => [] as NormalizedNote[]),
      adapter.api
        .getNoteChildren(props.noteId)
        .catch(() => [] as NormalizedNote[]),
    ])
    children.value = replies
    await setAncestorsKeepingFocal(conv.reverse())
  } catch (e) {
    // API failed: keep cached note if displayed, otherwise show error
    if (!note.value) {
      error.value = AppError.from(e)
    }
  } finally {
    isLoading.value = false
    isLoadingThread.value = false
  }
}

onMounted(loadNote)

// 表示中ノートが変わったらストア登録と購読を同期
watch(
  [note, ancestors, children],
  () => {
    const notes: NormalizedNote[] = []
    if (note.value) notes.push(note.value)
    notes.push(...ancestors.value, ...children.value)
    if (notes.length === 0) return
    noteStore.put(notes)
    syncCapture(notes)
  },
  { immediate: true },
)

const loadedTabs = ref<Set<DetailTab>>(new Set(['replies']))
const loadingTabs = ref<Set<DetailTab>>(new Set())
const tabErrors = ref<Partial<Record<DetailTab, AppError>>>({})

async function loadTabContent(tab: DetailTab): Promise<void> {
  if (loadedTabs.value.has(tab)) return
  if (tab === 'reactions') {
    // adapter 初期化を待たずに登録する — キャッシュ済みノートでは初期化前に
    // タブが押せる窓があり、ここで登録し損ねると下の reactionTypes watch の
    // 自動選択が永久に発火しない (#1084 レビュー)
    loadedTabs.value.add(tab)
    reactionTab.value = reactionTypes.value[0] ?? null
    return
  }
  if (!adapter) return
  loadedTabs.value.add(tab)
  loadingTabs.value.add(tab)
  delete tabErrors.value[tab]
  try {
    if (tab === 'renotes') {
      renotes.value = await adapter.api.getNoteRenotes(props.noteId)
    } else if (tab === 'quotes' && adapter.api.getNoteQuotes) {
      quotes.value = await adapter.api.getNoteQuotes(props.noteId)
    }
  } catch (e) {
    console.warn('[NoteDetail] failed to load tab:', tab, e)
    // 失敗したタブは未取得に戻す (開き直しと再試行で取り直せるように)
    loadedTabs.value.delete(tab)
    tabErrors.value[tab] = AppError.from(e)
  } finally {
    loadingTabs.value.delete(tab)
  }
}

watch(activeTab, (tab) => void loadTabContent(tab))

// 抹消でチップが消えたら選択タブを追従させる。数え直しの保留中 (#1081) に
// タブを開くと未選択のままになるので、種別が現れたときも先頭を選ぶ
watch(reactionTypes, (types) => {
  // 保留中は種別が一時的に空になる (purgeAll)。ここで追従させると選択中の
  // タブが勝手に先頭へリセットされ、冗長なユーザー再取得も走るので、
  // 選択を保持して settle 後の再出現で復元する (#1084 レビュー)
  if (recountPending.value) return
  if (!reactionTab.value) {
    if (loadedTabs.value.has('reactions')) reactionTab.value = types[0] ?? null
  } else if (!types.includes(reactionTab.value)) {
    reactionTab.value = types[0] ?? null
  }
})

const isLoadingReactionUsers = ref(false)
const reactionUsersError = ref<AppError | null>(null)

async function loadReactionUsers(type: string | null): Promise<void> {
  if (!type || !adapter) return
  reactionUsers.value = []
  isLoadingReactionUsers.value = true
  reactionUsersError.value = null
  try {
    const users = await adapter.api.getNoteReactions(props.noteId, type, 100)
    if (reactionTab.value === type) reactionUsers.value = users
  } catch (e) {
    console.warn('[NoteDetail] failed to load reactions:', type, e)
    if (reactionTab.value === type) reactionUsersError.value = AppError.from(e)
  } finally {
    if (reactionTab.value === type) isLoadingReactionUsers.value = false
  }
}

watch(reactionTab, (type) => void loadReactionUsers(type))

function reactionTypeUrl(type: string): string | null {
  if (!note.value) return null
  return reactionUrlRaw(
    type,
    note.value.emojis,
    note.value.reactionEmojis,
    note.value._serverHost,
  )
}

async function handleReaction(reaction: string, target: NormalizedNote) {
  if (!adapter) return
  try {
    // note は deep reactive (ref) なので、差分の代入で反映される
    await toggleReaction(adapter.api, target, reaction, (compute) => {
      Object.assign(target, compute(target))
    })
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
  if (!adapter) return
  const { votePoll } = await import('@/utils/votePoll')
  try {
    // note は deep reactive (ref) なので、差分の代入で反映される
    await votePoll(adapter.api, target, choice, (compute) => {
      Object.assign(target, compute(target))
    })
  } catch (e) {
    const err = AppError.from(e)
    console.error('[vote]', err.code, err.message)
    toast.show(
      i18n.tsx._useColumnSetup.voteFailed({ code: err.displayCode }),
      'error',
    )
  }
}

const postFormPortalRef = useTemplateRef<HTMLElement>('postFormPortalRef')
usePortal(postFormPortalRef)

const showPostForm = ref(false)
const postFormReplyTo = ref<NormalizedNote | undefined>()
const postFormRenoteId = ref<string | undefined>()
const postFormEditNote = ref<NormalizedNote | undefined>()
const postFormInitialNote = ref<NormalizedNote | undefined>()

async function handleRenote(target: NormalizedNote) {
  if (!adapter) return
  try {
    await adapter.api.createNote({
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
  postFormInitialNote.value = undefined
  showPostForm.value = true
}

function handleQuote(target: NormalizedNote) {
  postFormReplyTo.value = undefined
  postFormRenoteId.value = target.id
  postFormInitialNote.value = undefined
  showPostForm.value = true
}

function handleEdit(target: NormalizedNote) {
  postFormReplyTo.value = undefined
  postFormRenoteId.value = undefined
  postFormEditNote.value = target
  postFormInitialNote.value = undefined
  showPostForm.value = true
}

async function handleDelete(target: NormalizedNote) {
  if (!adapter) return
  try {
    await adapter.api.deleteNote(target.id)
    const id = target.id
    noteStore.markDeleted(target)
    if (id === note.value?.id) {
      emit('close')
    } else {
      children.value = children.value.filter(
        (n) => n.id !== id && n.renoteId !== id,
      )
      ancestors.value = ancestors.value.filter(
        (n) => n.id !== id && n.renoteId !== id,
      )
    }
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
  if (!adapter) return
  try {
    await adapter.api.deleteNote(target.id)
    const id = target.id
    noteStore.markDeleted(target)
    if (id !== note.value?.id) {
      children.value = children.value.filter(
        (n) => n.id !== id && n.renoteId !== id,
      )
      ancestors.value = ancestors.value.filter(
        (n) => n.id !== id && n.renoteId !== id,
      )
    }
    // Reopen post form with the deleted note's content (#944)
    postFormReplyTo.value = target.replyId
      ? await adapter.api.getNote(target.replyId).catch(() => undefined)
      : undefined
    postFormRenoteId.value = target.renoteId ?? undefined
    postFormEditNote.value = undefined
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

function buildTree(
  notes: NormalizedNote[],
  rootNoteId: string,
): NoteTreeNode[] {
  const childrenMap = new Map<string, NoteTreeNode[]>()
  for (const n of notes) {
    const parentId = n.replyId ?? rootNoteId
    if (!childrenMap.has(parentId)) childrenMap.set(parentId, [])
    childrenMap.get(parentId)?.push({ note: n, children: [] })
  }

  function attachChildren(node: NoteTreeNode): NoteTreeNode {
    node.children = childrenMap.get(node.note.id) ?? []
    for (const child of node.children) attachChildren(child)
    return node
  }

  const roots = childrenMap.get(rootNoteId) ?? []
  for (const root of roots) attachChildren(root)
  return roots
}

const { filterVisible } = useNoteVisibility()
// 凍結 probe の供給点（#828）
watch([ancestors, children], ([a, c]) =>
  useSuspensionsStore().probeNotes([...a, ...c]),
)

// 明示的に開いた本体ノートは述語を通さない。祖先は文脈欠損を避けるため凍結の
// み貫通（本家 notes/conversation も貫通）、返信ツリーは一覧面なので全適用（#606）
const visibleAncestors = computed(() =>
  filterVisible(ancestors.value, { ignoreSuspension: true }),
)

const childrenTree = computed<NoteTreeNode[]>(() => {
  if (!note.value) return []
  return buildTree(filterVisible(children.value), note.value.id)
})

const treeHandlers = computed<NoteTreeHandlers>(() => ({
  react: handleReaction,
  reply: handleReply,
  renote: handleRenote,
  quote: handleQuote,
  deleteFn: handleDelete,
  edit: handleEdit,
  deleteAndEdit: handleDeleteAndEdit,
  vote: handleVote,
}))

async function handlePosted(editedNoteId?: string) {
  closePostForm()
  if (editedNoteId && adapter) {
    try {
      const updated = await adapter.api.getNote(editedNoteId)
      if (note.value?.id === editedNoteId) {
        note.value = updated
      }
      children.value = children.value.map((n) =>
        n.id === editedNoteId
          ? updated
          : n.renoteId === editedNoteId
            ? { ...n, renote: updated }
            : n,
      )
      ancestors.value = ancestors.value.map((n) =>
        n.id === editedNoteId
          ? updated
          : n.renoteId === editedNoteId
            ? { ...n, renote: updated }
            : n,
      )
    } catch {
      // note may have been deleted
    }
  }
}
</script>

<template>
  <div :class="[$style.noteDetailContent, { [$style.mobile]: isCompact }]">
    <div v-if="isLoading" :class="$style.stateMessage"><LoadingSpinner /></div>

    <ColumnEmptyState
      v-else-if="error"
      :error="error"
      :account-id="accountId"
      is-error
      :cta-label="i18n.ts._common.retry"
      cta-icon="ti-refresh"
      @cta="loadNote"
    />

    <div v-else-if="note" ref="detailScrollRef" :class="$style.noteDetail">
      <div v-if="visibleAncestors.length > 0" :class="$style.ancestors">
        <MkNote
          v-for="ancestor in visibleAncestors"
          :key="ancestor.id"
          :note="ancestor"
          @react="handleReaction"
          @reply="handleReply"
          @renote="handleRenote"
          @quote="handleQuote"
          @delete="handleDelete"
          @edit="handleEdit"
          @delete-and-edit="handleDeleteAndEdit"
          @vote="handleVote"
        />
      </div>

      <div ref="focalRef" :class="$style.focalNote">
        <MkNote
          :note="note"
          detailed
          @react="handleReaction"
          @reply="handleReply"
          @renote="handleRenote"
          @quote="handleQuote"
          @delete="handleDelete"
          @edit="handleEdit"
          @delete-and-edit="handleDeleteAndEdit"
          @vote="handleVote"
        />
      </div>

      <!-- Tabs -->
      <div :class="$style.detailTabs">
        <button
          v-for="tab in DETAIL_TABS"
          :key="tab.key"
          class="_button"
          :class="[$style.detailTabItem, { [$style.active]: activeTab === tab.key }]"
          @click="activeTab = tab.key"
        >
          <i :class="tab.icon" />
          {{ tab.label }}
        </button>
      </div>

      <!-- Tab: Replies -->
      <div v-if="activeTab === 'replies'">
        <MkNoteTree
          v-if="childrenTree.length > 0"
          :nodes="childrenTree"
          :account-id="accountId"
          :handlers="treeHandlers"
        />
        <div v-if="children.length === 0 && isLoadingThread" :class="$style.stateMessage">
          <LoadingSpinner :size="20" />
        </div>
        <div v-else-if="children.length === 0" :class="$style.stateMessage">
          {{ i18n.ts._noteDetailContent.noReplies }}
        </div>
      </div>

      <!-- Tab: Renotes -->
      <div v-if="activeTab === 'renotes'">
        <div v-if="renotes.length > 0" :class="$style.tabPane">
          <div :class="$style.userCards">
            <button
              v-for="rn in renotes"
              :key="rn.id"
              class="_button"
              :class="$style.userCard"
              @click="navToUser(accountId, rn.user.id)"
            >
              <MkAvatar
                :avatar-url="rn.user.avatarUrl"
                :decorations="rn.user.avatarDecorations"
                :size="34"
                :is-cat="rn.user.isCat"
              />
              <div :class="$style.userCardBody">
                <span :class="$style.userCardName">
                  <MkMfm
                    v-if="rn.user.name"
                    :text="rn.user.name"
                    :emojis="rn.user.emojis"
                    :server-host="rn._serverHost"
                    plain
                  />
                  <template v-else>{{ rn.user.username }}</template>
                </span>
                <span :class="$style.userCardAcct">@{{ rn.user.username }}<template v-if="rn.user.host">@{{ rn.user.host }}</template></span>
              </div>
            </button>
          </div>
        </div>
        <div v-else-if="loadingTabs.has('renotes')" :class="$style.stateMessage">
          <LoadingSpinner :size="20" />
        </div>
        <ColumnEmptyState
          v-else-if="tabErrors.renotes"
          :error="tabErrors.renotes"
          :account-id="accountId"
          is-error
          :cta-label="i18n.ts._common.retry"
          cta-icon="ti-refresh"
          @cta="loadTabContent('renotes')"
        />
        <div v-else :class="$style.stateMessage">
          {{ i18n.ts._noteDetailContent.noRenotes }}
        </div>
      </div>

      <!-- Tab: Quotes (tempura の notes/quotes があるサーバーだけ) -->
      <div v-if="activeTab === 'quotes'">
        <div v-if="quotes.length > 0" :class="$style.quoteList">
          <MkNote
            v-for="q in quotes"
            :key="q.id"
            :note="q"
            @react="handleReaction"
            @reply="handleReply"
            @renote="handleRenote"
            @quote="handleQuote"
            @delete="handleDelete"
            @edit="handleEdit"
            @delete-and-edit="handleDeleteAndEdit"
            @vote="handleVote"
          />
        </div>
        <div v-else-if="loadingTabs.has('quotes')" :class="$style.stateMessage">
          <LoadingSpinner :size="20" />
        </div>
        <ColumnEmptyState
          v-else-if="tabErrors.quotes"
          :error="tabErrors.quotes"
          :account-id="accountId"
          is-error
          :cta-label="i18n.ts._common.retry"
          cta-icon="ti-refresh"
          @cta="loadTabContent('quotes')"
        />
        <div v-else :class="$style.stateMessage">
          {{ i18n.ts._noteDetailContent.noQuotes }}
        </div>
      </div>

      <!-- Tab: Reactions -->
      <div v-if="activeTab === 'reactions'">
        <div v-if="reactionTypes.length > 0" :class="$style.tabPane">
          <div :class="$style.reactionChips">
            <button
              v-for="rt in reactionTypes"
              :key="rt"
              class="_button"
              :class="[$style.reactionChip, { [$style.reactionChipActive]: reactionTab === rt }]"
              @click="reactionTab = rt"
            >
              <span
                v-if="isEmojiMuted(rt)"
                class="_emojiMuted"
                :class="$style.reactionChipEmoji"
                role="img"
                :aria-label="rt"
                :title="i18n.tsx._common.mutedReaction({ reaction: rt })"
              />
              <img
                v-else-if="reactionTypeUrl(rt)"
                :src="proxyEmojiUrl(reactionTypeUrl(rt)!)"
                :alt="rt"
                :class="$style.reactionChipEmoji"
                decoding="async"
              />
              <MkEmoji v-else :emoji="rt" :class="$style.reactionChipEmoji" />
              <span :class="$style.reactionChipCount">{{ visibleReactionCounts[rt] }}</span>
            </button>
          </div>
          <div v-if="reactionUsers.length > 0" :class="$style.userCards">
            <button
              v-for="r in reactionUsers"
              :key="r.id"
              class="_button"
              :class="$style.userCard"
              @click="navToUser(accountId, r.user.id)"
            >
              <MkAvatar
                :avatar-url="r.user.avatarUrl"
                :decorations="r.user.avatarDecorations"
                :size="34"
                :is-cat="r.user.isCat"
              />
              <div :class="$style.userCardBody">
                <span :class="$style.userCardName">
                  <MkMfm
                    v-if="r.user.name"
                    :text="r.user.name"
                    :emojis="r.user.emojis"
                    :server-host="note._serverHost"
                    plain
                  />
                  <template v-else>{{ r.user.username }}</template>
                </span>
                <span :class="$style.userCardAcct">@{{ r.user.username }}<template v-if="r.user.host">@{{ r.user.host }}</template></span>
              </div>
            </button>
          </div>
          <div v-else-if="isLoadingReactionUsers" :class="$style.stateMessage">
            <LoadingSpinner :size="20" />
          </div>
          <ColumnEmptyState
            v-else-if="reactionUsersError"
            :error="reactionUsersError"
            :account-id="accountId"
            is-error
            :cta-label="i18n.ts._common.retry"
            cta-icon="ti-refresh"
            @cta="loadReactionUsers(reactionTab)"
          />
        </div>
        <!-- 数え直しの保留中に「ありません」と誤断言しない (#1084 レビュー) -->
        <div v-else-if="recountPending" :class="$style.stateMessage">
          <i class="ti ti-loader-2 nd-spin" /> {{ i18n.ts._common.loading }}
        </div>
        <div v-else :class="$style.stateMessage">
          {{ i18n.ts._noteDetailContent.noReactions }}
        </div>
      </div>
    </div>

    <div v-if="showPostForm" ref="postFormPortalRef">
      <MkPostForm
        :account-id="accountId"
        :reply-to="postFormReplyTo"
        :renote-id="postFormRenoteId"
        :edit-note="postFormEditNote"
        :initial-note="postFormInitialNote"
        @close="closePostForm"
        @posted="handlePosted"
      />
    </div>
  </div>
</template>

<style lang="scss" module>
.noteDetailContent {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  background: var(--nd-bg);
}

.noteDetail {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-color: var(--nd-scrollbarHandle) transparent;
  scrollbar-width: thin;
}

.ancestors {
  opacity: 0.85;

  :global(.note-root + .note-root) {
    border-top: none;
  }
}

.focalNote {
  border-top: 2px solid var(--nd-accent);
  border-bottom: 1px solid var(--nd-divider);
  background: var(--nd-panelHighlight);
}

.detailTabs {
  display: flex;
  border-bottom: solid 0.5px var(--nd-divider);
  position: sticky;
  top: 0;
  background: var(--nd-bg);
  z-index: 5;
}

.detailTabItem {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 14px 8px;
  font-size: var(--nd-font-md);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fg);
  opacity: 0.6;
  border-bottom: 2px solid transparent;
  transition: opacity var(--nd-duration-base), border-color var(--nd-duration-base);

  &:hover {
    opacity: 0.8;
  }

  &.active {
    color: var(--nd-accentText);
    opacity: 1;
    border-bottom-color: var(--nd-accent);
  }

  i {
    font-size: 1em;
  }
}

.quoteList {
  :global(.note-root + .note-root) {
    border-top: none;
  }
}

.tabPane {
  padding: 16px;
}

/* 本家 MkNoteDetailed の renotes/reactions グリッド準拠 */
.userCards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(270px, 1fr));
  gap: 12px;
}

/* 本家 MkUserCardMini 準拠。_button 併用のため self-chain で
   特異度を (0,2,0) に上げる (WebView2 の _button 衝突対策)。 */
.userCard.userCard {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px;
  text-align: left;
  background: var(--nd-panel);
  border-radius: var(--nd-radius-md);
  transition: background var(--nd-duration-base);

  &:hover {
    background: var(--nd-panelHighlight);
  }
}

.userCardBody {
  flex: 1;
  min-width: 0;
  font-size: var(--nd-font-body);
}

.userCardName {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.userCardAcct {
  display: block;
  font-size: var(--nd-font-md);
  opacity: 0.7;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.reactionChips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.reactionChip.reactionChip {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border: solid 1px var(--nd-divider);
  border-radius: var(--nd-radius-sm);

  &.reactionChipActive {
    border-color: var(--nd-accent);
  }
}

.reactionChipEmoji {
  width: 20px;
  height: 20px;
  object-fit: contain;
}

.reactionChipCount {
  font-size: var(--nd-font-sm);
  opacity: 0.7;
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

.mobile {
  .detailTabItem {
    min-height: 44px;
  }
}

/* Empty placeholder classes for dynamic binding */
.active {}
</style>
