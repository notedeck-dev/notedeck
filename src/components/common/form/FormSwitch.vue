<script setup lang="ts">
// オン / オフのスイッチ (#704 N)。role="switch" と aria-checked を持つ button。
// 行全体のクリックで切り替える画面でも二重に切り替わらないよう、
// 自分のクリックは親へ伝えない。
// decorative は「行そのものが role="switch"」のメニュー項目向けで、
// 見た目だけを描いて操作と読み上げは行に任せる。
const model = defineModel<boolean>({ required: true })

defineProps<{
  /** 読み上げ用の名前 (見えるラベルが別にあっても、ボタンに名前が無いので渡す) */
  label?: string
  disabled?: boolean
  decorative?: boolean
}>()
</script>

<template>
  <span
    v-if="decorative"
    :class="[$style.track, model && $style.on]"
    aria-hidden="true"
  >
    <span :class="$style.knob" />
  </span>
  <button
    v-else
    type="button"
    role="switch"
    :class="[$style.track, model && $style.on]"
    :aria-checked="model"
    :aria-label="label"
    :disabled="disabled"
    @click.stop="model = !model"
  >
    <span :class="$style.knob" />
  </button>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;

/* 形と色は本家 MkSwitch.button と同じ (#1045): 高さ 21px + 枠 1px、幅は高さの 1.6 倍、
   ノブは 15px。色はテーマの switchOn* / switchOff* (dark では on が薄い面 +
   アクセント色のノブ) */
.track {
  position: relative;
  display: inline-block;
  box-sizing: border-box;
  width: 33.6px;
  height: 23px;
  padding: 0;
  border: solid 1px var(--nd-switchOffBg);
  border-radius: var(--nd-radius-full);
  background: var(--nd-switchOffBg);
  background-clip: content-box;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 0.2s ease, border-color 0.2s ease;

  &:focus-visible {
    @include nd-focus-ring;
  }

  // 薄くするのは行の側 (FormSwitchRow 等) に任せる。ここでも薄くすると二重にかかる
  &:disabled {
    cursor: not-allowed;
  }
}

.on {
  border-color: var(--nd-switchOnBg);
  background-color: var(--nd-switchOnBg);
}

.knob {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 15px;
  height: 15px;
  border-radius: var(--nd-radius-full);
  background: var(--nd-switchOffFg);
  transition: translate 0.2s ease, background-color 0.2s ease;

  /* 枠の内側の幅 31.6px - ノブ 15px - 左右の 3px */
  .on & {
    translate: 10.6px 0;
    background: var(--nd-switchOnFg);
  }
}
</style>
