import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

const unregister = vi.fn()
const pushOverlay = vi.fn((_close: () => void) => unregister)

vi.mock('@/utils/overlayBackStack', () => ({
  pushOverlay: (close: () => void) => pushOverlay(close),
}))

import { useNativeDialog } from './useNativeDialog'

describe('useNativeDialog: Android の戻るで閉じる', () => {
  beforeEach(() => {
    unregister.mockClear()
    pushOverlay.mockClear()
  })

  it('開いたら戻るスタックに登録し、戻るで onCancel を呼ぶ', async () => {
    const show = ref(false)
    const onCancel = vi.fn()
    const scope = effectScope()
    scope.run(() => useNativeDialog(ref(null), show, { onCancel }))

    expect(pushOverlay).not.toHaveBeenCalled()
    show.value = true
    await nextTick()
    expect(pushOverlay).toHaveBeenCalledTimes(1)

    pushOverlay.mock.calls[0]?.[0]()
    expect(onCancel).toHaveBeenCalledTimes(1)
    scope.stop()
  })

  it('閉じたら登録を外す', async () => {
    const show = ref(false)
    const scope = effectScope()
    scope.run(() => useNativeDialog(ref(null), show, { onCancel: vi.fn() }))

    show.value = true
    await nextTick()
    expect(unregister).not.toHaveBeenCalled()
    show.value = false
    await nextTick()
    expect(unregister).toHaveBeenCalledTimes(1)
    scope.stop()
  })

  it('最初から開いている面も登録する', () => {
    const scope = effectScope()
    scope.run(() =>
      useNativeDialog(ref(null), ref(true), { onCancel: vi.fn() }),
    )
    expect(pushOverlay).toHaveBeenCalledTimes(1)
    scope.stop()
  })

  it('開いたまま破棄されたら登録を外す', async () => {
    const show = ref(false)
    const scope = effectScope()
    scope.run(() => useNativeDialog(ref(null), show, { onCancel: vi.fn() }))

    show.value = true
    await nextTick()
    scope.stop()
    expect(unregister).toHaveBeenCalledTimes(1)
  })

  it('onCancel が無い面は登録しない', async () => {
    const show = ref(false)
    const scope = effectScope()
    scope.run(() => useNativeDialog(ref(null), show))

    show.value = true
    await nextTick()
    expect(pushOverlay).not.toHaveBeenCalled()
    scope.stop()
  })
})
