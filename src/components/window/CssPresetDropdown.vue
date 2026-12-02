<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useClickOutside } from '@/composables/useClickOutside'
import { useMenuKeyboard } from '@/composables/useMenuKeyboard'
import { useVaporTransition } from '@/composables/useVaporTransition'
import { i18n } from '@/i18n'

/**
 * CSS エディタのプリセット用ドロップダウン (#778)。
 * 選択肢リスト + 選択中ラベル + 開閉 + 外側クリックで閉じる、の同型構造が
 * セクションごとに繰り返されていたのを共通化した。見た目・挙動は従来のまま。
 */
export interface PresetDropdownOption {
  value: string
  label: string
}

const props = withDefaults(
  defineProps<{
    options: PresetDropdownOption[]
    /** ラベルと選択肢をその value のフォントで描画する (フォントプリセット用) */
    fontPreview?: boolean
    /** fontPreview 時のフォールバック総称ファミリ (等幅なら monospace) */
    fontFallback?: string
  }>(),
  { fontPreview: false, fontFallback: 'sans-serif' },
)

const model = defineModel<string>({ required: true })

const show = ref(false)
// 退場は _popup.scss の menuLeave (--nd-duration-base) と同じ時間
const panelT = useVaporTransition(show, { leaveDuration: 150 })
const rootRef = ref<HTMLElement | null>(null)

const selectedLabel = computed(
  () =>
    props.options.find((o) => o.value === model.value)?.label ??
    i18n.ts._common.default,
)

function fontStyle(value: string) {
  if (!props.fontPreview || !value) return undefined
  return { fontFamily: `'${value}', ${props.fontFallback}` }
}

const triggerRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)

function closeToTrigger() {
  show.value = false
  triggerRef.value?.focus()
}

function select(value: string) {
  model.value = value
  closeToTrigger()
}

const { activate, deactivate } = useMenuKeyboard({
  containerRef: panelRef,
  itemSelector: 'button',
  onClose: closeToTrigger,
})
watch(show, (v) => {
  if (v) nextTick(activate)
  else deactivate()
})

useClickOutside(rootRef, () => {
  show.value = false
})
</script>

<template>
  <div ref="rootRef" :class="$style.dropdown">
    <button
      ref="triggerRef"
      class="_button"
      :class="$style.dropdownTrigger"
      aria-haspopup="listbox"
      :aria-expanded="show"
      @click="show = !show"
    >
      <span :class="{ [$style.fontPreviewLabel]: fontPreview }" :style="fontStyle(model)">
        {{ selectedLabel }}
      </span>
      <i class="ti ti-chevron-down" :class="$style.dropdownChevron" />
    </button>
    <div
      v-if="panelT.visible.value"
      ref="panelRef"
      role="listbox"
      :class="[$style.dropdownPanel, panelT.leaving.value ? $style.menuLeave : $style.menuEnter]"
    >
      <button
        v-for="opt in options"
        :key="opt.value"
        class="_button"
        :class="[$style.dropdownItem, { [$style.selected]: model === opt.value }]"
        role="option"
        :aria-selected="model === opt.value"
        @click="select(opt.value)"
      >
        <span :class="{ [$style.fontPreviewLabel]: fontPreview }" :style="fontStyle(opt.value)">
          {{ opt.label }}
        </span>
        <i v-if="model === opt.value" class="ti ti-check" :class="$style.checkIcon" />
      </button>
    </div>
  </div>
</template>

<style lang="scss" module>
@use '@/styles/inputs' as *;
@use '@/styles/popup';

.dropdown {
  position: relative;
  width: 100%;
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

.fontPreviewLabel { flex: 1; min-width: 0; }
.checkIcon { margin-left: auto; opacity: 0.7; flex-shrink: 0; }
</style>
