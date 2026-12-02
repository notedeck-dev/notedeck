<script setup lang="ts">
import { defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import type { NoteReaction } from '@/adapters/types'
import { useEmojiMute } from '@/composables/useEmojiMute'
import { useHoverPopupLeaving } from '@/composables/useHoverPopup'
import { useMultiAccountAdapters } from '@/composables/useMultiAccountAdapters'
import { useNativePopover } from '@/composables/useNativePopover'
import { useNavigation } from '@/composables/useNavigation'
import { useVaporTransition } from '@/composables/useVaporTransition'
import { i18n } from '@/i18n'
import { normalizeEmojiMuteKey } from '@/services/emojiMute'
import { AppError } from '@/utils/errors'
import { proxyEmojiUrl } from '@/utils/mediaProxy'
import { extractColumnThemeVars } from '@/utils/themeVars'
import LoadingSpinner from './LoadingSpinner.vue'
import MkAvatar from './MkAvatar.vue'
import MkEmoji from './MkEmoji.vue'
import MkMfm from './MkMfm.vue'

const MkUserPopup = defineAsyncComponent(() => import('./MkUserPopup.vue'))

const PREVIEW_LIMIT = 10

const props = defineProps<{
  noteId: string
  accountId: string
  serverHost: string
  reaction: string
  reactionUrl: string | null
  totalCount: number
  x: number
  y: number
}>()

const { forView } = useMultiAccountAdapters()

const emit = defineEmits<{
  close: []
  openModal: [reaction: string]
}>()

const { navigateToUser } = useNavigation()
const { isEmojiMuted, toggleEmojiMuteWithConfirm } = useEmojiMute()
const isLeaving = useHoverPopupLeaving()

// プレビュー内の軽量アクション (#612)。hover popup と右クリックメニューが
// 重なるため、メニューは廃止してここに統合した
const copiedCode = ref(false)
async function copyReactionCode() {
  try {
    await navigator.clipboard.writeText(normalizeEmojiMuteKey(props.reaction))
  } catch {
    return // 権限拒否時に「コピーしました」と偽らない
  }
  copiedCode.value = true
  setTimeout(() => {
    copiedCode.value = false
  }, 1500)
}

function toggleMute() {
  emit('close')
  toggleEmojiMuteWithConfirm(props.reaction, props.reactionUrl)
}

const reactions = ref<NoteReaction[]>([])
const isLoading = ref(true)
const error = ref<AppError | null>(null)

// User hover popup
const showUserPopup = ref(false)
const userPopupUserId = ref('')
const userPopupPos = ref({ x: 0, y: 0 })
const userPopupTheme = ref<Record<string, string>>({})
let hoverTimer: ReturnType<typeof setTimeout> | null = null
// 退場は _popup.scss の hoverLeave (--nd-duration-base) と同じ時間
const userPopupTr = useVaporTransition(showUserPopup, { leaveDuration: 150 })

async function fetchReactions() {
  isLoading.value = true
  reactions.value = []
  error.value = null
  try {
    const adapter = await forView(props.accountId)
    if (!adapter) return
    reactions.value = await adapter.api.getNoteReactions(
      props.noteId,
      props.reaction,
      PREVIEW_LIMIT,
    )
  } catch (e) {
    error.value = AppError.from(e)
  } finally {
    isLoading.value = false
  }
}

watch(() => props.reaction, fetchReactions, { immediate: true })

function handleMouseLeave() {
  if (showUserPopup.value) return
  emit('close')
}

function onUserClick(userId: string) {
  emit('close')
  navigateToUser(props.accountId, userId)
}

function onUserMouseEnter(e: MouseEvent, userId: string) {
  if (hoverTimer) {
    clearTimeout(hoverTimer)
    hoverTimer = null
  }

  const el = e.currentTarget as HTMLElement
  const rect = el.getBoundingClientRect()
  userPopupPos.value = { x: rect.right + 8, y: rect.top }
  userPopupUserId.value = userId

  userPopupTheme.value = extractColumnThemeVars(el)

  if (showUserPopup.value) return

  hoverTimer = setTimeout(() => {
    showUserPopup.value = true
  }, 400)
}

function onUserMouseLeave() {
  if (hoverTimer) {
    clearTimeout(hoverTimer)
    hoverTimer = null
  }
}

function closeUserPopup() {
  showUserPopup.value = false
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
}
const userPopupPopoverRef = ref<HTMLElement | null>(null)
useNativePopover(userPopupPopoverRef, userPopupTr.visible, {
  leaveDuration: 0,
})

onMounted(() => document.addEventListener('keydown', onKeydown))
onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
  if (hoverTimer) clearTimeout(hoverTimer)
})
</script>

<template>
  <div
    :class="[$style.root, isLeaving ? $style.hoverLeave : $style.hoverEnter]"
    class="_popup reaction-users-popup"
    :style="{ left: `${x}px`, top: `${y}px` }"
    @mouseleave="handleMouseLeave"
  >
    <template v-if="!isLoading || reactions.length > 0">
      <!-- Left: reaction icon -->
      <div :class="$style.reaction">
        <!-- バッジ側から入ったマウスの導線を短くするため絵文字より左に置く -->
        <div :class="$style.reactionActions">
          <button
            class="_button"
            :class="$style.actionBtn"
            :data-tooltip="copiedCode ? i18n.ts._common.copiedToClipboard : i18n.ts._common.copyCode"
            :aria-label="copiedCode ? i18n.ts._common.copiedToClipboard : i18n.ts._common.copyCode"
            @click.stop="copyReactionCode"
          >
            <i :class="copiedCode ? 'ti ti-check' : 'ti ti-copy'" />
          </button>
          <button
            class="_button"
            :class="$style.actionBtn"
            :data-tooltip="isEmojiMuted(reaction) ? i18n.ts._common.unmute : i18n.ts._mkReactionUsersPopup.muteEmoji"
            :aria-label="isEmojiMuted(reaction) ? i18n.ts._common.unmute : i18n.ts._mkReactionUsersPopup.muteEmoji"
            @click.stop="toggleMute"
          >
            <i :class="isEmojiMuted(reaction) ? 'ti ti-mood-smile' : 'ti ti-mood-off'" />
          </button>
        </div>
        <span
          v-if="isEmojiMuted(reaction)"
          class="_emojiMuted"
          :class="$style.reactionIcon"
          role="img"
          :aria-label="reaction"
          :title="i18n.tsx._common.mutedEmoji({ emoji: reaction })"
        />
        <img
          v-else-if="reactionUrl"
          :src="proxyEmojiUrl(reactionUrl)"
          :alt="reaction"
          :class="$style.reactionIcon"
          decoding="async"
          loading="lazy"
        />
        <MkEmoji v-else :emoji="reaction" :class="$style.reactionIcon" />
      </div>

      <!-- Right: user list (original style) -->
      <div :class="$style.users">
        <div v-if="error" :class="$style.fetchError">{{ i18n.tsx._mkReactionUsersPopup.fetchFailed({ hint: error.hint }) }}</div>
        <button
          v-for="r in reactions"
          :key="r.id"
          :class="$style.userRow"
          @click.stop="onUserClick(r.user.id)"
          @mouseenter="onUserMouseEnter($event, r.user.id)"
          @mouseleave="onUserMouseLeave"
        >
          <MkAvatar
            :avatar-url="r.user.avatarUrl"
            :size="24"
            :is-cat="r.user.isCat"
            :alt="r.user.username"
            :class="$style.avatar"
          />
          <div :class="$style.userInfo">
            <span :class="$style.userName">
              <MkMfm v-if="r.user.name" :text="r.user.name" :emojis="r.user.emojis" :server-host="serverHost" plain />
              <template v-else>{{ r.user.username }}</template>
            </span>
            <span :class="$style.userHandle">@{{ r.user.username }}</span>
          </div>
        </button>
        <button
          v-if="totalCount > PREVIEW_LIMIT"
          :class="$style.more"
          @click.stop="emit('openModal', reaction)"
        >
          +{{ totalCount - reactions.length }}
        </button>
      </div>
    </template>
    <div v-else :class="$style.loading"><LoadingSpinner :size="20" /></div>
  </div>

  <div v-if="userPopupTr.visible.value" ref="userPopupPopoverRef" popover="manual" :style="userPopupTheme">
    <MkUserPopup
      :key="userPopupUserId"
      :user-id="userPopupUserId"
      :account-id="accountId"
      :x="userPopupPos.x"
      :y="userPopupPos.y"
      :leaving="userPopupTr.leaving.value"
      @close="closeUserPopup"
    />
  </div>
</template>

<style lang="scss" module>
@use '@/styles/popup';

.root {
  position: fixed;
  z-index: calc(var(--nd-z-popup) + 1);
  display: flex;
  align-items: stretch;
  max-width: 340px;
  padding: 8px 0 8px 12px;
  pointer-events: auto;
  /* _popup の contain: paint は要素境界外の paint と pointer hit を切るため、
     アクションボタンのツールチップが popup 内で途切れ、下の ::before ブリッジも
     効かなくなる。DeckWindow と同じく layout のみに留める (#914) */
  contain: layout style;

  /* Bridge to catch the mouse in the gap between badge and tooltip */
  &::before {
    content: '';
    position: absolute;
    top: -8px;
    left: 0;
    right: 0;
    height: 8px;
  }
}

.loading {
  padding: 4px 12px 4px 0;
}

.reaction {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding-right: 10px;
  margin-right: 2px;
  border-right: 1px solid var(--nd-divider);
  flex-shrink: 0;
}

.reactionActions {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.actionBtn {
  position: relative;
  padding: 4px 6px;
  border-radius: var(--nd-radius-sm);
  font-size: var(--nd-font-body);
  opacity: 0.55;
  transition: opacity var(--nd-duration-base), background var(--nd-duration-base);

  &:hover {
    opacity: 1;
    background: var(--nd-buttonHoverBg);
  }

  /* ネイティブ title は popover の top-layer に潜るため、popup 内で描く。
     中央揃えだと最左カラムで画面外にはみ出すのでボタン左端に寄せ、
     右隣のユーザー一覧の上に重ねる */
  &::after {
    content: attr(data-tooltip);
    position: absolute;
    z-index: 1;
    bottom: calc(100% + 6px);
    left: 0;
    padding: 4px 8px;
    border-radius: var(--nd-radius-sm);
    background: var(--nd-bg);
    box-shadow: var(--nd-shadow-m);
    color: var(--nd-fg);
    font-size: 0.75rem;
    white-space: nowrap;
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--nd-duration-base);
  }

  &:hover::after {
    opacity: 1;
  }
}

.reactionIcon {
  height: 32px;
  width: auto;
  max-width: 120px;
  object-fit: contain;
}

.users {
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-height: 96px;
  overflow-y: auto;
  scrollbar-width: thin;
}

.userRow {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 12px;
  width: 100%;
  border: none;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background var(--nd-duration-base);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }
}

.avatar {
  flex-shrink: 0;
}

.userInfo {
  min-width: 0;
  overflow: hidden;
}

.userName {
  font-size: var(--nd-font-md);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fgHighlighted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  display: block;
}

.userHandle {
  font-size: var(--nd-font-xs);
  opacity: 0.6;
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fetchError {
  padding: 4px 12px 4px 0;
  opacity: 0.6;
}

.more {
  padding: 4px 12px;
  border: none;
  background: none;
  color: var(--nd-accentText);
  font-size: var(--nd-font-md);
  font-weight: var(--nd-weight-bold);
  cursor: pointer;
  text-align: left;
  flex-shrink: 0;
  transition: opacity var(--nd-duration-base);

  &:hover {
    opacity: 0.7;
  }
}


</style>
