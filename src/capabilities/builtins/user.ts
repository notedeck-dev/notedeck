import type { Capability, CapabilityContext } from '@/capabilities/types'
import { i18n } from '@/i18n'
import { useAccountsStore } from '@/stores/accounts'
import { useMutesStore } from '@/stores/mutes'
import { AppError } from '@/utils/errors'
import { formatMuteExpiry } from '@/utils/formatTime'
import { getApiAdapter, resolveAccountId } from '../accountContext'
import { confirmUser, userLabel } from '../confirmDetail'
import { type ConfirmDetail, implement, implementCore } from '../declare'

/**
 * `user.lookup` — username (+ optional host) から Misskey ユーザー情報を引く。
 *
 * AI が `@hitalin@yami.ski` 形式の文字列を受け取ったとき、`notes.user` に渡せる
 * 内部 user ID を取り出す動線。`notes.user` は内部 ID 必須なのでこの 1 段挟む。
 *
 * Misskey の `users/show` を使う。host は `@hitalin@yami.ski` の `yami.ski` 部分
 * (ローカル / 自インスタンスのときは省略可)。
 */
export const userLookupCapability = implementCore('user.lookup')

/**
 * `user.search` — username / display name の部分一致でユーザーを探す。
 *
 * `user.lookup` は完全一致な `@user@host` から 1 件引く動線、こちらは「○○ さん
 * 誰だっけ?」のようなあいまい検索で複数候補を返す。Misskey `users/search-by-username-and-name`
 * を使う。adapter 経由ではなく `apiSearchUsersByQuery` を直接叩く
 * (NormalizedUser 配列に正規化済み)。
 */
export const userSearchCapability = implementCore('user.search')

/**
 * Mute / RenoteMute 系 — 相手に通知されない静かな見え方制御。
 * AI 経路で開放可。block (対外性高) とは別軸 — block は塞ぐリスト
 * (memory: feedback_ai_capability_scope)。
 *
 * 確認 UI は normal (= danger ではない)。可逆操作 (unmute / unrenoteMute あり)
 * かつ相手側に通知が飛ばないため心理的負荷が低い。
 */
function muteConfirm(
  text: (
    who: string,
    params: Record<string, unknown> | undefined,
  ) => {
    title: string
    message: string
    okLabel: string
  },
) {
  return async (
    params: Record<string, unknown> | undefined,
    ctx: CapabilityContext,
  ) => ({
    ...text(await describeUser(params, ctx), params),
    cancelLabel: i18n.ts._common.cancel,
    type: 'normal' as const,
  })
}

/**
 * 確認に出す相手 (#1358)。承認する人が誰のことか読めるよう、表示名と acct を
 * 引く。引けないとき (アカウントが決まらない / 相手が居ない / 通信の失敗) は
 * ID のまま出す — 確認そのものは止めない
 */
async function describeUser(
  params: Record<string, unknown> | undefined,
  ctx: CapabilityContext,
): Promise<string> {
  const userId = typeof params?.userId === 'string' ? params.userId : ''
  try {
    const accountId = resolveAccountId(params?.accountId, ctx)
    const host = useAccountsStore().accountMap.get(accountId)?.host
    if (!host) throw new Error('account not found')
    const api = await getApiAdapter(accountId, ctx)
    return userLabel(await api.getUser(userId), host)
  } catch {
    return i18n.tsx._userCapability.whoById({ userId })
  }
}

/**
 * `user.mute` の確認に出す期限 (#1260)。承認する内容に期限が含まれることを
 * 見せる。読めない値は実行時に parseMuteExpiresAt が拒否するので、ここでは
 * 文言を変えない。
 */
function muteExpiryForConfirm(
  params: Record<string, unknown> | undefined,
): string | null {
  try {
    const at = parseMuteExpiresAt(params?.expiresAt)
    return at === undefined ? null : formatMuteExpiry(at)
  } catch {
    return null
  }
}

function pickUserId(
  params: Record<string, unknown> | undefined,
  cap: string,
): string {
  const userId = typeof params?.userId === 'string' ? params.userId : ''
  if (!userId) throw new Error(`${cap}: userId is required`)
  return userId
}

/**
 * `user.mute` の expiresAt を UNIX ms に揃える。ISO 8601 文字列か UNIX ms を
 * 受け、省略は無期限 (undefined)。過去の時刻は Misskey 側がエラーを返さず
 * 何もしない (ミュートされない) ので、取り違えとみなして拒否する。
 */
export function parseMuteExpiresAt(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined
  const ms =
    typeof v === 'number'
      ? v
      : typeof v === 'string'
        ? Date.parse(v)
        : Number.NaN
  if (!Number.isFinite(ms)) {
    throw new Error(
      'user.mute: expiresAt must be an ISO 8601 string or UNIX ms',
    )
  }
  if (ms <= Date.now()) {
    throw new Error('user.mute: expiresAt must be in the future')
  }
  return Math.floor(ms)
}

export const userMuteCapability = implement('user.mute', {
  requiresConfirmation: muteConfirm((who, params) => {
    const date = muteExpiryForConfirm(params)
    return {
      title: i18n.ts._userCapability.muteTitle,
      message:
        date === null
          ? i18n.tsx._userCapability.muteMessage({ who })
          : i18n.tsx._userCapability.muteMessageUntil({ who, date }),
      okLabel: i18n.ts._common.mute,
    }
  }),
  execute: async (params, ctx) => {
    const userId = pickUserId(params, 'user.mute')
    const expiresAt = parseMuteExpiresAt(params?.expiresAt)
    const accountId = resolveAccountId(params?.accountId, ctx)
    const api = await getApiAdapter(accountId, ctx)
    try {
      await api.muteUser(userId, expiresAt)
    } catch (e) {
      // 既にミュート中 (手元が知らなかっただけ)。手元もミュート中にして成功扱い
      // (#1260、手動メニューと同じ)。期限は分からない (次の取り込みで分かる)
      if (AppError.from(e).apiCode !== 'ALREADY_MUTING') throw e
      useMutesStore().muteUser(accountId, userId)
      return { muted: true, userId, alreadyMuted: true }
    }
    // 過去ノートを即時非表示に（#574）。UserProfileContent と同じ楽観反映。
    // 期限つきは手元の非表示も期限で戻す。無期限は null (期限が分かっている)
    useMutesStore().muteUser(accountId, userId, expiresAt ?? null)
    return expiresAt === undefined
      ? { muted: true, userId }
      : { muted: true, userId, expiresAt: new Date(expiresAt).toISOString() }
  },
})

export const userUnmuteCapability = implement('user.unmute', {
  requiresConfirmation: muteConfirm((who) => ({
    title: i18n.ts._userCapability.unmuteTitle,
    message: i18n.tsx._userCapability.unmuteMessage({ who }),
    okLabel: i18n.ts._userCapability.unmuteOk,
  })),
  execute: async (params, ctx) => {
    const userId = pickUserId(params, 'user.unmute')
    const accountId = resolveAccountId(params?.accountId, ctx)
    const api = await getApiAdapter(accountId, ctx)
    let alreadyUnmuted = false
    try {
      await api.unmuteUser(userId)
    } catch (e) {
      // 期限が来てサーバー側で先に消えていた (#1260): 解除済みなので成功扱い
      if (AppError.from(e).apiCode !== 'NOT_MUTING') throw e
      alreadyUnmuted = true
    }
    // 隠れていた過去ノートを即時復活（#574）。
    useMutesStore().unmuteUser(accountId, userId)
    return alreadyUnmuted
      ? { unmuted: true, userId, alreadyUnmuted: true }
      : { unmuted: true, userId }
  },
})

export const userRenoteMuteCapability = implement('user.renoteMute', {
  requiresConfirmation: muteConfirm((who) => ({
    title: i18n.ts._userCapability.renoteMuteTitle,
    message: i18n.tsx._userCapability.renoteMuteMessage({ who }),
    okLabel: i18n.ts._userCapability.renoteMuteOk,
  })),
  execute: async (params, ctx) => {
    const userId = pickUserId(params, 'user.renoteMute')
    const accountId = resolveAccountId(params?.accountId, ctx)
    const api = await getApiAdapter(accountId, ctx)
    await api.renoteMuteUser(userId)
    // 並んでいるリノートを即時非表示（#614）。
    useMutesStore().muteRenote(accountId, userId)
    return { renoteMuted: true, userId }
  },
})

export const userUnrenoteMuteCapability = implement('user.unrenoteMute', {
  requiresConfirmation: muteConfirm((who) => ({
    title: i18n.ts._userCapability.unrenoteMuteTitle,
    message: i18n.tsx._userCapability.unrenoteMuteMessage({ who }),
    okLabel: i18n.ts._userCapability.unrenoteMuteOk,
  })),
  execute: async (params, ctx) => {
    const userId = pickUserId(params, 'user.unrenoteMute')
    const accountId = resolveAccountId(params?.accountId, ctx)
    const api = await getApiAdapter(accountId, ctx)
    await api.unrenoteMuteUser(userId)
    // 隠れていたリノートを即時復活（#614）。
    useMutesStore().unmuteRenote(accountId, userId)
    return { renoteUnmuted: true, userId }
  },
})

/**
 * `user.follow` / `user.unfollow` の確認に出す相手。手元に情報があるときだけ
 * 名前で出す (確認のために通信はしない。無ければ core の本文どおり ID)
 */
function followDetail(
  message: (args: { who: string }) => string,
): ConfirmDetail {
  return (params, ctx) => {
    const accountId = resolveAccountId(params?.accountId, ctx)
    const host = useAccountsStore().accountMap.get(accountId)?.host
    const user =
      typeof params?.userId === 'string'
        ? confirmUser(accountId, params.userId, ctx)
        : null
    if (!host || !user) return null
    return { message: message({ who: userLabel(user, host) }) }
  }
}

export const userFollowCapability = implementCore(
  'user.follow',
  {},
  followDetail((args) =>
    i18n.tsx._native.preview.userFollow.messageKnown(args),
  ),
)

export const userUnfollowCapability = implementCore(
  'user.unfollow',
  {},
  followDetail((args) =>
    i18n.tsx._native.preview.userUnfollow.messageKnown(args),
  ),
)

export const userFollowersCapability = implementCore('user.followers')

export const userFollowingCapability = implementCore('user.following')

export const USER_BUILTIN_CAPABILITIES: readonly Capability[] = [
  userLookupCapability,
  userSearchCapability,
  userMuteCapability,
  userUnmuteCapability,
  userRenoteMuteCapability,
  userUnrenoteMuteCapability,
  userFollowCapability,
  userUnfollowCapability,
  userFollowersCapability,
  userFollowingCapability,
]
