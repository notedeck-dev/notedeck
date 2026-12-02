// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeAccount, setupStores } from '@/components/deck/columnTestKit'
import MkPostForm from './MkPostForm.vue'

vi.mock('@/bindings', async () =>
  (await import('@/components/deck/columnTestKit.bindings')).bindingsMock(),
)

function mountForm(props: Record<string, unknown> = {}) {
  return mount(MkPostForm, {
    props: { accountId: makeAccount().id, ...props },
    shallow: true,
    attachTo: document.body,
  })
}

beforeEach(() => {
  setupStores()
})

// 画面を覆うフォームから Tab で外へ出ると、暗転の裏の操作に焦点が移り Escape も
// 届かなくなる
describe('MkPostForm: 非 inline のフォームはキーボードの焦点を中に保つ', () => {
  function focusables(wrapper: ReturnType<typeof mountForm>) {
    return wrapper
      .findAll<HTMLElement>(
        '[data-post-form] :is(a[href], button:not([disabled]), input:not([disabled]), textarea, [tabindex]:not([tabindex="-1"]))',
      )
      .map((w) => w.element)
  }
  function pressTab(el: HTMLElement, shiftKey = false) {
    const e = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey,
      bubbles: true,
      cancelable: true,
    })
    el.dispatchEvent(e)
    return e
  }

  it('最後の要素で Tab を押すと最初の要素へ、最初で Shift+Tab を押すと最後へ移る', async () => {
    const wrapper = mountForm()
    await flushPromises()
    const all = focusables(wrapper)
    const first = all[0] as HTMLElement
    const last = all[all.length - 1] as HTMLElement

    last.focus()
    expect(pressTab(last).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(first)

    expect(pressTab(first, true).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(last)
    wrapper.unmount()
  })

  it('inline のフォームは折り返さない', async () => {
    const wrapper = mountForm({ inline: true })
    await flushPromises()
    const all = focusables(wrapper)
    const last = all[all.length - 1] as HTMLElement
    last.focus()
    expect(pressTab(last).defaultPrevented).toBe(false)
    wrapper.unmount()
  })

  it('本文以外に焦点があっても Escape で閉じる', async () => {
    const wrapper = mountForm()
    await flushPromises()
    const button = wrapper.find<HTMLElement>('[data-post-form] footer button')
    await button.trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })
})
