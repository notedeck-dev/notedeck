<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { NormalizedNote, ServerAdapter } from '@/adapters/types'
import type { Clip } from '@/bindings'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import LoadingSpinner from '@/components/common/LoadingSpinner.vue'
import MkNote from '@/components/common/MkNote.vue'
import { useMultiAccountAdapters } from '@/composables/useMultiAccountAdapters'
import { useNoteVisibility } from '@/composables/useNoteVisibility'
import { usePaginatedList } from '@/composables/usePaginatedList'
import { useWindowExternalLink } from '@/composables/useWindowExternalLink'
import { i18n } from '@/i18n'
import { webUiUrl } from '@/services/safeUrl'
import { useAccountsStore } from '@/stores/accounts'
import { useToast } from '@/stores/toast'
import { AppError } from '@/utils/errors'
import { toggleReaction } from '@/utils/toggleReaction'

const props = defineProps<{
  accountId: string
  clipId: string
}>()

const accountsStore = useAccountsStore()
const toast = useToast()
const { forView, apiFor } = useMultiAccountAdapters()

const account = computed(() =>
  accountsStore.accounts.find((a) => a.id === props.accountId),
)

const clip = ref<Clip | null>(null)
const clipError = ref<AppError | null>(null)
const clipLoading = ref(true)

const NOTES_PAGE_SIZE = 20

let adapter: ServerAdapter | null = null

const {
  items: notes,
  isLoading: notesLoading,
  appError: notesError,
  load: loadNotes,
  loadMore: loadMoreNotes,
  retry: retryNotes,
} = usePaginatedList<NormalizedNote>({
  fetch: (untilId) =>
    adapter
      ? adapter.api.getClipNotes(props.clipId, {
          limit: NOTES_PAGE_SIZE,
          untilId,
        })
      : Promise.resolve([]),
  pageSize: NOTES_PAGE_SIZE,
})

const isOwnClip = computed(
  () => !!clip.value && clip.value.userId === account.value?.userId,
)

// 自分のクリップは「自分が保存した面」なので凍結を貫通させる。他人のクリップは
// 一覧面と同じ全適用（本家 clips/notes も凍結を弾く）（#606）
const { filterVisible } = useNoteVisibility()
const visibleNotes = computed(() =>
  filterVisible(notes.value, { ignoreSuspension: isOwnClip.value }),
)

/**
 * 楽観的更新の差分を反映する。shallowRef 保持なので新オブジェクトへ差し替える。
 * 差分は手元の最新のノートから計算する (#904)
 */
function applyNotePatch(
  target: NormalizedNote,
  compute: (current: NormalizedNote) => Partial<NormalizedNote>,
) {
  notes.value = notes.value.map((n) =>
    n.id === target.id
      ? { ...n, ...compute(n) }
      : n.renote?.id === target.id
        ? { ...n, renote: { ...n.renote, ...compute(n.renote) } }
        : n,
  )
}

async function handleReaction(reaction: string, target: NormalizedNote) {
  if (!adapter) return
  try {
    await toggleReaction(adapter.api, target, reaction, (compute) =>
      applyNotePatch(target, compute),
    )
  } catch (e) {
    const err = AppError.from(e)
    toast.show(
      i18n.tsx._clipDetailContent.reactionFailed({ code: err.displayCode }),
      'error',
    )
  }
}

async function handleVote(choice: number, target: NormalizedNote) {
  if (!adapter) return
  const { votePoll } = await import('@/utils/votePoll')
  try {
    await votePoll(adapter.api, target, choice, (compute) =>
      applyNotePatch(target, compute),
    )
  } catch (e) {
    const err = AppError.from(e)
    toast.show(
      i18n.tsx._clipDetailContent.voteFailed({ code: err.displayCode }),
      'error',
    )
  }
}

const clipWebUrl = computed(() => {
  if (!clip.value || !account.value?.host) return undefined
  return webUiUrl(account.value.host, `/clips/${clip.value.id}`)
})

useWindowExternalLink(() =>
  clipWebUrl.value ? { url: clipWebUrl.value } : null,
)

async function loadClip() {
  clipLoading.value = true
  clipError.value = null
  try {
    clip.value = await (await apiFor(props.accountId)).getClip(props.clipId)
  } catch (e) {
    clipError.value = AppError.from(e)
  } finally {
    clipLoading.value = false
  }
}

let lastScrollCheck = 0
function onScroll(e: Event) {
  const now = Date.now()
  if (now - lastScrollCheck < 200) return
  lastScrollCheck = now
  const el = e.target as HTMLElement
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 300) {
    loadMoreNotes()
  }
}

const togglingFavorite = ref(false)
async function toggleFavorite() {
  if (!clip.value || isOwnClip.value || togglingFavorite.value) return
  togglingFavorite.value = true
  const wasFav = clip.value.isFavorited === true
  try {
    const api = await apiFor(props.accountId)
    if (wasFav) await api.unfavoriteClip(clip.value.id)
    else await api.favoriteClip(clip.value.id)
    clip.value.isFavorited = !wasFav
    clip.value.favoritedCount += wasFav ? -1 : 1
  } catch (e) {
    toast.show(
      i18n.tsx._clipDetailContent.favoriteFailed({
        code: AppError.from(e).displayCode,
      }),
      'error',
    )
  } finally {
    togglingFavorite.value = false
  }
}

async function init() {
  clipLoading.value = true
  clipError.value = null
  const acc = accountsStore.accounts.find((a) => a.id === props.accountId)
  if (!acc) {
    clipError.value = new AppError(
      'ACCOUNT_NOT_FOUND',
      i18n.ts._common.accountNotFound,
    )
    clipLoading.value = false
    return
  }
  try {
    adapter = await forView(acc.id)
  } catch (e) {
    clipError.value = AppError.from(e)
    clipLoading.value = false
    return
  }
  await Promise.all([loadClip(), loadNotes()])
}

onMounted(init)
</script>

<template>
  <div :class="$style.root" @scroll="onScroll">
    <div v-if="clipLoading" :class="$style.loading"><LoadingSpinner /></div>
    <ColumnEmptyState
      v-else-if="clipError"
      :error="clipError"
      :account-id="accountId"
      is-error
      :cta-label="i18n.ts._common.retry"
      cta-icon="ti-refresh"
      @cta="init"
    />
    <template v-else-if="clip">
      <div :class="$style.header">
        <div :class="$style.titleRow">
          <i
            v-if="!clip.isPublic"
            class="ti ti-lock"
            :class="$style.privateIcon"
            :title="i18n.ts._common.private"
          />
          <div :class="$style.title">{{ clip.name }}</div>
        </div>
        <div v-if="clip.description" :class="$style.description">{{ clip.description }}</div>
        <div :class="$style.meta">
          <span v-if="clip.user">
            <i class="ti ti-user" />
            @{{ clip.user.username }}{{ clip.user.host ? `@${clip.user.host}` : '' }}
          </span>
          <button
            v-if="!isOwnClip"
            class="_button"
            :class="[$style.favBtn, { [$style.favActive]: clip.isFavorited }]"
            :disabled="togglingFavorite"
            :aria-label="i18n.ts._clipDetailContent.favorite"
            :aria-pressed="clip.isFavorited === true"
            @click="toggleFavorite"
          >
            <i class="ti ti-star" />
            {{ clip.favoritedCount }}
          </button>
          <span v-else :class="$style.favCount">
            <i class="ti ti-star" />
            {{ clip.favoritedCount }}
          </span>
        </div>
      </div>

      <div :class="$style.notes">
        <MkNote
          v-for="note in visibleNotes"
          :key="note.id"
          :note="note"
          :account-id="accountId"
          @react="handleReaction"
          @vote="handleVote"
        />
        <div v-if="notesLoading" :class="$style.notesLoading">
          <LoadingSpinner />
        </div>
        <ColumnEmptyState
          v-else-if="notesError"
          :error="notesError"
          :account-id="accountId"
          is-error
          :cta-label="i18n.ts._common.retry"
          cta-icon="ti-refresh"
          @cta="retryNotes"
        />
        <ColumnEmptyState
          v-else-if="visibleNotes.length === 0"
          :message="i18n.ts._clipDetailContent.empty"
        />
      </div>
    </template>
  </div>
</template>

<style lang="scss" module>
.root {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow-y: auto;
}

.loading,
.notesLoading {
  padding: 24px;
  text-align: center;
  opacity: 0.7;
}

.header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 20px 16px 12px;
  border-bottom: 1px solid var(--nd-divider);
}

.titleRow {
  display: flex;
  align-items: center;
  gap: 6px;
}

.privateIcon {
  font-size: var(--nd-font-body);
  opacity: 0.7;
}

.title {
  font-size: var(--nd-font-xl);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fgHighlighted);
}

.description {
  font-size: var(--nd-font-body);
  opacity: 0.8;
  white-space: pre-wrap;
  line-height: 1.5;
}

.meta {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: var(--nd-font-sm);
  opacity: 0.7;
}

.favBtn {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: var(--nd-radius-full);
  background: var(--nd-buttonBg);
  color: var(--nd-fg);
  font-size: var(--nd-font-body);
  transition: background var(--nd-duration-base);

  &:hover:not(:disabled) {
    background: var(--nd-buttonHoverBg);
  }

  &:disabled {
    opacity: var(--nd-disabled-opacity);
    cursor: default;
  }
}

.favActive {
  color: var(--nd-warn);
}

.favCount {
  display: flex;
  align-items: center;
  gap: 4px;
}

.notes {
  display: flex;
  flex-direction: column;
}
</style>
