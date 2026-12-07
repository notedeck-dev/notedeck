<script setup lang="ts">
import { useI18n } from '../../i18n'

const { t } = useI18n()

/** Hub と同じ Fluent Emoji (3D)。OS の絵文字フォントに任せると端末ごとに絵柄が変わる */
const ICONS = ['card_index_dividers', 'floppy_disk', 'high_voltage']
</script>

<template>
  <!-- Hub .section_keyFeatures: ヒーローカード下端にオーバーラップする acrylic 3 枚 -->
  <section id="why" class="keyfeatures w-secondary">
    <div
      v-for="(feature, i) in t.keyFeatures"
      :key="feature.title"
      class="keyfeature acrylic punched"
    >
      <img class="keyfeature-icon" :src="`/img/emojis/${ICONS[i]}_3d.png`" alt="" width="50" height="50" />
      <h3>{{ feature.title }}</h3>
      <p class="lead">{{ feature.lead }}<strong>{{ feature.leadStrong }}</strong></p>
      <p>{{ feature.body }}</p>
    </div>
  </section>
</template>
