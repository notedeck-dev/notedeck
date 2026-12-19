<script setup lang="ts">
/**
 * ルームの「メンバー」タブ (本家 pages/chat/room.members.vue)。
 * オーナー・参加者を並べ、オーナーには招待の操作と送った招待の一覧を出す。
 */
import { computed, nextTick, onMounted, ref } from 'vue'
import type {
  AvatarDecoration,
  ChatApi,
  ChatRoomDetail,
  ChatRoomInvitation,
  ChatRoomMembership,
  NormalizedUser,
} from '@/adapters/types'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import LoadingSpinner from '@/components/common/LoadingSpinner.vue'
import MkUserListItem from '@/components/common/MkUserListItem.vue'
import { useUserSearch } from '@/composables/useUserSearch'
import { i18n } from '@/i18n'
import { useToast } from '@/stores/toast'
import { AppError } from '@/utils/errors'

const props = defineProps<{
  room: ChatRoomDetail
  accountId: string
  serverHost: string | null
  myUserId: string | undefined
  resolveApi: (accountId: string) => Promise<ChatApi>
}>()

type RoomUser = NonNullable<ChatRoomDetail['owner']>
/** Rust 生成の型 (任意項目が null / Partial) を一覧の行が受ける形に直す */
function listUser(u: RoomUser) {
  return {
    ...u,
    emojis: u.emojis as Record<string, string> | undefined,
    avatarDecorations: u.avatarDecorations as AvatarDecoration[] | undefined,
  }
}

const toast = useToast()
const isOwner = computed(() => props.room.ownerId === props.myUserId)

const memberships = ref<ChatRoomMembership[]>([])
const invitations = ref<ChatRoomInvitation[]>([])
const loading = ref(true)
const error = ref<AppError | null>(null)

async function load() {
  loading.value = true
  error.value = null
  try {
    const api = await props.resolveApi(props.accountId)
    memberships.value = await api.getChatRoomMembers(props.room.id)
    if (isOwner.value) {
      invitations.value = await api.getChatRoomInvitationsOutbox(props.room.id)
    }
  } catch (e) {
    error.value = AppError.from(e)
  } finally {
    loading.value = false
  }
}
onMounted(load)

// --- 招待する相手を選ぶ (本家の selectUser: 自分以外の同じサーバーのユーザー) ---
const inviting = ref(false)
const inviteInputRef = ref<HTMLInputElement | null>(null)
async function openInvite() {
  inviting.value = true
  await nextTick()
  inviteInputRef.value?.focus()
}
const {
  query: inviteQuery,
  results: inviteResults,
  searching: inviteSearching,
} = useUserSearch(() => props.accountId)
const inviteCandidates = computed(() => {
  const taken = new Set([
    props.room.ownerId,
    ...memberships.value.map((m) => m.user?.id),
    ...invitations.value.map((i) => i.user?.id),
  ])
  return inviteResults.value.filter((u) => !u.host && !taken.has(u.id))
})

async function invite(user: NormalizedUser) {
  try {
    const api = await props.resolveApi(props.accountId)
    await api.inviteToChatRoom(props.room.id, user.id)
    toast.show(i18n.ts._deckChatColumn.invited)
    inviting.value = false
    inviteQuery.value = ''
    invitations.value = await api.getChatRoomInvitationsOutbox(props.room.id)
  } catch (e) {
    toast.show(
      i18n.tsx._deckChatColumn.failed({ hint: AppError.from(e).hint }),
      'error',
    )
  }
}
</script>

<template>
  <div :class="$style.root">
    <template v-if="isOwner">
      <button v-if="!inviting" type="button" :class="$style.inviteBtn" @click="openInvite">
        <i class="ti ti-plus" /> {{ i18n.ts._deckChatColumn.inviteUser }}
      </button>
      <div v-else :class="$style.invitePanel">
        <div :class="$style.inviteSearch">
          <i class="ti ti-search" :class="$style.inviteSearchIcon" />
          <input
            ref="inviteInputRef"
            v-model="inviteQuery"
            :class="$style.inviteInput"
            type="text"
            :placeholder="i18n.ts._deckChatColumn.searchUsersPlaceholder"
          />
          <button type="button" :class="$style.inviteClose" :title="i18n.ts._common.close" :aria-label="i18n.ts._common.close" @click="inviting = false">
            <i class="ti ti-x" />
          </button>
        </div>
        <div v-if="inviteSearching && inviteCandidates.length === 0" :class="$style.loading"><LoadingSpinner /></div>
        <div v-else-if="inviteQuery.trim() && inviteCandidates.length === 0" :class="$style.note">{{ i18n.ts._deckChatColumn.noUsers }}</div>
        <MkUserListItem
          v-for="user in inviteCandidates"
          :key="user.id"
          :user="user"
          :server-host="serverHost"
          :click-to-navigate="false"
          :hover-popup="false"
          :class="$style.pickable"
          role="button"
          tabindex="0"
          @click="invite(user)"
          @keydown.enter="invite(user)"
        />
      </div>
    </template>

    <MkUserListItem
      v-if="room.owner"
      :user="listUser(room.owner)"
      :account-id="accountId"
      :server-host="serverHost"
    >
      <template #meta><span :class="$style.ownerTag"><i class="ti ti-crown" /> {{ i18n.ts._deckChatColumn.owner }}</span></template>
    </MkUserListItem>

    <div v-if="loading" :class="$style.loading"><LoadingSpinner /></div>
    <ColumnEmptyState
      v-else-if="error"
      :error="error"
      :account-id="accountId"
      is-error
      :cta-label="i18n.ts._common.retry"
      cta-icon="ti-refresh"
      @cta="load"
    />
    <template v-else>
      <template v-for="membership in memberships" :key="membership.id">
        <MkUserListItem
          v-if="membership.user"
          :user="listUser(membership.user)"
          :account-id="accountId"
          :server-host="serverHost"
        />
      </template>

      <template v-if="isOwner && invitations.length > 0">
        <div :class="$style.sectionLabel">{{ i18n.ts._deckChatColumn.sentInvitations }}</div>
        <template v-for="invitation in invitations" :key="invitation.id">
          <MkUserListItem
            v-if="invitation.user"
            :user="listUser(invitation.user)"
            :account-id="accountId"
            :server-host="serverHost"
          />
        </template>
      </template>
    </template>
  </div>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;

.root {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
}

.inviteBtn {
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

.invitePanel {
  flex-shrink: 0;
  margin: 8px;
  border-radius: var(--nd-radius);
  background: var(--nd-panel);
  overflow: clip;
}

.inviteSearch {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
}

.inviteSearchIcon {
  flex-shrink: 0;
  opacity: 0.4;
}

.inviteInput {
  flex: 1;
  min-width: 0;
  padding: 6px 10px;
  border: none;
  border-radius: var(--nd-radius-sm);
  background: var(--nd-buttonBg);
  color: var(--nd-fg);
  font-size: var(--nd-font-md);
  outline: none;

  &:focus {
    box-shadow: 0 0 0 2px var(--nd-accent);
  }
}

.inviteClose {
  flex-shrink: 0;
  padding: 4px;
  border: none;
  background: none;
  color: var(--nd-fg);
  opacity: 0.6;
  cursor: pointer;

  &:hover {
    opacity: 1;
  }
}

.pickable {
  cursor: pointer;

  &:hover {
    background: var(--nd-panelHighlight);
  }
}

.ownerTag {
  font-size: var(--nd-font-sm);
  opacity: 0.7;
}

.sectionLabel {
  padding: 16px 16px 4px;
  font-size: var(--nd-font-sm);
  font-weight: var(--nd-weight-bold);
  opacity: 0.7;
}

.note {
  padding: 12px 16px;
  font-size: var(--nd-font-sm);
  opacity: 0.6;
}

.loading {
  display: flex;
  justify-content: center;
  padding: 16px;
}
</style>
