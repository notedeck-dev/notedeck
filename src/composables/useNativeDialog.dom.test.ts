import { afterEach, describe, expect, it } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useNativeDialog } from './useNativeDialog'

// WebKitGTK は modal な dialog の最後の要素で Tab を押すとフォーカスを WebView の
// 外へ出し、戻ってきたときは dialog 自身に載せる。どちらもリングが出ないので、
// Tab を dialog の中で折り返す
describe('useNativeDialog: Tab を dialog の中で折り返す', () => {
  let dialog: HTMLDialogElement
  let scope: ReturnType<typeof effectScope>

  async function setup(html: string) {
    dialog = document.createElement('dialog')
    dialog.innerHTML = html
    document.body.appendChild(dialog)
    const dialogRef = ref<HTMLDialogElement | null>(null)
    scope = effectScope()
    scope.run(() => useNativeDialog(dialogRef, ref(false)))
    dialogRef.value = dialog
    await nextTick()
  }

  function tab(from: HTMLElement, shiftKey = false) {
    from.focus()
    const e = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey,
      bubbles: true,
      cancelable: true,
    })
    from.dispatchEvent(e)
    return e
  }

  afterEach(() => {
    scope.stop()
    dialog.remove()
  })

  it('最後の要素で Tab を押すと最初の要素へ移る', async () => {
    await setup('<button id="a">a</button><button id="b">b</button>')
    const [a, b] = Array.from(dialog.querySelectorAll('button'))
    const e = tab(b as HTMLElement)
    expect(e.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(a)
  })

  it('最初の要素で Shift+Tab を押すと最後の要素へ移る', async () => {
    await setup('<button id="a">a</button><button id="b">b</button>')
    const [a, b] = Array.from(dialog.querySelectorAll('button'))
    const e = tab(a as HTMLElement, true)
    expect(e.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(b)
  })

  it('途中の要素では既定の移動に任せる', async () => {
    await setup(
      '<button>a</button><button id="mid">b</button><button>c</button>',
    )
    const mid = dialog.querySelector<HTMLElement>('#mid')
    const e = tab(mid as HTMLElement)
    expect(e.defaultPrevented).toBe(false)
  })

  it('無効な要素は折り返しの端に数えない', async () => {
    await setup(
      '<button id="a">a</button><button id="b">b</button><button disabled>c</button>',
    )
    const [a, b] = Array.from(dialog.querySelectorAll('button'))
    const e = tab(b as HTMLElement)
    expect(e.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(a)
  })

  it('押せる要素が無ければフォーカスを外へ出さない', async () => {
    await setup('<p>text</p>')
    dialog.tabIndex = -1
    const e = tab(dialog)
    expect(e.defaultPrevented).toBe(true)
  })
})
