<script setup lang="ts">
import { json } from '@codemirror/lang-json'
import {
  computed,
  defineAsyncComponent,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue'
import type { StreamConnectionState } from '@/adapters/types'
import { COLUMN_ICONS, COLUMN_LABELS } from '@/columns/registry'
import ColumnBadges from '@/components/common/ColumnBadges.vue'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import { useColumnSetup } from '@/composables/useColumnSetup'
import { useVerticalResize } from '@/composables/useVerticalResize'
import { i18n } from '@/i18n'
import { groupStreamMarks } from '@/services/streamMarks'
import { useAccountsStore } from '@/stores/accounts'
import { type DeckColumn as DeckColumnType, useDeckStore } from '@/stores/deck'
import {
  ALL_KINDS,
  KIND_LABELS,
  type StreamEventEntry,
  useStreamInspectorStore,
} from '@/stores/streamInspector'
import { proxyThumbUrl } from '@/utils/mediaProxy'
import DeckColumn from './DeckColumn.vue'

const CodeEditor = defineAsyncComponent(
  () => import('./widgets/CodeEditor.vue'),
)

const props = defineProps<{
  column: DeckColumnType
}>()

const { columnThemeVars, serverInfoImageUrl } = useColumnSetup(
  () => props.column,
)
const deckStore = useDeckStore()
const inspectorStore = useStreamInspectorStore()
const accountsStore = useAccountsStore()
const jsonLang = json()

const isScopedToAccount = computed(() => props.column.accountId != null)

// --- Per-column UI state ---
const paused = ref(false)
const selectedId = ref<number | null>(null)
const enabledKinds = ref(new Set<string>(ALL_KINDS))
const clearedBefore = ref(0)
/**
 * 無効化(OFF)したカラムの subscriptionId 集合。デフォルトは全カラム有効＝空集合。
 * kind ピルと同じファセット型: 有効(色付き)=そのカラムのイベントを流す。
 * クリックで OFF にしたカラムだけ除外する。
 * 注: main チャンネル (通知/メンション) はアカウント単位で 1 本の共有購読
 * (#984) のため、通知カラムとメンションカラムは同じ subscriptionId を持つ。
 * 印は購読ごとに 1 つにまとめてあり (`groupStreamMarks`)、OFF にすると main
 * 由来イベント全体が非表示になる — 種別で絞りたいときは kind ピルを使う。
 */
const disabledSubIds = ref(new Set<string>())

const filteredBuffer = computed(() => {
  const aid = props.column.accountId
  const disabled = disabledSubIds.value
  return inspectorStore.buffer.filter((e) => {
    if (e.ts < clearedBefore.value) return false
    if (!enabledKinds.value.has(e.kind)) return false
    if (aid != null && e.accountId !== aid) return false
    if (disabled.has(e.payload.subscriptionId as string)) return false
    return true
  })
})

/** カラムマーククリックで有効/無効をトグル（デフォルト全有効、クリックで OFF） */
function onMarkClick(subId: string | null) {
  if (!subId) return
  const next = new Set(disabledSubIds.value)
  if (next.has(subId)) next.delete(subId)
  else next.add(subId)
  disabledSubIds.value = next
}

// Freeze display when paused
const displayBuffer = shallowRef<StreamEventEntry[]>([])
watch(
  filteredBuffer,
  (buf) => {
    if (!paused.value) displayBuffer.value = buf
  },
  { immediate: true },
)

const selectedEntry = computed(() => {
  if (selectedId.value == null) return null
  return displayBuffer.value.find((e) => e.id === selectedId.value) ?? null
})

const selectedJson = computed(() => {
  if (!selectedEntry.value) return ''
  return JSON.stringify(
    { kind: selectedEntry.value.kind, payload: selectedEntry.value.payload },
    null,
    2,
  )
})

function toggleKind(kind: string) {
  const s = new Set(enabledKinds.value)
  if (s.has(kind)) s.delete(kind)
  else s.add(kind)
  enabledKinds.value = s
}

function selectRow(id: number) {
  selectedId.value = id
}

function clearBuffer() {
  clearedBefore.value = Date.now()
  selectedId.value = null
}

// --- Status dashboard ---

// 1s tick で「最終受信からの経過」をライブ更新する
const now = ref(Date.now())
let nowTimer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  nowTimer = setInterval(() => {
    now.value = Date.now()
  }, 1000)
})
onBeforeUnmount(() => {
  if (nowTimer) clearInterval(nowTimer)
})

function hostOf(accountId: string | null): string {
  if (!accountId) return '—'
  return (
    accountsStore.accounts.find((a) => a.id === accountId)?.host ?? accountId
  )
}

/** account_id -> 最新イベント ts（buffer は新しい順なので最初に見た値が最新） */
const lastEventTsByAccount = computed(() => {
  const m = new Map<string, number>()
  for (const e of inspectorStore.buffer) {
    if (!m.has(e.accountId)) m.set(e.accountId, e.ts)
  }
  return m
})

function connToStatus(
  c: StreamConnectionState | null,
): 'online' | 'active' | 'offline' | 'unknown' | null {
  switch (c) {
    case 'connected':
      return 'online'
    case 'reconnecting':
      return 'unknown'
    case 'disconnected':
      return 'offline'
    default:
      return null
  }
}

// ボトムバーと同じ並び (deckStore.layout 順) で回す。layout に無いカラム
// (削除済み / 別プロファイル) は自動的に外れるので残留しない。runtimeStates を
// 持つ = stream 系カラムのみが対象。すべて reactive に追従する。
const dashboardRows = computed(() => {
  const aid = props.column.accountId
  const infos = deckStore.layout.flat().flatMap((colId) => {
    // 全アカウント面はアカウントごとに 1 件
    const states = inspectorStore.runtimeStatesOf(colId)
    return aid != null ? states.filter((i) => i.accountId === aid) : states
  })
  // 絞り込める単位は購読なので、同じ購読を共有するカラムは 1 つの印にまとめる
  return groupStreamMarks(infos).map((mark) => {
    const connection = mark.accountId
      ? (inspectorStore.connectionState.get(mark.accountId) ?? null)
      : null
    return {
      key: mark.key,
      accountId: mark.accountId,
      subscriptionId: mark.subscriptionId,
      host: hostOf(mark.accountId),
      onlineStatus: connToStatus(connection),
      typeLabel: mark.columnTypes.map((t) => COLUMN_LABELS[t] ?? t).join(' / '),
      typeIcons: mark.columnTypes.map((t) => COLUMN_ICONS[t] ?? 'circle'),
      state: mark.state,
      lastEventTs: mark.accountId
        ? (lastEventTsByAccount.value.get(mark.accountId) ?? null)
        : null,
    }
  })
})

function ageText(ts: number | null): string {
  if (ts == null) return '—'
  const s = Math.max(0, Math.round((now.value - ts) / 1000))
  return `${s}s`
}

// --- Display helpers ---

function formatTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}:${d.getSeconds().toString().padStart(2, '0')}.${d.getMilliseconds().toString().padStart(3, '0')}`
}

function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind.replace('stream-', '')
}

function summarize(entry: StreamEventEntry): string {
  const p = entry.payload
  if (p.note && typeof p.note === 'object') {
    const note = p.note as Record<string, unknown>
    const user = note.user as Record<string, unknown> | undefined
    const name = user?.username ?? '?'
    const text = typeof note.text === 'string' ? note.text.slice(0, 40) : ''
    return `@${name}: ${text}`
  }
  if (p.notification && typeof p.notification === 'object') {
    const n = p.notification as Record<string, unknown>
    return `${n.type ?? 'notification'}`
  }
  if (p.eventType) return String(p.eventType)
  if (p.message && typeof p.message === 'object') return 'chat message'
  return ''
}

// --- Detail pane resize ---

const wrapperRef = ref<HTMLElement | null>(null)
const { value: detailHeight, start: onDividerPointerDown } = useVerticalResize({
  containerRef: wrapperRef,
  mode: 'bottom-px',
  initial: 350,
  min: 60,
  topMargin: 80,
})

function scrollToTop() {
  // No-op for now; list is auto-scrolled
}

function onServerIconError(e: Event) {
  const img = e.target as HTMLImageElement
  if (img.src.endsWith('/activitypub-icon.svg')) return
  img.src = '/activitypub-icon.svg'
}

// WebView2 (Windows) で Shift+wheel が cm-scroller の横スクロールに
// 渡らないケースがあるため、detail 全体で wheel を補足して横スクロールに変換する。
function onDetailWheel(e: WheelEvent) {
  const target = e.currentTarget as HTMLElement
  const scroller = target.querySelector<HTMLElement>('.cm-scroller')
  if (!scroller) return
  if (!e.shiftKey && e.deltaX === 0) return
  const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY
  if (delta === 0) return
  const max = scroller.scrollWidth - scroller.clientWidth
  if (max <= 0) return
  const before = scroller.scrollLeft
  const next = Math.max(0, Math.min(max, before + delta))
  if (next === before) return
  scroller.scrollLeft = next
  e.preventDefault()
}
</script>

<template>
  <DeckColumn
    :column-id="column.id"
    :title="column.name ?? i18n.ts._columns.streamInspector"
    :theme-vars="columnThemeVars"
    @header-click="scrollToTop"
  >
    <template #header-icon>
      <i class="ti ti-activity-heartbeat" :class="$style.headerIcon" />
    </template>

    <template #header-meta>
      <button
        class="_button"
        :class="[$style.headerBtn, paused && $style.headerBtnActive]"
        :title="paused ? i18n.ts._deckStreamInspectorColumn.resume : i18n.ts._deckStreamInspectorColumn.pause"
        @click.stop="paused = !paused"
      >
        <i :class="paused ? 'ti ti-player-play' : 'ti ti-player-pause'" />
      </button>
      <button
        class="_button"
        :class="$style.headerBtn"
        :title="i18n.ts._common.clear"
        @click.stop="clearBuffer()"
      >
        <i class="ti ti-trash" />
      </button>
    </template>

    <div ref="wrapperRef" :class="$style.wrapper">
      <!-- Status dashboard: kept-alive stream columns -->
      <div v-if="dashboardRows.length > 0" :class="$style.dashboard">
        <button
          v-for="row in dashboardRows"
          :key="row.key"
          type="button"
          class="_button"
          :class="[
            $style.mark,
            {
              [$style.markActive]:
                !!row.subscriptionId && !disabledSubIds.has(row.subscriptionId),
              [$style.markOff]:
                !!row.subscriptionId && disabledSubIds.has(row.subscriptionId),
            },
          ]"
          :title="`${row.host} · ${row.typeLabel} · ${row.state} · ${ageText(
            row.lastEventTs,
          )}`"
          @click="onMarkClick(row.subscriptionId)"
        >
          <i
            v-for="icon in row.typeIcons"
            :key="icon"
            :class="['ti', `ti-${icon}`, $style.markIcon]"
          />
          <ColumnBadges :account-id="row.accountId" :size="12" />
          <span
            v-if="row.onlineStatus"
            :class="[$style.connDot, $style[`conn_${row.onlineStatus}`]]"
          />
        </button>
      </div>

      <!-- Filter pills -->
      <div :class="$style.filters">
        <button
          v-for="kind in ALL_KINDS"
          :key="kind"
          class="_button"
          :class="[$style.pill, enabledKinds.has(kind) && $style.pillActive]"
          @click="toggleKind(kind)"
        >
          {{ KIND_LABELS[kind] ?? kind }}
        </button>
      </div>

      <!-- Event list -->
      <div :class="$style.list">
        <div
          v-for="entry in displayBuffer"
          :key="entry.id"
          :class="[$style.row, selectedId === entry.id && $style.rowSelected]"
          role="button"
          tabindex="0"
          @click="selectRow(entry.id)"
          @keydown.enter="selectRow(entry.id)"
          @keydown.space.prevent="selectRow(entry.id)"
        >
          <span :class="$style.rowTime">{{ formatTime(entry.ts) }}</span>
          <span :class="$style.rowKind">{{ kindLabel(entry.kind) }}</span>
          <span :class="$style.rowBadges">
            <template v-if="!isScopedToAccount">
              <img v-if="entry.observer.avatar" :src="proxyThumbUrl(entry.observer.avatar, 56)" :class="$style.badge" />
              <img
                v-if="entry.observer.serverIcon"
                :src="entry.observer.serverIcon"
                :class="$style.badge"
                @error="onServerIconError"
              />
              <template v-if="entry.subject">
                <span :class="$style.badgeArrow">→</span>
              </template>
            </template>
            <template v-if="entry.subject">
              <img v-if="entry.subject.avatar" :src="proxyThumbUrl(entry.subject.avatar, 56)" :class="$style.badge" />
              <img
                v-if="entry.subject.serverIcon"
                :src="entry.subject.serverIcon"
                :class="$style.badge"
                @error="onServerIconError"
              />
            </template>
          </span>
          <span :class="$style.rowSummary">{{ summarize(entry) }}</span>
        </div>
        <ColumnEmptyState
          v-if="displayBuffer.length === 0"
          :class="$style.listEmpty"
          :message="i18n.ts._deckStreamInspectorColumn.waiting"
          :image-url="serverInfoImageUrl"
        />
      </div>

      <!-- Resize handle + Detail pane -->
      <div v-if="selectedEntry" :class="$style.divider" @pointerdown="onDividerPointerDown" />
      <div
        v-if="selectedEntry"
        :class="$style.detail"
        :style="{ height: detailHeight + 'px' }"
        @wheel="onDetailWheel"
      >
        <div :class="$style.detailHeader">
          <span :class="$style.detailTitle">{{ kindLabel(selectedEntry.kind) }}</span>
          <span :class="$style.detailTime">{{ formatTime(selectedEntry.ts) }}</span>
        </div>
        <CodeEditor
          :model-value="selectedJson"
          :language="jsonLang"
          :read-only="true"
          :class="$style.editor"
        />
      </div>
    </div>
  </DeckColumn>
</template>

<style module lang="scss">
@use '@/styles/buttons' as *;
@use './column-common.module.scss';

.headerIcon {
  font-size: 1em;
}

.headerBtn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  opacity: var(--nd-icon-opacity);
  transition:
    background var(--nd-duration-fast),
    opacity var(--nd-duration-fast);

  &:hover {
    background: var(--nd-buttonHoverBg);
    opacity: 1;
  }
}

.headerBtnActive {
  color: var(--nd-accentText);
  opacity: 1;
}

.wrapper {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.dashboard {
  // 入りきらない分は折り返して全部見せる。横スクロールにすると、中央寄せで左に
  // はみ出た分へ戻れず、マウスでは送れもしない。corner badge と下線が上下に
  // はみ出すぶん padding と行間で逃がす。
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 14px 16px;
  padding: 12px;
  border-bottom: 1px solid var(--nd-divider);
  flex-shrink: 0;
}

.mark {
  position: relative;
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  gap: 2px;
  // 購読を共有するカラムの種別を並べるので、幅は中身に合わせる
  min-width: 26px;
  height: 26px;
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  opacity: 0.85;
  cursor: pointer;
  --column-badge-border: var(--nd-bg);
  transition:
    opacity var(--nd-duration-fast),
    color var(--nd-duration-fast),
    background var(--nd-duration-fast);

  &:hover {
    opacity: 1;
    background: var(--nd-buttonHoverBg);
  }
}

.markActive {
  opacity: 1;
  color: var(--nd-accentText);

  // ボトムバーの .tabActive と同じ表現: 全面塗りではなく下線バー + accent 文字色
  &::after {
    content: "";
    position: absolute;
    bottom: -5px;
    left: 50%;
    translate: -50% 0;
    width: 16px;
    height: 2.5px;
    border-radius: var(--nd-radius-xs) var(--nd-radius-xs) 0 0;
    background: var(--nd-accent);
  }
}

// 無効化(OFF=除外)したカラム。ボトムバーの非アクティブタブと同じく dim。
.markOff {
  @include nd-interactive;
  opacity: 0.3;

  &:hover {
    opacity: 0.55;
  }
}

.markIcon {
  font-size: 19px;
}

.connDot {
  position: absolute;
  right: -3px;
  bottom: -3px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 1.5px solid var(--nd-bg);
  box-sizing: border-box;
}

.conn_online {
  background: var(--nd-statusOnline);
}

.conn_active {
  background: var(--nd-statusActive);
}

.conn_unknown {
  background: var(--nd-statusUnknown);
}

.conn_offline {
  background: var(--nd-statusOffline);
}

.filters {
  display: flex;
  gap: 4px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--nd-divider);
  flex-wrap: wrap;
  flex-shrink: 0;
}

.pill {
  padding: 2px 8px;
  font-size: var(--nd-font-2xs);
  border-radius: var(--nd-radius-lg);
  border: 1px solid var(--nd-divider);
  color: var(--nd-fg);
  opacity: 0.5;
  transition:
    opacity var(--nd-duration-fast),
    border-color var(--nd-duration-fast);

  &:hover {
    opacity: 0.8;
  }
}

.pillActive {
  opacity: 1;
  border-color: var(--nd-accent);
  color: var(--nd-accentText);
}

.list {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

/* 他のカラムの空状態と同じく面の縦中央に置く (.list は flex ではないので高さで埋める) */
.listEmpty {
  height: 100%;
}

.row {
  display: flex;
  gap: 8px;
  padding: 4px 8px;
  font-size: var(--nd-font-2xs);
  font-family: var(--nd-font-mono);
  cursor: pointer;
  border-bottom: 1px solid transparent;
  white-space: nowrap;
  min-width: max-content;
  transition: background var(--nd-duration-fast);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }
}

.rowSelected {
  background: var(--nd-accent-hover);
  border-bottom-color: var(--nd-divider);
}

.rowTime {
  color: var(--nd-fg);
  opacity: 0.5;
  flex-shrink: 0;
}

.rowKind {
  color: var(--nd-accentText);
  flex-shrink: 0;
  // 種別の語の長さ (note〜mention) で後ろの列がずれないよう、最長の語の幅を取る
  // (等幅なので ch がそのまま字数)
  min-width: 7ch;
}

.rowBadges {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  // アバター + サーバーアイコンの 1 組ぶん (14px x 2 + gap)。片方が欠けても概要の列を保つ
  min-width: 30px;
}

.badge {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  object-fit: cover;
}

.badgeArrow {
  font-size: var(--nd-font-sm);
  opacity: 0.4;
  margin: 0 1px;
}

.rowSummary {
  color: var(--nd-fg);
  opacity: 0.7;
  white-space: nowrap;
}


.divider {
  height: 5px;
  flex-shrink: 0;
  cursor: row-resize;
  background: var(--nd-divider);
  transition: background var(--nd-duration-fast);

  &:hover,
  &:active {
    background: var(--nd-accent);
  }
}

.detail {
  // スクロールはエディタの中だけで持つ。外側で縦に流すと、エディタの横スクロール
  // バーが JSON の最下行の下に行き、長いイベントでは見えなくなる
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  overflow: hidden;
}

.detailHeader {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  font-size: var(--nd-font-xs);
  border-bottom: 1px solid var(--nd-divider);
}

.detailTitle {
  font-weight: var(--nd-weight-bold);
  color: var(--nd-accentText);
}

.detailTime {
  color: var(--nd-fg);
  opacity: 0.5;
  margin-left: auto;
}

.editor {
  flex: 1;
  min-height: 0;
}
</style>
