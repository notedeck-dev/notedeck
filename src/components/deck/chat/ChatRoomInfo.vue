<script setup lang="ts">
/**
 * ルームの「情報」タブ (本家 pages/chat/room.info.vue)。
 * オーナーは名前と説明の変更・削除、それ以外はミュートと退出 (本家はメニューに置く)。
 */
import { computed, ref } from 'vue'
import type { ChatApi, ChatRoomDetail } from '@/adapters/types'
import FormInput from '@/components/common/form/FormInput.vue'
import FormSwitchRow from '@/components/common/form/FormSwitchRow.vue'
import { i18n } from '@/i18n'
import { useConfirm } from '@/stores/confirm'
import { useToast } from '@/stores/toast'
import { AppError } from '@/utils/errors'

const props = defineProps<{
  room: ChatRoomDetail
  accountId: string
  myUserId: string | undefined
  resolveApi: (accountId: string) => Promise<ChatApi>
}>()

const emit = defineEmits<{
  /** 名前・説明・ミュートが変わった */
  updated: [room: ChatRoomDetail]
  /** 削除または退出して、このルームにはもう居ない */
  gone: []
}>()

const toast = useToast()
const { confirm } = useConfirm()
const isOwner = computed(() => props.room.ownerId === props.myUserId)

const name = ref(props.room.name ?? '')
const description = ref(props.room.description ?? '')
const busy = ref(false)

async function run(action: (api: ChatApi) => Promise<void>): Promise<boolean> {
  if (busy.value) return false
  busy.value = true
  try {
    await action(await props.resolveApi(props.accountId))
    return true
  } catch (e) {
    toast.show(
      i18n.tsx._deckChatColumn.failed({ hint: AppError.from(e).hint }),
      'error',
    )
    return false
  } finally {
    busy.value = false
  }
}

async function save() {
  const params = { name: name.value, description: description.value }
  if (await run((api) => api.updateChatRoom(props.room.id, params))) {
    toast.show(i18n.ts._deckChatColumn.saved)
    emit('updated', { ...props.room, ...params })
  }
}

async function toggleMute() {
  const mute = !props.room.isMuted
  if (await run((api) => api.muteChatRoom(props.room.id, mute))) {
    emit('updated', { ...props.room, isMuted: mute })
  }
}

async function leave() {
  const ok = await confirm({
    title: i18n.ts._deckChatColumn.leaveRoom,
    message: i18n.tsx._deckChatColumn.confirmLeaveRoom({
      name: props.room.name ?? '',
    }),
    okLabel: i18n.ts._deckChatColumn.leaveRoom,
    type: 'danger',
  })
  if (!ok) return
  if (await run((api) => api.leaveChatRoom(props.room.id))) emit('gone')
}

async function remove() {
  const ok = await confirm({
    title: i18n.ts._deckChatColumn.deleteRoom,
    message: i18n.tsx._deckChatColumn.confirmDeleteRoom({
      name: props.room.name ?? '',
    }),
    okLabel: i18n.ts._common.delete,
    type: 'danger',
  })
  if (!ok) return
  if (await run((api) => api.deleteChatRoom(props.room.id))) emit('gone')
}
</script>

<template>
  <div :class="$style.root">
    <label :class="$style.field">
      <span :class="$style.label">{{ i18n.ts._deckChatColumn.roomName }}</span>
      <FormInput v-model="name" :disabled="!isOwner" />
    </label>
    <label :class="$style.field">
      <span :class="$style.label">{{ i18n.ts._deckChatColumn.roomDescription }}</span>
      <FormInput v-model="description" multiline rows="4" :disabled="!isOwner" />
    </label>

    <template v-if="isOwner">
      <button type="button" :class="$style.primaryBtn" :disabled="busy || !name.trim()" @click="save">
        {{ i18n.ts._common.save }}
      </button>
      <hr :class="$style.divider" />
      <button type="button" :class="$style.dangerBtn" :disabled="busy" @click="remove">
        <i class="ti ti-trash" /> {{ i18n.ts._deckChatColumn.deleteRoom }}
      </button>
    </template>
    <template v-else>
      <hr :class="$style.divider" />
      <FormSwitchRow
        :label="i18n.ts._deckChatColumn.muteRoom"
        :on="!!room.isMuted"
        :disabled="busy"
        @toggle="toggleMute"
      />
      <button type="button" :class="$style.dangerBtn" :disabled="busy" @click="leave">
        <i class="ti ti-door-exit" /> {{ i18n.ts._deckChatColumn.leaveRoom }}
      </button>
    </template>
  </div>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;

.root {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px;
  overflow-y: auto;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.label {
  font-size: var(--nd-font-sm);
  opacity: 0.8;
}

.primaryBtn {
  @include btn-primary;
  align-self: flex-start;
  border: none;
  cursor: pointer;
}

.dangerBtn {
  @include btn-danger;
  align-self: flex-start;
  border: none;
  cursor: pointer;
}

.divider {
  width: 100%;
  margin: 0;
  border: none;
  border-top: 1px solid var(--nd-divider);
}
</style>
