import { ref, watch } from 'vue'
import type { NormalizedUser } from '@/adapters/types'
import { AppError } from '@/utils/errors'
import { commands, unwrap } from '@/utils/tauriInvoke'

/**
 * Core search: fuzzy search + exact lookup in parallel.
 * Returns merged results with exact match prepended.
 */
export async function searchUsers(
  accountId: string,
  query: string,
): Promise<NormalizedUser[]> {
  const q = query.trim().replace(/^@/, '')
  if (!q) return []

  const [searchResult, lookupResult] = await Promise.allSettled([
    commands
      .apiSearchUsersByQuery(accountId, q, 8)
      .then((r) => unwrap(r) as unknown as NormalizedUser[]),
    tryLookupUser(accountId, q),
  ])

  const items = searchResult.status === 'fulfilled' ? searchResult.value : []
  const looked = lookupResult.status === 'fulfilled' ? lookupResult.value : null

  // 検索が落ちて完全一致も無いのは「見つからない」ではなく失敗
  if (searchResult.status === 'rejected' && !looked) throw searchResult.reason

  if (looked && !items.some((u) => u.id === looked.id)) {
    return [looked, ...items]
  }
  return items
}

/**
 * Vue composable wrapping searchUsers with debounce and reactivity.
 */
export function useUserSearch(getAccountId: () => string | null) {
  const query = ref('')
  const results = ref<NormalizedUser[]>([])
  const searching = ref(false)
  const error = ref<AppError | null>(null)

  let debounceTimer: ReturnType<typeof setTimeout> | undefined

  async function run(val: string) {
    const accountId = getAccountId()
    if (!accountId) return
    searching.value = true
    error.value = null
    try {
      results.value = await searchUsers(accountId, val)
    } catch (e) {
      results.value = []
      error.value = AppError.from(e)
    } finally {
      searching.value = false
    }
  }

  watch(query, (val) => {
    if (debounceTimer) clearTimeout(debounceTimer)
    if (!val.trim() || !getAccountId()) {
      results.value = []
      error.value = null
      return
    }
    debounceTimer = setTimeout(() => run(val), 300)
  })

  function retry() {
    return run(query.value)
  }

  return { query, results, searching, error, retry }
}

/** Try exact lookup by @user or @user@host. Returns null if not found. */
async function tryLookupUser(
  accountId: string,
  query: string,
): Promise<NormalizedUser | null> {
  const parts = query.split('@')
  const username = parts[0] || ''
  const host = parts[1] || null
  if (!username) return null
  try {
    return unwrap(
      await commands.apiLookupUser(accountId, username, host),
    ) as unknown as NormalizedUser
  } catch {
    return null
  }
}

/** Format user as @username or @username@host */
export function formatUserHandle(user: NormalizedUser): string {
  return user.host ? `@${user.username}@${user.host}` : `@${user.username}`
}
