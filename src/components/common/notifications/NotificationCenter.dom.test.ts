// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { useToast } from '@/stores/toast'
import NotificationCenter from './NotificationCenter.vue'

// happy-dom に無い <dialog> showModal / popover 依存を外す。シートの戻るは
// useNativeDialog が登録するので、ここで数える pushOverlay は popover の分だけ
vi.mock('@/composables/useNativeDialog', () => ({
  useNativeDialog: () => undefined,
}))
vi.mock('@/composables/useNativePopover', () => ({
  useNativePopover: () => undefined,
}))
vi.mock('./NotificationInboxList.vue', () => ({
  default: { template: '<div data-inbox />' },
}))

const { pushOverlay, unregister } = vi.hoisted(() => {
  const unregister = vi.fn()
  return { unregister, pushOverlay: vi.fn((_close: () => void) => unregister) }
})
vi.mock('@/utils/overlayBackStack', () => ({ pushOverlay }))

function mountCenter(viewportWidth: number) {
  // useUiStore は store 初期化時に innerWidth を読むため、pinia 作成前に設定する
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: viewportWidth,
  })
  const pinia = createPinia()
  setActivePinia(pinia)
  return mount(NotificationCenter, { global: { plugins: [pinia] } })
}

beforeEach(() => {
  pushOverlay.mockClear()
  unregister.mockClear()
})
afterEach(() => {
  useToast().setInboxOpen(false)
})

describe('NotificationCenter: Android の戻る', () => {
  it('パネル表示 (非コンパクト) は戻るに登録し、戻るで閉じる', async () => {
    const wrapper = mountCenter(1280)
    const toast = useToast()
    toast.setInboxOpen(true)
    await nextTick()
    expect(pushOverlay).toHaveBeenCalledTimes(1)

    pushOverlay.mock.calls[0]?.[0]()
    await nextTick()
    expect(toast.inboxOpen.value).toBe(false)
    expect(unregister).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('シート表示 (コンパクト) は自前では登録しない (二重登録を避ける)', async () => {
    const wrapper = mountCenter(375)
    useToast().setInboxOpen(true)
    await nextTick()
    expect(pushOverlay).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
