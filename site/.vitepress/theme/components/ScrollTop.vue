<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from '../i18n'

/** Misskey Hub の「トップへ戻る」ボタン相当 (右下 50px の丸、少しスクロールすると出る) */

const { t } = useI18n()
const shown = ref(false)
const onScroll = () => {
  shown.value = window.scrollY > 45
}
onMounted(() => {
  onScroll()
  window.addEventListener('scroll', onScroll, { passive: true })
})
onBeforeUnmount(() => window.removeEventListener('scroll', onScroll))

function toTop() {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' })
}
</script>

<template>
  <button
    type="button"
    class="scroll-top"
    :class="{ shown }"
    :aria-label="t.nav.top"
    :tabindex="shown ? undefined : -1"
    @click="toTop"
  >
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15" /></svg>
  </button>
</template>
