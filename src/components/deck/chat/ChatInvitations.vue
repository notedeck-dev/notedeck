<script setup lang="ts">
/**
 * 届いたルームへの招待の一覧 (本家 pages/chat/home.invitations.vue)。
 * 全アカウント面では、ログイン中の各アカウントに届いた招待をまとめて並べる。
 */
import { onMounted, ref, watch } from 'vue'
import type {
  AvatarDecoration,
  ChatApi,
  ChatRoomInvitation,
} from '@/adapters/types'
import AppTime from '@/components/common/AppTime.vue'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import LoadingSpinner from '@/components/common/LoadingSpinner.vue'
import MkAvatar from '@/components/common/MkAvatar.vue'
import { i18n } from '@/i18n'
import { useToast } from '@/stores/toast'
import { AppError } from '@/utils/errors'

const props = defineProps<{
  accounts: { id: string; host: string }[]
  /** サーバー名を添えるか (複数アカウントの招待が混ざる面) */
  showServer?: boolean
  imageUrl?: string
  resolveApi: (accountId: string) => Promise<ChatApi>
}>()

const emit = defineEmits<{
  joined: [accountId: string, host: string, invitation: ChatRoomInvitation]
}>()

interface Entry {
  accountId: string
  host: string
  invitation: ChatRoomInvitation
}

const toast = useToast()
const entries = ref<Entry[]>([])
const loading = ref(true)
const error = ref<AppError | null>(null)
const busyId = ref<string | null>(null)

async function load() {
  loading.value = true
  error.value = null
  const results = await Promise.allSettled(
    props.accounts.map(async (acc) => {
      const api = await props.resolveApi(acc.id)
      const list = await api.getChatRoomInvitationsInbox()
      return list.map((invitation) => ({
        accountId: acc.id,
        host: acc.host,
        invitation,
      }))
    }),
  )
  entries.value = results
    .flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    .sort((a, b) =>
      b.invitation.createdAt.localeCompare(a.invitation.createdAt),
    )
  // どのアカウントからも取れなかったときだけ失敗として見せる
  const failed = results.find((r) => r.status === 'rejected')
  if (failed && results.every((r) => r.status === 'rejected')) {
    error.value = AppError.from(failed.reason)
  }
  loading.value = false
}
onMounted(load)
watch(() => props.accounts.map((a) => a.id).join(','), load)

function fail(e: unknown) {
  toast.show(
    i18n.tsx._deckChatColumn.failed({ hint: AppError.from(e).hint }),
    'error',
  )
}

async function join(entry: Entry) {
  const roomId = entry.invitation.room?.id
  if (!roomId || busyId.value) return
  busyId.value = entry.invitation.id
  try {
    const api = await props.resolveApi(entry.accountId)
    await api.joinChatRoom(roomId)
    entries.value = entries.value.filter((e) => e !== entry)
    emit('joined', entry.accountId, entry.host, entry.invitation)
  } catch (e) {
    fail(e)
  } finally {
    busyId.value = null
  }
}

async function ignore(entry: Entry) {
  const roomId = entry.invitation.room?.id
  if (!roomId || busyId.value) return
  busyId.value = entry.invitation.id
  try {
    const api = await props.resolveApi(entry.accountId)
    await api.ignoreChatRoomInvitation(roomId)
    entries.value = entries.value.filter((e) => e !== entry)
  } catch (e) {
    fail(e)
  } finally {
    busyId.value = null
  }
}
</script>

<template>
  <div :class="$style.root">
    <div v-if="loading && entries.length === 0" :class="$style.loading"><LoadingSpinner /></div>
    <ColumnEmptyState
      v-else-if="error"
      :error="error"
      :image-url="imageUrl"
      is-error
      :cta-label="i18n.ts._common.retry"
      cta-icon="ti-refresh"
      @cta="load"
    />
    <ColumnEmptyState
      v-else-if="entries.length === 0"
      :message="i18n.ts._deckChatColumn.noInvitations"
      :image-url="imageUrl"
    />
    <div v-else :class="$style.list">
      <div v-for="entry in entries" :key="`${entry.accountId}:${entry.invitation.id}`" :class="$style.card">
        <header :class="$style.header">
          <i class="ti ti-users-group" />
          <span :class="$style.roomName">{{ entry.invitation.room?.name }}</span>
          <AppTime :class="$style.time" :at="entry.invitation.createdAt" />
        </header>
        <div :class="$style.body">
          <MkAvatar
            v-if="entry.invitation.room?.owner?.avatarUrl"
            :avatar-url="entry.invitation.room.owner.avatarUrl"
            :decorations="(entry.invitation.room.owner.avatarDecorations ?? []) as AvatarDecoration[]"
            :size="45"
            :class="$style.avatar"
          />
          <div :class="$style.bodyText">
            <div :class="$style.owner">
              {{ entry.invitation.room?.owner?.name || entry.invitation.room?.owner?.username }}
              <span v-if="showServer" :class="$style.server">{{ entry.host }}</span>
            </div>
            <div :class="$style.description">
              {{ entry.invitation.room?.description || i18n.ts._deckChatColumn.noDescription }}
            </div>
          </div>
        </div>
        <footer :class="$style.footer">
          <button type="button" :class="$style.joinBtn" :disabled="busyId !== null" @click="join(entry)">
            <i class="ti ti-plus" /> {{ i18n.ts._deckChatColumn.join }}
          </button>
          <button type="button" :class="$style.ignoreBtn" :disabled="busyId !== null" @click="ignore(entry)">
            <i class="ti ti-x" /> {{ i18n.ts._deckChatColumn.ignore }}
          </button>
        </footer>
      </div>
    </div>
  </div>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;

.root {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.list {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 8px;
  overflow-y: auto;
}

.card {
  flex-shrink: 0;
  border-radius: var(--nd-radius);
  background: var(--nd-panel);
  overflow: clip;
}

.header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--nd-divider);
}

.roomName {
  flex: 1;
  min-width: 0;
  font-weight: var(--nd-weight-bold);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.time {
  flex-shrink: 0;
  font-size: var(--nd-font-sm);
  opacity: 0.6;
}

.body {
  display: flex;
  align-items: center;
  padding: 12px 16px;
}

// MkAvatar 側の幅指定より強くするため 2 クラスで当てる
.body .avatar {
  flex-shrink: 0;
  width: 45px;
  height: 45px;
  margin-right: 12px;
}

.bodyText {
  flex: 1;
  min-width: 0;
}

.owner {
  font-weight: var(--nd-weight-bold);
}

.server {
  margin-left: 6px;
  font-size: var(--nd-font-sm);
  font-weight: var(--nd-weight-regular);
  opacity: 0.6;
}

.description {
  margin-top: 4px;
  overflow-wrap: break-word;
  opacity: 0.8;
}

.footer {
  display: flex;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--nd-divider);
}

.joinBtn {
  @include btn-primary;
  border: none;
  cursor: pointer;
}

.ignoreBtn {
  @include btn-danger;
  border: none;
  cursor: pointer;
}

.loading {
  display: flex;
  justify-content: center;
  padding: 16px;
}
</style>
