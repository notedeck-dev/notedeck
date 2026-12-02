<script setup lang="ts">
import FormSwitch from '@/components/common/form/FormSwitch.vue'

const props = withDefaults(
  defineProps<{
    label: string
    subLabel?: string
    icon?: string
    on: boolean
    disabled?: boolean
  }>(),
  { subLabel: undefined, icon: undefined, disabled: false },
)

const emit = defineEmits<{ toggle: [] }>()

function onRowClick() {
  if (!props.disabled) emit('toggle')
}
</script>

<template>
  <div
    :class="[$style.switchRow, { [$style.switchRowDisabled]: disabled }]"
    @click="onRowClick"
  >
    <i v-if="icon" :class="['ti ' + icon, $style.switchRowIcon]" />
    <div v-if="subLabel" :class="$style.switchRowLabelStack">
      <span :class="$style.switchRowLabel">{{ label }}</span>
      <span :class="$style.switchRowSubLabel">{{ subLabel }}</span>
    </div>
    <span v-else :class="$style.switchRowLabel">{{ label }}</span>
    <FormSwitch
      :model-value="on"
      :label="label"
      :disabled="disabled"
      @update:model-value="onRowClick"
    />
  </div>
</template>

<style lang="scss" module>
@use '@/styles/settingsFields' as *;

// スイッチを右端に置く設定の行 (左 icon / 中 label stack / 右 switch)。行のどこを押しても切り替わる
.switchRow {
  @include switch-row;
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
</style>
