<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { NormalizedUser } from '@/adapters/types'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import MkAvatar from '@/components/common/MkAvatar.vue'
import MkMfm from '@/components/common/MkMfm.vue'
import { useColumnPullScroller } from '@/composables/useColumnPullScroller'
import { useColumnSetup } from '@/composables/useColumnSetup'
import { useMultiAccountAdapters } from '@/composables/useMultiAccountAdapters'
import { useNavigation } from '@/composables/useNavigation'
import { useTabSlide } from '@/composables/useTabSlide'
import { i18n } from '@/i18n'
import { useAccountsStore } from '@/stores/accounts'
import type { DeckColumn as DeckColumnType } from '@/stores/deck'
import { useServersStore } from '@/stores/servers'
import { useToast } from '@/stores/toast'
import { AppError } from '@/utils/errors'
import type { ColumnTabDef } from './ColumnTabs.vue'
import ColumnTabs from './ColumnTabs.vue'
import DeckColumn from './DeckColumn.vue'

interface FollowRequest {
  id: string
  follower: NormalizedUser
  followee: NormalizedUser
  /** Account this request belongs to (set in cross-account mode) */
  _accountId?: string
}

type TabValue = 'received' | 'sent'

const props = defineProps<{
  column: DeckColumnType
}>()

const isCrossAccount = computed(() => props.column.accountId == null)
const accountsStore = useAccountsStore()

const { navigateToUser: navToUser } = useNavigation()
const serversStore = useServersStore()

const {
  account,
  columnThemeVars,
  serverInfoImageUrl,
  serverErrorImageUrl,
  isLoggedOut,
  isLoading,
  error,
  withLoading,
  scroller,
  scrollToTop,
  initAdapter,
} = useColumnSetup(() => props.column)
useColumnPullScroller(scroller)
const toast = useToast()
const multiAdapters = useMultiAccountAdapters()

/** 全アカウント面は共有キャッシュの adapter、per-account はカラムの adapter */
async function apiFor(accountId: string) {
  const adapter = isCrossAccount.value
    ? await multiAdapters.getOrCreate(accountId)
    : await initAdapter()
  if (!adapter) throw new Error(`account not found: ${accountId}`)
  return adapter.api
}

const requests = ref<FollowRequest[]>([])
const actionStates = ref<Record<string, 'accepted' | 'rejected' | 'canceled'>>(
  {},
)
/** スワイプ対象は空表示でも常に存在する body 側 (scroller は条件付き描画) */
const bodyRef = ref<HTMLElement | null>(null)

const activeTab = ref<TabValue>('received')
const tabDefs: ColumnTabDef[] = [
  {
    value: 'received',
    get label() {
      return i18n.ts._deckFollowRequestsColumn.received
    },
    icon: 'download',
  },
  {
    value: 'sent',
    get label() {
      return i18n.ts._deckFollowRequestsColumn.sent
    },
    icon: 'upload',
  },
]
const frTabIndex = computed(() =>
  tabDefs.findIndex((t) => t.value === activeTab.value),
)
useTabSlide(frTabIndex, bodyRef)

/** 受信タブは相手=follower、送信タブは相手=followee */
function requestUser(req: FollowRequest): NormalizedUser {
  return activeTab.value === 'sent' ? req.followee : req.follower
}

const emptyMessage = computed(() =>
  activeTab.value === 'sent'
    ? i18n.ts._deckFollowRequestsColumn.noSentRequests
    : i18n.ts._deckFollowRequestsColumn.noRequests,
)

async function fetchForAccount(
  accountId: string,
  tab: TabValue,
): Promise<FollowRequest[]> {
  const api = await apiFor(accountId)
  return (
    tab === 'sent' ? api.getSentFollowRequests(30) : api.getFollowRequests(30)
  ) as Promise<FollowRequest[]>
}

async function fetchRequests() {
  if (isCrossAccount.value) {
    await fetchRequestsCrossAccount()
  } else {
    await fetchRequestsPerAccount()
  }
}

// タブ切替で新しい fetch が走ったら、旧タブの結果は捨てる (withLoading の stillCurrent)
function fetchRequestsPerAccount() {
  const acc = account.value
  if (!acc) return
  const tab = activeTab.value
  return withLoading(async (stillCurrent) => {
    const reqs = await fetchForAccount(acc.id, tab)
    if (!stillCurrent()) return
    requests.value = reqs
  })
}

function fetchRequestsCrossAccount() {
  const tab = activeTab.value
  const accounts = accountsStore.accounts.filter((a) => a.hasToken)
  return withLoading(async (stillCurrent) => {
    const results = await Promise.allSettled(
      accounts.map(async (acc) => {
        const reqs = await fetchForAccount(acc.id, tab)
        return reqs.map((r) => ({ ...r, _accountId: acc.id }))
      }),
    )
    if (!stillCurrent()) return

    const allRequests: FollowRequest[] = []
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) {
        allRequests.push(...r.value)
      }
    }
    requests.value = allRequests
  })
}

/** 行ごとの処理中の操作 (二度押し防止とスピナー) */
const pendingActions = ref<
  Record<string, 'accepted' | 'rejected' | 'canceled'>
>({})

async function handleAction(
  req: FollowRequest,
  action: 'accepted' | 'rejected' | 'canceled',
) {
  const accountId = isCrossAccount.value ? req._accountId : account.value?.id
  if (!accountId) return
  const key = reqKey(req)
  if (pendingActions.value[key]) return
  pendingActions.value = { ...pendingActions.value, [key]: action }

  try {
    const api = await apiFor(accountId)
    if (action === 'accepted') {
      await api.acceptFollowRequest(req.follower.id)
    } else if (action === 'rejected') {
      await api.rejectFollowRequest(req.follower.id)
    } else {
      await api.cancelFollowRequest(req.followee.id)
    }
    actionStates.value = { ...actionStates.value, [reqKey(req)]: action }
  } catch (e) {
    const appErr = AppError.from(e)
    // 相手が取り下げた等でリクエストが既に無い (accept: NO_FOLLOW_REQUEST /
    // cancel: FOLLOW_REQUEST_NOT_FOUND)。reject はサーバーがエラーにしない
    if (
      appErr.apiCode === 'NO_FOLLOW_REQUEST' ||
      appErr.apiCode === 'FOLLOW_REQUEST_NOT_FOUND'
    ) {
      actionStates.value = { ...actionStates.value, [reqKey(req)]: action }
    } else {
      toast.show(
        i18n.tsx._deckFollowRequestsColumn.failed({
          code: appErr.displayCode,
        }),
        'error',
      )
    }
  } finally {
    const { [key]: _, ...rest } = pendingActions.value
    pendingActions.value = rest
  }
}

/** 行キー。リクエスト ID はサーバー内でしか一意でない (#1010) */
function reqKey(req: FollowRequest): string {
  return `${req._accountId ?? ''}:${req.id}`
}

function getRequestAccountId(req: FollowRequest): string | undefined {
  return isCrossAccount.value
    ? req._accountId
    : (props.column.accountId ?? undefined)
}

/** Resolve the account that owns a request (for cross-account support) */
function resolveReqAccount(req: FollowRequest) {
  if (!isCrossAccount.value) return account.value
  return accountsStore.accounts.find((a) => a.id === req._accountId)
}

function getRequestServerHost(req: FollowRequest): string | undefined {
  return resolveReqAccount(req)?.host
}

/** Get the server favicon URL for a request's account */
function resolveReqServerIcon(req: FollowRequest): string | null {
  const acc = resolveReqAccount(req)
  if (!acc) return null
  const info = serversStore.servers.get(acc.host)
  return info?.iconUrl || `https://${acc.host}/favicon.ico`
}

/** Whether to show the server badge on a request (cross-account columns with 2+ accounts) */
function shouldShowServerBadge(req: FollowRequest): boolean {
  if (!isCrossAccount.value) return false
  if (accountsStore.accounts.length < 2) return false
  return resolveReqAccount(req) != null
}

/** Tooltip shown on the server badge: `@username@host` */
function reqBadgeTitle(req: FollowRequest): string | undefined {
  const acc = resolveReqAccount(req)
  if (!acc) return undefined
  return `@${acc.username}@${acc.host}`
}

function displayName(user: NormalizedUser): string {
  if (user.host) return `@${user.username}@${user.host}`
  return `@${user.username}`
}

watch(activeTab, () => {
  requests.value = []
  fetchRequests()
})

onMounted(() => {
  fetchRequests()
})

// アカウントの追加・削除・ログイン状態の変化に追随する (全アカウント面)
watch(
  () => accountsStore.accounts.map((a) => `${a.id}:${a.hasToken}`).join(','),
  () => {
    if (isCrossAccount.value) fetchRequests()
  },
)
</script>

<template>
  <DeckColumn
    :column-id="column.id"
    :title="column.name || i18n.ts._columns.followRequests"
    :theme-vars="columnThemeVars"
    require-account
    @header-click="scrollToTop"
    :pull-refresh="fetchRequests"
    @refresh="fetchRequests"
  >
    <template #header-icon>
      <i class="ti ti-user-plus" :class="$style.tlHeaderIcon" />
    </template>

    <template #header-meta>
    </template>

    <template #header-extra>
      <ColumnTabs
        v-model="activeTab"
        :tabs="tabDefs"
        :swipe-target="bodyRef"
      />
    </template>

    <ColumnEmptyState
      v-if="error && !isLoggedOut"
      :error="error"
      :account-id="column.accountId"
      is-error
      :image-url="serverErrorImageUrl"
      :cta-label="i18n.ts._common.retry"
      cta-icon="ti-refresh"
      @cta="fetchRequests"
    />

    <div v-else ref="bodyRef" :class="$style.frBody">
      <ColumnEmptyState
        v-if="requests.length === 0 && !isLoading"
        :message="emptyMessage"
        :image-url="serverInfoImageUrl"
      />

      <div v-else ref="scroller" :class="$style.frScroller">
        <div
          v-for="req in requests"
          :key="reqKey(req)"
          :class="$style.frItem"
        >
          <div :class="$style.frUser" role="button" tabindex="0" @click="getRequestAccountId(req) && navToUser(getRequestAccountId(req)!, requestUser(req).id)" @keydown.enter="getRequestAccountId(req) && navToUser(getRequestAccountId(req)!, requestUser(req).id)" @keydown.space.self.prevent="getRequestAccountId(req) && navToUser(getRequestAccountId(req)!, requestUser(req).id)">
            <div :class="$style.frAvatarWrap">
              <MkAvatar
                :avatar-url="requestUser(req).avatarUrl"
                :decorations="requestUser(req).avatarDecorations"
                :size="42"
                :is-cat="requestUser(req).isCat"
              />
              <img
                v-if="shouldShowServerBadge(req) && resolveReqServerIcon(req)"
                :src="resolveReqServerIcon(req)!"
                :class="$style.frServerBadge"
                :title="reqBadgeTitle(req)"
              />
            </div>
            <div :class="$style.frUserInfo">
              <span :class="$style.frDisplayName">
                <MkMfm
                  v-if="requestUser(req).name"
                  :text="requestUser(req).name!"
                  :server-host="getRequestServerHost(req)"
                  :emojis="requestUser(req).emojis"
                  plain
                />
                <template v-else>{{ requestUser(req).username }}</template>
              </span>
              <span :class="$style.frAcct">{{ displayName(requestUser(req)) }}</span>
            </div>
          </div>

          <div :class="$style.frActions">
            <template v-if="actionStates[reqKey(req)]">
              <span :class="$style.frDone">
                {{ actionStates[reqKey(req)] === 'accepted' ? i18n.ts._deckFollowRequestsColumn.accepted : actionStates[reqKey(req)] === 'rejected' ? i18n.ts._deckFollowRequestsColumn.rejected : i18n.ts._deckFollowRequestsColumn.canceled }}
              </span>
            </template>
            <template v-else-if="activeTab === 'sent'">
              <button :class="[$style.frBtn, $style.cancelBtn]" :disabled="!!pendingActions[reqKey(req)]" @click="handleAction(req, 'canceled')">
                <i :class="pendingActions[reqKey(req)] === 'canceled' ? 'ti ti-loader-2 nd-spin' : 'ti ti-x'" /> {{ i18n.ts._deckFollowRequestsColumn.cancelRequest }}
              </button>
            </template>
            <template v-else>
              <button :class="[$style.frBtn, $style.acceptBtn]" :disabled="!!pendingActions[reqKey(req)]" @click="handleAction(req, 'accepted')">
                <i :class="pendingActions[reqKey(req)] === 'accepted' ? 'ti ti-loader-2 nd-spin' : 'ti ti-check'" /> {{ i18n.ts._deckFollowRequestsColumn.accept }}
              </button>
              <button :class="[$style.frBtn, $style.rejectBtn]" :disabled="!!pendingActions[reqKey(req)]" @click="handleAction(req, 'rejected')">
                <i :class="pendingActions[reqKey(req)] === 'rejected' ? 'ti ti-loader-2 nd-spin' : 'ti ti-x'" /> {{ i18n.ts._deckFollowRequestsColumn.reject }}
              </button>
            </template>
          </div>
        </div>
      </div>
    </div>
  </DeckColumn>
</template>

<style lang="scss" module>
@use './column-common.module.scss';

.frBody {
  composes: tlBody from './column-common.module.scss';
}

.frScroller {
  composes: columnScroller from './column-common.module.scss';
}

.frItem {
  padding: 14px 16px;
  border-bottom: 1px solid var(--nd-divider);
  contain: layout style paint;
  content-visibility: auto;
  contain-intrinsic-size: auto 100px;
}

.frUser {
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;

  &:hover .frDisplayName {
    text-decoration: underline;
  }
}

.frUserInfo {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.frDisplayName {
  font-weight: var(--nd-weight-bold);
  font-size: var(--nd-font-body);
  color: var(--nd-fgHighlighted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.frAcct {
  font-size: var(--nd-font-sm);
  opacity: 0.6;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.frAvatarWrap {
  position: relative;
  flex-shrink: 0;
  width: 42px;
  height: 42px;
}

.frServerBadge {
  position: absolute;
  top: -2px;
  right: -4px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  object-fit: contain;
  background: var(--nd-panel);
  box-shadow: 0 0 0 3px var(--nd-panel);
  user-select: none;
  -webkit-user-select: none;
}

.frActions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
  padding-left: 52px;
  /* ボタン部は通知カラムの followRequestActions と同じ 300px 幅。単独
     ボタン (送信タブの取り消し) がカラム全幅へ間延びするのを防ぐ。 */
  max-width: 352px; /* 300px + padding-left 52px */
}

.frBtn {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 100px;
  padding: 8px 14px;
  font-weight: var(--nd-weight-bold);
  font-size: var(--nd-font-md);
  border: none;
  border-radius: var(--nd-radius-full);
  cursor: pointer;
  transition:
    filter var(--nd-duration-base),
    background var(--nd-duration-base);

  &:disabled {
    opacity: var(--nd-disabled-opacity);
    cursor: default;
  }
}

.acceptBtn {
  background: var(--nd-link);
  color: #fff;

  &:hover {
    filter: brightness(1.1);
  }
}

.rejectBtn {
  background: transparent;
  color: var(--nd-love);

  &:hover {
    background: var(--nd-love-subtle);
  }
}

/* 本家 MkButton rounded danger 相当: buttonBg 地 + error 色の太字 */
.cancelBtn {
  background: var(--nd-buttonBg);
  color: var(--nd-error);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }
}

.frDone {
  font-size: var(--nd-font-md);
  opacity: 0.6;
  font-style: italic;
}
</style>
