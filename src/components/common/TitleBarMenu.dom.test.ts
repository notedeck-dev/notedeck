import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type App, createApp, h, nextTick, ref } from 'vue'
import { useCommandStore } from '@/commands/registry'
import { useWindowsStore } from '@/stores/windows'
import { WINDOW_LABELS } from '@/windows/registry'
import TitleBarMenu from './TitleBarMenu.vue'

/**
 * アプリの設定の入口はハンバーガーメニューに置く (ボトムバーの右端は知らせだけ)。
 * コマンドパレットへ飛ばさず、メニューの中で設定の種類を選んでそのウィンドウを開く
 */

vi.mock('@tauri-apps/plugin-autostart', () => ({
  isEnabled: vi.fn().mockResolvedValue(false),
  enable: vi.fn(),
  disable: vi.fn(),
}))
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn() }))

const toastShow = vi.hoisted(() => vi.fn())
vi.mock('@/stores/toast', () => ({ useToast: () => ({ show: toastShow }) }))

const buttonWith = (text: string) =>
  [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === text,
  )

let app: App | null = null
let container: HTMLElement | null = null

async function mountOpened() {
  container = document.createElement('div')
  document.body.appendChild(container)
  const menu = ref<{ toggleMenu: () => void } | null>(null)
  app = createApp({ render: () => h(TitleBarMenu, { ref: menu }) })
  app.mount(container)
  menu.value?.toggleMenu()
  await nextTick()
}

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  app?.unmount()
  container?.remove()
  app = null
  container = null
})

describe('TitleBarMenu の設定', () => {
  it('最上段の「設定」を開くと設定の種類が並び、選ぶとそのウィンドウを開いてメニューを閉じる', async () => {
    await mountOpened()
    const open = vi
      .spyOn(useWindowsStore(), 'open')
      .mockImplementation(() => 'win-1')
    const openPalette = vi.spyOn(useCommandStore(), 'openWithInput')

    const first = document.querySelector<HTMLButtonElement>('button._popupItem')
    expect(first?.textContent?.trim()).toBe('設定')
    first?.click()
    await nextTick()

    // 並びの定義元は SETTINGS_SECTIONS (コマンドパレットの設定の一覧と同じ)
    const label = WINDOW_LABELS.appearanceEditor ?? ''
    expect(label).not.toBe('')
    const appearance = buttonWith(label)
    expect(appearance).toBeDefined()
    appearance?.click()
    await nextTick()

    expect(open).toHaveBeenCalledWith('appearanceEditor')
    expect(openPalette).not.toHaveBeenCalled()
    // 閉じたので、設定の種類はもう押せない
    expect(buttonWith(label)).toBeUndefined()
  })
})

describe('TitleBarMenu のキーボード操作', () => {
  beforeEach(() => {
    // happy-dom は offsetParent を持たないので、表示判定が通るように与える
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      configurable: true,
      get: () => document.body,
    })
  })
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, 'offsetParent')
  })

  const press = (key: string) =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true }),
    )

  it('開くと先頭の項目に焦点が入り、矢印キーで項目を移れる', async () => {
    await mountOpened()
    await nextTick()
    const items = [
      ...document.querySelectorAll<HTMLButtonElement>('button._popupItem'),
    ]
    expect(document.activeElement).toBe(items[0])
    press('ArrowDown')
    expect(document.activeElement).toBe(items[1])
    press('ArrowUp')
    expect(document.activeElement).toBe(items[0])
  })

  it('Esc で閉じ、開く前に焦点のあった要素へ戻す', async () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    trigger.focus()
    await mountOpened()
    await nextTick()
    expect(document.activeElement).not.toBe(trigger)
    press('Escape')
    await nextTick()
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })
})

describe('TitleBarMenu の失敗の知らせ', () => {
  beforeEach(() => {
    toastShow.mockClear()
  })

  async function openFileCategory() {
    await mountOpened()
    buttonWith('ファイル')?.click()
    await nextTick()
  }

  it('フォルダーを開けなかったら知らせる', async () => {
    // テスト環境では保存先を解決する IPC が失敗する
    await openFileCategory()
    buttonWith('バックアップフォルダーを開く')?.click()
    await vi.waitFor(() =>
      expect(toastShow).toHaveBeenCalledWith(
        expect.stringMatching(/^フォルダーを開けませんでした。/),
        'error',
      ),
    )
  })

  it('自動起動を切り替えられなかったら知らせる', async () => {
    const { enable } = await import('@tauri-apps/plugin-autostart')
    vi.mocked(enable).mockRejectedValueOnce(new Error('denied'))
    await openFileCategory()
    buttonWith('OS 起動時に自動起動')?.click()
    await vi.waitFor(() =>
      expect(toastShow).toHaveBeenCalledWith(
        expect.stringMatching(/^自動起動を切り替えられませんでした。/),
        'error',
      ),
    )
  })
})
