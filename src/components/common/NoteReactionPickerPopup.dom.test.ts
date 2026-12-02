// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import NoteReactionPickerPopup from './NoteReactionPickerPopup.vue'

// happy-dom に無い <dialog> showModal / popover 依存を外す。シートの戻るは
// useNativeDialog が登録するので、ここで数える pushOverlay は popover の分だけ
vi.mock('@/composables/useNativeDialog', () => ({
  useNativeDialog: () => undefined,
}))
vi.mock('@/composables/useNativePopover', () => ({
  useNativePopover: () => undefined,
}))
vi.mock('./MkReactionPicker.vue', () => ({
  default: { render: () => null },
  __isTeleport: false,
  __isKeepAlive: false,
}))

const { pushOverlay, unregister } = vi.hoisted(() => {
  const unregister = vi.fn()
  return { unregister, pushOverlay: vi.fn((_close: () => void) => unregister) }
})
vi.mock('@/utils/overlayBackStack', () => ({ pushOverlay }))

function mountPopup(viewportWidth: number) {
  // useUiStore は store 初期化時に innerWidth を読むため、pinia 作成前に設定する
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: viewportWidth,
  })
  const pinia = createPinia()
  setActivePinia(pinia)
  return mount(NoteReactionPickerPopup, {
    props: { serverHost: 'example.com', accountId: 'acc' },
    global: { plugins: [pinia] },
  })
}

beforeEach(() => {
  pushOverlay.mockClear()
  unregister.mockClear()
})

describe('NoteReactionPickerPopup: Android の戻る', () => {
  it('popover 表示 (非コンパクト) は戻るに登録し、戻るで閉じる', async () => {
    const wrapper = mountPopup(1280)
    const trigger = document.createElement('button')
    wrapper.vm.open(trigger)
    await nextTick()
    expect(pushOverlay).toHaveBeenCalledTimes(1)

    pushOverlay.mock.calls[0]?.[0]()
    await nextTick()
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(unregister).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('シート表示 (コンパクト) は自前では登録しない (二重登録を避ける)', async () => {
    const wrapper = mountPopup(375)
    wrapper.vm.open(document.createElement('button'))
    await nextTick()
    expect(pushOverlay).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
