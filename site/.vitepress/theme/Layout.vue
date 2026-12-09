<script setup lang="ts">
import DefaultTheme from 'vitepress/theme'
import HubFooter from './components/HubFooter.vue'
import HubNav from './components/HubNav.vue'
import ScrollTop from './components/ScrollTop.vue'
import { useI18n } from './i18n'

const { Layout: DefaultLayout } = DefaultTheme
const { t, localePath } = useI18n()
</script>

<template>
  <DefaultLayout>
    <!-- ナビとフッターは Hub 由来の自前実装を使う。
         VitePress の VPNav / VPFooter は site.css で隠している -->
    <template #layout-top>
      <HubNav />
    </template>
    <template #not-found>
      <div class="not-found">
        <div class="not-found-card acrylic">
          <p class="not-found-code text-gradient">404</p>
          <h1>{{ t.notFound.title }}</h1>
          <p>{{ t.notFound.desc }}</p>
          <div class="not-found-actions">
            <a class="btn btn-accent shadow" :href="localePath('/')">{{ t.notFound.home }}</a>
            <a class="btn btn-plain" href="https://github.com/notedeck-dev/notedeck/issues">{{ t.notFound.report }}</a>
          </div>
        </div>
      </div>
    </template>
    <template #layout-bottom>
      <HubFooter />
      <ScrollTop />
    </template>
  </DefaultLayout>
</template>
