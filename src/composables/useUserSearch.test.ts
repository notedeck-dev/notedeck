import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

vi.mock('@/utils/tauriInvoke', async () => {
  const actual = await vi.importActual<typeof import('@/utils/tauriInvoke')>(
    '@/utils/tauriInvoke',
  )
  return {
    unwrap: actual.unwrap,
    commands: {
      apiSearchUsersByQuery: vi.fn(),
      apiLookupUser: vi.fn(),
    },
  }
})

import { commands } from '@/utils/tauriInvoke'
import { searchUsers, useUserSearch } from './useUserSearch'

const mocked = commands as unknown as {
  apiSearchUsersByQuery: ReturnType<typeof vi.fn>
  apiLookupUser: ReturnType<typeof vi.fn>
}
const ok = (data: unknown) => ({ status: 'ok', data })
const networkError = () => ({
  status: 'error',
  error: { code: 'NETWORK', message: 'timeout' },
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('searchUsers', () => {
  it('検索が失敗し完全一致も無ければ失敗を投げる (空の結果にしない)', async () => {
    mocked.apiSearchUsersByQuery.mockResolvedValue(networkError())
    mocked.apiLookupUser.mockResolvedValue(networkError())
    await expect(searchUsers('acc1', 'alice')).rejects.toMatchObject({
      code: 'NETWORK',
    })
  })

  it('検索が失敗しても完全一致が取れればそれを返す', async () => {
    mocked.apiSearchUsersByQuery.mockResolvedValue(networkError())
    mocked.apiLookupUser.mockResolvedValue(ok({ id: 'u1', username: 'alice' }))
    expect(await searchUsers('acc1', 'alice')).toEqual([
      { id: 'u1', username: 'alice' },
    ])
  })

  it('検索が成功し完全一致が無いのは失敗ではない', async () => {
    mocked.apiSearchUsersByQuery.mockResolvedValue(ok([]))
    mocked.apiLookupUser.mockResolvedValue(networkError())
    expect(await searchUsers('acc1', 'alice')).toEqual([])
  })
})

describe('useUserSearch', () => {
  it('失敗を error に出し、retry で同じ語を引き直す', async () => {
    vi.useFakeTimers()
    mocked.apiSearchUsersByQuery.mockResolvedValue(networkError())
    mocked.apiLookupUser.mockResolvedValue(networkError())
    const { query, results, error, retry } = useUserSearch(() => 'acc1')
    query.value = 'alice'
    await nextTick()
    await vi.advanceTimersByTimeAsync(300)
    expect(error.value?.code).toBe('NETWORK')
    expect(results.value).toEqual([])

    mocked.apiSearchUsersByQuery.mockResolvedValue(
      ok([{ id: 'u1', username: 'alice' }]),
    )
    await retry()
    expect(error.value).toBeNull()
    expect(results.value).toEqual([{ id: 'u1', username: 'alice' }])
  })

  it('語を消すと error も消える', async () => {
    vi.useFakeTimers()
    mocked.apiSearchUsersByQuery.mockResolvedValue(networkError())
    mocked.apiLookupUser.mockResolvedValue(networkError())
    const { query, error } = useUserSearch(() => 'acc1')
    query.value = 'alice'
    await nextTick()
    await vi.advanceTimersByTimeAsync(300)
    expect(error.value).not.toBeNull()
    query.value = ''
    await nextTick()
    expect(error.value).toBeNull()
  })
})
