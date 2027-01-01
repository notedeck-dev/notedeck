<script setup lang="ts">
import { computed, ref } from 'vue'
import { i18n } from '@/i18n'
import type { FollowApi, FollowState } from '@/services/followTransition'
import { useConfirm } from '@/stores/confirm'
import { useToast } from '@/stores/toast'
import { AppError } from '@/utils/errors'
import { executeFollowAction } from '@/utils/followAction'

/**
 * 正準フォローボタン (#752)。hover での解除表示・解除/取消の確認ダイアログ・
 * 鍵アカウントの承認待ち遷移までを内包する。状態は props で受け、成功時の
 * 遷移後状態を update で返す (反映は呼び出し側)。
 * UserProfileHero / FollowListContent / MkUserPopup で共用。
 */
const props = withDefaults(
  defineProps<{
    userId: string
    /** 確認ダイアログの表示用 */
    username: string
    isFollowing: boolean
    hasPendingRequest?: boolean
    /** 相互フォローのラベル表示用 */
    isFollowed?: boolean
    /** 鍵アカウントか。undefined = 不明 (resolvePending で確定する) */
    isLocked?: boolean
    api: FollowApi | null
    /** isLocked 不明時、follow 後に承認待ちか確定する (getUserRelations 等) */
    resolvePending?: (() => Promise<boolean>) | null
    disabled?: boolean
    /** md = プロフィールヒーロー、sm = 一覧行・ポップアップ */
    size?: 'sm' | 'md'
  }>(),
  {
    hasPendingRequest: false,
    isFollowed: false,
    isLocked: undefined,
    resolvePending: null,
    disabled: false,
    size: 'sm',
  },
)

const emit = defineEmits<{
  update: [state: FollowState]
}>()

const hover = ref(false)
const loading = ref(false)
const { confirm } = useConfirm()
const toast = useToast()

const label = computed(() => {
  if (props.hasPendingRequest) {
    return hover.value
      ? i18n.ts._mkFollowButton.cancelRequest
      : i18n.ts._mkFollowButton.pending
  }
  if (props.isFollowing) {
    if (hover.value) return i18n.ts._mkFollowButton.unfollow
    return props.isFollowed
      ? i18n.ts._mkFollowButton.mutual
      : i18n.ts._mkFollowButton.following
  }
  return i18n.ts._mkFollowButton.follow
})

// いまの状態で取りうるラベル。重ねて置いて、hover と読み込み中で幅を変えない
const stateLabels = computed(() => {
  if (props.hasPendingRequest) {
    return [
      i18n.ts._mkFollowButton.pending,
      i18n.ts._mkFollowButton.cancelRequest,
    ]
  }
  if (props.isFollowing) {
    return [
      props.isFollowed
        ? i18n.ts._mkFollowButton.mutual
        : i18n.ts._mkFollowButton.following,
      i18n.ts._mkFollowButton.unfollow,
    ]
  }
  return [i18n.ts._mkFollowButton.follow]
})

async function onClick() {
  if (!props.api || loading.value) return
  // フォロー解除だけは誤タップに備えて確認を挟む (リクエスト取消は再申請可能)
  if (props.isFollowing && !props.hasPendingRequest) {
    const ok = await confirm({
      title: i18n.ts._mkFollowButton.unfollow,
      message: i18n.tsx._mkFollowButton.confirmUnfollow({
        username: props.username,
      }),
      okLabel: i18n.ts._mkFollowButton.unfollowOk,
      type: 'danger',
    })
    if (!ok) return
  }
  loading.value = true
  try {
    const next = await executeFollowAction(
      props.api,
      props.userId,
      {
        isFollowing: props.isFollowing,
        hasPendingFollowRequestFromYou: props.hasPendingRequest,
      },
      {
        isLocked: props.isLocked,
        resolvePending: props.resolvePending ?? undefined,
      },
    )
    emit('update', next)
  } catch (e) {
    const err = AppError.from(e)
    console.error('[follow:toggle]', err.code, err.message)
    toast.show(i18n.tsx._mkFollowButton.failed({ hint: err.hint }), 'error')
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <button
    class="_button"
    :class="[
      $style.followBtn,
      $style[size],
      { [$style.following]: isFollowing || hasPendingRequest },
    ]"
    :disabled="disabled || loading || !api"
    @click.stop="onClick"
    @mouseenter="hover = true"
    @mouseleave="hover = false"
  >
    <span :class="$style.stack">
      <span
        v-for="l in stateLabels"
        :key="l"
        :class="[$style.stackItem, (loading || l !== label) && $style.stackHidden]"
      >{{ l }}</span>
      <i v-if="loading" class="ti ti-loader-2 nd-spin" :class="$style.stackItem" />
    </span>
    <!-- 処理中も場所は残す (消すとボタンの幅が変わる) -->
    <i
      class="ti"
      :class="[
        $style.icon,
        loading && $style.stackHidden,
        hasPendingRequest ? 'ti-hourglass-empty' : isFollowing ? 'ti-minus' : 'ti-plus',
      ]"
    />
  </button>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
/* 配色は本家 MkFollowButton と同じ (#1045): 未フォローは白地にアクセント色の枠、
   フォロー済み・許可待ちはアクセント色の塗り。枠は ._button の border: none と
   ぶつからないよう内側の影で引く */
.followBtn {
  @include nd-interactive;
  display: inline-flex;
  align-items: center;
  border-radius: var(--nd-radius-full);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fgOnWhite);
  background: #fff;
  box-shadow: inset 0 0 0 1px var(--nd-accent);
  white-space: nowrap;
  flex-shrink: 0;

  &:disabled {
    opacity: var(--nd-disabled-opacity);
  }

  &.following {
    background: var(--nd-accent);
    color: var(--nd-fgOnAccent);

    &:hover:not(:disabled) {
      background: hsl(from var(--nd-accent) h s calc(l + 10));
      box-shadow: inset 0 0 0 1px hsl(from var(--nd-accent) h s calc(l + 10));
    }

    &:active:not(:disabled) {
      background: hsl(from var(--nd-accent) h s calc(l - 10));
      box-shadow: inset 0 0 0 1px hsl(from var(--nd-accent) h s calc(l - 10));
    }
  }
}

.icon {
  margin-left: 6px;
}

.stack {
  display: grid;
  place-items: center;
}

.stackItem {
  grid-area: 1 / 1;
}

.stackHidden {
  visibility: hidden;
}

.md {
  height: 31px;
  padding: 0 8px 0 12px;
  font-size: 14px;
}

.sm {
  padding: 6px 12px;
  font-size: var(--nd-font-xs);
}
</style>
