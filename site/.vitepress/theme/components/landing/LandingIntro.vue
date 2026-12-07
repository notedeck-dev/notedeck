<script setup lang="ts">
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
        <div class="intro-track">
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
            />
          </figure>
        </div>
      </div>
    </div>
  </section>
</template>
