<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Clip, NormalizedNote } from '@/adapters/types'
import {
  getPluginHandlers,
  withPluginAccountContext,
} from '@/aiscript/plugin-api'
import { useCommandStore } from '@/commands/registry'
import { loadTranslatorAvailable } from '@/composables/noteTranslation'
import { useAccountMode } from '@/composables/useAccountMode'
import { showLoginPrompt } from '@/composables/useLoginPrompt'
import { useMultiAccountAdapters } from '@/composables/useMultiAccountAdapters'
import { useVaporTransitionSwitch } from '@/composables/useVaporTransition'
import { i18n } from '@/i18n'
import { clipCacheKey } from '@/services/columnCacheKey'
import type { NoteGroup } from '@/services/noteGroup'
import { getNoteShareUrl } from '@/services/noteUrl'
import {
  getAccountAvatarUrl,
  getAccountLabel,
  useAccountsStore,
} from '@/stores/accounts'
import { useConfirm } from '@/stores/confirm'
import { useDeckStore } from '@/stores/deck'
import { usePrompt } from '@/stores/prompt'
import { useToast } from '@/stores/toast'
import { useIsCompactLayout } from '@/stores/ui'
import { useWindowsStore } from '@/stores/windows'
import { AppError } from '@/utils/errors'
import { proxyThumbUrl } from '@/utils/mediaProxy'
import { isWindowExposed } from '@/windows/exposure'
import AccountPickerSheet from './AccountPickerSheet.vue'
import PopupMenu from './PopupMenu.vue'

const props = defineProps<{
  note: NormalizedNote
  isOwnNote: boolean
  isFavorited: boolean
  isPinned: boolean
  /** 束ねた行 (#1058)。各アカウントの variant があれば ap/show なしで操作できる */
  group?: NoteGroup
}>()

const emit = defineEmits<{
  delete: [note: NormalizedNote]
  edit: [note: NormalizedNote]
  bookmark: [note: NormalizedNote]
  pin: [note: NormalizedNote]
  deleteAndEdit: [note: NormalizedNote]
  reactAs: [accountId: string]
  /** そのアカウントの variant が反応済みのとき、その反応を取り消す (#1058 §5.6) */
  unreactAs: [accountId: string]
  renoteAs: [accountId: string]
  quoteAs: [accountId: string]
  translate: [note: NormalizedNote]
}>()

const toast = useToast()
const { confirm } = useConfirm()
const { prompt } = usePrompt()
const { getOrCreate } = useMultiAccountAdapters()
const commandStore = useCommandStore()
const isCompact = useIsCompactLayout()
const { canInteract, isGuest } = useAccountMode(() => props.note._accountId)

const popupMenuRef = ref<InstanceType<typeof PopupMenu>>()
const showDeleteConfirm = ref(false)
const showDeleteAndEditConfirm = ref(false)
const showReportForm = ref(false)
// compact ではコマンドパレットが無いので、アカウント選択シートで 2 段選択する
// (#627 / #1018 — 選ばせ方はナビバーのアカウント一覧に揃える)
const showActAs = ref(false)
const actAsAccountId = ref<string | null>(null)
// 「戻る」「閉じる」で actAsAccountId を null にした直後も、2 段目は退場の
// フェードの間だけ描かれ続ける (AccountPickerSheet は段を写しで持つ)。その間
// null で描くと「リアクション解除」が「リアクション」に一瞬変わるので、
// 2 段目の描画は直前に選んだアカウントで行う (#1212)
const actAsDetailId = ref<string | null>(null)
watch(actAsAccountId, (id) => {
  if (id) actAsDetailId.value = id
})
const reportComment = ref('')
const localIsFavorited = ref(props.isFavorited)
const localIsPinned = ref(props.isPinned)

type MenuView = 'main' | 'deleteConfirm' | 'deleteAndEditConfirm' | 'reportForm'

const currentView = computed<MenuView>(() => {
  if (showDeleteConfirm.value) return 'deleteConfirm'
  if (showDeleteAndEditConfirm.value) return 'deleteAndEditConfirm'
  if (showReportForm.value) return 'reportForm'
  return 'main'
})
// サブビューの切替は中身を一度消してから出す (大きさは補間しない)。
// 退場は global.css の .nd-view-leave (--nd-duration-fast) と同じ時間
const view = useVaporTransitionSwitch(currentView, { leaveDuration: 100 })

watch(
  () => props.isFavorited,
  (v) => {
    localIsFavorited.value = v
  },
)

watch(
  () => props.isPinned,
  (v) => {
    localIsPinned.value = v
  },
)

const noteActions = computed(() =>
  getPluginHandlers('note_action', props.note._accountId),
)

const noteWebUrl = computed(() => getNoteShareUrl(props.note))

// 翻訳はサーバーが提供していてロールで使えるときだけ出す (本家と同じ条件)。
// 問い合わせはアカウントごとに一度で、初めて開いたときに始める
const translatorAvailable = ref(false)

function open(e: MouseEvent) {
  popupMenuRef.value?.open(e)
  if (!isGuest.value && props.note.text) {
    void loadTranslatorAvailable(props.note._accountId).then((v) => {
      translatorAvailable.value = v
    })
  }
}

function close() {
  popupMenuRef.value?.close()
}

function resetSubViews() {
  showDeleteConfirm.value = false
  showDeleteAndEditConfirm.value = false
  showReportForm.value = false
  reportComment.value = ''
}

/** アカウント選択シートを閉じる (メニュー本体は既に閉じている) */
function closeActAs() {
  showActAs.value = false
  actAsAccountId.value = null
}

function actAs(op: 'reactAs' | 'unreactAs' | 'renoteAs' | 'quoteAs') {
  const accountId = actAsAccountId.value
  closeActAs()
  if (!accountId) return
  if (op === 'reactAs') emit('reactAs', accountId)
  else if (op === 'unreactAs') emit('unreactAs', accountId)
  else if (op === 'renoteAs') emit('renoteAs', accountId)
  else emit('quoteAs', accountId)
}

/** 束ねた行で、そのアカウントの variant (#1058)。無ければ ap/show で解決する */
function variantFor(accountId: string): NormalizedNote | undefined {
  return props.group?.variants.find((v) => v._accountId === accountId)
}

/** その variant が反応済みなら、描画される側 (Renote なら renote 元) の myReaction */
function variantReaction(accountId: string): string | null {
  const v = variantFor(accountId)
  if (!v) return null
  const eff = v.renote && v.text == null ? v.renote : v
  return eff.myReaction ?? null
}

/** 本文が非公開の variant を持つアカウントでは操作させない (「選べないものは選べない」) */
function variantHidden(accountId: string): boolean {
  return variantFor(accountId)?.contentHidden === true
}

function backToMain() {
  resetSubViews()
}

function openInspector() {
  useWindowsStore().open('note-inspector', {
    accountId: props.note._accountId,
    noteId: props.note.id,
    noteUri: props.note._identity,
    serverHost: props.note._serverHost,
    // 束ねた行なら各ビューを切り替えて見られる (開発者モード、#1058 §7)
    variants: props.group?.variants.map((v) => ({
      accountId: v._accountId,
      noteId: v.id,
      serverHost: v._serverHost,
      identity: v._identity,
    })),
  })
  close()
}

const canShare = typeof navigator.share === 'function'

async function shareNote() {
  const url = noteWebUrl.value
  try {
    await navigator.share({ url })
  } catch {
    // User cancelled or share failed — ignore
  }
  close()
}

async function copyAndClose(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.cssText = 'position:fixed;opacity:0'
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    document.body.removeChild(ta)
  }
  close()
}

async function addToClip(clipId: string, clipName: string) {
  const adapter = await getOrCreate(props.note._accountId)
  if (!adapter) return
  try {
    await adapter.api.addNoteToClip(clipId, props.note.id)
    useDeckStore().invalidateColumnByKey(clipCacheKey(clipId))
    toast.show(i18n.ts._noteMoreMenu.addedToClip)
  } catch (e) {
    const err = AppError.from(e)
    if (err.displayCode === 'ALREADY_CLIPPED') {
      const ok = await confirm({
        title: i18n.ts._noteMoreMenu.removeFromClipTitle,
        message: i18n.tsx._noteMoreMenu.confirmRemoveFromClip({
          clip: clipName,
        }),
        type: 'danger',
        okLabel: i18n.ts._common.remove,
      })
      if (ok) {
        try {
          await adapter.api.removeNoteFromClip(clipId, props.note.id)
          useDeckStore().invalidateColumnByKey(clipCacheKey(clipId))
          toast.show(i18n.ts._noteMoreMenu.removedFromClip)
        } catch (e2) {
          const err2 = AppError.from(e2)
          console.error('[clip:remove]', err2.code, err2.message)
          toast.show(
            i18n.tsx._noteMoreMenu.removeFromClipFailed({
              code: err2.displayCode,
            }),
            'error',
          )
        }
      }
    } else {
      console.error('[clip:add]', err.code, err.message)
      toast.show(
        i18n.tsx._noteMoreMenu.addToClipFailed({ code: err.displayCode }),
        'error',
      )
    }
  }
}

async function createClipAndAdd() {
  commandStore.close()
  const name = await prompt({
    title: i18n.ts._noteMoreMenu.createClip,
    placeholder: i18n.ts._noteMoreMenu.clipNamePlaceholder,
    okLabel: i18n.ts._common.create,
  })
  if (!name) return
  try {
    const adapter = await getOrCreate(props.note._accountId)
    if (!adapter) throw new Error('account not found')
    const created = await adapter.api.createClip(name)
    await addToClip(created.id, created.name)
  } catch (e) {
    const err = AppError.from(e)
    console.error('[clip:create]', err.code, err.message)
    toast.show(
      i18n.tsx._noteMoreMenu.createClipFailed({ code: err.displayCode }),
      'error',
    )
  }
}

// 別のアカウントで… (#627)。ノートを表示しているアカウント以外の
// ログイン済みアカウントが候補。0 件ならメニュー項目自体を出さない。
// フロー: アカウント選択 → 操作選択 (リアクション / リノート / 引用) の
// 2 段 quickPick (children で階層化)。
const actAsCandidates = computed(() =>
  useAccountsStore().accounts.filter(
    (a) => a.hasToken && a.id !== props.note._accountId,
  ),
)

const actAsAccountLabel = computed(() => {
  const acc = actAsCandidates.value.find((a) => a.id === actAsAccountId.value)
  return acc ? getAccountLabel(acc) : ''
})

function actAsOperations(accountId: string) {
  if (variantHidden(accountId)) {
    return [
      {
        id: `${accountId}-hidden`,
        label: i18n.ts._noteMoreMenu.contentHiddenForAccount,
        icon: 'lock',
        action: () => commandStore.close(),
      },
    ]
  }
  const mine = variantReaction(accountId)
  return [
    mine
      ? {
          id: `${accountId}-unreact`,
          label: i18n.tsx._noteMoreMenu.unreactWith({ reaction: mine }),
          icon: 'mood-minus',
          action: () => {
            commandStore.close()
            emit('unreactAs', accountId)
          },
        }
      : {
          id: `${accountId}-react`,
          label: i18n.ts._common.react,
          icon: 'mood-plus',
          action: () => {
            commandStore.close()
            emit('reactAs', accountId)
          },
        },
    {
      id: `${accountId}-renote`,
      label: i18n.ts._common.renote,
      icon: 'repeat',
      action: () => {
        commandStore.close()
        emit('renoteAs', accountId)
      },
    },
    {
      id: `${accountId}-quote`,
      label: i18n.ts._common.quote,
      icon: 'quote',
      action: () => {
        commandStore.close()
        emit('quoteAs', accountId)
      },
    },
  ]
}

function openActAs() {
  // compact はコマンドパレットが無い (TitleBar ごと非表示) ので、共通の
  // アカウント選択シートで同じ 2 段選択を再現する。メニュー自身もシートなので、
  // 閉じ切ってから開く (dialog が重ならないように)
  if (isCompact.value) {
    close()
    setTimeout(() => {
      showActAs.value = true
    }, 200)
    return
  }
  close()
  commandStore.pushQuickPick({
    title: i18n.ts._noteMoreMenu.actAs,
    placeholder: i18n.ts._noteMoreMenu.selectAccountPlaceholder,
    items: actAsCandidates.value.map((acc) => ({
      id: acc.id,
      label: getAccountLabel(acc),
      icon: 'user',
      avatarUrl: proxyThumbUrl(getAccountAvatarUrl(acc), 18),
      children: () => actAsOperations(acc.id),
    })),
  })
  commandStore.open()
}

async function openClipQuickPick() {
  close()
  try {
    const adapter = await getOrCreate(props.note._accountId)
    if (!adapter) throw new Error('account not found')
    const clipList = await adapter.api.getClips()
    const items = [
      {
        id: 'create-new-clip',
        label: i18n.ts._noteMoreMenu.createClip,
        icon: 'plus',
        action: () => createClipAndAdd(),
      },
      ...clipList.map((clip) => ({
        id: `clip-${clip.id}`,
        label: clip.name,
        icon: 'paperclip',
        action: () => {
          commandStore.close()
          addToClip(clip.id, clip.name)
        },
      })),
    ]
    commandStore.pushQuickPick({
      title: i18n.ts._noteMoreMenu.addToClip,
      placeholder: i18n.ts._noteMoreMenu.selectClipPlaceholder,
      items,
    })
    commandStore.open()
  } catch (e) {
    const err = AppError.from(e)
    console.error('[clip:list]', err.code, err.message)
    toast.show(
      i18n.tsx._noteMoreMenu.fetchClipsFailed({ code: err.displayCode }),
      'error',
    )
  }
}

async function submitReport() {
  if (!reportComment.value.trim()) return
  try {
    const adapter = await getOrCreate(props.note._accountId)
    if (!adapter) return
    await adapter.api.reportUser(props.note.user.id, reportComment.value)
    toast.show(i18n.ts._common.reported)
    close()
  } catch (e) {
    const err = AppError.from(e)
    console.error('[user:report]', err.code, err.message)
    toast.show(
      i18n.tsx._common.reportFailed({ code: err.displayCode }),
      'error',
    )
  }
}

defineExpose({ open })
</script>

<template>
  <PopupMenu ref="popupMenuRef" @closed="resetSubViews">
    <div :key="view.displayed.value" :class="view.leaving.value ? 'nd-view-leave' : 'nd-view-enter'">
    <!-- Delete confirm -->
    <template v-if="view.displayed.value === 'deleteConfirm'">
      <div class="_popupConfirmText">{{ i18n.ts._noteMoreMenu.confirmDelete }}</div>
      <button class="_popupItem _popupItemDanger" @click="emit('delete', note); close()">
        <i class="ti ti-trash" />
        {{ i18n.ts._common.delete }}
      </button>
      <button class="_popupItem" @click="backToMain">
        <i class="ti ti-x" />
        {{ i18n.ts._common.cancel }}
      </button>
    </template>

    <!-- Delete and edit confirm -->
    <template v-else-if="view.displayed.value === 'deleteAndEditConfirm'">
      <div class="_popupConfirmText">{{ i18n.ts._noteMoreMenu.confirmDeleteAndEdit }}</div>
      <button class="_popupItem _popupItemDanger" @click="emit('deleteAndEdit', note); close()">
        <i class="ti ti-trash" />
        {{ i18n.ts._noteMoreMenu.deleteAndEdit }}
      </button>
      <button class="_popupItem" @click="backToMain">
        <i class="ti ti-x" />
        {{ i18n.ts._common.cancel }}
      </button>
    </template>



    <!-- Report form -->
    <template v-else-if="view.displayed.value === 'reportForm'">
      <div class="_popupConfirmText">{{ i18n.tsx._common.reportUser({ username: note.user.username }) }}</div>
      <div class="_popupReportInputWrap">
        <textarea
          v-model="reportComment"
          class="_popupReportInput"
          :placeholder="i18n.ts._common.reportReasonPlaceholder"
          rows="3"
        />
      </div>
      <button
        class="_popupItem _popupItemDanger"
        :disabled="!reportComment.trim()"
        @click="submitReport"
      >
        <i class="ti ti-alert-triangle" />
        {{ i18n.ts._common.send }}
      </button>
      <button class="_popupItem" @click="backToMain">
        <i class="ti ti-x" />
        {{ i18n.ts._common.cancel }}
      </button>
    </template>

    <!-- Main menu -->
    <template v-else>
      <button
        v-if="!isGuest"
        :class="['_popupItem', localIsFavorited && '_popupItemActive']"
        @click="canInteract ? (localIsFavorited = !localIsFavorited, emit('bookmark', note), close()) : (showLoginPrompt(), close())"
      >
        <i class="ti ti-star" />
        {{ localIsFavorited ? i18n.ts._noteMoreMenu.unfavorite : i18n.ts._noteMoreMenu.favorite }}
      </button>
      <button v-if="!isGuest" class="_popupItem" @click="canInteract ? openClipQuickPick() : (showLoginPrompt(), close())">
        <i class="ti ti-paperclip" />
        {{ i18n.ts._noteMoreMenu.addToClip }}
      </button>
      <button v-if="actAsCandidates.length > 0" class="_popupItem" @click="openActAs">
        <i class="ti ti-users" />
        {{ i18n.ts._noteMoreMenu.actAs }}
      </button>
      <button v-if="isWindowExposed('note-inspector')" class="_popupItem" @click="openInspector">
        <i class="ti ti-code" />
        {{ i18n.ts._noteMoreMenu.showRawJson }}
      </button>
      <div class="_popupDivider" />
      <button v-if="note.text" class="_popupItem" @click="copyAndClose(note.text!)">
        <i class="ti ti-copy" />
        {{ i18n.ts._noteMoreMenu.copyContent }}
      </button>
      <button v-if="translatorAvailable && note.text" class="_popupItem" @click="emit('translate', note); close()">
        <i class="ti ti-language-hiragana" />
        {{ i18n.ts._noteMoreMenu.translate }}
      </button>
      <button class="_popupItem" @click="copyAndClose(noteWebUrl)">
        <i class="ti ti-link" />
        {{ i18n.ts._noteMoreMenu.copyLink }}
      </button>
      <button v-if="canShare" class="_popupItem" @click="shareNote">
        <i class="ti ti-share" />
        {{ i18n.ts._noteMoreMenu.share }}
      </button>
      <template v-if="noteActions.length > 0">
        <div class="_popupDivider" />
        <button
          v-for="action in noteActions"
          :key="action.pluginInstallId + action.title"
          class="_popupItem"
          @click="withPluginAccountContext(action.pluginInstallId, note._accountId, () => action.handler(note), 'ui'); close()"
        >
          <i class="ti ti-plug" />
          {{ action.title }}
        </button>
      </template>
      <template v-if="isOwnNote">
        <div class="_popupDivider" />
        <button
          :class="['_popupItem', localIsPinned && '_popupItemActive']"
          @click="localIsPinned = !localIsPinned; emit('pin', note); close()"
        >
          <i :class="localIsPinned ? 'ti ti-pinned-off' : 'ti ti-pin'" />
          {{ localIsPinned ? i18n.ts._noteMoreMenu.unpin : i18n.ts._noteMoreMenu.pin }}
        </button>
        <!--
          「編集」は出さない (#954)。本家 Misskey にノートを更新する API は無く、
          NoteDeck が呼んでいるのはフォークが独自に生やしたエンドポイントのため、
          本家サーバーでは押すと必ず失敗する。対応可否の判定方法とフォークの実地
          確認が済むまでは項目自体を出さない。下の「削除して編集」は全サーバーで
          機能するので、投稿を直す手段は残る。emit('edit') の配線は判定を入れて
          復活させるときのために残してある。
        -->
        <button class="_popupItem" @click="showDeleteAndEditConfirm = true">
          <i class="ti ti-eraser" />
          {{ i18n.ts._noteMoreMenu.deleteAndEdit }}
        </button>
        <button class="_popupItem _popupItemDanger" @click="showDeleteConfirm = true">
          <i class="ti ti-trash" />
          {{ i18n.ts._common.delete }}
        </button>
      </template>
      <template v-if="!isOwnNote && !isGuest">
        <div class="_popupDivider" />
        <button class="_popupItem _popupItemDanger" @click="canInteract ? (showReportForm = true) : (showLoginPrompt(), close())">
          <i class="ti ti-alert-triangle" />
          {{ i18n.ts._common.report }}
        </button>
      </template>
    </template>
    </div>
  </PopupMenu>

  <!-- 別のアカウントで… (compact のみ): アカウント選択 → 操作選択の 2 段 -->
  <AccountPickerSheet
    :show="showActAs"
    :accounts="actAsCandidates"
    :title="actAsAccountId ? actAsAccountLabel : i18n.ts._noteMoreMenu.actAs"
    :description="actAsAccountId ? undefined : i18n.ts._noteMoreMenu.actAsDescription"
    :stage="actAsAccountId ? 'detail' : 'accounts'"
    has-next
    @select="actAsAccountId = $event"
    @close="closeActAs"
  >
    <template #detail>
      <!-- 非公開 variant は desktop の actAsOperations と同じく全操作を出さない -->
      <div v-if="actAsDetailId && variantHidden(actAsDetailId)" class="_popupItem" aria-disabled="true" style="opacity: 0.6; cursor: default">
        <i class="ti ti-lock" />
        {{ i18n.ts._noteMoreMenu.contentHiddenForAccount }}
      </div>
      <template v-else>
        <button v-if="actAsDetailId && variantReaction(actAsDetailId)" class="_popupItem" @click="actAs('unreactAs')">
          <i class="ti ti-mood-minus" />
          {{ i18n.tsx._noteMoreMenu.unreactWith({ reaction: variantReaction(actAsDetailId) ?? '' }) }}
        </button>
        <button v-else class="_popupItem" @click="actAs('reactAs')">
          <i class="ti ti-mood-plus" />
          {{ i18n.ts._common.react }}
        </button>
        <button class="_popupItem" @click="actAs('renoteAs')">
          <i class="ti ti-repeat" />
          {{ i18n.ts._common.renote }}
        </button>
        <button class="_popupItem" @click="actAs('quoteAs')">
          <i class="ti ti-quote" />
          {{ i18n.ts._common.quote }}
        </button>
      </template>
      <button class="_popupItem" @click="actAsAccountId = null">
        <i class="ti ti-arrow-left" />
        {{ i18n.ts._common.back }}
      </button>
    </template>
  </AccountPickerSheet>
</template>
