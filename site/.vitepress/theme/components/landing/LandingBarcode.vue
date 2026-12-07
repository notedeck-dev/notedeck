<script setup lang="ts">
/** Hub の section_top_barcode / section_introduction_barcode 相当の飾り。
 *  バーの幅を決め打ちで並べ、下に英字を刻む */
defineProps<{ label: string }>()

const BARS = [
  1, 2, 1, 3, 1, 1, 2, 1, 1, 3, 1, 2, 1, 1, 2, 3, 1, 1, 2, 1, 3, 1, 1, 2, 1, 1, 3, 2, 1, 1, 2,
  1, 3, 1, 2, 1, 1, 2, 1, 3, 1, 1, 2, 1, 1, 3, 1, 2, 1, 2,
]
const rects: { x: number; w: number }[] = []
let width = 0
for (const w of BARS) {
  rects.push({ x: width, w })
  width += w + 1.2
}
</script>

<template>
  <svg :viewBox="`0 0 ${width} 32`" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <rect v-for="r in rects" :key="r.x" :x="r.x" y="0" :width="r.w" height="20" />
    <text
      :x="width / 2"
      y="30"
      text-anchor="middle"
      font-family="ui-monospace, monospace"
      font-size="7"
      font-weight="700"
      letter-spacing="2.2"
    >{{ label }}</text>
  </svg>
</template>
