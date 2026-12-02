import { afterEach, describe, expect, it, vi } from 'vitest'
import { type App, createApp, defineComponent, h, nextTick } from 'vue'
import { i18n } from '@/i18n'
import ColumnErrorBoundary from './ColumnErrorBoundary.vue'

let app: App | null = null
let container: HTMLElement | null = null

function mount(child: ReturnType<typeof defineComponent>) {
  container = document.createElement('div')
  document.body.appendChild(container)
  app = createApp({
    render: () => h(ColumnErrorBoundary, null, { default: () => h(child) }),
  })
  app.mount(container)
}

afterEach(() => {
  app?.unmount()
  container?.remove()
  app = null
  container = null
  vi.restoreAllMocks()
})

describe('ColumnErrorBoundary', () => {
  it('子が最初の失敗を起こしたとき、文言と再読み込みボタンまで描く', async () => {
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    const warnSpy = vi
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined)
    // 読み込みの失敗と同じく、いったん中身を描いた後で境界に切り替わる
    const Late = defineComponent({
      mounted() {
        throw new Error('late failure')
      },
      render: () => h('p', 'ok'),
    })
    mount(Late)
    await nextTick()
    await nextTick()

    expect(container?.querySelector('button')).not.toBeNull()
    expect(container?.textContent).toContain(i18n.ts._columnErrorBoundary.title)
    // 境界自身の描画で例外を出していない (捕まえた 1 件だけ)
    expect(errorSpy).toHaveBeenCalledTimes(1)
    expect(warnSpy).not.toHaveBeenCalled()
  })
})
