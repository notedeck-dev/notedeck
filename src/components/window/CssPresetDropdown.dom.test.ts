// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import CssPresetDropdown from './CssPresetDropdown.vue'

const options = [
  { value: '', label: 'Default' },
  { value: 'a', label: 'A' },
  { value: 'b', label: 'B' },
]

function mountDropdown() {
  return mount(CssPresetDropdown, {
    props: { options, modelValue: '' },
    attachTo: document.body,
  })
}

const press = (key: string) =>
  document.activeElement?.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true }),
  )

describe('CssPresetDropdown のキーボード操作', () => {
  beforeEach(() => {
    // happy-dom は offsetParent を持たないので、表示判定が通るように与える
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      configurable: true,
      get: () => document.body,
    })
  })
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, 'offsetParent')
    document.body.innerHTML = ''
  })

  it('トリガーが開閉の状態を伝える', async () => {
    const wrapper = mountDropdown()
    const trigger = wrapper.find('button')
    expect(trigger.attributes('aria-haspopup')).toBe('listbox')
    expect(trigger.attributes('aria-expanded')).toBe('false')
    await trigger.trigger('click')
    expect(trigger.attributes('aria-expanded')).toBe('true')
    wrapper.unmount()
  })

  it('開くと先頭の選択肢に焦点が入り、矢印キーで移れる', async () => {
    const wrapper = mountDropdown()
    await wrapper.find('button').trigger('click')
    await nextTick()
    const items = wrapper.findAll('[role="option"]').map((w) => w.element)
    expect(items).toHaveLength(3)
    expect(document.activeElement).toBe(items[0])
    press('ArrowDown')
    expect(document.activeElement).toBe(items[1])
    wrapper.unmount()
  })

  it('Esc で閉じ、トリガーへ焦点を戻す', async () => {
    const wrapper = mountDropdown()
    const trigger = wrapper.find('button')
    await trigger.trigger('click')
    await nextTick()
    press('Escape')
    await nextTick()
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger.element)
    wrapper.unmount()
  })

  it('選ぶと値が変わり、トリガーへ焦点を戻す', async () => {
    const wrapper = mountDropdown()
    const trigger = wrapper.find('button')
    await trigger.trigger('click')
    await nextTick()
    await wrapper.findAll('[role="option"]')[1]?.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['a'])
    expect(document.activeElement).toBe(trigger.element)
    wrapper.unmount()
  })
})
