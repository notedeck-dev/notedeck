<script setup lang="ts">
import { computed, ref, toRef } from 'vue'
import { refreshProfileCommands } from '@/commands/definitions'
import { switchProfileWithWindows } from '@/composables/useDeckWindow'
import { useNativeDialog } from '@/composables/useNativeDialog'
import { useVaporTransition } from '@/composables/useVaporTransition'
import { i18n } from '@/i18n'
import { useConfirm } from '@/stores/confirm'
import { useDeckStore } from '@/stores/deck'
import { useDeckProfileStore } from '@/stores/deckProfile'
import { useToast } from '@/stores/toast'
import { useWindowsStore } from '@/stores/windows'

const props = defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  close: []
}>()

const deckStore = useDeckStore()
const profileStore = useDeckProfileStore()
const windowsStore = useWindowsStore()

const { visible: menuVisible, leaving: menuLeaving } = useVaporTransition(
  toRef(props, 'show'),
  { enterDuration: 180, leaveDuration: 200 },
)

const profiles = computed(() => profileStore.getProfiles())
const dialogRef = ref<HTMLDialogElement | null>(null)

useNativeDialog(
  dialogRef,
  computed(() => menuVisible.value),
  {
    onCancel: () => emit('close'),
    leaveDuration: 200,
  },
)

function createProfile() {
  deckStore.saveAsProfile()
  refreshProfileCommands()
}

let switching = false

async function apply(id: string) {
  if (switching) return
  switching = true
  try {
    await switchProfileWithWindows(id)
    emit('close')
  } catch (e) {
    console.warn('[profile] switch failed:', e)
    useToast().show(i18n.ts._deckProfileMenu.switchFailed, 'error')
  } finally {
    switching = false
  }
}

const { confirm } = useConfirm()

async function remove(id: string) {
  const ok = await confirm({
    title: i18n.ts._deckProfileMenu.deleteTitle,
    message: i18n.ts._deckProfileMenu.deleteConfirm,
    okLabel: i18n.ts._common.delete,
    type: 'danger',
  })
  if (!ok) return
  const undo = deckStore.deleteProfile(id)
  refreshProfileCommands()
  if (undo) {
    useToast().show(i18n.ts._deckProfileMenu.deleted, 'info', {
      action: {
        label: i18n.ts._common.undo,
        onClick: () => {
          undo()
          refreshProfileCommands()
        },
      },
    })
  }
}

function openEditor(id: string) {
  windowsStore.open('profileEditor', { profileId: id })
  emit('close')
}
</script>

<template>
  <dialog
    v-if="menuVisible"
    ref="dialogRef"
    class="_nativeDialog"
    :class="[$style.mobileBackdrop, menuLeaving ? $style.sheetBackdropLeave : $style.sheetBackdropEnter]"
  >
    <div
      autofocus
      tabindex="-1"
      class="_popupMenu"
      :class="[$style.profileMenu, menuLeaving ? $style.sheetContentLeave : $style.sheetContentEnter]"
      @pointerdown.stop
    >
      <div :class="$style.list">
        <div
          v-for="p in profiles"
          :key="p.id"
          :class="[$style.item, { [$style.active]: p.id === deckStore.windowProfileId }]"
          role="button"
          tabindex="0"
          @click="apply(p.id)"
          @keydown.enter.self="apply(p.id)"
        >
          <span :class="$style.name">{{ p.name }}</span>
          <button
            class="_button"
            :class="$style.action"
            :title="i18n.ts._deckProfileMenu.openInEditor"
            @click.stop="openEditor(p.id)"
          >
            <i class="ti ti-edit" />
          </button>
          <button
            class="_button"
            :class="[$style.action, $style.deleteAction]"
            :title="i18n.ts._common.delete"
            @click.stop="remove(p.id)"
          >
            <i class="ti ti-trash" />
          </button>
        </div>
      </div>

      <div v-if="profiles.length === 0" :class="$style.empty">
        {{ i18n.ts._deckProfileMenu.noProfiles }}
      </div>

      <div :class="$style.divider" />

      <div :class="[$style.item, $style.newItem]" role="button" tabindex="0" @click="createProfile" @keydown.enter="createProfile">
        <i class="ti ti-plus" />
        <span>{{ i18n.ts._deckProfileMenu.newProfile }}</span>
      </div>
    </div>
  </dialog>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
@use '@/styles/navMenu';

.profileMenu {
  width: 100%;
  margin: 0;
  border-radius: var(--nd-radius-sheet) var(--nd-radius-sheet) 0 0;
  background: color-mix(in srgb, var(--nd-navBg) 96%, transparent);
  box-shadow: var(--nd-shadow-sheet);
  padding: 4px 0 calc(4px + var(--nd-safe-area-bottom, env(safe-area-inset-bottom)));
  // プロファイル切替は IDE 面なので等幅フォント (#1085)
  font-family: var(--nd-font-mono);

  &:focus,
  &:focus-visible {
    outline: none;
  }
}

.list {
  padding: 2px 0;
}

.item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  min-height: 44px;
  cursor: pointer;
  font-size: var(--nd-font-md);
  line-height: 20px;
  color: var(--nd-fg);
  position: relative;

  &::before {
    content: '';
    display: block;
    position: absolute;
    inset: 2px 8px;
    border-radius: var(--nd-radius-sm);
    // 擬似要素は nd-interactive が届かないので、同じ時間を直接書く
    transition: background var(--nd-duration-base);
  }

  &:hover::before {
    background: var(--nd-accent-hover);
  }
}

.active {
  color: var(--nd-accentText);
  font-weight: var(--nd-weight-bold);

  &::before {
    background: var(--nd-accent-subtle);
  }
}

.name {
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  position: relative;
}

.action {
  display: flex;
  flex-shrink: 0;
  color: var(--nd-fg);
  opacity: 0.4;
  padding: 8px;
  position: relative;
  @include nd-interactive;

  &:hover {
    opacity: 1;
  }
}

.deleteAction {
  &:hover {
    color: var(--nd-love);
  }
}

.divider {
  height: 1px;
  background: var(--nd-divider);
  margin: 4px 12px;
}

.empty {
  padding: 16px;
  font-size: var(--nd-font-md);
  color: var(--nd-fg);
  opacity: 0.4;
  text-align: center;
}

.newItem {
  @include nd-interactive;
  opacity: 0.7;
  min-height: 44px;
  gap: 12px;

  &:hover {
    opacity: 1;
  }

  i, span {
    position: relative;
  }
}
</style>
