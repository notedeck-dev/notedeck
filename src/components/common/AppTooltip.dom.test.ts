import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type App, createApp, h, nextTick } from 'vue'
import AppTooltip from './AppTooltip.vue'

const SHOW_DELAY = 350

let app: App | null = null
let container: HTMLElement | null = null
let target: HTMLButtonElement

function tooltip(): Element | null {
  return document.querySelector('[role="tooltip"]')
}

/** ホバーで tooltip を出した状態にする */
async function hover() {
  target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  vi.advanceTimersByTime(SHOW_DELAY)
  await nextTick()
}

beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.appendChild(container)
  app = createApp({ render: () => h(AppTooltip) })
  app.mount(container)
  target = document.createElement('button')
  target.title = 'もっと'
  document.body.appendChild(target)
})

afterEach(() => {
  app?.unmount()
  container?.remove()
  target.remove()
  app = null
  container = null
  vi.useRealTimers()
})

describe('AppTooltip: 対象が消えたら残さない', () => {
  it('ホバーで出る', async () => {
    await hover()
    expect(tooltip()?.textContent?.trim()).toBe('もっと')
  })

  it('対象が DOM から外れたら消える (mouseout は来ない)', async () => {
    await hover()
    target.remove()
    vi.advanceTimersByTime(300)
    await nextTick()
    expect(tooltip()).toBeNull()
  })

  it('出る前に対象が DOM から外れたら出さない', async () => {
    target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    target.remove()
    vi.advanceTimersByTime(SHOW_DELAY)
    await nextTick()
    expect(tooltip()).toBeNull()
  })

  it('対象の外へポインタが移ったら mouseout が無くても消える', async () => {
    await hover()
    const other = document.createElement('div')
    document.body.appendChild(other)
    other.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    vi.advanceTimersByTime(150)
    await nextTick()
    expect(tooltip()).toBeNull()
    other.remove()
  })

  it('pointerdown で消える', async () => {
    await hover()
    target.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await nextTick()
    expect(tooltip()).toBeNull()
  })

  it('ウィンドウの blur で消える', async () => {
    await hover()
    window.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(tooltip()).toBeNull()
  })
})
