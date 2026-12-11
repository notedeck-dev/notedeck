<script setup lang="ts">
import { computed, ref } from 'vue'
import { areaPath, linePath, trendMax, trendZoom } from '@/services/trendPath'

/**
 * Dev Dashboard の小さな時系列グラフ (1 グラフ = 1 つの量、縦軸は 0 起点)。
 * 値は古い順で右端が最新。null は欠測 (線を切る)。先頭の系列が主で、面と
 * 現在値はそれに付く。2 本目以降は同じ量の別の見方 (p95 など) を破線で重ねる。
 */
const props = defineProps<{
  title: string
  series: { label: string; values: (number | null)[]; dashed?: boolean }[]
  /** 時間窓に入る点の数 */
  slots: number
  /** 点の間隔 (ツールチップの「何秒前」に使う) */
  intervalMs: number
  format: (v: number) => string
  /** 基準線 (予算など)。線の横に名前を出す */
  refs?: { value: number; label: string; tone: 'warn' | 'err' }[]
  /** 現在値の色 (予算超過など)。色だけに頼らないよう基準線と併せて使う */
  tone?: 'warn' | 'err'
  /** 値が 1 つも無いときに出す文言 */
  emptyLabel?: string
  /**
   * 縦軸を値の範囲に寄せる (0 起点にしない)。絶対量より「増えたか減ったか」を見る量
   * (DOM の数、メモリ) に使う。範囲は見出しの min / max で読める
   */
  zoom?: boolean
}>()

const W = 300
const H = 64

const domain = computed(() => {
  const values = props.series.map((s) => s.values)
  if (props.zoom) return trendZoom(values)
  return {
    min: 0,
    max: trendMax(
      values,
      (props.refs ?? []).map((r) => r.value),
    ),
  }
})

const box = computed(() => ({
  slots: props.slots,
  ...domain.value,
  width: W,
  height: H,
}))

/** 縦軸上の位置 (下端からの %) */
const yPercent = (v: number) =>
  ((v - domain.value.min) / (domain.value.max - domain.value.min)) * 100

const main = computed(() => props.series[0]?.values ?? [])
const known = computed(() => main.value.filter((v): v is number => v !== null))
const current = computed(() => main.value[main.value.length - 1] ?? null)
const range = computed(() =>
  known.value.length > 0
    ? { min: Math.min(...known.value), max: Math.max(...known.value) }
    : null,
)

// --- ホバー: 縦の十字線と、その時刻の値 ---
const hover = ref<number | null>(null)

function onMove(e: PointerEvent) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const ratio = (e.clientX - rect.left) / Math.max(1, rect.width)
  hover.value = Math.round(Math.min(1, Math.max(0, ratio)) * (props.slots - 1))
}

const hoverInfo = computed(() => {
  const slot = hover.value
  if (slot === null) return null
  // 値は右寄せなので、枠の位置から列の添字へ戻す
  const index = slot - (props.slots - main.value.length)
  return {
    left: `${(slot / Math.max(1, props.slots - 1)) * 100}%`,
    flip: slot > props.slots / 2,
    agoSec: Math.round(((props.slots - 1 - slot) * props.intervalMs) / 1000),
    rows: props.series.map((s) => ({
      label: s.label,
      value: index >= 0 ? (s.values[index] ?? null) : null,
    })),
  }
})
</script>

<template>
  <div :class="$style.chart">
    <div :class="$style.head">
      <span :class="$style.title">{{ title }}</span>
      <span :class="$style.spacer" />
      <span v-if="range" :class="$style.range">
        min {{ format(range.min) }} · max {{ format(range.max) }}
      </span>
      <span :class="[$style.current, tone && $style[tone]]">
        {{ current !== null ? format(current) : '—' }}
      </span>
    </div>
    <div
      :class="$style.plot"
      @pointermove="onMove"
      @pointerleave="hover = null"
    >
      <svg
        :class="$style.svg"
        :viewBox="`0 0 ${W} ${H}`"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path :class="$style.area" :d="areaPath(main, box)" />
        <path
          v-for="(s, i) in series"
          :key="s.label"
          :class="[$style.line, (s.dashed || i > 0) && $style.lineSub]"
          :d="linePath(s.values, box)"
        />
      </svg>
      <div v-if="known.length === 0" :class="$style.empty">
        {{ emptyLabel }}
      </div>
      <template v-else>
        <div
          v-for="r in refs"
          :key="r.label"
          :class="[$style.refLine, $style[r.tone]]"
          :style="{ bottom: `${yPercent(r.value)}%` }"
        >
          <span :class="$style.refLabel">{{ r.label }}</span>
        </div>
        <!-- 最新の点。いま値が動いていることが分かるよう、ここだけ脈を打たせる -->
        <span
          v-if="current !== null"
          :class="$style.now"
          :style="{ bottom: `${Math.min(100, Math.max(0, yPercent(current)))}%` }"
        />
      </template>
      <template v-if="hoverInfo">
        <div :class="$style.cross" :style="{ left: hoverInfo.left }" />
        <div
          :class="[$style.tip, hoverInfo.flip && $style.tipFlip]"
          :style="{ left: hoverInfo.left }"
        >
          <span :class="$style.tipTime">-{{ hoverInfo.agoSec }}s</span>
          <span v-for="row in hoverInfo.rows" :key="row.label">
            {{ row.label }}
            <b>{{ row.value !== null ? format(row.value) : '—' }}</b>
          </span>
        </div>
      </template>
    </div>
    <div v-if="series.length > 1" :class="$style.legend">
      <span v-for="(s, i) in series" :key="s.label" :class="$style.legendItem">
        <span :class="[$style.swatch, i > 0 && $style.swatchSub]" />
        {{ s.label }}
      </span>
    </div>
  </div>
</template>

<style lang="scss" module>
.chart {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 12px 14px 10px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius);
  background:
    linear-gradient(var(--nd-panelHighlight), transparent 42px),
    var(--nd-panel);
  transition: border-color var(--nd-duration-base) ease-out;

  &:hover {
    border-color: color-mix(in srgb, var(--nd-accent) 30%, var(--nd-divider));
  }
}

.head {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.title {
  font-size: 0.78rem;
  font-weight: var(--nd-weight-bold);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  opacity: 0.55;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.spacer {
  flex: 1;
}

.range {
  font-family: var(--nd-font-mono);
  font-size: 0.66rem;
  font-variant-numeric: tabular-nums;
  opacity: 0.45;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.current {
  font-family: var(--nd-font-mono);
  font-size: 1.05rem;
  font-weight: var(--nd-weight-bold);
  font-variant-numeric: tabular-nums;
  color: var(--nd-fgHighlighted);
  white-space: nowrap;
}

.warn {
  color: var(--nd-warn);
}

.err {
  color: var(--nd-error);
}

.plot {
  position: relative;
  // 凡例の有無で高さの違うカードが並んでも、プロットは下端に揃える
  margin-top: auto;
  height: 64px;
  // 下端 = 0 の基線
  border-bottom: 1px solid var(--nd-divider);
  cursor: crosshair;
}

.svg {
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
}

.area {
  fill: var(--nd-accent);
  opacity: 0.14;
}

.line {
  fill: none;
  stroke: var(--nd-accent);
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
}

// 同じ量の別の見方 (p95 など) は同じ色の細い破線にする (色だけで区別しない)
.lineSub {
  stroke-width: 1;
  stroke-dasharray: 3 3;
  opacity: 0.8;
}

.refLine {
  position: absolute;
  left: 0;
  right: 0;
  height: 0;
  border-top: 1px dashed currentcolor;
  opacity: 0.7;
  pointer-events: none;
}

.refLabel {
  position: absolute;
  right: 0;
  bottom: 2px;
  font-family: var(--nd-font-mono);
  font-size: 0.62rem;
  white-space: nowrap;
}

.empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.72rem;
  opacity: 0.45;
  pointer-events: none;
}

.now {
  position: absolute;
  right: -4px;
  width: 8px;
  height: 8px;
  margin-bottom: -4px;
  border: 2px solid var(--nd-panel);
  border-radius: 50%;
  background: var(--nd-accent);
  pointer-events: none;

  &::after {
    content: '';
    position: absolute;
    inset: -2px;
    border-radius: 50%;
    background: var(--nd-accent);
    opacity: 0;
    animation: kf-now-pulse 2s ease-out infinite;
  }
}

@keyframes kf-now-pulse {
  0% {
    opacity: 0.5;
    transform: scale(1);
  }
  100% {
    opacity: 0;
    transform: scale(3);
  }
}

@media (prefers-reduced-motion: reduce) {
  .now::after {
    animation: none;
  }
}

.cross {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--nd-fg);
  opacity: 0.35;
  pointer-events: none;
}

.tip {
  position: absolute;
  top: 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-left: 8px;
  padding: 4px 8px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-sm);
  background: var(--nd-popup);
  font-family: var(--nd-font-mono);
  font-size: 0.66rem;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  pointer-events: none;
}

.tipFlip {
  margin-left: -8px;
  transform: translateX(-100%);
}

.tipTime {
  opacity: 0.55;
}

.legend {
  // 凡例の無いグラフと高さが揃うよう、プロットの下に重ねず余白の中に収める
  margin-top: -2px;
  display: flex;
  gap: 12px;
  font-size: 0.66rem;
  opacity: 0.7;
}

.legendItem {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.swatch {
  width: 14px;
  height: 0;
  border-top: 2px solid var(--nd-accent);
}

.swatchSub {
  border-top: 1px dashed var(--nd-accent);
}
</style>
