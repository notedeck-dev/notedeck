<script setup lang="ts">
import { ref, watch } from 'vue'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import LoadingSpinner from '@/components/common/LoadingSpinner.vue'
import MkAchievementsGrid from '@/components/common/MkAchievementsGrid.vue'
import { useMultiAccountAdapters } from '@/composables/useMultiAccountAdapters'
import { i18n } from '@/i18n'
import type { Achievement } from '@/services/achievements'
import { AppError } from '@/utils/errors'

const props = defineProps<{
  accountId: string
  userId: string
  active: boolean
  infoImageUrl?: string
  errorImageUrl?: string
}>()

const { apiFor } = useMultiAccountAdapters()

const achievements = ref<Achievement[]>([])
const isLoading = ref(false)
const error = ref<AppError | null>(null)
const loaded = ref(false)

async function load() {
  if (loaded.value) return
  loaded.value = true
  isLoading.value = true
  error.value = null
  try {
    achievements.value = (await (
      await apiFor(props.accountId)
    ).getUserAchievements(props.userId)) as Achievement[]
  } catch (e) {
    error.value = AppError.from(e)
    loaded.value = false
  } finally {
    isLoading.value = false
  }
}

watch(
  () => props.active,
  (active) => {
    if (active) void load()
  },
  { immediate: true },
)
</script>

<template>
  <div v-show="active" :class="$style.pane">
    <div v-if="isLoading" :class="$style.stateMessage">
      <LoadingSpinner />
    </div>
    <ColumnEmptyState
      v-else-if="error"
      :error="error"
      :account-id="accountId"
      is-error
      :image-url="errorImageUrl"
      :cta-label="i18n.ts._common.retry"
      cta-icon="ti-refresh"
      @cta="load"
    />
    <ColumnEmptyState
      v-else-if="achievements.length === 0"
      :message="i18n.ts._userProfileAchievementsPane.empty"
      :image-url="infoImageUrl"
    />
    <MkAchievementsGrid v-else :achievements="achievements" />
  </div>
</template>

<style lang="scss" module>
.pane {
  padding: 4px;
}

.stateMessage {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2rem;
  color: var(--nd-fg);
  opacity: 0.6;
  font-size: var(--nd-font-body);
}
</style>
