import { afterEach, describe, expect, it, vi } from 'vitest'
import { type App, createApp, nextTick } from 'vue'

// happy-dom に無い <dialog> showModal を外し、初期フォーカスの当て先だけを検証する
const captured: { initialFocus?: string }[] = []
vi.mock('@/composables/useNativeDialog', () => ({
  useNativeDialog: (_ref: unknown, _show: unknown, options: object) => {
    captured.push(options)
  },
}))

import { i18n } from '@/i18n'
import LogoutDialog from './LogoutDialog.vue'

let app: App | null = null
let container: HTMLElement | null = null

async function focusTarget(isGuest: boolean) {
  container = document.createElement('div')
  document.body.appendChild(container)
  app = createApp(LogoutDialog, { show: true, isGuest })
  app.mount(container)
  await nextTick()
  const selector = captured.at(-1)?.initialFocus
  return selector
    ? container.querySelector(selector)?.textContent?.trim()
    : undefined
}

afterEach(() => {
  app?.unmount()
  container?.remove()
  captured.length = 0
})

describe('LogoutDialog: 初期フォーカス', () => {
  it('ゲストは壊す操作 (削除) ではなくキャンセルに当てる', async () => {
    expect(await focusTarget(true)).toBe(i18n.ts._common.cancel)
  })

  it('ログイン中は安全な主の操作 (データを残す) に当てる', async () => {
    expect(await focusTarget(false)).toBe(i18n.ts._logoutDialog.keepData)
  })
})
