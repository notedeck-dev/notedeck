// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { makeAccount, setupStores } from '@/components/deck/columnTestKit'
import MkNote from './MkNote.vue'

vi.mock('@/bindings', async () =>
  (await import('@/components/deck/columnTestKit.bindings')).bindingsMock(),
)

const { pushOverlay, unregister } = vi.hoisted(() => {
  const unregister = vi.fn()
  return { unregister, pushOverlay: vi.fn((_close: () => void) => unregister) }
})
vi.mock('@/utils/overlayBackStack', () => ({ pushOverlay }))

vi.mock('@/composables/useCrossAccountNoteActions', () => ({
  useCrossAccountNoteActions: () => ({
    reactAs: vi.fn(),
    renoteAs: vi.fn(),
    quoteAs: vi.fn(async (accountId: string) => ({
      accountId,
      renoteId: 'resolved',
    })),
  }),
}))

function makeNote() {
  const account = makeAccount()
  return {
    id: 'n1',
    createdAt: '2026-10-26T00:00:00.000Z',
    text: 'hello',
    cw: null,
    visibility: 'public',
    localOnly: false,
    renoteCount: 0,
    repliesCount: 0,
    reactions: {},
    reactionEmojis: {},
    emojis: {},
    files: [],
    fileIds: [],
    tags: [],
    user: {
      id: 'u1',
      username: 'alice',
      name: 'Alice',
      host: null,
      avatarUrl: null,
      avatarDecorations: [],
      emojis: {},
      isBot: false,
      isCat: false,
    },
    userId: 'u1',
    _accountId: account.id,
    _serverHost: account.host,
  } as unknown as InstanceType<typeof MkNote>['$props']['note']
}

beforeEach(() => {
  setupStores()
  pushOverlay.mockClear()
  unregister.mockClear()
})

describe('MkNote: 別アカウントで引用のフォームは Android の戻るで閉じる', () => {
  it('開いたら戻るに 1 回だけ登録し、戻るで閉じる', async () => {
    const wrapper = mount(MkNote, {
      props: { note: makeNote() },
      shallow: true,
      global: { stubs: { MkMfm: true, MkAvatar: true, AppTime: true } },
    })
    expect(pushOverlay).not.toHaveBeenCalled()

    wrapper.findComponent({ name: 'NoteMoreMenu' }).vm.$emit('quote-as', 'acc')
    await vi.waitFor(() => expect(pushOverlay).toHaveBeenCalledTimes(1))

    // 戻る = 登録した close が呼ばれる
    pushOverlay.mock.calls[0]?.[0]()
    await nextTick()
    await nextTick()
    expect(unregister).toHaveBeenCalledTimes(1)
    expect(pushOverlay).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})
