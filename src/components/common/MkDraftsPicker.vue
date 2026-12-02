<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  NormalizedNote,
  NormalizedUser,
  NoteVisibility,
} from '@/adapters/types'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import LoadingSpinner from '@/components/common/LoadingSpinner.vue'
import MkNote from '@/components/common/MkNote.vue'
import PopupMenu from '@/components/common/PopupMenu.vue'
import ColumnTabs, { type ColumnTabDef } from '@/components/deck/ColumnTabs.vue'
import {
  deleteDraft,
  draftsVersion,
  loadAllDrafts,
  refreshDrafts,
  type StoredDraft,
} from '@/composables/useDrafts'
import { useTabSlide } from '@/composables/useTabSlide'
import { i18n } from '@/i18n'
import { localNoteIdentity } from '@/services/noteUrl'
import { isPastSchedule } from '@/services/scheduleTime'
import { type Account, useAccountsStore } from '@/stores/accounts'
import { useConfirm } from '@/stores/confirm'
import { useServersStore } from '@/stores/servers'
import { useThemeStore } from '@/stores/theme'
import { useToast } from '@/stores/toast'
import { AppError } from '@/utils/errors'
import {
  formatScheduleAbsolute,
  formatScheduleRelative,
} from '@/utils/scheduleFormat'

const props = defineProps<{
  accountId: string
  /** Misskey 2025.10+ の `features.scheduledNotes` 判定結果。親から渡す。 */
  supportsScheduledNotes?: boolean
}>()

const emit = defineEmits<{
  pick: [key: string, draft: StoredDraft]
  close: []
}>()

const activeTab = ref<string>('drafts')
const bodyRef = ref<HTMLElement | null>(null)

const accountsStore = useAccountsStore()
const serversStore = useServersStore()
const themeStore = useThemeStore()
const { confirm } = useConfirm()
const toast = useToast()

const account = computed<Account | undefined>(() =>
  accountsStore.accounts.find((a) => a.id === props.accountId),
)

/** 空状態に出すサーバー側の案内画像（infoImageUrl） */
const serverInfoImage = computed(() => {
  const host = account.value?.host
  return host ? serversStore.servers.get(host)?.infoImageUrl : undefined
})

/** Per-account custom server theme so the picker matches the post form. */
const themeVars = computed(() =>
  themeStore.getStyleVarsForAccount(props.accountId),
)

interface DraftContext {
  kind: 'reply' | 'renote' | 'note' | 'channel-note'
  channelId: string | null
  refId: string | null
}

interface DraftEntry {
  key: string
  draft: StoredDraft
  context: DraftContext
  note: NormalizedNote
}

function contextOf(stored: StoredDraft): DraftContext {
  if (stored.replyId) {
    return { kind: 'reply', channelId: null, refId: stored.replyId }
  }
  if (stored.renoteId) {
    return { kind: 'renote', channelId: null, refId: stored.renoteId }
  }
  if (stored.channelId) {
    return {
      kind: 'channel-note',
      channelId: stored.channelId,
      refId: null,
    }
  }
  return { kind: 'note', channelId: null, refId: null }
}

function userFromAccount(acc: Account): NormalizedUser {
  return {
    id: acc.userId,
    username: acc.username,
    host: null,
    name: acc.displayName ?? null,
    avatarUrl: acc.avatarUrl ?? null,
  }
}

function toPreviewNote(acc: Account, stored: StoredDraft): NormalizedNote {
  const d = stored.data
  return {
    id: `draft:${acc.id}:${stored.id}`,
    _accountId: acc.id,
    _serverHost: acc.host,
    _identity: localNoteIdentity(acc.host, `draft:${acc.id}:${stored.id}`),
    _isOrigin: true,
    _identityTrusted: true,
    contentHidden: false,
    createdAt: stored.updatedAt,
    text: d.text || null,
    cw: d.showCw && d.cw ? d.cw : null,
    user: userFromAccount(acc),
    visibility: d.visibility as NoteVisibility,
    emojis: {},
    reactionEmojis: {},
    reactions: {},
    renoteCount: 0,
    repliesCount: 0,
    files: [],
    localOnly: d.localOnly,
    replyId: stored.replyId,
    renoteId: stored.renoteId,
    channelId: stored.channelId,
  }
}

const loaded = ref(false)

watch(
  () => props.accountId,
  async (id) => {
    loaded.value = false
    try {
      await refreshDrafts(id)
    } catch (e) {
      // 下書き API の無いサーバーや通信断。投稿フォームでは前回の一覧 (無ければ空)
      // を見せれば足りる
      console.warn('[drafts] list failed:', AppError.from(e).message)
    } finally {
      loaded.value = true
    }
  },
  { immediate: true },
)

const allEntries = computed<DraftEntry[]>(() => {
  void draftsVersion.value
  if (!loaded.value || !account.value) return []
  const map = loadAllDrafts(props.accountId)
  const acc = account.value
  const out: DraftEntry[] = []
  for (const stored of Object.values(map)) {
    const ctx = contextOf(stored)
    out.push({
      key: stored.id,
      draft: stored,
      context: ctx,
      note: toPreviewNote(acc, stored),
    })
  }
  return out
})

// 予約投稿の判定は scheduledAt 有無のみで行う。isActuallyScheduled は
// サーバー（特にフォーク）が list のレスポンスに含めないことがあり、
// そのフィールドを頼るとタブ間でアイテムが消失する。
const regularEntries = computed<DraftEntry[]>(() =>
  allEntries.value
    .filter((e) => e.draft.data.scheduledAt == null)
    .sort((a, b) => b.draft.updatedAt.localeCompare(a.draft.updatedAt)),
)

const scheduledEntries = computed<DraftEntry[]>(() =>
  allEntries.value
    .filter((e) => e.draft.data.scheduledAt != null)
    .sort((a, b) =>
      (a.draft.data.scheduledAt ?? '').localeCompare(
        b.draft.data.scheduledAt ?? '',
      ),
    ),
)

const entries = computed<DraftEntry[]>(() =>
  activeTab.value === 'scheduled'
    ? scheduledEntries.value
    : regularEntries.value,
)

const regularCount = computed(() => regularEntries.value.length)
const scheduledCount = computed(() => scheduledEntries.value.length)

// 予約タブは非対応サーバーでも既存 draft が残っている限り見せる（誤って
// 作成された予約を取消できるようにするため）。新規作成はフォームの日時
// ピッカーが出ないので自然に塞がる。
const showScheduledTab = computed(
  () => props.supportsScheduledNotes === true || scheduledCount.value > 0,
)

// supportsScheduledNotes が false になった / 予約が0件になったら drafts に戻す
watch([showScheduledTab, scheduledCount], () => {
  if (activeTab.value === 'scheduled' && !showScheduledTab.value) {
    activeTab.value = 'drafts'
  }
})

const tabs = computed<ColumnTabDef[]>(() => {
  const out: ColumnTabDef[] = [
    {
      value: 'drafts',
      label: regularCount.value
        ? i18n.tsx._mkDraftsPicker.draftsTabCount({ count: regularCount.value })
        : i18n.ts._mkDraftsPicker.draftsTab,
      icon: 'notes',
    },
  ]
  if (showScheduledTab.value) {
    out.push({
      value: 'scheduled',
      label: scheduledCount.value
        ? i18n.tsx._mkDraftsPicker.scheduledTabCount({
            count: scheduledCount.value,
          })
        : i18n.ts._mkDraftsPicker.scheduledTab,
      icon: 'calendar-time',
    })
  }
  return out
})

useTabSlide(
  computed(() => tabs.value.findIndex((t) => t.value === activeTab.value)),
  bodyRef,
)

// 予約タブを見ている間だけ "あと30分" 等の相対時刻をリアクティブ更新する。
// onCleanup が前回タイマーを必ず止めるので、アンマウント時も漏れない。
const nowMs = ref(Date.now())
watch(
  activeTab,
  (t, _, onCleanup) => {
    if (t !== 'scheduled') return
    nowMs.value = Date.now()
    const tm = setInterval(() => (nowMs.value = Date.now()), 30_000)
    onCleanup(() => clearInterval(tm))
  },
  { immediate: true },
)

function contextLabel(ctx: DraftContext): string {
  switch (ctx.kind) {
    case 'reply':
      return i18n.ts._common.reply
    case 'renote':
      return i18n.ts._common.quote
    case 'channel-note':
      return i18n.ts._mkDraftsPicker.contextChannel
    default:
      return ''
  }
}

function contextIcon(ctx: DraftContext): string {
  switch (ctx.kind) {
    case 'reply':
      return 'ti ti-arrow-back-up'
    case 'renote':
      return 'ti ti-quote'
    case 'channel-note':
      return 'ti ti-device-tv'
    default:
      return 'ti ti-pencil'
  }
}

function truncate(s: string, max: number): string {
  const t = s.trim()
  if (t.length <= max) return t
  return `${t.slice(0, max)}…`
}

function onPick(entry: DraftEntry) {
  emit('pick', entry.key, entry.draft)
}

// --- Custom right-click menu (overrides MkNote's default NoteMoreMenu) ---
const menuEntry = ref<DraftEntry | null>(null)
const menuRef = ref<InstanceType<typeof PopupMenu>>()

function onContextMenu(e: MouseEvent, entry: DraftEntry) {
  e.preventDefault()
  e.stopPropagation()
  menuEntry.value = entry
  menuRef.value?.open(e)
}

function closeMenu() {
  menuRef.value?.close()
}

async function onDelete(entry: DraftEntry) {
  const isScheduled = entry.draft.data.scheduledAt != null
  const ok = await confirm({
    title: isScheduled
      ? i18n.ts._mkDraftsPicker.cancelScheduledTitle
      : i18n.ts._mkDraftsPicker.deleteDraftTitle,
    message: isScheduled
      ? i18n.ts._mkDraftsPicker.confirmCancelScheduled
      : i18n.ts._mkDraftsPicker.confirmDeleteDraft,
    okLabel: isScheduled
      ? i18n.ts._mkDraftsPicker.cancelOk
      : i18n.ts._common.delete,
    type: 'danger',
  })
  if (!ok) return
  try {
    await deleteDraft(props.accountId, entry.key)
    toast.show(
      isScheduled
        ? i18n.ts._mkDraftsPicker.scheduledCancelled
        : i18n.ts._mkDraftsPicker.draftDeleted,
      'info',
    )
  } catch (e) {
    toast.show(
      isScheduled
        ? i18n.tsx._mkDraftsPicker.cancelFailed({
            error: e instanceof Error ? e.message : String(e),
          })
        : i18n.tsx._mkDraftsPicker.deleteFailed({
            error: e instanceof Error ? e.message : String(e),
          }),
      'error',
    )
  }
}

async function onDeleteAll() {
  if (regularCount.value === 0) return
  const ok = await confirm({
    title: i18n.ts._mkDraftsPicker.deleteAll,
    message: i18n.tsx._mkDraftsPicker.confirmDeleteAll_plural({
      count: regularCount.value,
    }),
    okLabel: i18n.ts._mkDraftsPicker.deleteAllOk,
    type: 'danger',
  })
  if (!ok) return
  // 予約投稿を誤って巻き込まないよう、下書きタブのエントリだけを個別削除
  const results = await Promise.allSettled(
    regularEntries.value.map((e) => deleteDraft(props.accountId, e.key)),
  )
  const failed = results.filter((r) => r.status === 'rejected').length
  if (failed === 0) {
    toast.show(i18n.ts._mkDraftsPicker.allDeleted, 'info')
  } else {
    toast.show(
      i18n.tsx._mkDraftsPicker.deleteAllPartlyFailed({ count: failed }),
      'warning',
    )
  }
}
</script>

<template>
  <div :class="$style.draftsPicker" :style="themeVars" @click.stop>
    <!-- Tabs: 既存カラム/ウィンドウのタブと同一 UX。横スクロール + 横スワイプ対応 -->
    <ColumnTabs
      v-model="activeTab"
      :tabs="tabs"
      :swipe-target="bodyRef"
      scrollable
    >
      <template #trailing>
        <div :class="$style.trailingBtns">
          <button
            v-if="activeTab === 'drafts' && regularCount > 0"
            class="_button"
            :class="$style.dpHeaderBtn"
            :title="i18n.ts._mkDraftsPicker.deleteAll"
            @click="onDeleteAll"
          >
            <i class="ti ti-trash" />
          </button>
          <button
            class="_button"
            :class="$style.dpHeaderBtn"
            :title="i18n.ts._common.close"
            @click="emit('close')"
          >
            <i class="ti ti-x" />
          </button>
        </div>
      </template>
    </ColumnTabs>

    <!-- Body -->
    <div ref="bodyRef" :class="$style.dpBody">
      <div v-if="!loaded" :class="$style.dpEmpty"><LoadingSpinner /></div>
      <ColumnEmptyState
        v-else-if="entries.length === 0"
        :message="activeTab === 'scheduled' ? i18n.ts._mkDraftsPicker.noScheduled : i18n.ts._mkDraftsPicker.noDrafts"
        :image-url="serverInfoImage"
      />
      <div v-else :class="$style.dpList">
        <div
          v-for="entry in entries"
          :key="entry.key"
          :class="$style.item"
          @contextmenu.capture="onContextMenu($event, entry)"
        >
          <div
            v-if="contextLabel(entry.context)"
            :class="$style.meta"
          >
            <span :class="$style.metaCtx">
              <i :class="contextIcon(entry.context)" />
              {{ contextLabel(entry.context) }}
            </span>
            <span
              v-if="entry.context.refId && (entry.context.kind === 'reply' || entry.context.kind === 'renote')"
              :class="$style.metaRef"
              :title="entry.context.refId"
            >{{ truncate(entry.context.refId, 14) }}</span>
            <span
              v-if="entry.context.channelId"
              :class="$style.metaChannel"
              :title="entry.context.channelId"
            >
              <i class="ti ti-device-tv" />
              {{ truncate(entry.context.channelId, 12) }}
            </span>
          </div>
          <!-- capture-phase click: MkNote 内部の navigateToDetail (合成IDなので
               404 になる) より先に拾って投稿フォーム復元に振り替える。 -->
          <div
            :class="$style.itemNoteBtn"
            role="button"
            tabindex="0"
            :title="i18n.ts._mkDraftsPicker.restoreThis"
            @click.capture.prevent.stop="onPick(entry)"
            @keydown.enter="onPick(entry)"
            @keydown.space.self.prevent="onPick(entry)"
          >
            <MkNote :note="entry.note" embedded />
            <span
              v-if="entry.draft.data.scheduledAt"
              :class="[
                $style.scheduledBadge,
                isPastSchedule(entry.draft.data.scheduledAt, nowMs) &&
                  $style.scheduledBadgePast,
              ]"
              :title="formatScheduleAbsolute(entry.draft.data.scheduledAt, nowMs)"
            >
              <i class="ti ti-clock" />
              <span :class="$style.scheduledBadgeRel">
                {{ formatScheduleRelative(entry.draft.data.scheduledAt, nowMs) }}
              </span>
              <span :class="$style.scheduledBadgeAbs">
                {{ formatScheduleAbsolute(entry.draft.data.scheduledAt, nowMs) }}
              </span>
            </span>
          </div>
          <!-- 削除 / 予約の取り消しは右クリック・長押しのメニューにしか無かった。見える入口を置く -->
          <button
            class="_button"
            :class="[$style.dpHeaderBtn, $style.itemMenuBtn]"
            :aria-label="i18n.ts._common.menu"
            :title="i18n.ts._common.menu"
            @click="onContextMenu($event, entry)"
          >
            <i class="ti ti-dots" />
          </button>
        </div>
      </div>
    </div>

  </div>

  <!-- Context menu -->
  <PopupMenu ref="menuRef" :style="themeVars">
    <template v-if="menuEntry">
      <button class="_popupItem" @click="onPick(menuEntry); closeMenu()">
        <i :class="menuEntry.draft.data.scheduledAt ? 'ti ti-pencil' : 'ti ti-arrow-back-up'" />
        {{ menuEntry.draft.data.scheduledAt ? i18n.ts._mkDraftsPicker.editContentAndTime : i18n.ts._mkDraftsPicker.restoreToForm }}
      </button>
      <div class="_popupDivider" />
      <button class="_popupItem _popupItemDanger" @click="onDelete(menuEntry); closeMenu()">
        <i class="ti ti-trash" />
        {{ menuEntry.draft.data.scheduledAt ? i18n.ts._mkDraftsPicker.cancelSchedule : i18n.ts._common.delete }}
      </button>
    </template>
  </PopupMenu>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
.draftsPicker {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 520px;
  max-height: min(75vh, 640px);
  margin: 0 16px 16px;
  background: var(--nd-panelBg, var(--nd-popup));
  border-radius: var(--nd-radius);
  overflow: hidden;
  box-shadow: var(--nd-shadow-l);
}

.trailingBtns {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  padding-right: 8px;
}

.dpHeaderBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--nd-radius-sm);
  color: var(--nd-fg);
  opacity: 0.6;
  transition: opacity var(--nd-duration-base), background var(--nd-duration-base);

  &:hover {
    opacity: 1;
    background: color-mix(in srgb, var(--nd-fg) 5%, transparent);
  }
}

.dpBody {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.dpList {
  display: flex;
  flex-direction: column;
}

.item {
  @include nd-interactive;
  position: relative;
  // 右端に「…」ボタンの列を取る (meta は 2 列ぶち抜き)
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  border-bottom: 1px solid var(--nd-divider);

  &:last-child {
    border-bottom: none;
  }

  &:hover {
    background: color-mix(in srgb, var(--nd-fg) 1.5%, transparent);
  }
}

.meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  padding: 8px 14px 0;
  font-size: var(--nd-font-xs);
  opacity: 0.8;
  grid-column: 1 / -1;
}

.itemMenuBtn {
  margin: 8px 8px 0 0;
}

.metaCtx {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: var(--nd-weight-bold);
}

.metaRef {
  font-family: var(--nd-font-mono);
  opacity: 0.7;
}

.metaChannel {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: var(--nd-radius-full);
  background: color-mix(in srgb, var(--nd-fg) 6%, transparent);
}

.itemNoteBtn {
  position: relative;
  display: block;
  width: 100%;
  text-align: left;
  cursor: pointer;
}

/* 予約時刻バッジ: ノートプレビュー内の右下に重ねる */
.scheduledBadge {
  position: absolute;
  right: 12px;
  bottom: 10px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: var(--nd-radius-full);
  background: color-mix(in srgb, var(--nd-accent) 15%, transparent);
  color: var(--nd-accentText);
  font-size: var(--nd-font-md);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
  backdrop-filter: blur(8px);
}

.scheduledBadgeRel {
  font-weight: var(--nd-weight-bold);
}

.scheduledBadgeAbs {
  opacity: 0.7;
  font-size: var(--nd-font-body);

  &::before {
    content: '·';
    margin-right: 4px;
    opacity: 0.7;
  }
}

.scheduledBadgePast {
  background: color-mix(in srgb, var(--nd-danger, #e64c4c) 18%, transparent);
  color: var(--nd-danger, #e64c4c);
}

.dpEmpty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 40px 16px;
  text-align: center;
}
</style>
