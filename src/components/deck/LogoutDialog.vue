<script setup lang="ts">
import { ref, toRef } from 'vue'
import { useNativeDialog } from '@/composables/useNativeDialog'
import { useVaporTransition } from '@/composables/useVaporTransition'
import { i18n } from '@/i18n'

const props = defineProps<{
  show: boolean
  isGuest?: boolean
}>()

const emit = defineEmits<{
  'keep-data': []
  'delete-all': []
  cancel: []
}>()

const { visible, entering, leaving } = useVaporTransition(
  toRef(props, 'show'),
  { enterDuration: 200, leaveDuration: 150 },
)

const dialogRef = ref<HTMLDialogElement | null>(null)
useNativeDialog(dialogRef, visible, {
  // 壊す操作に当てない: ゲストは [削除, キャンセル] の末尾、ログイン中は
  // [データを残す, キャンセル, すべて削除] の先頭
  get initialFocus() {
    return props.isGuest ? '._button:last-child' : '._button:first-child'
  },
  onCancel: () => emit('cancel'),
  leaveDuration: 150,
})
</script>

<template>
    <dialog
      v-if="visible"
      ref="dialogRef"
      class="_nativeDialog"
      :class="[entering && $style.enter, leaving && $style.leave]"
    >
      <div
        class="_dialog nd-popup-content"
        :class="[entering && $style.contentEnter, leaving && $style.contentLeave]"
      >
        <div :class="$style.header">
          <i :class="[$style.icon, isGuest ? 'ti ti-user-off' : 'ti ti-logout']" />
          <div :class="$style.title">{{ isGuest ? i18n.ts._logoutDialog.removeGuest : i18n.ts._common.logout }}</div>
        </div>

        <div :class="$style.body">
          <p :class="$style.message">
            {{ isGuest ? i18n.ts._logoutDialog.confirmRemoveGuest : i18n.ts._logoutDialog.keepDataQuestion }}
          </p>
          <p v-if="!isGuest" :class="$style.hint">
            {{ i18n.ts._logoutDialog.keptDataHint }}
          </p>
        </div>

        <div :class="$style.actions">
          <!-- 並びは本家 MkDialog と同じく主の操作が先、キャンセルが後 (#1045)。
               壊す操作 (すべて削除) は補助として最後に置く。ゲストは削除が主 -->
          <button v-if="isGuest" class="_button" :class="$style.btnDelete" @click="emit('delete-all')">
            {{ i18n.ts._common.delete }}
          </button>
          <button v-else class="_button" :class="$style.btnKeep" @click="emit('keep-data')">
            {{ i18n.ts._logoutDialog.keepData }}
          </button>
          <button class="_button" :class="$style.btnCancel" @click="emit('cancel')">
            {{ i18n.ts._common.cancel }}
          </button>
          <button v-if="!isGuest" class="_button" :class="$style.btnDelete" @click="emit('delete-all')">
            {{ i18n.ts._logoutDialog.deleteAll }}
          </button>
        </div>
      </div>
    </dialog>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
@use '@/styles/popup';

.header {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 32px 32px 0;
}

.icon {
  font-size: var(--nd-font-xl);
  color: var(--nd-fg);
  opacity: 0.7;
}

.title {
  font-size: var(--nd-font-lg);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fg);
}

.body {
  padding: 8px 32px 0;
  text-align: center;
}

.message {
  margin: 0;
  color: var(--nd-fg);
  line-height: 1.5;
}

.hint {
  margin: 4px 0 0;
  color: var(--nd-fg);
  font-size: var(--nd-font-sm);
  opacity: 0.5;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 16px 32px 32px;
  justify-content: center;
}

.btnCancel { @include btn-secondary; }
.btnDelete { @include btn-danger; }
.btnKeep { @include btn-primary; }

.btnCancel,
.btnDelete,
.btnKeep {
  @include btn-dialog-shape;
}

</style>
