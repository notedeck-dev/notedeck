<script setup lang="ts">
import { useI18n } from '../i18n'
import { useLatestRelease } from '../composables/useLatestRelease'
import { useScrollReveal } from '../composables/useScrollReveal'
import LandingDownload from './landing/LandingDownload.vue'
import LandingFeatures from './landing/LandingFeatures.vue'
import LandingFree from './landing/LandingFree.vue'
import LandingGetStarted from './landing/LandingGetStarted.vue'
import LandingHero from './landing/LandingHero.vue'
import LandingIde from './landing/LandingIde.vue'
import LandingIntro from './landing/LandingIntro.vue'
import LandingKeyFeatures from './landing/LandingKeyFeatures.vue'
import LandingMadeBy from './landing/LandingMadeBy.vue'
import LandingStats from './landing/LandingStats.vue'
import LandingUseCases from './landing/LandingUseCases.vue'

// リリース情報の取得はここ 1 回だけ。ヒーローの告知とダウンロードカードで使い回す
const { t } = useI18n()
const { version, noticeText, noticeHref, downloadUrls, RELEASES_LATEST } =
  useLatestRelease(t)

useScrollReveal()
</script>

<template>
  <!-- セクションの並びは misskey-hub-next の pages/index (desktop.vue) に合わせている:
       hero → keyFeatures → stats → scroll → getStarted → introduction →
       useCases → free → features × 2 → download → madeBy。
       読み手は Misskey のヘビーユーザーに絞る。ゲストの詳細・フォーク対応・アーキテクチャは
       ドキュメントと GitHub 側に置き、ここには載せない -->
  <div class="landing">
    <LandingHero :notice-text="noticeText" :notice-href="noticeHref" />
    <LandingKeyFeatures />
    <LandingStats />

    <div class="scroll-label" aria-hidden="true">Scroll!</div>

    <LandingGetStarted />
    <LandingIntro />
    <LandingUseCases />
    <LandingFree />
    <LandingFeatures />
    <LandingIde />
    <LandingDownload
      :version="version"
      :download-urls="downloadUrls"
      :releases-latest="RELEASES_LATEST"
    />
    <LandingMadeBy />
  </div>
</template>
