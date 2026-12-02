<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import FormSwitch from '@/components/common/form/FormSwitch.vue'
import { useClickOutside } from '@/composables/useClickOutside'
import { useMenuKeyboard } from '@/composables/useMenuKeyboard'
import { i18n } from '@/i18n'
import {
  FALLBACK_PRESET_OPTION,
  PERMISSION_CATEGORIES,
  PERMISSION_LABELS,
  PRESET_OPTIONS,
} from '@/permissions/labels'
import {
  HIGH_RISK_PERMISSION_KEYS,
  type PermissionKey,
  type PermissionsConfig,
  type PresetKey,
  setPermissionPreset,
} from '@/permissions/schema'
import { useToast } from '@/stores/toast'

/**
 * 権限プロファイル 1 つ分の編集面 (preset ピッカー + カテゴリ見出し付きトグル)。
 * 値は v-model で持ち、保存先を知らない — principal のプロファイル
 * (PermissionProfileEditor が permissions.json5 に書く) と外部トークンの scope
 * (PermissionsContent が発行時に渡す、#1292) が同じ面を使う。
 *
 * `resolved` は表示値 (floor / clamp / 上限を適用した実効値)。保存値でなく実効値を
 * 見せるので、見えている状態と実効権限が食い違う瞬間が無い。
 * `disabledKeys` は「変更できない下限 / 上限」を dead toggle にしないための
 * 機構 — disabled + 理由表示で「変更できない事実そのもの」を見せる。
 */
const props = defineProps<{
  modelValue: PermissionsConfig
  resolved: Record<PermissionKey, boolean>
  /** 固定キー: disabled + 理由 chip 表示 (fixedValue は表示上の固定値) */
  disabledKeys?: readonly {
    keys: readonly PermissionKey[]
    reason: string
    fixedValue: boolean
  }[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: PermissionsConfig]
}>()

const preset = computed(() => props.modelValue.preset)

const currentPresetOption = computed(
  () =>
    PRESET_OPTIONS.find((p) => p.value === preset.value) ??
    FALLBACK_PRESET_OPTION,
)

const showDropdown = ref(false)
const dropdownRef = ref<HTMLElement | null>(null)
useClickOutside(dropdownRef, () => {
  showDropdown.value = false
})

const triggerRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)

function closeToTrigger() {
  showDropdown.value = false
  triggerRef.value?.focus()
}

function selectPreset(next: PresetKey) {
  emit('update:modelValue', setPermissionPreset(props.modelValue, next))
  closeToTrigger()
}

const { activate, deactivate } = useMenuKeyboard({
  containerRef: panelRef,
  itemSelector: 'button',
  onClose: closeToTrigger,
})
watch(showDropdown, (v) => {
  if (v) nextTick(activate)
  else deactivate()
})

const disabledRuleByKey = computed(() => {
  const map = new Map<PermissionKey, { reason: string; fixedValue: boolean }>()
  for (const rule of props.disabledKeys ?? []) {
    for (const key of rule.keys) {
      map.set(key, { reason: rule.reason, fixedValue: rule.fixedValue })
    }
  }
  return map
})

const HIGH_RISK_SET = new Set<PermissionKey>(HIGH_RISK_PERMISSION_KEYS)

// 警告アイコンの意味は title にしか無い。タッチ環境は tooltip が出ないので押すと toast で出す
const toast = useToast()
function showHighRisk() {
  toast.show(i18n.ts._permissionProfileEditor.highRisk, 'info')
}

function isRowDisabled(key: PermissionKey): boolean {
  return preset.value !== 'custom' || disabledRuleByKey.value.has(key)
}

function toggle(key: PermissionKey) {
  if (isRowDisabled(key)) return
  const prof = props.modelValue
  emit('update:modelValue', {
    preset: 'custom',
    custom: { ...prof.custom, [key]: !prof.custom[key] },
  })
}
</script>

<template>
  <div>
    <div ref="dropdownRef" :class="$style.dropdown">
      <button
        ref="triggerRef"
        class="_button"
        :class="$style.dropdownTrigger"
        aria-haspopup="listbox"
        :aria-expanded="showDropdown"
        @click="showDropdown = !showDropdown"
      >
        <i :class="'ti ' + currentPresetOption.icon" />
        <span>{{ currentPresetOption.label }}</span>
        <i class="ti ti-chevron-down" :class="$style.dropdownChevron" />
      </button>
      <div v-if="showDropdown" ref="panelRef" :class="$style.dropdownPanel" role="listbox">
        <button
          v-for="opt in PRESET_OPTIONS"
          :key="opt.value"
          class="_button"
          :class="[$style.dropdownItem, { [$style.selected]: preset === opt.value }]"
          role="option"
          :aria-selected="preset === opt.value"
          @click="selectPreset(opt.value)"
        >
          <i :class="'ti ' + opt.icon" />
          <span>{{ opt.label }}</span>
          <i v-if="preset === opt.value" class="ti ti-check" :class="$style.checkIcon" />
        </button>
      </div>
    </div>

    <div v-for="category in PERMISSION_CATEGORIES" :key="category.label" :class="$style.category">
      <div :class="$style.categoryLabel">{{ category.label }}</div>
      <div :class="$style.toggleList">
        <div
          v-for="key in category.keys"
          :key="key"
          :class="[$style.switchRow, { [$style.switchRowDisabled]: isRowDisabled(key) }]"
          @click="toggle(key)"
        >
          <i :class="['ti ' + PERMISSION_LABELS[key].icon, $style.switchRowIcon]" />
          <span
            v-if="disabledRuleByKey.has(key)"
            :class="$style.switchRowLabelStack"
          >
            <span :class="$style.switchRowLabel">{{ PERMISSION_LABELS[key].label }}</span>
            <span :class="$style.switchRowSubLabel">{{ disabledRuleByKey.get(key)?.reason }}</span>
          </span>
          <span v-else :class="$style.switchRowLabel">{{ PERMISSION_LABELS[key].label }}</span>
          <i
            v-if="HIGH_RISK_SET.has(key)"
            class="ti ti-alert-triangle"
            :class="$style.warningIcon"
            :title="i18n.ts._permissionProfileEditor.highRisk"
            role="button"
            tabindex="0"
            :aria-label="i18n.ts._permissionProfileEditor.highRisk"
            @click.stop="showHighRisk"
            @keydown.enter.stop="showHighRisk"
            @keydown.space.prevent.stop="showHighRisk"
          />
          <FormSwitch
            :model-value="resolved[key]"
            :label="PERMISSION_LABELS[key].label"
            :disabled="isRowDisabled(key)"
            @update:model-value="toggle(key)"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style module lang="scss">
@use '@/styles/inputs' as *;
@use '@/styles/settingsFields' as *;

.dropdown {
  position: relative;
  width: 100%;
  margin-bottom: 8px;
}

.dropdownTrigger {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 10px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-sm);
  background: var(--nd-bg);
  color: var(--nd-fg);
  font-size: var(--nd-font-sm);
  text-align: left;
  transition: border-color var(--nd-duration-base), background var(--nd-duration-base);

  &:hover { background: var(--nd-buttonHoverBg); }
}

.dropdownChevron {
  margin-left: auto;
  opacity: 0.4;
  font-size: var(--nd-font-md);
}

.dropdownPanel {
  @include dropdown-panel;
}

.dropdownItem {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  font-size: var(--nd-font-sm);
  color: var(--nd-fg);
  text-align: left;
  cursor: pointer;
  transition: background var(--nd-duration-base);

  &:hover { background: var(--nd-buttonHoverBg); }
  &.selected { color: var(--nd-accentText); }
  & + & { border-top: 1px solid color-mix(in srgb, var(--nd-divider) 50%, transparent); }
}

.checkIcon {
  margin-left: auto;
  font-size: var(--nd-font-body);
}

.category {
  margin-top: 8px;
}

.categoryLabel {
  margin: 0 0 4px 2px;
  font-size: var(--nd-font-2xs);
  font-weight: var(--nd-weight-bold);
  letter-spacing: 0.04em;
  color: var(--nd-fg);
  opacity: 0.55;
}

.toggleList {
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-sm);
  overflow: hidden;
}

.switchRow {
  @include switch-row;
  // 枠で囲んだ一覧の中の行なので、左を枠から離し、角は丸めない
  padding: 8px 4px 8px 8px;
  border-radius: 0;
}

.switchRowDisabled {
  @include switch-row-disabled;
}

.switchRowIcon {
  @include switch-row-icon;
}

.switchRowLabel {
  @include switch-row-label;
}

.switchRowLabelStack {
  @include switch-row-label-stack;
}

.switchRowSubLabel {
  @include switch-row-sub-label;
}

.warningIcon {
  flex-shrink: 0;
  color: var(--nd-love);
  opacity: 0.85;
  font-size: var(--nd-font-body);
}
</style>
