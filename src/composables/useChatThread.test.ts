import { describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '@/adapters/types'
import { type VariantKey, variantKeyOf } from '@/services/noteKey'
import {
  type ChatThreadDeps,
  type ChatThreadSubscription,
  type ChatThreadTarget,
  chatThreadId,
  useChatThread,
} from './useChatThread'

// ---- fakes ----

function msg(id: string, createdAt = '2026-07-01T00:00:00.000Z'): ChatMessage {
  return {
    id,
    _accountId: 'acc-1',
    createdAt,
    fromUserId: 'u-from',
    text: `text-${id}`,
  }
}

function makeStore() {
  const map = new Map<VariantKey, ChatMessage>()
  return {
    put: (msgs: ChatMessage[]) => {
      for (const m of msgs) map.set(variantKeyOf(m), m)
    },
    resolve: (keys: readonly VariantKey[]) =>
      keys.flatMap((key) => {
        const m = map.get(key)
        return m ? [m] : []
      }),
    remove: vi.fn((key: VariantKey) => {
      map.delete(key)
    }),
  }
}

const USER_TARGET: ChatThreadTarget = { kind: 'user', otherId: 'other-1' }
const ROOM_TARGET: ChatThreadTarget = { kind: 'room', roomId: 'room-1' }

interface DepsOverrides {
  cached?: ChatMessage[] | (() => Promise<ChatMessage[]>)
  fetched?: ChatMessage[] | (() => Promise<ChatMessage[]>)
  /** resolveApi が null を返す (= adapter 不在) */
  noApi?: boolean
  /** 会話を見ているか (既定 true) */
  viewing?: boolean
}

function makeDeps(overrides: DepsOverrides = {}) {
  const store = makeStore()
  const subs: Array<{ disposed: boolean }> = []
  const onIncoming = vi.fn()
  const markRead = vi.fn()
  const fetch = vi.fn(
    async (_t: ChatThreadTarget, _opts?: { untilId?: string }) => {
      const f = overrides.fetched ?? []
      return typeof f === 'function' ? f() : f
    },
  )
  const getCached = vi.fn(
    async (
      _accountId: string,
      _threadId: string,
      _untilId: string | null,
      _limit: number,
    ) => {
      const c = overrides.cached ?? []
      return typeof c === 'function' ? c() : c
    },
  )
  const subscribe = vi.fn(
    (
      _accountId: string,
      _target: ChatThreadTarget,
      _handlers: {
        onInsert(m: ChatMessage): void
        onDelete(id: string): void
      },
    ): ChatThreadSubscription => {
      const sub = { disposed: false }
      subs.push(sub)
      return {
        dispose: () => {
          sub.disposed = true
        },
        markRead,
      }
    },
  )
  const deps: ChatThreadDeps = {
    store,
    getCached,
    resolveApi: async () => (overrides.noApi ? null : { fetch }),
    subscribe,
    onIncoming,
    getMyUserId: () => 'u-me',
    isViewing: () => overrides.viewing ?? true,
  }
  return {
    deps,
    store,
    fetch,
    getCached,
    subscribe,
    subs,
    onIncoming,
    markRead,
  }
}

// cache/API は newest-first で返る (Misskey API と同じ向き)
const newestFirst = (...ids: string[]) =>
  ids.map((id, i) => msg(id, `2026-07-0${9 - i}T00:00:00.000Z`))

// ---- tests ----

describe('chatThreadId', () => {
  it('room は r: prefix、user は u: prefix', () => {
    expect(chatThreadId(ROOM_TARGET)).toBe('r:room-1')
    expect(chatThreadId(USER_TARGET)).toBe('u:other-1')
  })
})

describe('open: cache hydrate → API reconcile (#460 B-2)', () => {
  it('キャッシュがあれば先に oldest-first で表示し onHydrated を呼ぶ', async () => {
    const hydrated: string[][] = []
    const { deps } = makeDeps({
      cached: newestFirst('c2', 'c1'),
      fetched: newestFirst('a3', 'a2', 'a1'),
    })
    const thread = useChatThread(deps)

    const outcome = await thread.open('acc-1', USER_TARGET, {
      loggedOut: false,
      onHydrated: () => hydrated.push(thread.messages.value.map((m) => m.id)),
    })

    expect(outcome).toBe('opened')
    // hydrate 時点ではキャッシュの reverse (oldest-first)
    expect(hydrated).toEqual([['c1', 'c2']])
    // reconcile 後は API 結果で完全置換
    expect(thread.messages.value.map((m) => m.id)).toEqual(['a1', 'a2', 'a3'])
  })

  it('ログアウト中はキャッシュのみで API fetch も購読もしない', async () => {
    const { deps, fetch, subscribe } = makeDeps({
      cached: newestFirst('c2', 'c1'),
    })
    const thread = useChatThread(deps)

    await thread.open('acc-1', USER_TARGET, { loggedOut: true })

    expect(thread.messages.value.map((m) => m.id)).toEqual(['c1', 'c2'])
    expect(fetch).not.toHaveBeenCalled()
    expect(subscribe).not.toHaveBeenCalled()
  })

  it('ログイン中に adapter を解決できなければ aborted (状態を変えない)', async () => {
    const { deps, getCached } = makeDeps({ noApi: true })
    const thread = useChatThread(deps)

    const outcome = await thread.open('acc-1', USER_TARGET, {
      loggedOut: false,
    })

    expect(outcome).toBe('aborted')
    expect(getCached).not.toHaveBeenCalled()
    expect(thread.target.value).toBeNull()
  })

  it('API fetch 失敗でもキャッシュ hydrate 済みなら表示を保つ', async () => {
    const { deps } = makeDeps({
      cached: newestFirst('c2', 'c1'),
      fetched: () => Promise.reject(new Error('offline')),
    })
    const thread = useChatThread(deps)

    await thread.open('acc-1', USER_TARGET, { loggedOut: false })
    expect(thread.messages.value.map((m) => m.id)).toEqual(['c1', 'c2'])
  })

  it('API fetch 失敗かつキャッシュ空なら空リストで確定する', async () => {
    const { deps } = makeDeps({
      fetched: () => Promise.reject(new Error('offline')),
    })
    const thread = useChatThread(deps)

    await thread.open('acc-1', USER_TARGET, { loggedOut: false })
    expect(thread.messages.value).toEqual([])
  })

  it('キャッシュ読み失敗は空扱いで続行する', async () => {
    const { deps } = makeDeps({
      cached: () => Promise.reject(new Error('db broken')),
      fetched: newestFirst('a1'),
    })
    const thread = useChatThread(deps)

    await thread.open('acc-1', USER_TARGET, { loggedOut: false })
    expect(thread.messages.value.map((m) => m.id)).toEqual(['a1'])
  })

  it('再 open で前の購読を dispose する', async () => {
    const { deps, subs } = makeDeps()
    const thread = useChatThread(deps)

    await thread.open('acc-1', USER_TARGET, { loggedOut: false })
    await thread.open('acc-1', ROOM_TARGET, { loggedOut: false })

    expect(subs).toHaveLength(2)
    expect(subs[0]?.disposed).toBe(true)
    expect(subs[1]?.disposed).toBe(false)
    expect(thread.target.value).toEqual(ROOM_TARGET)
  })
})

describe('ライブ購読イベント', () => {
  it('onInsert は onIncoming へ委譲し、onDelete はメッセージを取り除く', async () => {
    const { deps, subscribe, onIncoming } = makeDeps({
      fetched: newestFirst('a2', 'a1'),
    })
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: false })

    const handlers = subscribe.mock.calls[0]?.[2]
    const incoming = msg('live-1')
    handlers?.onInsert(incoming)
    expect(onIncoming).toHaveBeenCalledExactlyOnceWith(incoming)

    handlers?.onDelete('a2')
    expect(thread.messages.value.map((m) => m.id)).toEqual(['a1'])
  })
})

describe('既読 (#1222、本家 pages/chat/room.vue と同じ)', () => {
  it('会話を見ている間に届いた他人のメッセージは既読を送る', async () => {
    const { deps, subscribe, markRead } = makeDeps()
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: false })

    subscribe.mock.calls[0]?.[2].onInsert(msg('live-1'))
    expect(markRead).toHaveBeenCalledExactlyOnceWith('live-1')
  })

  it('自分が送ったメッセージには既読を送らない', async () => {
    const { deps, subscribe, markRead } = makeDeps()
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: false })

    subscribe.mock.calls[0]?.[2].onInsert({
      ...msg('mine'),
      fromUserId: 'u-me',
    })
    expect(markRead).not.toHaveBeenCalled()
  })

  it('見ていない (ウィンドウが裏) 間に届いた分は既読を送らない', async () => {
    const { deps, subscribe, markRead } = makeDeps({ viewing: false })
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: false })

    subscribe.mock.calls[0]?.[2].onInsert(msg('live-1'))
    expect(markRead).not.toHaveBeenCalled()
  })
})

describe('append / prepend', () => {
  it('append は重複 id を無視する', async () => {
    const { deps } = makeDeps({ fetched: newestFirst('a1') })
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: false })

    thread.append(msg('a2'))
    thread.append(msg('a2'))
    expect(thread.messages.value.map((m) => m.id)).toEqual(['a1', 'a2'])
  })
})

describe('loadOlder (#460 過去分取得)', () => {
  it('oldest.id を untilId に API 取得し、oldest-first で前置する', async () => {
    const { deps, fetch } = makeDeps({ fetched: newestFirst('a2', 'a1') })
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: false })

    fetch.mockResolvedValueOnce(newestFirst('o2', 'o1'))
    const added = await thread.loadOlder('acc-1', { loggedOut: false })

    expect(added).toBe(true)
    expect(fetch).toHaveBeenLastCalledWith(USER_TARGET, { untilId: 'a1' })
    expect(thread.messages.value.map((m) => m.id)).toEqual([
      'o1',
      'o2',
      'a1',
      'a2',
    ])
  })

  it('API 失敗時はキャッシュへ fallback する', async () => {
    const { deps, fetch, getCached } = makeDeps({
      fetched: newestFirst('a1'),
    })
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: false })

    fetch.mockRejectedValueOnce(new Error('offline'))
    getCached.mockResolvedValueOnce(newestFirst('o1'))
    const added = await thread.loadOlder('acc-1', { loggedOut: false })

    expect(added).toBe(true)
    expect(getCached).toHaveBeenLastCalledWith('acc-1', 'u:other-1', 'a1', 50)
    expect(thread.messages.value.map((m) => m.id)).toEqual(['o1', 'a1'])
  })

  it('ログアウト中はキャッシュのみから取得する', async () => {
    const { deps, fetch, getCached } = makeDeps({
      cached: newestFirst('a1'),
    })
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: true })

    getCached.mockResolvedValueOnce(newestFirst('o1'))
    const added = await thread.loadOlder('acc-1', { loggedOut: true })

    expect(added).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
    expect(thread.messages.value.map((m) => m.id)).toEqual(['o1', 'a1'])
  })

  it('結果が空なら false を返し状態を変えない', async () => {
    const { deps, fetch } = makeDeps({ fetched: newestFirst('a1') })
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: false })

    fetch.mockResolvedValueOnce([])
    const added = await thread.loadOlder('acc-1', { loggedOut: false })
    expect(added).toBe(false)
    expect(thread.messages.value.map((m) => m.id)).toEqual(['a1'])
  })

  it('メッセージが無い / thread 未 open のときは何もしない', async () => {
    const { deps, fetch } = makeDeps()
    const thread = useChatThread(deps)
    expect(await thread.loadOlder('acc-1', { loggedOut: false })).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('refresh (切断中に届いた分の取り直し、#1482)', () => {
  it('表示に無い新しいメッセージを末尾に足し、読み込み済みの過去分は保つ', async () => {
    const { deps, fetch } = makeDeps({ fetched: newestFirst('a2', 'a1') })
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: false })
    fetch.mockResolvedValueOnce(newestFirst('o1'))
    await thread.loadOlder('acc-1', { loggedOut: false })

    fetch.mockResolvedValueOnce(newestFirst('a4', 'a3', 'a2'))
    const added = await thread.refresh()

    expect(added).toBe(true)
    expect(thread.messages.value.map((m) => m.id)).toEqual([
      'o1',
      'a1',
      'a2',
      'a3',
      'a4',
    ])
  })

  it('取得分が表示と 1 件も重ならなければ (間が空いた) 取得分で置き換える', async () => {
    const { deps, fetch } = makeDeps({ fetched: newestFirst('a2', 'a1') })
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: false })

    fetch.mockResolvedValueOnce(newestFirst('b2', 'b1'))
    await thread.refresh()

    expect(thread.messages.value.map((m) => m.id)).toEqual(['b1', 'b2'])
  })

  it('新しい分が無ければ false を返し状態を変えない', async () => {
    const { deps } = makeDeps({ fetched: newestFirst('a2', 'a1') })
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: false })

    expect(await thread.refresh()).toBe(false)
    expect(thread.messages.value.map((m) => m.id)).toEqual(['a1', 'a2'])
  })

  it('取得に失敗しても表示を保つ', async () => {
    const { deps, fetch } = makeDeps({ fetched: newestFirst('a2', 'a1') })
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: false })

    fetch.mockRejectedValueOnce(new Error('offline'))

    expect(await thread.refresh()).toBe(false)
    expect(thread.messages.value.map((m) => m.id)).toEqual(['a1', 'a2'])
  })

  it('キャッシュだけで開いた会話 (ログアウト中) は取りに行かない', async () => {
    const { deps, fetch } = makeDeps({ cached: newestFirst('c1') })
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: true })

    expect(await thread.refresh()).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('取得中に別の会話へ切り替わったら反映しない', async () => {
    const { deps, fetch } = makeDeps({ fetched: newestFirst('a1') })
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: false })

    let resolveFetch!: (msgs: ChatMessage[]) => void
    fetch.mockReturnValueOnce(
      new Promise<ChatMessage[]>((resolve) => {
        resolveFetch = resolve
      }),
    )
    const pending = thread.refresh()
    fetch.mockResolvedValueOnce(newestFirst('r1'))
    await thread.open('acc-1', ROOM_TARGET, { loggedOut: false })
    resolveFetch(newestFirst('a2', 'a1'))

    expect(await pending).toBe(false)
    expect(thread.messages.value.map((m) => m.id)).toEqual(['r1'])
  })
})

describe('close', () => {
  it('購読を dispose し state を初期化する', async () => {
    const { deps, subs } = makeDeps({ fetched: newestFirst('a1') })
    const thread = useChatThread(deps)
    await thread.open('acc-1', USER_TARGET, { loggedOut: false })

    thread.close()

    expect(subs[0]?.disposed).toBe(true)
    expect(thread.messageKeys.value).toEqual([])
    expect(thread.target.value).toBeNull()
  })
})
