<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from '../../i18n'
import LandingBarcode from './LandingBarcode.vue'

const { t } = useI18n()

type Shot = { name: string; width: number; height: number; alt: string }

/**
 * 架空のサーバーを相手に撮った画面。`pnpm screenshots` で撮り直す (marketing/screenshots)。
 * サイトのテーマと同じテーマのアプリを見せる (出し分けは landing.css の .intro-shot-*)。
 */
const shots: Shot[] = [
  { name: 'desktop', width: 1920, height: 1350, alt: t.value.hero.screenshotAlt },
  { name: 'phone', width: 800, height: 1600, alt: t.value.hero.screenshotMobileAlt },
]
const THEMES = ['light', 'dark'] as const

// 前後ボタンは、横にはみ出して送れるときだけ出す (Hub のスライダーの prev / next 相当)
const track = ref<HTMLElement>()
const scrollable = ref(false)
const measure = () => {
  const el = track.value
  scrollable.value = !!el && el.scrollWidth > el.clientWidth + 1
}
function slide(dir: 1 | -1) {
  const el = track.value
  if (!el) return
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: reduce ? 'auto' : 'smooth' })
}
onMounted(() => {
  measure()
  window.addEventListener('resize', measure)
})
onBeforeUnmount(() => window.removeEventListener('resize', measure))
</script>

<template>
  <!-- Hub .section_introduction: #f7f7f7 の面にパララックスする抽象画 + 本文 + スクショのスライダー -->
  <section id="introduction" class="intro w-primary">
    <div data-fade>
      <div class="intro-bg">
        <img class="intro-bg-image" src="/icon-512.png" alt="" aria-hidden="true" />
      </div>
    </div>
    <LandingBarcode class="intro-barcode" label="INTRODUCTION" />
    <div data-fade="right">
      <div class="intro-content w-secondary">
        <h2 class="intro-title"><b class="u-line">{{ t.intro.title }}</b></h2>
        <p class="intro-desc" v-html="t.intro.descHtml" />
      </div>
    </div>
    <div data-fade>
      <!-- 高さを揃えて横に並べる。横長 (デスクトップ) と縦長 (スマホ) が混ざるので幅は画像任せ -->
      <div class="intro-gallery acrylic w-secondary">
        <div ref="track" class="intro-track">
          <figure v-for="shot in shots" :key="shot.name" class="intro-slide">
            <img
              v-for="theme in THEMES"
              :key="theme"
              :class="`intro-shot-${theme}`"
              :src="`/img/screenshots/${shot.name}-${theme}.png`"
              :alt="shot.alt"
              :width="shot.width"
              :height="shot.height"
              loading="lazy"
              decoding="async"
              @load="measure"
            />
          </figure>
        </div>
        <template v-if="scrollable">
          <button type="button" class="intro-nav intro-nav-prev" :aria-label="t.intro.prev" @click="slide(-1)">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6" /></svg>
          </button>
          <button type="button" class="intro-nav intro-nav-next" :aria-label="t.intro.next" @click="slide(1)">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6" /></svg>
          </button>
        </template>
      </div>
    </div>
  </section>
</template>
