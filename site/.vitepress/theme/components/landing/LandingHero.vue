<script setup lang="ts">
import { useI18n } from '../../i18n'
import HeroBlobs from './HeroBlobs.vue'
import LandingBarcode from './LandingBarcode.vue'

defineProps<{
  noticeText: string
  noticeHref: string
}>()

const { t, localePath } = useI18n()
</script>

<template>
  <!-- Hub .section_top: 角丸カードにブロブ + ティッカー + タグライン + アイコン -->
  <section class="hero w-primary">
    <div class="hero-card">
      <HeroBlobs />

      <!-- Hub .tickers (Servers:) ← ここではカラムの種類を流す -->
      <div class="tickers" aria-hidden="true">
        <span class="tickers-label"><b class="chip">Columns:</b></span>
        <span class="tickers-items">
          <span class="marquee">
            <span v-for="copy in 2" :key="copy" class="marquee-track">
              <span v-for="name in t.hero.columns" :key="name" class="tickers-item">{{ name }}</span>
            </span>
          </span>
        </span>
      </div>

      <div class="hero-inner w-secondary">
        <div class="hero-copy">
          <!-- Hub .section_top_tagline (Create. Connect. with Misskey.) -->
          <h1 class="hero-tagline">
            <strong>Every server.<br />Every note.<br />in <b class="text-gradient">NoteDeck</b>.</strong>
          </h1>
          <div class="hero-sub">
            <span class="chip">Misskey Pro</span>
            <p class="hero-desc">{{ t.hero.desc }}</p>
          </div>
          <a class="notice" :href="noticeHref">
            <span class="notice-inner">
              <span class="notice-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l18-5v12L3 14v-3z" /><path d="M11.6 16.8a3 3 0 11-5.8-1.6" /></svg>
              </span>
              <span>{{ noticeText }}</span>
              <svg class="notice-arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7" /><polyline points="7 7 17 7 17 17" /></svg>
            </span>
          </a>
          <div class="hero-buttons">
            <a href="#download" class="btn btn-accent shadow">{{ t.hero.download }}</a>
            <a :href="localePath('/docs/guest')" class="btn btn-plain">{{ t.hero.tryGuest }}</a>
          </div>
        </div>
        <!-- Hub の Mi3d (回るロゴ) の位置。アプリアイコンをゆっくり浮かせる -->
        <div class="hero-visual" aria-hidden="true">
          <img src="/icon-512.png" alt="" class="hero-icon" width="512" height="512" fetchpriority="high" decoding="async" />
        </div>
      </div>

      <LandingBarcode class="hero-barcode" label="NOTEDECK" />
    </div>
  </section>
</template>
