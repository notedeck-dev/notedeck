<script setup lang="ts">
import { computed, defineAsyncComponent, ref, useTemplateRef } from 'vue'
import type { ChatMessage, NormalizedUser } from '@/adapters/types'
import MkAvatar from '@/components/common/MkAvatar.vue'
import MkChatMessageMoreMenu from '@/components/common/MkChatMessageMoreMenu.vue'
import MkEmoji from '@/components/common/MkEmoji.vue'
import MkMfm from '@/components/common/MkMfm.vue'
import MkUrlPreview from '@/components/common/MkUrlPreview.vue'
import { useEmojiResolver } from '@/composables/useEmojiResolver'
import { USER_POPUP_HOVER, useHoverPopup } from '@/composables/useHoverPopup'
import { useMultiAccountAdapters } from '@/composables/useMultiAccountAdapters'
import { useNavigation } from '@/composables/useNavigation'
import { provideNoteAccountId } from '@/composables/useNoteContext'
import { usePortal } from '@/composables/usePortal'
import { i18n } from '@/i18n'
import { extractUrlFromMfm } from '@/services/extractUrlFromMfm'
import { proxyEmojiUrl, proxyThumbUrl } from '@/utils/mediaProxy'
import { parseMfm } from '@/utils/mfm'

const MkUserPopup = defineAsyncComponent(() => import('./MkUserPopup.vue'))
const MkMediaLightbox = defineAsyncComponent(
  () => import('./MkMediaLightbox.vue'),
)

const props = defineProps<{
  message: ChatMessage
  myUserId?: string
  accountId?: string
  serverHost?: string
  myAvatarUrl?: string
  otherAvatarUrl?: string
  /** ルームでは送り主が複数いるので、相手側の吹き出しの上に名前を出す */
  showSenderName?: boolean
}>()

if (props.accountId) provideNoteAccountId(props.accountId)

const emit = defineEmits<{
  react: [messageId: string, reaction: string]
  unreact: [messageId: string, reaction: string]
  delete: [messageId: string]
}>()

const moreMenuRef = ref<InstanceType<typeof MkChatMessageMoreMenu> | null>(null)

const { reactionUrl } = useEmojiResolver()
const { navigateToUser } = useNavigation()

function onAvatarClick(e: MouseEvent) {
  e.stopPropagation()
  if (!props.accountId) return
  navigateToUser(props.accountId, props.message.fromUserId)
}

const AVATAR_ERROR = '/avatar-error.svg'

const isMine = computed(
  () => props.myUserId && props.message.fromUserId === props.myUserId,
)

const displayUser = computed(() => {
  const u = props.message.fromUser
  if (!u) return null
  return {
    avatarUrl: u.avatarUrl ?? null,
    avatarDecorations: u.avatarDecorations ?? [],
    isCat: u.isCat,
  }
})

const senderName = computed(() => {
  if (!props.showSenderName || isMine.value) return null
  const u = props.message.fromUser
  if (!u) return null
  return { text: u.name || u.username, hasName: !!u.name, emojis: u.emojis }
})

const timeStr = computed(() => {
  const d = new Date(props.message.createdAt)
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
})

const lightboxOpen = ref(false)

// 本家 (XMessage.vue) と同じく、リアクションは 1 件 = 1 人ぶんのピルで並べる
const reactionRecords = computed(() =>
  (props.message.reactions ?? []).map((r, i) => {
    if (r.user) {
      return {
        key: `${r.reaction}:${r.user.id}`,
        reaction: r.reaction,
        userName: r.user.name || r.user.username,
        avatarUrl: r.user.avatarUrl,
        isMe: r.user.id === props.myUserId,
      }
    }
    // 1on1 (packMessageLiteFor1on1) はリアクションから reactor を削除する。
    // Misskey 本家 (room.vue normalizeMessage) と同じく、メッセージ送信者から
    // 逆算する: 自分のメッセージへのリアクション = 相手、相手のメッセージ = 自分。
    // (自分のメッセージに自分でリアクションした場合は相手扱いになる本家と同じ制約)
    return {
      key: `${r.reaction}:${i}`,
      reaction: r.reaction,
      userName: '',
      avatarUrl: isMine.value ? props.otherAvatarUrl : props.myAvatarUrl,
      isMe: !isMine.value,
    }
  }),
)

/** 本文の URL (本家と同じく吹き出しの下にプレビューを出す) */
const urls = computed(() =>
  props.message.text ? extractUrlFromMfm(parseMfm(props.message.text)) : [],
)

function getReactionImageUrl(reaction: string): string | null {
  if (!props.serverHost) return null
  return reactionUrl(reaction, {}, {}, props.serverHost)
}

function onReactionAvatarError(e: Event) {
  const img = e.target as HTMLImageElement
  if (!img.src.endsWith(AVATAR_ERROR)) {
    img.src = AVATAR_ERROR
  }
}

function handleReactionClick(reaction: string, isMe: boolean) {
  // 自分のメッセージに付いたリアクションは必ず他人のもの。本家 ChatService.react
  // が fromUserId === userId で throw するため、押しても付け外しはできない。
  if (isMine.value) return
  if (isMe) {
    emit('unreact', props.message.id, reaction)
  } else if (
    !reactionRecords.value.some((r) => r.isMe && r.reaction === reaction)
  ) {
    emit('react', props.message.id, reaction)
  }
}

// User hover popup for mentions
const mentionPopup = useHoverPopup(USER_POPUP_HOVER)
const { getOrCreate } = useMultiAccountAdapters()
const mentionUserId = ref('')
let mentionHovering = false

async function onMentionHover(
  e: MouseEvent,
  username: string,
  host: string | null,
) {
  if (!props.accountId) return
  mentionHovering = true
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  try {
    const adapter = await getOrCreate(props.accountId)
    if (!adapter) return
    const user = await adapter.api.lookupUser(username, host)
    if (!mentionHovering) return
    mentionUserId.value = user.id
    mentionPopup.show({ x: rect.right + 8, y: rect.top })
  } catch {
    // lookup failed — don't show popup
  }
}

function onMentionLeave() {
  mentionHovering = false
  mentionPopup.hide()
}

function closeMentionPopup() {
  mentionPopup.forceClose()
}

const mentionPortalRef = useTemplateRef<HTMLElement>('mentionPortalRef')
usePortal(mentionPortalRef)
</script>

<template>
  <div :class="[$style.chatMsg, { [$style.mine]: isMine }]">
    <MkAvatar
      v-if="displayUser"
      :class="$style.chatAvatar"
      :avatar-url="displayUser.avatarUrl"
      :decorations="displayUser.avatarDecorations"
      :size="50"
      :is-cat="displayUser.isCat"
      @click="onAvatarClick"
    />
    <div :class="[$style.chatBody, { [$style.fullWidth]: message.file }]">
      <div :class="$style.chatSender">
        <template v-if="senderName">
          <MkMfm
            v-if="senderName.hasName"
            :text="senderName.text"
            :emojis="senderName.emojis"
            :server-host="serverHost"
            plain
          />
          <template v-else>{{ senderName.text }}</template>
        </template>
      </div>
      <!-- 本家 MkFukidashi と同じ、上の角にしっぽの付いた吹き出し -->
      <div
        :class="$style.fukidashi"
        @contextmenu.prevent.stop="moreMenuRef?.open($event)"
      >
        <div :class="$style.fukidashiBg">
          <svg :class="$style.fukidashiTail" viewBox="0 0 14.597 14.58" aria-hidden="true">
            <g transform="translate(-173.71 -87.184)">
              <path d="m188.19 87.657c-1.469 2.3218-3.9315 3.8312-6.667 4.0865-2.2309-1.7379-4.9781-2.6816-7.8061-2.6815h-5.1e-4v12.702h12.702v-5.1e-4c2e-5 -1.9998-0.47213-3.9713-1.378-5.754 2.0709-1.6834 3.2732-4.2102 3.273-6.8791-6e-5 -0.49375-0.0413-0.98662-0.1235-1.4735z" fill-rule="evenodd" />
            </g>
          </svg>
          <div :class="$style.fukidashiContent">
            <div v-if="message.text" :class="$style.chatText">
              <MkMfm :text="message.text" :server-host="serverHost" @mention-hover="onMentionHover" @mention-leave="onMentionLeave" />
            </div>
            <div v-if="message.file" :class="$style.chatFile">
              <img
                v-if="message.file.type.startsWith('image/')"
                :src="message.file.thumbnailUrl || message.file.url"
                :class="$style.chatImage"
                loading="lazy"
                role="button"
                tabindex="0"
                :alt="message.file.name"
                @click="lightboxOpen = true"
                @keydown.enter="lightboxOpen = true"
                @keydown.space.prevent="lightboxOpen = true"
              />
              <a v-else :href="message.file.url" target="_blank" rel="noopener">
                {{ message.file.name }}
              </a>
            </div>
          </div>
        </div>
      </div>
      <MkUrlPreview v-for="url in urls" :key="url" :class="$style.chatUrlPreview" :url="url" />
      <div :class="$style.chatMeta">
        <button
          :class="$style.chatMoreBtn"
          :title="i18n.ts._common.menu"
          @click.stop="moreMenuRef?.open($event)"
        >
          <i class="ti ti-dots-circle-horizontal" />
        </button>
        <span :class="$style.chatTime">{{ timeStr }}</span>
      </div>

      <!-- Reactions -->
      <div v-if="reactionRecords.length > 0" :class="$style.chatReactions">
        <button
          v-for="r in reactionRecords"
          :key="r.key"
          :class="[$style.chatReactionPill, { [$style.reacted]: r.isMe }]"
          :title="r.userName || undefined"
          :disabled="!!isMine"
          @click="handleReactionClick(r.reaction, r.isMe)"
        >
          <img
            v-if="r.avatarUrl"
            :src="proxyThumbUrl(r.avatarUrl, 24)"
            :class="$style.reactionAvatar"
            alt=""
            decoding="async"
            loading="lazy"
            @error="onReactionAvatarError"
          />
          <img
            v-if="getReactionImageUrl(r.reaction)"
            :src="proxyEmojiUrl(getReactionImageUrl(r.reaction)!)"
            :alt="r.reaction"
            :class="$style.reactionEmojiImg"
            decoding="async"
            loading="lazy"
          />
          <span v-else :class="$style.reactionEmojiText"><MkEmoji :emoji="r.reaction" /></span>
        </button>
      </div>
    </div>
  </div>

  <MkChatMessageMoreMenu
    ref="moreMenuRef"
    :message="message"
    :is-mine="!!isMine"
    :account-id="accountId"
    @react="emit('react', $event, '')"
    @delete="emit('delete', $event)"
  />

  <div v-if="mentionPopup.isVisible.value && mentionUserId" ref="mentionPortalRef">
    <MkUserPopup
      :user-id="mentionUserId"
      :account-id="accountId!"
      :x="mentionPopup.position.value.x"
      :y="mentionPopup.position.value.y"
      @close="closeMentionPopup"
    />
  </div>

  <MkMediaLightbox
    v-if="lightboxOpen && message.file"
    :files="[message.file]"
    :initial-index="0"
    @close="lightboxOpen = false"
  />
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;

// 見た目と寸法は本家 (pages/chat/XMessage.vue と MkFukidashi.vue) に揃える。
// カラムが 450px 以下なら小さい段 (アバター 42px・自分のアバターは隠す・吹き出しの
// 余白を詰める)、それより広ければアバター 50px の大きい段 (#1207)。DeckColumn が
// container-type: inline-size を持つので、カラムの幅で切り替わる。
// 本家は小さい段で本文を 90% に縮めるが、読みにくくなるので合わせない (#1207)
.chatMsg {
  position: relative;
  display: flex;
  padding: 0 12px;

  &.mine {
    flex-direction: row-reverse;
    text-align: right;

    .chatMeta {
      flex-direction: row-reverse;
    }

    .chatReactions {
      justify-content: flex-end;
    }
  }
}

// MkAvatar 側の幅指定 (--avatar-size) より強くするため 2 クラスで当てる
.chatMsg .chatAvatar {
  width: 50px;
  height: 50px;
  flex-shrink: 0;
  cursor: pointer;
}

.chatBody {
  min-width: 0;
  margin: 0 12px;

  &.fullWidth {
    width: 100%;
  }
}

.chatSender {
  // 吹き出しの位置調整も兼ねる (本家と同じ)
  min-height: 4px;
  font-size: 80%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fukidashi {
  --fukidashi-radius: var(--nd-radius);
  --fukidashi-bg: var(--nd-panel);

  position: relative;
  display: inline-block;
  max-width: 100%;
  min-height: calc(var(--fukidashi-radius) * 2);
  padding-top: calc(var(--fukidashi-radius) * 0.13);
  padding-left: calc(var(--fukidashi-radius) * 0.13);
  text-align: left;
}

.mine .fukidashi {
  --fukidashi-bg: color-mix(in srgb, var(--nd-accent), var(--nd-panel) 85%);

  padding-left: 0;
  padding-right: calc(var(--fukidashi-radius) * 0.13);
}

.fullWidth .fukidashi {
  width: 100%;
}

.fukidashiBg {
  width: 100%;
  height: 100%;
  background: var(--fukidashi-bg);
  border-radius: var(--fukidashi-radius);
}

.fukidashiTail {
  position: absolute;
  top: 0;
  left: 0;
  display: block;
  width: calc(var(--fukidashi-radius) * 1.13);
  height: auto;
  fill: var(--fukidashi-bg);
  transform: rotateY(180deg);
}

.mine .fukidashiTail {
  left: auto;
  right: 0;
  transform: none;
}

.fukidashiContent {
  position: relative;
  padding: 10px 14px;
  line-height: 1.5;
  overflow-wrap: break-word;
  word-break: break-word;
  /* $[position] / $[scale] などで本文の外へ出た MFM を切る (本家と同じ)。切らないと
     スクロール領域が横に広がる。ノートは contain: content で切れている */
  overflow: clip;
}

.chatText {
  white-space: pre-wrap;
}

.chatText + .chatFile {
  margin-top: 4px;
}

.chatImage {
  max-width: 100%;
  max-height: 200px;
  border-radius: var(--nd-radius-md);
  object-fit: contain;
  cursor: pointer;
}

.chatUrlPreview {
  margin: 8px 0;
  text-align: left;
}

.chatMeta {
  display: flex;
  align-items: center;
  gap: 0.5em;
  margin-top: 4px;
  font-size: 75%;
}

.chatTime {
  opacity: 0.5;
}

// 本家の _textButton と同じ、面を持たない文字色のボタン
.chatMoreBtn {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  background: none;
  color: currentColor;
  font-size: inherit;
  cursor: pointer;

  &:hover {
    color: var(--nd-accentText);
  }

  @include touch-target(16px, 6px);
}

/* Reactions */
.chatReactions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.chatReactionPill {
  display: flex;
  align-items: center;
  padding: 8px;
  border: solid 1px var(--nd-divider);
  border-radius: var(--nd-radius-full);
  background: none;
  color: var(--nd-fg);
  cursor: pointer;

  /* 自分のメッセージのリアクションは付け外しできないので押せる見た目にしない */
  &:disabled {
    cursor: default;
  }

  &.reacted {
    border-color: var(--nd-accent);
  }
}

.reactionAvatar {
  width: 24px;
  height: 24px;
  margin-right: 8px;
  border-radius: 50%;
  object-fit: cover;
  flex-shrink: 0;
}

.reactionEmojiImg {
  width: 24px;
  height: 24px;
  object-fit: contain;
  flex-shrink: 0;
}

.reactionEmojiText {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  /* MkEmoji は 1.25em の高さで描くので、24px の枠に収まる大きさにする */
  font-size: 19.2px;
  line-height: 1;
}

@container (max-width: 450px) {
  .chatMsg.mine .chatAvatar {
    display: none;
  }

  .chatMsg .chatAvatar {
    width: 42px;
    height: 42px;
  }

  .fukidashiContent {
    padding: 8px 12px;
  }
}
</style>
