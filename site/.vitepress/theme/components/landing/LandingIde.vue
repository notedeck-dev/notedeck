<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from '../../i18n'
import LandingFrame from './LandingFrame.vue'

const { t } = useI18n()

const CARDS = computed(() => {
  const { store, ai, inspect, extend, grow, api } = t.value.ide
  return [
    { ...store, body: undefined, bodyHtml: store.bodyHtml, emoji: 'shopping_bags' },
    { ...ai, bodyHtml: undefined, emoji: 'robot' },
    { ...inspect, bodyHtml: undefined, emoji: 'magnifying_glass_tilted_left' },
    { ...extend, bodyHtml: undefined, emoji: undefined },
    { ...grow, bodyHtml: undefined, emoji: undefined },
    { ...api, bodyHtml: undefined, emoji: undefined },
  ]
})
</script>

<template>
  <LandingFrame id="ide" label="IDE" side="right" :title="t.ide.title" :desc="t.ide.desc">
    <div class="feature-grid">
      <div v-for="card in CARDS" :key="card.title" class="feature-card acrylic">
        <div v-if="card.emoji" class="feature-art" aria-hidden="true">
          <img :src="`/img/emojis/${card.emoji}_3d.png`" alt="" width="72" height="72" loading="lazy" />
        </div>
        <span v-else />
        <h3>{{ card.title }}</h3>
        <p>
          <strong>{{ card.strong }}</strong>
          <span v-if="card.bodyHtml" v-html="card.bodyHtml" />
          <template v-else>{{ card.body }}</template>
        </p>
        <span />
      </div>
    </div>
  </LandingFrame>
</template>
