// @vitest-environment happy-dom
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, shallowRef } from 'vue'
import type { NormalizedNote } from '@/adapters/types'
import { i18n } from '@/i18n'
import { useDeckStore } from '@/stores/deck'
import { useToast } from '@/stores/toast'
import { type NoteActionHandlers, useNoteFocus } from './useNoteFocus'

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
}

describe('useNoteFocus: コピー操作は成否を見て知らせる', () => {
  let show: ReturnType<typeof vi.spyOn>
  let scope: ReturnType<typeof effectScope>

  beforeEach(() => {
    setActivePinia(createPinia())
    show = vi.spyOn(useToast(), 'show').mockImplementation(() => undefined)
    useDeckStore().activeColumnId = 'col1'
    const note = {
      id: 'n1',
      text: 'hello',
      _serverHost: 'example.com',
    } as unknown as NormalizedNote
    scope = effectScope()
    scope.run(() => {
      const focus = useNoteFocus(
        'col1',
        shallowRef([note]),
        shallowRef(null),
        {} as NoteActionHandlers,
      )
      focus.focusedIndex.value = 0
    })
  })
  afterEach(() => {
    scope.stop()
    vi.restoreAllMocks()
  })

  function dispatch(action: string) {
    document.dispatchEvent(
      new CustomEvent('nd:note-action', { detail: action }),
    )
  }

  it('copy-link: 書けたら「コピーしました」', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubClipboard(writeText)
    dispatch('copy-link')
    await vi.waitFor(() => expect(show).toHaveBeenCalled())
    expect(writeText).toHaveBeenCalledWith('https://example.com/notes/n1')
    expect(show).toHaveBeenCalledWith(i18n.ts._useNoteFocus.linkCopied)
  })

  it('copy-link / copy-content: 書けなかったら成功を出さずエラーを出す', async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error('denied')))
    document.execCommand = vi.fn().mockReturnValue(false)
    dispatch('copy-link')
    dispatch('copy-content')
    await vi.waitFor(() => expect(show.mock.calls.length).toBeGreaterThan(1))
    expect(show).not.toHaveBeenCalledWith(i18n.ts._useNoteFocus.linkCopied)
    expect(show).not.toHaveBeenCalledWith(i18n.ts._useNoteFocus.contentCopied)
    expect(show).toHaveBeenCalledWith(i18n.ts._common.copyFailed, 'error')
  })
})
