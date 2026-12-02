// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useColumnSetup } from '@/composables/useColumnSetup'
import { bindings, makeColumn, mountColumn, setupStores } from './columnTestKit'
import DeckStreamInspectorColumn from './DeckStreamInspectorColumn.vue'

vi.mock('@/bindings', async () =>
  (await import('./columnTestKit.bindings')).bindingsMock(),
)
vi.mock('@/composables/useColumnSetup', async (orig) => {
  const actual = await orig<typeof import('@/composables/useColumnSetup')>()
  return { useColumnSetup: vi.fn(actual.useColumnSetup) }
})

const stubs = { ColumnBadges: true }

beforeEach(() => {
  bindings.reset()
  vi.mocked(useColumnSetup).mockClear()
  setupStores()
})

describe('DeckStreamInspectorColumn (共通基盤)', () => {
  it('アカウント付きでも header-meta にアカウントを出さない (DeckColumn が出すので 2 回出る)', async () => {
    const column = makeColumn({ type: 'streamInspector' })
    const wrapper = await mountColumn(DeckStreamInspectorColumn, column, stubs)

    expect(vi.mocked(useColumnSetup).mock.calls[0]?.[0]()).toMatchObject({
      id: 'col-1',
      type: 'streamInspector',
    })
    expect(wrapper.findAll('img')).toHaveLength(0)
    expect(wrapper.find('[data-empty-state]').exists()).toBe(true)
    wrapper.unmount()
  })
})
