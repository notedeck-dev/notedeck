<script setup lang="ts">
// 統一ツールチップ (#704 C)。native title 依存 (約 240 箇所) を個別改修せずに
// 置き換えるため、document へのイベント委譲で `title` 属性を拾って表示する。
// 初回ホバー時に title を data-nd-tip へ退避して OS 標準ツールチップを抑止する
// (Vue の :title バインドは値が変わった再レンダで復活するが、次のホバーで再退避される)。
import { nextTick, onMounted, onUnmounted, ref } from 'vue'
import { prefersReducedMotion } from '@/utils/motion'

const visible = ref(false)
const text = ref('')
const x = ref(0)
const y = ref(0)
const below = ref(false)
const leaving = ref(false)
const tipRef = ref<HTMLElement | null>(null)

// タッチ環境はホバーが無いので何もしない (native title も出ないため現状維持)
const IS_TOUCH = window.matchMedia('(pointer: coarse)').matches
// 待ちと動きは本家 (v-tooltip の 100ms / MkTooltip の 200ms) と同じ (#1045)
const SHOW_DELAY = 100
/** 退場アニメ (tooltip-out) と同じ時間 */
const LEAVE_DURATION = 200

let showTimer: ReturnType<typeof setTimeout> | null = null
let currentEl: HTMLElement | null = null
let leaveTimer: ReturnType<typeof setTimeout> | null = null
/** 対象が DOM から外れると mouseout / focusout が来ないので、出している間だけ見張る */
const WATCH_INTERVAL = 200
let watchTimer: ReturnType<typeof setInterval> | null = null

function clearLeave() {
  if (leaveTimer) {
    clearTimeout(leaveTimer)
    leaveTimer = null
  }
  leaving.value = false
}

/** 表示を確定する (退場中なら打ち切って差し替える) */
function reveal(el: HTMLElement, tip: string) {
  clearLeave()
  positionFor(el)
  text.value = tip
  visible.value = true
  // 幅が決まってから、窓の左右の端からはみ出さない位置へ寄せる
  void nextTick(() => {
    const half = (tipRef.value?.offsetWidth ?? 0) / 2
    x.value = Math.min(
      Math.max(8 + half, x.value),
      Math.max(8 + half, window.innerWidth - 8 - half),
    )
  })
  if (!watchTimer) {
    watchTimer = setInterval(() => {
      if (!currentEl?.isConnected) hide(false)
    }, WATCH_INTERVAL)
  }
}

function findTipEl(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null
  return target.closest<HTMLElement>('[title], [data-nd-tip]')
}

/**
 * ポインタが離れたときはフェードで消す。クリック / スクロール / キー操作
 * (状態や位置が変わる) では animate: false で即座に消す
 */
function hide(animate = true) {
  if (showTimer) {
    clearTimeout(showTimer)
    showTimer = null
  }
  if (watchTimer) {
    clearInterval(watchTimer)
    watchTimer = null
  }
  currentEl = null
  if (!visible.value) return
  if (animate && !prefersReducedMotion()) {
    if (leaving.value) return
    leaving.value = true
    leaveTimer = setTimeout(() => {
      leaveTimer = null
      visible.value = false
      leaving.value = false
    }, LEAVE_DURATION)
  } else {
    clearLeave()
    visible.value = false
  }
}

function positionFor(el: HTMLElement) {
  const r = el.getBoundingClientRect()
  x.value = Math.min(Math.max(8, r.left + r.width / 2), window.innerWidth - 8)
  if (r.top < 44) {
    below.value = true
    y.value = r.bottom + 6
  } else {
    below.value = false
    y.value = r.top - 6
  }
}

/**
 * native tooltip 抑止: title → data-nd-tip 退避。退避後の本文を返す。
 * アイコンだけのボタンでは title がアクセシブルな名前の唯一の出どころなので、
 * 文字を持たない要素には aria-label として残す (退避で名無しにしない)
 */
function stashTip(el: HTMLElement): string | undefined {
  const title = el.getAttribute('title')
  if (title !== null) {
    el.setAttribute('data-nd-tip', title)
    el.removeAttribute('title')
    if (
      !el.hasAttribute('aria-label') &&
      !el.hasAttribute('aria-labelledby') &&
      !el.textContent?.trim()
    ) {
      el.setAttribute('aria-label', title)
    }
  }
  return el.getAttribute('data-nd-tip')?.trim() || undefined
}

function onMouseOver(e: MouseEvent) {
  const el = findTipEl(e.target)
  if (!el) {
    // 対象が消えた / 覆われたときは mouseout が来ないまま別の要素に載る
    const over = e.target
    if (currentEl && !(over instanceof Node && currentEl.contains(over))) hide()
    return
  }
  if (el === currentEl) return
  hide()
  currentEl = el

  const tip = stashTip(el)
  if (!tip) {
    currentEl = null
    return
  }
  showTimer = setTimeout(() => {
    if (!currentEl?.isConnected) return
    reveal(currentEl, tip)
  }, SHOW_DELAY)
}

function onMouseOut(e: MouseEvent) {
  if (!currentEl) return
  const related = e.relatedTarget
  if (related instanceof Node && currentEl.contains(related)) return
  const from = e.target
  if (from instanceof Node && currentEl.contains(from)) hide()
}

/**
 * キーボードでフォーカスが載ったときも同じ tooltip を出す。
 * これが無いと `title` 依存の説明 (アプリ全体で 300 箇所超) が
 * キーボード利用者にだけ届かない。
 *
 * 遅延はホバーと分ける: ホバーは「たまたま通過した」可能性があるので待つが、
 * フォーカスは明示的な到達なので 0ms で出す。
 */
function onFocusIn(e: FocusEvent) {
  const target = e.target
  // ポインタ由来のフォーカスはホバー側が担当するので :focus-visible に限る
  if (!(target instanceof HTMLElement) || !target.matches(':focus-visible'))
    return
  const el = findTipEl(target)
  if (!el) return
  hide()
  const tip = stashTip(el)
  if (!tip) return
  currentEl = el
  reveal(el, tip)
}

function onFocusOut() {
  if (visible.value || showTimer) hide()
}

// 押下・クリック (状態が変わる) / スクロール / キー操作 / ウィンドウの blur では即座に消す
function onDocEvent() {
  if (visible.value || showTimer) hide(false)
}

onMounted(() => {
  // フォーカス経路はポインタの有無と無関係なので touch 環境でも張る
  document.addEventListener('focusin', onFocusIn, { passive: true })
  document.addEventListener('focusout', onFocusOut, { passive: true })
  document.addEventListener('pointerdown', onDocEvent, {
    capture: true,
    passive: true,
  })
  window.addEventListener('blur', onDocEvent)
  if (IS_TOUCH) return
  document.addEventListener('mouseover', onMouseOver, { passive: true })
  document.addEventListener('mouseout', onMouseOut, { passive: true })
  document.addEventListener('click', onDocEvent, true)
  document.addEventListener('scroll', onDocEvent, {
    capture: true,
    passive: true,
  })
  document.addEventListener('keydown', onDocEvent, true)
})

onUnmounted(() => {
  if (leaveTimer) clearTimeout(leaveTimer)
  if (showTimer) clearTimeout(showTimer)
  if (watchTimer) clearInterval(watchTimer)
  document.removeEventListener('focusin', onFocusIn)
  document.removeEventListener('focusout', onFocusOut)
  document.removeEventListener('pointerdown', onDocEvent, true)
  window.removeEventListener('blur', onDocEvent)
  if (IS_TOUCH) return
  document.removeEventListener('mouseover', onMouseOver)
  document.removeEventListener('mouseout', onMouseOut)
  document.removeEventListener('click', onDocEvent, true)
  document.removeEventListener('scroll', onDocEvent, true)
  document.removeEventListener('keydown', onDocEvent, true)
})
</script>

<template>
  <div
    v-if="visible"
    ref="tipRef"
    :class="[$style.tooltip, below && $style.below, leaving && $style.leave]"
    :style="{ left: `${x}px`, top: `${y}px` }"
    role="tooltip"
  >
    {{ text }}
  </div>
</template>

<style lang="scss" module>
.tooltip {
  position: fixed;
  z-index: var(--nd-z-toast);
  translate: -50% -100%;
  /* 窓の右端の近くでも縮めない (left からの残り幅で折り返すと縦 1 列になる) */
  width: max-content;
  max-width: 280px;
  /* 面は本家 MkTooltip (._acrylic + ._shadow) と同じ (#1045) */
  padding: 8px 12px;
  border-radius: var(--nd-radius-xs);
  background: color(from var(--nd-panel) srgb r g b / 0.5);
  backdrop-filter: var(--nd-vibrancy);
  -webkit-backdrop-filter: var(--nd-vibrancy);
  color: var(--nd-fg);
  box-shadow: var(--nd-shadow-popup);
  border: solid 0.5px var(--nd-divider);
  font-size: var(--nd-font-xs);
  line-height: 1.4;
  text-align: center;
  white-space: pre-line;
  overflow-wrap: break-word;
  pointer-events: none;
  animation: tooltip-in 200ms cubic-bezier(0.23, 1, 0.32, 1) both;
}

.below {
  translate: -50% 0;
}

/* 次の tooltip が退場中に出るときは reveal() で打ち切る */
.leave {
  animation: tooltip-out 200ms cubic-bezier(0.23, 1, 0.32, 1) forwards;
}

@keyframes tooltip-in {
  from {
    opacity: 0;
    scale: 0.75;
  }
}

@keyframes tooltip-out {
  to {
    opacity: 0;
    scale: 0.75;
  }
}
</style>
