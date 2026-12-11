<script setup lang="ts">
import MkMfm from '@/components/common/MkMfm.vue'
import { i18n } from '@/i18n'
import { MFM_PLAYGROUND_FUNCTION_ROWS } from './mfmPlaygroundSamples'

/**
 * 本家 mfm-renderer が描く fn の対照表 (構文 → デッキと同じ描画)。MFM エディターカラムと
 * Dev Dashboard の MFM プレビューで共有する
 */
defineProps<{
  emojis?: Record<string, string>
  serverHost?: string
  /** 画面外のノートと同じ停止状態で描く */
  paused?: boolean
  /** 構文を押せるようにする (押すと `insert` でその構文を伝える) */
  insertable?: boolean
}>()

const emit = defineEmits<{
  insert: [syntax: string]
}>()
</script>

<template>
  <table :class="$style.table">
    <thead>
      <tr>
        <th>{{ i18n.ts._mfmPlayground.fnSyntax }}</th>
        <th>{{ i18n.ts._mfmPlayground.fnRender }}</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="row in MFM_PLAYGROUND_FUNCTION_ROWS" :key="row">
        <td>
          <button
            v-if="insertable"
            type="button"
            class="_button"
            :class="$style.insertBtn"
            :title="i18n.ts._mfmPlayground.fnInsert"
            @click="emit('insert', row)"
          >
            <code :class="$style.code">{{ row }}</code>
          </button>
          <code v-else :class="$style.code">{{ row }}</code>
        </td>
        <td :style="{ '--nd-mfm-play-state': paused ? 'paused' : 'running' }">
          <MkMfm :text="row" :emojis="emojis" :server-host="serverHost" />
        </td>
      </tr>
    </tbody>
  </table>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;

.table {
  width: 100%;
  // 列の幅を中身ではなく表の幅で決める。長い構文が折り返さず表を押し広げると、
  // 右の描画の列がカラムの外に出て見切れる
  table-layout: fixed;
  border-collapse: collapse;

  th,
  td {
    padding: 8px;
    border-bottom: 1px solid var(--nd-divider);
    text-align: left;
    vertical-align: middle;
  }

  th {
    font-size: var(--nd-font-xs);
    opacity: 0.6;
  }

  td:first-child {
    width: 45%;
  }
}

.code {
  font-family: var(--nd-font-mono);
  font-size: var(--nd-font-xs);
  // 構文には空白が無いので、どこでも折り返せるようにする
  overflow-wrap: anywhere;
}

.insertBtn {
  display: block;
  width: calc(100% + 12px);
  margin: -4px -6px;
  padding: 4px 6px;
  border-radius: var(--nd-radius-sm);
  text-align: left;
  cursor: pointer;
  transition: background var(--nd-duration-fast);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }

  &:focus-visible {
    @include nd-focus-ring;
  }
}
</style>
