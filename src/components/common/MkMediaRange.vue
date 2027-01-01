<script setup lang="ts">
// 動画・音声プレイヤーのシークバー / 音量スライダー (#1214)。本家 MkMediaRange
// と同じく input[type=range] を素のまま使い、塗りは --value で描く。
// 0〜1 の比で受け渡す
const props = defineProps<{
  modelValue: number
  /** 読み込み済みの比 (シークバーのみ) */
  buffer?: number
  label: string
  /** 動画の上に重ねるとき (地が暗い) */
  overlay?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: number]
}>()

function clamp(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0
}

function onInput(e: Event) {
  emit('update:modelValue', clamp(Number((e.target as HTMLInputElement).value)))
}
</script>

<template>
  <div
    :class="[$style.root, overlay && $style.overlay]"
    :style="{ '--nd-range-value': `${clamp(props.modelValue) * 100}%`, '--nd-range-buffer': `${clamp(props.buffer ?? 0) * 100}%` }"
  >
    <div v-if="buffer !== undefined" :class="$style.buffer" aria-hidden="true" />
    <input
      :class="$style.input"
      type="range"
      min="0"
      max="1"
      step="any"
      :value="clamp(props.modelValue)"
      :aria-label="label"
      @input="onInput"
    />
  </div>
</template>

<style lang="scss" module>
.root {
  --nd-range-track: var(--nd-scrollbarHandle);
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
  height: 20px;
}

.overlay {
  --nd-range-track: rgba(255, 255, 255, 0.25);
}

/* 読み込み済みの範囲。トラックの下に敷く */
.buffer {
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  height: 5px;
  translate: 0 -50%;
  border-radius: var(--nd-radius-full);
  background: linear-gradient(to right, var(--nd-range-track) var(--nd-range-buffer), transparent var(--nd-range-buffer));
  pointer-events: none;
}

.input {
  position: relative;
  appearance: none;
  width: 100%;
  /* トラック 5px / つまみ 17px は本家 MkMediaRange と同じ (#1045) */
  height: 20px;
  margin: 0;
  padding: 0;
  background: transparent;
  border: 0;
  cursor: pointer;
  color: var(--nd-accentText);

  &::-webkit-slider-runnable-track {
    height: 5px;
    border-radius: var(--nd-radius-full);
    background:
      linear-gradient(to right, currentcolor var(--nd-range-value), transparent var(--nd-range-value)),
      var(--nd-range-track);
  }

  &::-moz-range-track {
    height: 5px;
    border-radius: var(--nd-radius-full);
    background: var(--nd-range-track);
  }

  &::-moz-range-progress {
    height: 5px;
    border-radius: var(--nd-radius-full);
    background: currentcolor;
  }

  &::-webkit-slider-thumb {
    appearance: none;
    width: 17px;
    height: 17px;
    margin-top: -6px;
    border: 0;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 1px rgba(35, 40, 47, 0.15), 0 0 0 1px rgba(35, 40, 47, 0.2);
  }

  &::-moz-range-thumb {
    width: 17px;
    height: 17px;
    border: 0;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 1px rgba(35, 40, 47, 0.15), 0 0 0 1px rgba(35, 40, 47, 0.2);
  }

  // つまんでいる間は本家と同じく白い輪を足す
  &:active::-webkit-slider-thumb {
    box-shadow: 0 1px 1px rgba(35, 40, 47, 0.15), 0 0 0 1px rgba(35, 40, 47, 0.15), 0 0 0 3px rgba(255, 255, 255, 0.5);
  }

  &:active::-moz-range-thumb {
    box-shadow: 0 1px 1px rgba(35, 40, 47, 0.15), 0 0 0 1px rgba(35, 40, 47, 0.15), 0 0 0 3px rgba(255, 255, 255, 0.5);
  }

  &:focus-visible {
    outline: 2px solid var(--nd-focusRing);
    outline-offset: 2px;
    border-radius: var(--nd-radius-xs);
  }
}
</style>
