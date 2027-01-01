<script setup lang="ts">
import CollapseBox from '@/components/common/CollapseBox.vue'

defineProps<{
  label: string
  count?: number
}>()

// 親が v-model:open を渡さなければ開いた状態で始まる手元の状態になる。
// カテゴリジャンプで親から開くため、閉じて始めるセクションは親が持つ (#1193)
const isOpen = defineModel<boolean>('open', { default: true })

function toggle() {
  isOpen.value = !isOpen.value
}
</script>

<template>
  <div :class="$style.pickerSection">
    <button :class="$style.sectionHeader" :aria-expanded="isOpen" @click="toggle">
      <i class="ti ti-chevron-down nd-chevron" :class="[$style.sectionArrow, { 'nd-chevron-closed': !isOpen }]" />
      <span :class="$style.sectionLabel">{{ label }}</span>
      <span v-if="count != null">(<i class="ti ti-icons" />:{{ count }})</span>
    </button>
    <CollapseBox :open="isOpen">
      <div :class="$style.sectionContent">
        <slot />
      </div>
    </CollapseBox>
  </div>
</template>

<style lang="scss" module>
/* 面と見出しは本家 MkEmojiPicker.section と同じ (#1045): panel 色の面に角丸 6px、
   見出しは通常の太さで hover するとアクセント色 */
.pickerSection {
  border-radius: var(--nd-radius-sm);
  border-bottom: 0.5px solid var(--nd-divider);
  background: var(--nd-panel);
}

.sectionHeader {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  padding: 0 8px;
  border: none;
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  font-size: var(--nd-font-xs);
  font-weight: var(--nd-weight-regular);
  line-height: 28px;
  cursor: pointer;
  position: sticky;
  top: 0;
  z-index: 1;
  background: color(from var(--nd-panel) srgb r g b / 0.5);
  backdrop-filter: var(--nd-vibrancy);
  -webkit-backdrop-filter: var(--nd-vibrancy);

  &:hover {
    color: var(--nd-accentText);
  }
}

.sectionArrow {
  font-size: var(--nd-font-sm);
  width: 12px;
  flex-shrink: 0;
}

.sectionLabel {
  text-transform: none;
}

.sectionContent {
  padding: 2px 0;
}
</style>
