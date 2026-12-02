import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type App, createApp } from 'vue'

const close = vi.fn()

vi.mock('@/stores/windows', () => ({
  useWindowsStore: () => ({
    windows: [
      { id: 'back', type: 'about', props: {}, zIndex: 1 },
      { id: 'front', type: 'about', props: {}, zIndex: 2 },
    ],
    close,
  }),
}))
vi.mock('@/stores/theme', () => ({
  useThemeStore: () => ({ getStyleVarsForAccount: () => ({}) }),
}))
vi.mock('@/components/window/windowComponents', () => ({
  WINDOW_COMPONENTS: {},
}))
vi.mock('./DeckWindow.vue', () => ({ default: { render: () => null } }))

import DeckWindowLayer from './DeckWindowLayer.vue'

let app: App | null = null
let container: HTMLElement | null = null

function pressEscape(target: EventTarget = document.body) {
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    }),
  )
}

beforeEach(() => {
  close.mockClear()
  container = document.createElement('div')
  document.body.appendChild(container)
  app = createApp(DeckWindowLayer)
  app.mount(container)
})

afterEach(() => {
  app?.unmount()
  container?.remove()
})

describe('DeckWindowLayer の Esc', () => {
  it('最前面のウィンドウを閉じる', () => {
    pressEscape()
    expect(close).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledWith('front')
  })

  it('上の面が Esc を処理済み (preventDefault) なら閉じない', () => {
    // ライトボックス等は後から document に登録して preventDefault する
    const handler = (e: KeyboardEvent) => e.preventDefault()
    document.addEventListener('keydown', handler)
    pressEscape()
    document.removeEventListener('keydown', handler)
    expect(close).not.toHaveBeenCalled()
  })

  it('モーダルの dialog / popover が開いている間は閉じない', () => {
    // happy-dom は :modal / :popover-open を解釈できないので、照会の結果だけ差し替える
    const spy = vi
      .spyOn(document, 'querySelector')
      .mockImplementation((selector: string) =>
        selector === 'dialog:modal, :popover-open'
          ? document.createElement('dialog')
          : null,
      )
    pressEscape()
    spy.mockRestore()
    expect(close).not.toHaveBeenCalled()
  })
})
