// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeAccount, setupStores } from '@/components/deck/columnTestKit'
import MkPostForm from './MkPostForm.vue'

vi.mock('@/bindings', async () =>
  (await import('@/components/deck/columnTestKit.bindings')).bindingsMock(),
)

const { pushOverlay, unregister } = vi.hoisted(() => {
  const unregister = vi.fn()
  return { unregister, pushOverlay: vi.fn((_close: () => void) => unregister) }
})
vi.mock('@/utils/overlayBackStack', () => ({ pushOverlay }))

const confirmWithAction = vi.hoisted(() => vi.fn())
vi.mock('@/stores/confirm', async (orig) => {
  const actual = await orig<typeof import('@/stores/confirm')>()
  return {
    ...actual,
    useConfirm: () => ({ ...actual.useConfirm(), confirmWithAction }),
  }
})

function mountForm(props: Record<string, unknown> = {}) {
  return mount(MkPostForm, {
    props: { accountId: makeAccount().id, ...props },
    shallow: true,
  })
}

beforeEach(() => {
  setupStores()
  pushOverlay.mockClear()
  unregister.mockClear()
})

describe('MkPostForm: 非 inline のフォームは自分で Android の戻るに登録する', () => {
  it('開いたら 1 回だけ登録し、戻るで閉じ、unmount で解除する', async () => {
    const wrapper = mountForm()
    await flushPromises()
    expect(pushOverlay).toHaveBeenCalledTimes(1)

    // 戻る = 登録した close が呼ばれる
    pushOverlay.mock.calls[0]?.[0]()
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(pushOverlay).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    expect(unregister).toHaveBeenCalled()
  })

  it('書きかけの確認をキャンセルしたら開いたままで、戻るに登録し直す', async () => {
    confirmWithAction.mockResolvedValue('cancel')
    const wrapper = mountForm({ initialText: '書きかけ' })
    await flushPromises()
    expect(pushOverlay).toHaveBeenCalledTimes(1)

    pushOverlay.mock.calls[0]?.[0]()
    await flushPromises()
    expect(confirmWithAction).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('close')).toBeUndefined()
    expect(pushOverlay).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('inline のフォームは登録しない', async () => {
    const wrapper = mountForm({ inline: true })
    await flushPromises()
    expect(pushOverlay).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
