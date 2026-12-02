<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onMounted,
  type Ref,
  ref,
  shallowRef,
  watch,
  watchEffect,
} from 'vue'
import { semiPublicReplyDefault } from '@/adapters/misskey-tempura/semiPublic'
import type { NormalizedDriveFile, NormalizedNote } from '@/adapters/types'
import { privateReplyDefault } from '@/adapters/yamisskey/privateNote'
import {
  getPluginHandlers,
  type PluginHandler,
  withPluginAccountContext,
} from '@/aiscript/plugin-api'
import FormSwitch from '@/components/common/form/FormSwitch.vue'
import {
  type AutocompleteCandidate,
  type TriggerType,
  useAutocomplete,
} from '@/composables/useAutocomplete'
import { useBackButton } from '@/composables/useBackButton'
import type { StoredDraft } from '@/composables/useDrafts'
import { showLoginPrompt } from '@/composables/useLoginPrompt'
import type { StoredMemo } from '@/composables/useMemos'
import { useMfmInsert } from '@/composables/useMfmInsert'
import { wrapTabFocus } from '@/composables/useNativeDialog'
import { usePopupControl } from '@/composables/usePopupControl'
import { usePostFormState } from '@/composables/usePostFormState'
import { useScheduleDialog } from '@/composables/useScheduleDialog'
import {
  useVaporTransition,
  useVaporTransitionSwitch,
} from '@/composables/useVaporTransition'
import { i18n } from '@/i18n'
import {
  getAccountAvatarUrl,
  getAccountLabel,
  guestDisplayName,
  isGuestAccount,
} from '@/stores/accounts'
import { useConfirm } from '@/stores/confirm'
import { useEmojisStore } from '@/stores/emojis'
import { usePostFormStore } from '@/stores/postForm'
import { useServersStore } from '@/stores/servers'
import { useSettingsStore } from '@/stores/settings'
import { useIsCompactLayout } from '@/stores/ui'
import { useWindowsStore } from '@/stores/windows'
import { buildPreviewNote } from '@/utils/buildPreviewNote'
import { proxyThumbUrl } from '@/utils/mediaProxy'
import { buildReplyMentions } from '@/utils/replyMentions'
import {
  formatScheduleAbsolute,
  formatScheduleRelative,
} from '@/utils/scheduleFormat'
import MkAutocompletePopup from './MkAutocompletePopup.vue'
import MkDraftsPicker from './MkDraftsPicker.vue'
import MkDrivePicker from './MkDrivePicker.vue'
import MkMfm from './MkMfm.vue'
import MkNote from './MkNote.vue'
import MkPostFormButtonsPicker from './MkPostFormButtonsPicker.vue'
import PostFormFilePreviews from './post-form/PostFormFilePreviews.vue'
import PostFormPollEditor from './post-form/PostFormPollEditor.vue'

const MkReactionPicker = defineAsyncComponent(
  () => import('./MkReactionPicker.vue'),
)

const props = defineProps<{
  accountId: string
  replyTo?: NormalizedNote
  renoteId?: string
  editNote?: NormalizedNote
  /**
   * 「削除して編集」で元ノートの内容 (本文・CW・添付・アンケート等) を
   * フォームへ展開する (#944)。引用・返信は renoteId / replyTo 側で引き継ぐ。
   * チャンネルは initialNote から引き継ぐ (#953) — カラムは channelId を渡すが
   * ノート詳細・プロフィールのウィンドウには渡す経路が無いため。
   */
  initialNote?: NormalizedNote
  /** 明示的な投稿先チャンネル。initialNote 由来のチャンネルより優先される。 */
  channelId?: string
  inline?: boolean
  initialText?: string
  initialCw?: string
  initialVisibility?: string
  initialLocalOnly?: boolean
  initialFilePaths?: string[]
  /**
   * 起動時にフォームへロードするスロット (draft または memo)。
   * restoreSlot でフィールドを展開し、sessionSlotKey に initialSlotKey を継承する。
   */
  initialSlot?: StoredDraft | StoredMemo | null
  initialSlotKey?: string | null
  /**
   * true にするとメモモード: post は memo に保存、auto-save も memo 側。
   * メモカラムの埋め込みフォーム専用。
   */
  memoMode?: boolean
}>()

const emit = defineEmits<{
  close: []
  posted: [editedNoteId?: string]
}>()

const isCompact = useIsCompactLayout()
const settingsStore = useSettingsStore()
const postFormStore = usePostFormStore()
const windowsStore = useWindowsStore()
const emojisStore = useEmojisStore()
const serversStore = useServersStore()
const textareaRef = ref<HTMLTextAreaElement | null>(null)
const showPreview = computed<boolean>({
  get: () => settingsStore.get('postForm.preview') ?? false,
  set: (v) => {
    settingsStore.set('postForm.preview', v)
  },
})

const {
  text,
  cw,
  showCw,
  visibility,
  localOnly,
  showVisibilityMenu,
  showAccountMenu,
  isPosting,
  posted,
  error,
  attachedFiles,
  pendingUploads,
  isUploading,
  noteModeFlags,
  disabledVisibilities,
  semiPublicAvailable,
  privateNoteAvailable,
  activeAccountId,
  // 返信・引用の文脈は props ではなくフォーム側が持つ (#1073): 下書きを
  // 復元すると、その下書きが保存していた返信先・引用先に差し替わる
  replyId: activeReplyId,
  replyNote: activeReplyNote,
  renoteId: activeRenoteId,
  channelId: effectiveChannelId,
  accounts,
  account,
  formThemeVars,
  currentVisibility,
  remainingChars,
  maxTextLength,
  canPost,
  visibilityOptions,
  quoteNote,
  showPoll,
  pollChoices,
  pollMultiple,
  pollExpiresAt,
  pollExpiredAfter,
  scheduledAt,
  supportsScheduledNotes,
  sessionSlotKey,
  initAdapter,
  switchAccount,
  post,
  uploadFilesFromPaths,
  uploadBrowserFiles,
  retryUpload,
  dismissUpload,
  attachDriveFiles,
  removeFile,
  reorderFiles,
  updateAttachedFileMeta,
  selectVisibility,
  noteModeLabel,
  noteModeIcon,
  insertAtCursor,
  addPollChoice,
  removePollChoice,
  resetForm,
  restoreSlot,
  restoreFromNote,
  saveCurrentSlot,
  hasAnyContent,
} = usePostFormState(
  props,
  {
    onPosted: (id) => {
      emit('posted', id)
      if (props.inline) {
        // Reset form for next post instead of closing
        resetForm()
      }
    },
  },
  { memoMode: props.memoMode },
)

// --- Auto-save toggle (persisted in settings, like preview).
// 非 memoMode は drafts に自動保存、memoMode は memos に自動保存。
const autoSaveKey = computed(() =>
  props.memoMode ? 'postForm.autoSaveMemo' : 'postForm.autoSaveDraft',
)
const autoSaveEnabled = computed<boolean>({
  get: () => settingsStore.get(autoSaveKey.value) ?? false,
  set: (v) => {
    settingsStore.set(autoSaveKey.value, v)
  },
})
const autoSaveLabel = computed(() =>
  props.memoMode
    ? i18n.ts._mkPostForm.autoSaveMemo
    : i18n.ts._mkPostForm.autoSaveDraft,
)

const rememberVisibilityEnabled = computed<boolean>({
  get: () => settingsStore.get('postForm.rememberVisibility') ?? false,
  set: (v) => {
    settingsStore.set('postForm.rememberVisibility', v)
  },
})

// --- Popup exclusive control ---
// ピッカー系 (emoji / drive / memo) はシングルトン: 同時に1つだけ開く
const popups = usePopupControl()
const showEmojiPopup = popups.register()
const showMoreMenu = popups.register()
const showDraftsPicker = popups.register()
const showDrivePicker = popups.register()
const showPostFormButtonsPicker = popups.register()

function togglePostFormButtonsPicker() {
  popups.toggle(showPostFormButtonsPicker)
}

// --- Drafts picker (inline, opens below the form) ---
function toggleDraftsPicker() {
  popups.toggle(showDraftsPicker)
}
function onDraftPicked(key: string, draft: StoredDraft) {
  restoreSlot(draft, key)
  showDraftsPicker.value = false
}

const {
  showScheduleDialog,
  scheduleDialogRef,
  pendingScheduleDate,
  pendingScheduleTime,
  canConfirmSchedule,
  scheduleNow,
  openScheduleDialog,
  confirmSchedule,
  clearSchedule,
  minScheduleDate,
} = useScheduleDialog(scheduledAt)

// --- Preview ---
const previewNote = computed<NormalizedNote | null>(() => {
  // メモはノートではないので、ノートとしてのプレビューは出さない (#1018)。
  // 誰のアカウントで見えるかを示す意味も無い (メモはアカウントに紐づかない)
  if (props.memoMode) return null
  if (!showPreview.value) return null
  const acc = account.value
  if (!acc) return null
  const emojiDict = emojisStore.cache.get(acc.host) ?? {}
  return buildPreviewNote({
    account: acc,
    id: `preview-${acc.id}`,
    createdAt: new Date().toISOString(),
    text: text.value || null,
    cw: showCw.value && cw.value ? cw.value : null,
    visibility: visibility.value,
    localOnly: localOnly.value,
    replyId: activeReplyId.value,
    renoteId: activeRenoteId.value,
    channelId: effectiveChannelId.value ?? null,
    poll: {
      choices: pollChoices.value,
      multiple: pollMultiple.value,
      expiresAt:
        pollExpiresAt.value != null
          ? new Date(pollExpiresAt.value).toISOString()
          : pollExpiredAfter.value != null
            ? new Date(Date.now() + pollExpiredAfter.value).toISOString()
            : null,
      show: showPoll.value,
    },
    emojis: emojiDict,
    reactionEmojis: emojiDict,
  })
})

// memoMode 時はプレビュー内の MkNote のナビゲーションを抑制し、
// 現在編集中メモを memoEditor ウィンドウで開く。
// (previewNote の id は `preview-*` の合成IDで 404 になるため)
function onPreviewClick(ev: Event) {
  if (!props.memoMode) return
  ev.preventDefault()
  ev.stopPropagation()
  const acc = account.value
  const key = sessionSlotKey.value
  if (!acc || !key) return
  windowsStore.open('memoEditor', {
    accountId: acc.id,
    memoKey: key,
  })
}

// --- Mention ---
// 専用の検索ポップアップは廃止 (#753): '@' を挿入してインライン補完
// (useAutocomplete) に一本化。ハッシュタグボタンと同型
function insertMention() {
  insertAtCursor(textareaRef.value, '@')
}

// --- Emoji popup ---
function toggleEmojiPopup() {
  popups.toggle(showEmojiPopup)
}

function pickEmoji(reaction: string) {
  insertAtCursor(textareaRef.value, reaction)
  showEmojiPopup.value = false
}

// --- Hashtag ---
function insertHashtag() {
  insertAtCursor(textareaRef.value, '#')
}

// --- Plugin post_form_action (#731) ---
const showPluginActionsMenu = popups.register()

const postFormActions = computed(() =>
  getPluginHandlers('post_form_action', activeAccountId.value),
)

function togglePluginActionsMenu() {
  popups.toggle(showPluginActionsMenu)
}

function runPostFormAction(action: PluginHandler) {
  showPluginActionsMenu.value = false
  // handler は (form, update) の 2 引数 (plugin-api.ts の register_post_form_action)。
  // update は 'text' / 'cw' キーに対応し、cw: null は CW 解除。
  const invoke = () =>
    action.handler(
      { text: text.value, cw: showCw.value ? cw.value : null },
      (key: unknown, value: unknown) => {
        if (key === 'text' && typeof value === 'string') {
          text.value = value
        } else if (key === 'cw') {
          if (value == null) {
            showCw.value = false
            cw.value = ''
          } else if (typeof value === 'string') {
            showCw.value = true
            cw.value = value
          }
        }
      },
    )
  // アカウントが無いときも null の文脈で包む: 人が押した入口 (#1293 の起点 'ui')
  // であることはアカウントの有無と関係ない
  void withPluginAccountContext(
    action.pluginInstallId,
    activeAccountId.value ?? null,
    invoke,
    'ui',
  )
}

// --- MFM menu ---
const {
  showMfmMenu,
  mfmFunctions,
  toggleMfmMenu: rawToggleMfm,
  pickMfm,
} = useMfmInsert(textareaRef, text)
popups.track(showMfmMenu)

function toggleMfmMenu() {
  rawToggleMfm()
  popups.closeOthers(showMfmMenu)
}

// --- 開閉のアニメ ---
// 退場の時間は _popup.scss の menuLeave / panelLeave / hoverLeave
// (--nd-duration-base) と同じ
const POPUP_LEAVE_MS = 150
const menuT = (show: Ref<boolean>) =>
  useVaporTransition(show, { leaveDuration: POPUP_LEAVE_MS })
const accountMenuT = menuT(
  computed(() => showAccountMenu.value && accounts.value.length > 1),
)
const visibilityMenuT = menuT(showVisibilityMenu)
const moreMenuT = menuT(showMoreMenu)
const mfmMenuT = menuT(showMfmMenu)
const pluginActionsMenuT = menuT(showPluginActionsMenu)

// フォームの下に開くピッカーは文書の流れの中にあるので、2 つ並べて
// 入れ替えると高さが段差で変わる。1 枠として、閉じてから次を出す
const belowPanel = computed<'drafts' | 'drive' | 'buttons' | 'emoji' | null>(
  () => {
    if (showDraftsPicker.value) return 'drafts'
    if (showDrivePicker.value) return 'drive'
    if (showPostFormButtonsPicker.value) return 'buttons'
    if (showEmojiPopup.value && account.value) return 'emoji'
    return null
  },
)
const belowPanelT = useVaporTransitionSwitch(belowPanel, {
  leaveDuration: POPUP_LEAVE_MS,
  immediateFromEmpty: true,
})

/** アカウントアバターに重ねるサーバー favicon URL を解決する。 */
function resolveAccountServerIcon(host: string): string {
  return (
    serversStore.servers.get(host)?.iconUrl || `https://${host}/favicon.ico`
  )
}

/** 2 アカウント以上ログイン中のときだけサーバーバッジを出す。 */
const showServerBadge = computed(() => accounts.value.length >= 2)

// --- Autocomplete ---
const serverHost = computed(() => account.value?.host ?? '')
const {
  autocompleteState,
  candidates: acCandidates,
  isSearching: acSearching,
  popupPosition: acPopupPosition,
  onTextInput: acOnTextInput,
  onCompositionStart: acOnCompositionStart,
  onCompositionEnd: acOnCompositionEnd,
  handleKeydown: acHandleKeydown,
  confirmSelection: acConfirmSelection,
  dismiss: acDismiss,
} = useAutocomplete(text, textareaRef, activeAccountId, serverHost)

// 補完候補は閉じた瞬間に候補が空になるので、退場の間は直前の中身を出す
const acOpen = computed(
  () => !!autocompleteState.value && acCandidates.value.length > 0,
)
const acT = useVaporTransition(acOpen, { leaveDuration: POPUP_LEAVE_MS })
const acShown = shallowRef<{
  type: TriggerType
  candidates: AutocompleteCandidate[]
  selectedIndex: number
  isSearching: boolean
  position: { left: number; top: number } | null
} | null>(null)
watchEffect(() => {
  const st = autocompleteState.value
  if (!acOpen.value || !st) return
  acShown.value = {
    type: st.type,
    candidates: acCandidates.value,
    selectedIndex: st.selectedIndex,
    isSearching: acSearching.value,
    position: acPopupPosition.value,
  }
})

// --- File attach (drive picker) ---
function toggleDrivePicker() {
  popups.toggle(showDrivePicker)
}

function onDriveFilesPicked(driveFiles: NormalizedDriveFile[]) {
  attachDriveFiles(driveFiles)
  showDrivePicker.value = false
}

// --- Close popups on form click ---
function toggleMoreMenu() {
  popups.toggle(showMoreMenu)
}

function closePopups() {
  popups.closeAll()
  acDismiss()
}

onMounted(async () => {
  await initAdapter()
  if (props.editNote) {
    text.value = props.editNote.text ?? ''
    if (props.editNote.cw) {
      cw.value = props.editNote.cw
      showCw.value = true
    }
    visibility.value = props.editNote.visibility
  } else if (props.replyTo) {
    visibility.value =
      privateReplyDefault(props.replyTo, privateNoteAvailable.value) ??
      semiPublicReplyDefault(
        props.replyTo,
        account.value?.userId,
        semiPublicAvailable.value,
      ) ??
      props.replyTo.visibility
    // リプライ先 + 本文中の会話参加者へのメンションを prefill (#707 で抽出)
    const mentions = buildReplyMentions(props.replyTo, account.value ?? null)
    if (mentions.length > 0) {
      text.value = `${mentions.join(' ')} `
    }
  }
  if (props.initialNote) restoreFromNote(props.initialNote)
  if (props.initialText) text.value = props.initialText
  if (props.initialCw) {
    cw.value = props.initialCw
    showCw.value = true
  }
  if (props.initialVisibility)
    visibility.value = props.initialVisibility as typeof visibility.value
  // 明示された値はアカウントの既定 / 記憶値 (initAdapter が復元済み) より優先する。
  // false も「連合させる」という指定なので上書きする
  if (props.initialLocalOnly !== undefined)
    localOnly.value = props.initialLocalOnly
  if (props.initialFilePaths?.length) {
    uploadFilesFromPaths(props.initialFilePaths)
  }
  if (props.initialSlot)
    restoreSlot(props.initialSlot, props.initialSlotKey ?? undefined)
  await nextTick()
  if (!props.inline) textareaRef.value?.focus()
})

// Watch for additional file drops while the form is open
watch(
  () => props.initialFilePaths,
  (paths) => {
    if (paths?.length) uploadFilesFromPaths(paths)
  },
)

let overlayPointerDown = false

function onOverlayPointerDown(e: PointerEvent) {
  overlayPointerDown = e.target === e.currentTarget
}

function onOverlayClick(e: MouseEvent) {
  if (overlayPointerDown && e.target === e.currentTarget) {
    requestClose()
  }
  overlayPointerDown = false
}

const { confirmWithAction } = useConfirm()
let closing = false

/** ×・オーバーレイ・Esc の閉じ経路を集約。自動保存 OFF で書きかけが
 *  あるときだけ「保存して閉じる / 破棄 / キャンセル」を確認する */
async function requestClose(): Promise<boolean> {
  if (closing) return false
  if (posted.value || autoSaveEnabled.value || !hasAnyContent()) {
    emit('close')
    return true
  }
  closing = true
  try {
    const choice = await confirmWithAction({
      title: props.memoMode
        ? i18n.ts._mkPostForm.unsavedMemoTitle
        : i18n.ts._mkPostForm.unsavedPostTitle,
      message: props.memoMode
        ? i18n.ts._mkPostForm.saveAsMemoBeforeClose
        : i18n.ts._mkPostForm.saveAsDraftBeforeClose,
      icon: 'question',
      actions: [
        {
          value: 'save',
          label: i18n.ts._mkPostForm.saveAndClose,
          primary: true,
        },
        { value: 'discard', label: i18n.ts._mkPostForm.discard },
        { value: 'cancel', label: i18n.ts._common.cancel, cancel: true },
      ],
    })
    if (choice === 'save') {
      await saveCurrentSlot()
      emit('close')
      return true
    }
    if (choice === 'discard') {
      emit('close')
      return true
    }
    return false
  } finally {
    closing = false
  }
}

// Android back button / gesture。非 inline のフォームはどこから開いてもここで
// 登録する (開く側では登録しない)。useBackButton は false → true の遷移で
// 登録されるため mount 後に立てる
const backRegistered = ref(false)
onMounted(() => {
  if (!props.inline) backRegistered.value = true
})
useBackButton(backRegistered, async () => {
  backRegistered.value = false
  // 確認でキャンセルされたら開いたままなので登録し直す
  if (!(await requestClose())) backRegistered.value = true
})

// 画面を覆うフォームから Tab で外へ出ると、暗転の裏の操作に焦点が移り
// Escape も届かなくなるので、中で折り返す。Escape はボタンに焦点があっても効かせる
// (本文は補完の Escape を先に見るので onKeydown に任せる)
function onFormKeydown(e: KeyboardEvent) {
  if (props.inline) return
  wrapTabFocus(e.currentTarget as HTMLElement, e)
  if (e.key === 'Escape' && e.target !== textareaRef.value) requestClose()
}

function onKeydown(e: KeyboardEvent) {
  if (acHandleKeydown(e)) return
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    if (!isPosting.value) post()
  }
  if (e.key === 'Escape' && !props.inline) {
    requestClose()
  }
}

// クリップボードの画像等をそのまま添付 (#753)。ファイルが無い通常の
// テキストペーストはデフォルト動作に任せる
function onPaste(e: ClipboardEvent) {
  const files = Array.from(e.clipboardData?.files ?? [])
  if (files.length === 0) return
  e.preventDefault()
  void uploadBrowserFiles(files)
}
</script>

<template>
  <div :class="[inline ? $style.postInlineWrapper : $style.postOverlay, { [$style.mobile]: isCompact }]" @pointerdown="!inline && onOverlayPointerDown($event)" @click="!inline && onOverlayClick($event)">
    <div data-post-form :class="[$style.postForm, { [$style.postFormInline]: inline }]" :style="formThemeVars" @click.stop="closePopups" @keydown="onFormKeydown">
      <!-- Header -->
      <header :class="$style.header">
        <div v-if="!inline" :class="$style.headerLeft">
          <button class="_button" :class="$style.headerBtn" :title="i18n.ts._common.close" @click="requestClose">
            <i class="ti ti-x" />
          </button>
          <div v-if="account" :class="$style.accountWrapper">
            <button
              class="_button"
              :class="$style.accountBtn"
              :title="getAccountLabel(account)"
              @click="showAccountMenu = !showAccountMenu"
            >
              <span :class="$style.accountAvatarWrap">
                <img
                  :src="proxyThumbUrl(getAccountAvatarUrl(account), 56)"
                  :class="$style.accountAvatar"
                />
                <img
                  v-if="showServerBadge"
                  :src="resolveAccountServerIcon(account.host)"
                  :class="$style.accountServerBadge"
                  @error="($event.target as HTMLImageElement).src = '/server-icon-error.svg'"
                />
              </span>
            </button>
            <div v-if="accountMenuT.visible.value" :class="[$style.accountMenu, accountMenuT.leaving.value ? $style.menuLeave : $style.menuEnter]">
              <button
                v-for="acc in accounts"
                :key="acc.id"
                class="_button"
                :class="[$style.accountOption, { [$style.active]: acc.id === activeAccountId, [$style.accountDisabled]: isGuestAccount(acc) }]"
                :disabled="isGuestAccount(acc)"
                @click="acc.hasToken ? switchAccount(acc.id) : showLoginPrompt()"
              >
                <span :class="$style.accountOptionAvatarWrap">
                  <img
                    :src="proxyThumbUrl(getAccountAvatarUrl(acc), 56)"
                    :class="$style.accountOptionAvatar"
                    width="24"
                    height="24"
                  />
                  <img
                    v-if="showServerBadge"
                    :src="resolveAccountServerIcon(acc.host)"
                    :class="$style.accountOptionServerBadge"
                    @error="($event.target as HTMLImageElement).src = '/server-icon-error.svg'"
                  />
                </span>
                <div :class="$style.accountOptionInfo">
                  <span :class="$style.accountOptionName">{{ isGuestAccount(acc) ? guestDisplayName(acc) : acc.username }}</span>
                  <span :class="$style.accountOptionHost">@{{ acc.host }}</span>
                </div>
              </button>
            </div>
          </div>
        </div>
        <div v-else :class="$style.headerLeft" />
        <div :class="$style.headerRight">
          <!-- Note mode flags -->
          <button
            v-for="(val, key) in noteModeFlags"
            :key="key"
            class="_button"
            :class="[$style.headerBtn, $style.noteModeBtn, { [$style.active]: val }]"
            :title="noteModeLabel(key as string)"
            @click="noteModeFlags[key as string] = !noteModeFlags[key as string]"
          >
            <i class="ti" :class="`ti-${noteModeIcon(key as string, val)}`" />
          </button>

          <!-- Visibility (hidden in inline channel mode: always public) -->
          <div v-if="!inline" :class="$style.visibilityWrapper">
            <button
              class="_button"
              :class="$style.headerBtn"
              :title="currentVisibility.label"
              @click="showVisibilityMenu = !showVisibilityMenu"
            >
              <svg viewBox="0 0 24 24" width="18" height="18">
                <path
                  :d="currentVisibility.icon"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  fill="none"
                />
              </svg>
              <span :class="$style.headerBtnText">{{ currentVisibility.label }}</span>
            </button>
            <div v-if="visibilityMenuT.visible.value" :class="[$style.visibilityMenu, visibilityMenuT.leaving.value ? $style.menuLeave : $style.menuEnter]">
              <button
                v-for="opt in visibilityOptions"
                :key="opt.value"
                class="_button"
                :class="[$style.visibilityOption, { [$style.active]: visibility === opt.value }]"
                :disabled="disabledVisibilities.has(opt.value)"
                @click="selectVisibility(opt.value)"
              >
                <svg viewBox="0 0 24 24" width="16" height="16">
                  <path
                    :d="opt.icon"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    fill="none"
                  />
                </svg>
                {{ opt.label }}
              </button>
            </div>
          </div>

          <!-- Local only (hidden in inline channel mode: always local-only) -->
          <button
            v-if="!inline"
            class="_button"
            :class="[$style.headerBtn, $style.localOnlyBtn, { [$style.active]: localOnly, [$style.localOnlyHidden]: visibility === 'specified' || visibility === 'private' }]"
            :title="localOnly ? i18n.ts._mkPostForm.localOnly : i18n.ts._mkPostForm.federated"
            @click="localOnly = !localOnly"
          >
            <i :class="localOnly ? 'ti ti-rocket-off' : 'ti ti-rocket'" />
          </button>

          <!-- More menu (preview, memo, schedule) -->
          <div :class="$style.moreMenuWrapper">
            <button
              class="_button"
              :class="$style.headerBtn"
              :title="i18n.ts._mkPostForm.more"
              @click.stop="toggleMoreMenu"
            >
              <i class="ti ti-dots" />
            </button>
            <div v-if="moreMenuT.visible.value" :class="[$style.moreMenu, moreMenuT.leaving.value ? $style.menuLeave : $style.menuEnter]" @click.stop>
              <!-- Preview toggle (memo はノートではないので出さない #1018) -->
              <div
                v-if="!memoMode"
                :class="$style.moreMenuItem"
                role="switch"
                tabindex="0"
                :aria-checked="showPreview"
                @click="showPreview = !showPreview"
                @keydown.enter.prevent="showPreview = !showPreview"
                @keydown.space.prevent="showPreview = !showPreview"
              >
                <i class="ti ti-eye" />
                {{ i18n.ts._mkPostForm.preview }}
                <FormSwitch
                  :model-value="showPreview"
                  :class="$style.moreMenuSwitch"
                  decorative
                />
              </div>
              <!-- Auto-save toggle (memoMode: memos, else: drafts) -->
              <div
                :class="$style.moreMenuItem"
                role="switch"
                tabindex="0"
                :aria-checked="autoSaveEnabled"
                @click="autoSaveEnabled = !autoSaveEnabled"
                @keydown.enter.prevent="autoSaveEnabled = !autoSaveEnabled"
                @keydown.space.prevent="autoSaveEnabled = !autoSaveEnabled"
              >
                <i class="ti ti-device-floppy" />
                {{ autoSaveLabel }}
                <FormSwitch
                  :model-value="autoSaveEnabled"
                  :class="$style.moreMenuSwitch"
                  decorative
                />
              </div>
              <!-- Remember visibility toggle。inline (メモ) は公開範囲
                   ピッカー自体を出さないので、記憶する対象が無い (#1018) -->
              <div
                v-if="!inline"
                :class="$style.moreMenuItem"
                role="switch"
                tabindex="0"
                :aria-checked="rememberVisibilityEnabled"
                @click="rememberVisibilityEnabled = !rememberVisibilityEnabled"
                @keydown.enter.prevent="rememberVisibilityEnabled = !rememberVisibilityEnabled"
                @keydown.space.prevent="rememberVisibilityEnabled = !rememberVisibilityEnabled"
              >
                <i class="ti ti-bookmark" />
                {{ i18n.ts._mkPostForm.rememberVisibility }}
                <FormSwitch
                  :model-value="rememberVisibilityEnabled"
                  :class="$style.moreMenuSwitch"
                  decorative
                />
              </div>
              <!-- Schedule (only if server supports it). ボタンでダイアログを開く。
                   Misskey 本家と同様 native datetime-local をダイアログ内に表示 -->
              <template v-if="supportsScheduledNotes && !editNote">
                <div :class="$style.moreMenuDivider" />
                <button
                  class="_button"
                  :class="[$style.moreMenuItem, { [$style.active]: !!scheduledAt }]"
                  @click.stop="openScheduleDialog(); showMoreMenu = false"
                >
                  <i class="ti ti-clock" />
                  {{ i18n.ts._mkPostForm.scheduledPost }}
                  <span v-if="scheduledAt" :class="$style.moreMenuScheduleBadge">
                    {{ formatScheduleAbsolute(scheduledAt, scheduleNow) }}
                  </span>
                </button>
              </template>
            </div>
          </div>

          <!-- Submit -->
          <button
            :class="[$style.submitBtn, { [$style.posted]: posted }]"
            :disabled="!canPost"
            @click="post"
          >
            <template v-if="posted">
              <svg viewBox="0 0 24 24" width="16" height="16">
                <path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none" />
              </svg>
            </template>
            <template v-else-if="isPosting">
              <span :class="$style.postingDots">...</span>
            </template>
            <template v-else>
              {{ memoMode ? i18n.ts._common.memo : editNote ? i18n.ts._common.edit : activeReplyId ? i18n.ts._common.reply : activeRenoteId ? i18n.ts._common.quote : scheduledAt ? i18n.ts._mkPostForm.schedule : i18n.ts._common.note }}
              <svg viewBox="0 0 24 24" width="16" height="16" :class="$style.submitIcon">
                <!-- メモはノートではないので送信アイコンにしない (#1018) -->
                <template v-if="memoMode">
                  <path d="M5 4h14a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1zM8 10h8M8 14h5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" />
                </template>
                <template v-else-if="editNote">
                  <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" />
                </template>
                <template v-else-if="activeReplyId">
                  <path d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 010 11H11" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" />
                </template>
                <template v-else-if="activeRenoteId">
                  <path d="M10 11h6m-3-3v6M3 8V6a2 2 0 012-2h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2v-2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" />
                </template>
                <template v-else>
                  <path d="M22 2L11 13M22 2l-7 20-4-9-9-4z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" />
                </template>
              </svg>
            </template>
          </button>
        </div>
      </header>

      <!-- Reply preview。下書き復元では ID から取り直すので、取得前・取得
           失敗時はインジケータのみ (#1073) -->
      <div v-if="activeReplyNote" :class="$style.replyPreview">
        <img
          v-if="activeReplyNote.user.avatarUrl"
          :src="proxyThumbUrl(activeReplyNote.user.avatarUrl, 56)"
          :class="$style.replyAvatar"
        />
        <div :class="$style.replyContent">
          <span :class="$style.replyUser">
            <MkMfm v-if="activeReplyNote.user.name" :text="activeReplyNote.user.name" :emojis="activeReplyNote.user.emojis" :server-host="activeReplyNote._serverHost" plain />
            <template v-else>{{ activeReplyNote.user.username }}</template>
          </span>
          <span :class="$style.replyHandle">@{{ activeReplyNote.user.username }}</span>
          <p :class="$style.replyText">{{ activeReplyNote.text }}</p>
        </div>
      </div>
      <div v-else-if="activeReplyId" :class="$style.quoteIndicator">
        <svg viewBox="0 0 24 24" width="14" height="14">
          <path d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 010 11H11" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" />
        </svg>
        {{ i18n.ts._common.reply }}
      </div>

      <!-- Quote preview (#753)。取得前・取得失敗時はインジケータのみ -->
      <div v-if="quoteNote && !activeReplyId" :class="[$style.replyPreview, $style.quotePreview]">
        <img
          v-if="quoteNote.user.avatarUrl"
          :src="proxyThumbUrl(quoteNote.user.avatarUrl, 56)"
          :class="$style.replyAvatar"
        />
        <div :class="$style.replyContent">
          <span :class="$style.replyUser">
            <MkMfm v-if="quoteNote.user.name" :text="quoteNote.user.name" :emojis="quoteNote.user.emojis" :server-host="quoteNote._serverHost" plain />
            <template v-else>{{ quoteNote.user.username }}</template>
          </span>
          <span :class="$style.replyHandle">@{{ quoteNote.user.username }}</span>
          <p :class="$style.replyText">{{ quoteNote.cw ?? quoteNote.text }}</p>
        </div>
      </div>
      <div v-else-if="activeRenoteId && !activeReplyId" :class="$style.quoteIndicator">
        <svg viewBox="0 0 24 24" width="14" height="14">
          <path d="M10 11h6m-3-3v6M3 8V6a2 2 0 012-2h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2v-2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" />
        </svg>
        {{ i18n.ts._mkPostForm.withQuote }}
      </div>

      <!-- チャンネル投稿の表示。埋め込みフォーム (inline) はカラム自体が
           チャンネルなので出さない。下書きの復元で投稿先が変わったことが
           分かるように (#1073) -->
      <div v-if="effectiveChannelId && !inline" :class="$style.quoteIndicator">
        <i class="ti ti-device-tv" />
        {{ i18n.ts._mkPostForm.postToChannel }}
      </div>

      <!-- CW input -->
      <div v-if="showCw" :class="$style.cwOuter">
        <input
          v-model="cw"
          :class="$style.cwInput"
          :placeholder="i18n.ts._mkPostForm.cw"
          autocomplete="off"
        />
      </div>

      <!-- Textarea -->
      <div :class="[$style.textOuter, { [$style.withCw]: showCw }]">
        <textarea
          ref="textareaRef"
          v-model="text"
          :class="$style.textArea"
          :maxlength="maxTextLength"
          :placeholder="activeReplyId ? i18n.ts._mkPostForm.replyPlaceholder : activeRenoteId ? i18n.ts._mkPostForm.quotePlaceholder : i18n.ts._mkPostForm.placeholder"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="sentences"
          spellcheck="false"
          @keydown="onKeydown"
          @input="acOnTextInput"
          @paste="onPaste"
          @compositionstart="acOnCompositionStart"
          @compositionend="acOnCompositionEnd"
          @click.stop
        />
        <MkAutocompletePopup
          v-if="acT.visible.value && acShown"
          :type="acShown.type"
          :candidates="acShown.candidates"
          :selected-index="acShown.selectedIndex"
          :is-searching="acShown.isSearching"
          :position="acShown.position"
          :leaving="acT.leaving.value"
          @select="acConfirmSelection"
        />
        <!-- 残り文字数はサーバーの上限 (maxNoteTextLength) 由来。メモは
             ローカルのテキストで上限が無いので出さない (#1018) -->
        <span
          v-if="!memoMode"
          class="_acrylic"
          :class="[
            $style.textCount,
            { [$style.near]: remainingChars <= 100, [$style.over]: remainingChars < 0 },
          ]"
        >{{ remainingChars }}</span>
        <span
          v-if="scheduledAt"
          :class="$style.scheduleIndicator"
          :title="formatScheduleAbsolute(scheduledAt, scheduleNow)"
        >
          <i class="ti ti-clock" />
          <span :class="$style.scheduleIndicatorRel">
            {{ formatScheduleRelative(scheduledAt, scheduleNow) }}
          </span>
          <span :class="$style.scheduleIndicatorAbs">
            {{ formatScheduleAbsolute(scheduledAt, scheduleNow) }}
          </span>
          <button
            class="_button"
            :class="$style.scheduleClear"
            :title="i18n.ts._mkPostForm.unschedule"
            @click="scheduledAt = null"
          >
            <i class="ti ti-x" />
          </button>
        </span>
      </div>

      <!-- Preview (memo はノートではないので出さない #1018) -->
      <div v-if="showPreview && !memoMode" :class="$style.previewSection">
        <div
          v-if="previewNote"
          @click.capture="onPreviewClick"
        >
          <MkNote :note="previewNote" embedded />
        </div>
        <div v-else-if="!memoMode" :class="$style.previewEmpty">{{ i18n.ts._mkPostForm.noAccountSelected }}</div>
      </div>

      <!-- Poll editor -->
      <PostFormPollEditor
        v-if="showPoll"
        v-model:multiple="pollMultiple"
        v-model:expires-at="pollExpiresAt"
        v-model:expired-after="pollExpiredAfter"
        :choices="pollChoices"
        @add="addPollChoice"
        @remove="removePollChoice"
      />

      <!-- File previews -->
      <PostFormFilePreviews
        v-if="attachedFiles.length > 0 || pendingUploads.length > 0"
        :files="attachedFiles"
        :pending="pendingUploads"
        :account-id="activeAccountId"
        @remove="removeFile"
        @retry="retryUpload"
        @dismiss="dismissUpload"
        @reorder="reorderFiles"
        @update-meta="updateAttachedFileMeta"
      />

      <!-- Error -->
      <div v-if="error" :class="$style.postError">{{ error }}</div>

      <!-- Footer。メモでは出さない (#1018) — 絵文字・CW・ハッシュタグ・
           メンション・MFM・添付・アンケート・下書きはどれも Misskey サーバー
           を前提にした機能で、アカウントから切り離したメモには効かない -->
      <footer v-if="!memoMode" :class="$style.footer">
        <div :class="$style.footerLeft">
          <template v-for="btnId in postFormStore.buttons" :key="btnId">
            <!-- Emoji -->
            <button
              v-if="btnId === 'emoji'"
              class="_button"
              :class="[$style.footerBtn, { [$style.active]: showEmojiPopup }]"
              :title="i18n.ts._common.emoji"
              @click.stop="toggleEmojiPopup"
            >
              <i class="ti ti-mood-happy" />
            </button>

            <!-- Attach file (drive picker) -->
            <button
              v-else-if="btnId === 'attach'"
              class="_button"
              :class="[$style.footerBtn, { [$style.active]: showDrivePicker }]"
              :title="i18n.ts._mkPostForm.attachFile"
              :disabled="isUploading"
              @click.stop="toggleDrivePicker"
            >
              <i class="ti ti-photo-plus" />
            </button>

            <!-- Poll -->
            <button
              v-else-if="btnId === 'poll'"
              class="_button"
              :class="[$style.footerBtn, { [$style.active]: showPoll }]"
              :title="i18n.ts._mkPostForm.poll"
              @click="showPoll = !showPoll"
            >
              <i class="ti ti-chart-arrows" />
            </button>

            <!-- CW -->
            <button
              v-else-if="btnId === 'cw'"
              class="_button"
              :class="[$style.footerBtn, { [$style.active]: showCw }]"
              :title="i18n.ts._mkPostForm.cw"
              @click="showCw = !showCw"
            >
              <i class="ti ti-eye-off" />
            </button>

            <!-- Hashtag -->
            <button
              v-else-if="btnId === 'hashtag'"
              class="_button"
              :class="$style.footerBtn"
              :title="i18n.ts._common.hashtag"
              @click="insertHashtag"
            >
              <i class="ti ti-hash" />
            </button>

            <!-- Mention -->
            <button
              v-else-if="btnId === 'mention'"
              class="_button"
              :class="$style.footerBtn"
              :title="i18n.ts._common.mention"
              @click="insertMention"
            >
              <i class="ti ti-at" />
            </button>

            <!-- MFM -->
            <div v-else-if="btnId === 'mfm'" :class="$style.footerPopupWrapper">
              <button class="_button" :class="$style.footerBtn" title="MFM" @click.stop="toggleMfmMenu">
                <i class="ti ti-palette" />
              </button>
              <div v-if="mfmMenuT.visible.value" :class="[$style.footerPopup, $style.mfmMenu, mfmMenuT.leaving.value ? $style.menuLeave : $style.menuEnter]" @click.stop>
                <button
                  v-for="fn in mfmFunctions"
                  :key="fn.label"
                  class="_button"
                  :class="$style.mfmMenuItem"
                  @click="pickMfm(fn)"
                >
                  {{ fn.label }}
                </button>
              </div>
            </div>

            <!-- Drafts picker toggle (hidden in memo mode) -->
            <button
              v-else-if="btnId === 'draft' && !memoMode"
              class="_button"
              :class="[$style.footerBtn, { [$style.active]: showDraftsPicker }]"
              :title="i18n.ts._mkPostForm.drafts"
              @click.stop="toggleDraftsPicker"
            >
              <i class="ti ti-notes" />
            </button>

            <!-- Clear -->
            <button
              v-else-if="btnId === 'clear'"
              class="_button"
              :class="$style.footerBtn"
              :title="i18n.ts._common.clear"
              @click="resetForm"
            >
              <i class="ti ti-trash" />
            </button>
          </template>

          <!-- Plugin post_form_action (#731) — 登録があるときだけ表示 -->
          <div v-if="postFormActions.length > 0" :class="$style.footerPopupWrapper">
            <button class="_button" :class="$style.footerBtn" :title="i18n.ts._mkPostForm.plugins" @click.stop="togglePluginActionsMenu">
              <i class="ti ti-plug" />
            </button>
            <div v-if="pluginActionsMenuT.visible.value" :class="[$style.footerPopup, $style.mfmMenu, pluginActionsMenuT.leaving.value ? $style.menuLeave : $style.menuEnter]" @click.stop>
              <button
                v-for="action in postFormActions"
                :key="action.pluginInstallId + action.title"
                class="_button"
                :class="$style.mfmMenuItem"
                @click="runPostFormAction(action)"
              >
                {{ action.title }}
              </button>
            </div>
          </div>
        </div>
        <div v-if="!props.inline" :class="$style.footerRight">
          <!-- Post form editor -->
          <button
            class="_button"
            :class="[$style.footerBtn, { [$style.active]: showPostFormButtonsPicker }]"
            :title="i18n.ts._mkPostForm.reorderButtons"
            @click.stop="togglePostFormButtonsPicker"
          >
            <i class="ti ti-settings" />
          </button>
        </div>
      </footer>

    </div>

    <!-- Drafts picker (below post form, mock server-side drafts API) -->
    <MkDraftsPicker
      v-if="belowPanelT.displayed.value === 'drafts'"
      :class="belowPanelT.leaving.value ? $style.panelLeave : $style.panelEnter"
      :account-id="activeAccountId!"
      :supports-scheduled-notes="supportsScheduledNotes"
      @pick="onDraftPicked"
      @close="showDraftsPicker = false"
    />

    <!-- Drive picker (below post form) -->
    <MkDrivePicker
      v-else-if="belowPanelT.displayed.value === 'drive'"
      :class="belowPanelT.leaving.value ? $style.panelLeave : $style.panelEnter"
      :account-id="activeAccountId!"
      @pick="onDriveFilesPicked"
      @close="showDrivePicker = false"
    />

    <!-- Post form buttons picker (below post form) -->
    <MkPostFormButtonsPicker
      v-else-if="belowPanelT.displayed.value === 'buttons'"
      :class="belowPanelT.leaving.value ? $style.panelLeave : $style.panelEnter"
      :style="formThemeVars"
      @close="showPostFormButtonsPicker = false"
    />

    <!-- Emoji picker (below post form) -->
    <div
      v-else-if="belowPanelT.displayed.value === 'emoji' && account"
      :class="[$style.emojiPickerPanel, belowPanelT.leaving.value ? $style.panelLeave : $style.panelEnter]"
      :style="formThemeVars"
      @click.stop
    >
      <div :class="$style.emojiPickerHeader">
        <span :class="$style.emojiPickerTitle">
          <i class="ti ti-mood-happy" />
          {{ i18n.ts._common.emoji }}
        </span>
        <button class="_button" :class="$style.emojiPickerCloseBtn" :title="i18n.ts._common.close" @click="showEmojiPopup = false">
          <i class="ti ti-x" />
        </button>
      </div>
      <div :class="$style.emojiPickerBody">
        <MkReactionPicker
          :server-host="account.host"
          :account-id="activeAccountId"
          full-width
          @pick="pickEmoji"
        />
      </div>
    </div>

    <!-- Schedule dialog: 既存ダイアログ (AppPrompt/AppConfirm) と同じ構造 -->
    <dialog
      v-if="showScheduleDialog"
      ref="scheduleDialogRef"
      class="_nativeDialog"
    >
      <form
        class="_dialog nd-popup-content"
        @submit.prevent="confirmSchedule"
      >
        <div :class="$style.scheduleHeader">
          <div :class="$style.scheduleTitle">{{ i18n.ts._mkPostForm.scheduledPost }}</div>
        </div>
        <div :class="$style.scheduleBody">
          <div :class="$style.scheduleRow">
            <input
              v-model="pendingScheduleDate"
              type="date"
              :class="$style.scheduleInput"
              :min="minScheduleDate()"
            />
            <input
              v-model="pendingScheduleTime"
              type="time"
              :class="$style.scheduleInput"
            />
          </div>
        </div>
        <div :class="$style.scheduleActions">
          <button
            v-if="scheduledAt"
            type="button"
            class="_button"
            :class="$style.scheduleBtnClear"
            @click="clearSchedule"
          >
            {{ i18n.ts._mkPostForm.unschedule }}
          </button>
          <button
            type="button"
            class="_button"
            :class="$style.scheduleBtnCancel"
            @click="showScheduleDialog = false"
          >
            {{ i18n.ts._common.cancel }}
          </button>
          <button
            type="submit"
            class="_button"
            :class="$style.scheduleBtnOk"
            :disabled="!canConfirmSchedule"
          >
            OK
          </button>
        </div>
      </form>
    </dialog>

  </div>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
@use '@/styles/popup';

.postOverlay {
  position: fixed;
  inset: 0;
  /* モーダルオーバーレイ tier。navbar (2000) だとモバイルの全画面ウィンドウ
     (navbar + 1) より下になり投稿フォームを操作できなくなる (#669)。
     他のモーダル系オーバーレイと揃えて popup tier に置く。 */
  z-index: var(--nd-z-popup);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: calc(var(--nd-app-inset-top) + 12px);
  background: var(--nd-modalBg);
  overflow-y: auto;
}

.postInlineWrapper {
  display: contents;
}

.postForm {
  background: var(--nd-popup);
  border-radius: var(--nd-radius-sheet);
  box-shadow: var(--nd-shadow-l);
  width: 100%;
  max-width: 520px;
  margin: 16px;
  overflow: visible;
  display: flex;
  flex-direction: column;
  container-type: inline-size;

  /* ── Inline mode ── */
  &.postFormInline {
    background: transparent;
    border-radius: 0;
    box-shadow: none;
    max-width: none;
    margin: 0;
    flex-shrink: 0;
    border-bottom: 1px solid var(--nd-divider);

    .header {
      min-height: 36px;
    }

    .headerRight {
      min-height: 36px;
      font-size: var(--nd-font-md);
    }

    .headerBtn {
      padding: 6px;
    }

    .headerBtnText {
      display: none;
    }

    .textArea {
      min-height: 42px;
      padding: 0 12px;
      font-size: var(--nd-font-body);
      field-sizing: content;

      &::placeholder {
        font-size: 1em;
      }
    }

    .cwInput {
      padding: 6px 12px;
      font-size: var(--nd-font-body);

      &::placeholder {
        font-size: 1em;
      }
    }

    .footer {
      padding: 0 4px 4px;
      font-size: var(--nd-font-body);
    }

    .footerLeft {
      grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
      grid-auto-rows: 44px;
    }

    .footerRight {
      grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
      grid-auto-rows: 44px;
    }

    .submitBtn {
      margin: 6px 6px 6px 4px;
      padding: 0 10px;
      line-height: 30px;
      font-size: var(--nd-font-md);
      min-width: 70px;
    }

    .filePreviewArea {
      padding: 6px 12px;
    }

    .filePreview {
      width: 60px;
      height: 60px;
    }

    .pollEditor {
      padding: 6px 12px;
    }

    .replyPreview {
      padding: 8px 12px;
      font-size: var(--nd-font-md);
    }

    .postError {
      padding: 4px 12px;
      font-size: var(--nd-font-sm);
    }
  }
}

/* ── Header ── */
.header {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  min-height: 50px;
  gap: 4px;
}

.headerLeft {
  display: flex;
  flex: 1;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  padding-left: 12px;
}

.headerRight {
  display: flex;
  min-height: 48px;
  font-size: var(--nd-font-body);
  flex-wrap: nowrap;
  align-items: center;
  margin-left: auto;
  gap: 4px;
  padding-left: 4px;
}

.headerBtn {
  display: flex;
  align-items: center;
  /* アイコンだけのボタン (「…」等) は min-width 44px の中で中央に置く。
     指定が無いと flex の既定で左寄せになり、グリフが中心からずれる */
  justify-content: center;
  gap: 6px;
  padding: 8px;
  min-height: 44px;
  min-width: 44px;
  margin: 0;
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  transition: background var(--nd-duration-base);

  &:hover {
    background: color-mix(in srgb, var(--nd-fg) 5%, transparent);
  }
}

.headerBtnText {
  padding-left: 6px;
  overflow: clip;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 210px;
}

.accountWrapper {
  position: relative;
}

.accountBtn {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 8px;
  border-radius: var(--nd-radius-sm);
  transition: background var(--nd-duration-base);

  &:hover {
    background: color-mix(in srgb, var(--nd-fg) 5%, transparent);
  }
}

.accountAvatarWrap {
  position: relative;
  display: flex;
}

.accountAvatar {
  width: 28px;
  height: 28px;
  border-radius: 100%;
  object-fit: cover;
}

.accountServerBadge {
  position: absolute;
  top: -3px;
  right: -4px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  object-fit: contain;
  background: var(--nd-panel);
  box-shadow: 0 0 0 2px var(--nd-panel);
  user-select: none;
  -webkit-user-select: none;
}

/* Account menu */
.accountMenu {
  position: absolute;
  top: 100%;
  left: 0;
  z-index: 10;
  padding: 4px;
  margin-top: 4px;
  background: color-mix(in srgb, var(--nd-popup) 96%, transparent);
  border-radius: var(--nd-radius);
  box-shadow: var(--nd-shadow-m);
}

.accountOption {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  transition: background var(--nd-duration-base);

  &:hover {
    background: color-mix(in srgb, var(--nd-fg) 5%, transparent);
  }

  &.active {
    color: var(--nd-accentText);
  }
}

.accountDisabled {
  opacity: 0.4;
  pointer-events: none;
}

.accountOptionAvatarWrap {
  position: relative;
  display: flex;
  flex: 0 0 24px;
}

.accountOptionAvatar {
  width: 24px;
  height: 24px;
  border-radius: 100%;
  object-fit: cover;
}

.accountOptionServerBadge {
  position: absolute;
  top: -3px;
  right: -4px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  object-fit: contain;
  background: var(--nd-popup);
  box-shadow: 0 0 0 2px var(--nd-popup);
  user-select: none;
  -webkit-user-select: none;
}

.accountOptionInfo {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  min-width: 0;
}

.accountOptionName {
  font-size: var(--nd-font-md);
  font-weight: var(--nd-weight-bold);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.accountOptionHost {
  font-size: var(--nd-font-xs);
  opacity: 0.6;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Submit button (Misskey gradient style) */
.submitBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin: 12px 12px 12px 6px;
  padding: 0 12px;
  line-height: 34px;
  font-weight: var(--nd-weight-bold);
  font-family: inherit;
  border: none;
  border-radius: var(--nd-radius-sm);
  min-width: 90px;
  color: var(--nd-fgOnAccent);
  background: linear-gradient(90deg, var(--nd-buttonGradateA, var(--nd-accent)), var(--nd-buttonGradateB, var(--nd-accent)));
  cursor: pointer;
  transition: opacity var(--nd-duration-base);

  &:hover:not(:disabled) {
    opacity: 0.85;
    box-shadow: 0 4px 12px color-mix(in srgb, var(--nd-accent) 40%, transparent);
  }

  &:disabled {
    opacity: 0.7;
    cursor: not-allowed;
  }

  &.posted {
    background: var(--nd-success);
  }
}

.postingDots {
  letter-spacing: 2px;
}

.submitIcon {
  flex-shrink: 0;
}

/* ── Visibility menu ── */
.visibilityWrapper {
  position: relative;
}

.visibilityMenu {
  position: absolute;
  top: 100%;
  right: 0;
  z-index: 10;
  min-width: 160px;
  padding: 4px;
  margin-top: 4px;
  background: color-mix(in srgb, var(--nd-popup) 96%, transparent);
  border-radius: var(--nd-radius);
  box-shadow: var(--nd-shadow-m);
}

.visibilityOption {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  font-size: var(--nd-font-md);
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  transition: background var(--nd-duration-base);

  &:hover {
    background: color-mix(in srgb, var(--nd-fg) 5%, transparent);
  }

  &.active {
    color: var(--nd-accentText);
    font-weight: var(--nd-weight-bold);
  }

  &:disabled {
    opacity: var(--nd-disabled-opacity);
    cursor: not-allowed;
  }
}

/* ── Local only button ── */
.localOnlyBtn {
  &.active {
    color: var(--nd-error);
  }
}

/* 連合を選べない公開範囲では出さないが、場所は残して隣の公開範囲ボタンを跳ばさない */
.localOnlyHidden {
  visibility: hidden;
}

/* ── More menu ── */
.moreMenuWrapper {
  position: relative;
}

.moreMenu {
  position: absolute;
  top: 100%;
  right: 0;
  z-index: 10;
  min-width: 200px;
  padding: 4px;
  margin-top: 4px;
  background: color-mix(in srgb, var(--nd-popup) 96%, transparent);
  border-radius: var(--nd-radius);
  box-shadow: var(--nd-shadow-m);
}

// スイッチは行の右端に寄せる (操作と読み上げは行の role="switch" が持つ)
.moreMenuSwitch {
  margin-left: auto;
}

.moreMenuItem {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  font-size: var(--nd-font-md);
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  cursor: pointer;
  user-select: none;
  transition: background var(--nd-duration-base);

  &:hover {
    background: color-mix(in srgb, var(--nd-fg) 5%, transparent);
  }

  &.active {
    color: var(--nd-accentText);
  }
}

.moreMenuDivider {
  height: 1px;
  margin: 2px 8px;
  background: var(--nd-divider);
}

.moreMenuScheduleBadge {
  margin-left: auto;
  font-size: var(--nd-font-xs);
  opacity: 0.7;
}

/* 予約投稿ダイアログ (AppPrompt/AppConfirm と同パターン) */
.scheduleHeader {
  padding: 32px 32px 0;
  text-align: center;
}

.scheduleTitle {
  font-size: var(--nd-font-lg);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fg);
}

.scheduleBody {
  padding: 8px 32px 0;
}

.scheduleRow {
  display: flex;
  gap: 8px;
}

.scheduleInput {
  flex: 1;
  min-width: 0;
  padding: 8px 12px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-sm);
  background: var(--nd-bg);
  color: var(--nd-fg);
  font-size: var(--nd-font-body);
  font-family: inherit;
  outline: none;
  box-sizing: border-box;

  &:focus {
    border-color: var(--nd-accent);
  }
}

.scheduleActions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 16px 32px 32px;
  justify-content: center;
}

.scheduleBtnOk { @include btn-primary; }
.scheduleBtnCancel { @include btn-secondary; }
.scheduleBtnClear {
  @include btn-secondary;
  margin-right: auto;
  color: var(--nd-error);
}

.scheduleBtnOk,
.scheduleBtnCancel,
.scheduleBtnClear {
  @include btn-dialog-shape;
}

/* ── Note mode button ── */
.noteModeBtn {
  &.active {
    color: var(--nd-accentText);
  }
}

/* ── Reply preview ── */
.replyPreview {
  display: flex;
  padding: 12px 20px 16px;
  font-size: var(--nd-font-body);
  gap: 10px;
}

// 引用は Misskey 慣例のアクセント左ボーダーで返信と見分ける
.quotePreview {
  margin: 8px 20px 12px;
  padding: 8px 12px;
  border-left: 3px solid var(--nd-accent);
  border-radius: var(--nd-radius-sm);
  background: var(--nd-buttonBg);
}

.replyAvatar {
  width: 36px;
  height: 36px;
  border-radius: 100%;
  object-fit: cover;
  flex-shrink: 0;
}

.replyContent {
  min-width: 0;
  max-height: 100px;
  overflow-y: auto;
}

.replyUser {
  font-weight: var(--nd-weight-bold);
  font-size: var(--nd-font-body);
  color: var(--nd-fgHighlighted);
}

.replyHandle {
  font-size: var(--nd-font-sm);
  opacity: 0.5;
  margin-left: 4px;
}

.replyText {
  margin: 4px 0 0;
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.4;
  color: var(--nd-fg);
  opacity: 0.8;
}

/* ── Quote indicator ── */
.quoteIndicator {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 24px;
  font-size: var(--nd-font-md);
  color: var(--nd-accentText);
}

/* ── CW input ── */
.cwOuter {
  width: 100%;
}

.cwInput {
  display: block;
  box-sizing: border-box;
  width: 100%;
  padding: 8px 24px;
  padding-bottom: 8px;
  font-size: 110%;
  font-family: inherit;
  color: var(--nd-fg);
  background: transparent;
  border: none;
  border-bottom: 0.5px solid var(--nd-divider);
  outline: none;
}

/* ── Textarea ── */
.textOuter {
  width: 100%;
  position: relative;

  &.withCw {
    padding-top: 8px;
  }
}

.textArea {
  display: block;
  box-sizing: border-box;
  width: 100%;
  padding: 0 24px;
  margin: 0;
  min-height: 90px;
  max-height: 500px;
  font-size: 110%;
  font-family: inherit;
  color: var(--nd-fg);
  background: transparent;
  border: none;
  border-radius: 0;
  outline: none;
  resize: vertical;
  line-height: 1.5;
  field-sizing: content;
}

.textArea::placeholder,
.cwInput::placeholder {
  color: var(--nd-fg);
  opacity: 0.35;
}

/* ── Preview ── */
.previewSection {
  border-top: 1px solid color-mix(in srgb, var(--nd-fg) 12%, transparent);
  max-height: 360px;
  overflow-y: auto;
}

.previewEmpty {
  padding: 16px 0;
  text-align: center;
  color: var(--nd-fg);
  opacity: 0.35;
  font-size: var(--nd-font-body);
}

/* ── Error ── */
.postError {
  padding: 8px 24px;
  color: var(--nd-error);
  font-size: var(--nd-font-md);
}

/* ── Text count (overlaid on textarea) ── */
.textCount {
  position: absolute;
  top: 0;
  right: 2px;
  padding: 4px 6px;
  font-size: var(--nd-font-body);
  color: var(--nd-fg);
  opacity: 0.4;
  border-radius: var(--nd-radius-sm);
  min-width: 1.6em;
  text-align: center;

  &.near {
    color: var(--nd-warn);
    opacity: 1;
  }

  &.over {
    color: var(--nd-error);
  }
}

/* ── Poll editor ── */
/* ── Footer ── */
.footer {
  position: relative;
  display: flex;
  padding: 0 4px 4px;
  font-size: 1em;
}

.footerLeft {
  flex: 1;
  display: grid;
  grid-auto-flow: row;
  grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
  grid-auto-rows: 44px;
}

.footerRight {
  flex: 0;
  margin-left: auto;
  display: grid;
  grid-auto-flow: row;
  grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
  grid-auto-rows: 44px;
  direction: rtl;
}

.footerPopupWrapper {
  /* no positioning — popups anchor to .footer so they stay within form bounds */
}

.footerBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  margin: 0;
  font-size: var(--nd-font-lg);
  width: 100%;
  height: 100%;
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  transition: background var(--nd-duration-base), color var(--nd-duration-base);

  &:hover {
    background: color-mix(in srgb, var(--nd-fg) 5%, transparent);
  }

  &.active {
    color: var(--nd-accentText);
  }
}

/* ── Footer popups (shared) ── */
.footerPopup {
  position: absolute;
  top: 100%;
  left: 50%;
  /* 開閉アニメの transform と打ち消し合わないよう translate で中央に寄せる */
  translate: -50% 0;
  z-index: 20;
  margin-top: 8px;
  background: color-mix(in srgb, var(--nd-popup) 96%, transparent);
  border-radius: var(--nd-radius);
  box-shadow: var(--nd-shadow-m);
}

/* ── Emoji popup ── */

/* ── MFM menu ── */
.mfmMenu {
  width: 160px;
  max-height: 320px;
  overflow-y: auto;
  padding: 4px;
  scrollbar-width: none;
}

.mfmMenuItem {
  display: block;
  width: 100%;
  padding: 6px 10px;
  font-size: var(--nd-font-sm);
  text-align: left;
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  transition: background var(--nd-duration-base);

  &:hover {
    background: color-mix(in srgb, var(--nd-fg) 5%, transparent);
  }
}

/* ── File preview ── */
/* ── Schedule indicator (textarea 右下にフローティング) ── */
.scheduleIndicator {
  position: absolute;
  right: 12px;
  bottom: 10px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px 4px 10px;
  border-radius: var(--nd-radius-full);
  background: color-mix(in srgb, var(--nd-accent) 15%, transparent);
  color: var(--nd-accentText);
  font-size: var(--nd-font-sm);
  font-variant-numeric: tabular-nums;
  backdrop-filter: blur(8px);
}

.scheduleIndicatorRel {
  font-weight: var(--nd-weight-bold);
}

.scheduleIndicatorAbs {
  opacity: 0.7;

  &::before {
    content: '·';
    margin-right: 4px;
    opacity: 0.7;
  }
}

.scheduleClear {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  font-size: var(--nd-font-sm);
  color: var(--nd-fg);
  opacity: var(--nd-icon-opacity-soft);
  margin-left: 2px;

  &:hover {
    opacity: 1;
    background: color-mix(in srgb, var(--nd-fg) 5%, transparent);
  }

  @include touch-target(18px);
}


/* ── Responsive ── */
@container (max-width: 500px) {
  .headerBtnText {
    display: none;
  }

  .submitBtn {
    margin: 8px 8px 8px 4px;
    min-height: 44px;
  }

  .cwInput,
  .textArea {
    padding-left: 16px;
    padding-right: 16px;
  }

  .textArea {
    min-height: 80px;
  }

  .footerLeft,
  .footerRight {
    grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
    grid-auto-rows: 44px;
  }

  .pollEditor {
    padding: 8px 16px;
  }
}

@container (max-width: 350px) {
  .footer {
    font-size: var(--nd-font-body);
  }

  .footerLeft {
    grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
  }

  .headerRight {
    gap: 0;
  }
}

/* ── Emoji picker (below post form, matches form width) ── */
.emojiPickerPanel {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 520px;
  max-height: min(60vh, 520px);
  margin: 0 16px 16px;
  background: var(--nd-popup);
  border-radius: var(--nd-radius);
  overflow: hidden;
  box-shadow: var(--nd-shadow-l);
}

.emojiPickerHeader {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--nd-divider);
}

.emojiPickerTitle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: var(--nd-weight-bold);
  font-size: var(--nd-font-body);
  flex: 1;
}

.emojiPickerCloseBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  opacity: var(--nd-icon-opacity);

  &:hover {
    background: var(--nd-buttonHoverBg);
    opacity: 1;
  }
}

.emojiPickerBody {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
}

/* Mobile: デスクトップと同じ枠付きモーダル（背景は透過して背後のカラムが透ける） */
.mobile {
  &.postOverlay {
    padding-top: var(--nd-safe-area-top, env(safe-area-inset-top));
    /* ソフトキーボード表示中は footer (絵文字/添付等) が覆われないよう底上げ */
    padding-bottom: max(
      var(--nd-safe-area-bottom, env(safe-area-inset-bottom)),
      var(--nd-keyboard-inset, 0px)
    );
  }

  .emojiPopup {
    position: fixed;
    top: auto;
    bottom: var(--nd-keyboard-inset, 0px);
    left: 0;
    right: 0;
    width: 100%;
    max-width: 100%;
    max-height: 50vh;
    border-radius: var(--nd-radius-sheet) var(--nd-radius-sheet) 0 0;
    margin: 0;
    z-index: var(--nd-z-menu);
    box-shadow: var(--nd-shadow-sheet);
    padding-bottom: var(--nd-safe-area-bottom, env(safe-area-inset-bottom));
  }
}
</style>
