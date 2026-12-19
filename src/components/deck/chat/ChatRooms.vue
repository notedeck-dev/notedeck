<script setup lang="ts">
/**
 * 参加中のルーム / 自分のルームの一覧 (本家 pages/chat/home.joiningRooms.vue /
 * home.ownedRooms.vue と XRoom.vue)。
 * 全アカウント面では、ログイン中の各アカウントのルームをまとめて並べる。
 */
import { onMounted, ref, watch } from 'vue'
import type {
  AvatarDecoration,
  ChatApi,
  ChatRoomDetail,
} from '@/adapters/types'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import LoadingSpinner from '@/components/common/LoadingSpinner.vue'
import MkAvatar from '@/components/common/MkAvatar.vue'
import { i18n } from '@/i18n'
import { AppError } from '@/utils/errors'

const props = defineProps<{
  /** joining = 参加しているルーム / owned = 自分がオーナーのルーム */
  mode: 'joining' | 'owned'
  accounts: { id: string; host: string }[]
  /** サーバー名を添えるか (複数アカウントのルームが混ざる面) */
  showServer?: boolean
  imageUrl?: string
  resolveApi: (accountId: string) => Promise<ChatApi>
}>()

const emit = defineEmits<{
  open: [accountId: string, host: string, room: ChatRoomDetail]
}>()

interface Entry {
  accountId: string
  host: string
  room: ChatRoomDetail
}

const entries = ref<Entry[]>([])
const loading = ref(true)
const error = ref<AppError | null>(null)

async function load() {
  loading.value = true
  error.value = null
  const mode = props.mode
  const results = await Promise.allSettled(
    props.accounts.map(async (acc) => {
      const api = await props.resolveApi(acc.id)
      const rooms =
        mode === 'owned'
          ? await api.getChatRoomsOwned()
          : (await api.getChatRoomsJoining()).flatMap((m) =>
              m.room ? [m.room] : [],
            )
      return rooms.map((room) => ({ accountId: acc.id, host: acc.host, room }))
    }),
  )
  // 取得中にタブが切り替わっていたら捨てる
  if (mode !== props.mode) return
  entries.value = results.flatMap((r) =>
    r.status === 'fulfilled' ? r.value : [],
  )
  // どのアカウントからも取れなかったときだけ失敗として見せる
  const failed = results.find((r) => r.status === 'rejected')
  if (failed && results.every((r) => r.status === 'rejected')) {
    error.value = AppError.from(failed.reason)
  }
  loading.value = false
}
onMounted(load)
watch(
  () => `${props.mode}:${props.accounts.map((a) => a.id).join(',')}`,
  () => {
    entries.value = []
    void load()
  },
)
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
      :message="i18n.ts._deckChatColumn.noRooms"
      :image-url="imageUrl"
    />
    <div v-else :class="$style.list">
      <button
        v-for="entry in entries"
        :key="`${entry.accountId}:${entry.room.id}`"
        type="button"
        :class="$style.card"
        @click="emit('open', entry.accountId, entry.host, entry.room)"
      >
        <span :class="$style.header">
          <span :class="$style.roomName">{{ entry.room.name }}</span>
          <span v-if="showServer" :class="$style.server">{{ entry.host }}</span>
          <MkAvatar
            v-if="entry.room.owner?.avatarUrl"
            :avatar-url="entry.room.owner.avatarUrl"
            :decorations="(entry.room.owner.avatarDecorations ?? []) as AvatarDecoration[]"
            :size="30"
            :class="$style.avatar"
          />
        </span>
        <span v-if="entry.room.description" :class="$style.description">{{ entry.room.description }}</span>
      </button>
    </div>
  </div>
</template>

<style lang="scss" module>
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
  display: flex;
  flex-direction: column;
  padding: 0;
  border: none;
  border-radius: var(--nd-radius);
  background: var(--nd-panel);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  overflow: clip;

  &:hover {
    background: var(--nd-panelHighlight);
  }
}

.header {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 30px;
  padding: 12px 16px;
}

.roomName {
  flex: 1;
  min-width: 0;
  font-weight: var(--nd-weight-bold);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.server {
  flex-shrink: 0;
  font-size: var(--nd-font-sm);
  opacity: 0.6;
}

// MkAvatar 側の幅指定より強くするため 2 クラスで当てる
.header .avatar {
  flex-shrink: 0;
  width: 30px;
  height: 30px;
}

.description {
  padding: 12px 16px;
  border-top: 1px solid var(--nd-divider);
  overflow-wrap: break-word;
  opacity: 0.8;
}

.loading {
  display: flex;
  justify-content: center;
  padding: 16px;
}
</style>
