// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n'
import { useToast } from '@/stores/toast'
import {
  copyWithToast,
  useClipboardFeedback,
  writeClipboardText,
} from './useClipboardFeedback'

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
}

describe('copyWithToast', () => {
  let show: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    show = vi.spyOn(useToast(), 'show').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('コピーできたら「コピーしました」を出す', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubClipboard(writeText)
    expect(await copyWithToast('abc')).toBe(true)
    expect(writeText).toHaveBeenCalledWith('abc')
    expect(show).toHaveBeenCalledWith(i18n.ts._common.copiedToClipboard)
  })

  it('成功の文言を差し替えられる', async () => {
    stubClipboard(vi.fn().mockResolvedValue(undefined))
    await copyWithToast('abc', 'done')
    expect(show).toHaveBeenCalledWith('done')
  })

  it('clipboard API も execCommand も失敗したらエラーを出す', async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error('denied')))
    document.execCommand = vi.fn().mockReturnValue(false)
    expect(await copyWithToast('abc')).toBe(false)
    expect(show).toHaveBeenCalledWith(i18n.ts._common.copyFailed, 'error')
  })

  it('clipboard API が拒まれても execCommand で写せれば成功', async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error('denied')))
    document.execCommand = vi.fn().mockReturnValue(true)
    expect(await writeClipboardText('abc')).toBe(true)
  })

  it('copyToClipboard: 書けたときだけ copied を立てる', async () => {
    stubClipboard(vi.fn().mockResolvedValue(undefined))
    const { copied, copyToClipboard } = useClipboardFeedback()
    expect(await copyToClipboard('abc')).toBe(true)
    expect(copied.value).toBe(true)
    expect(show).not.toHaveBeenCalled()
  })

  it('copyToClipboard: 書けなかったら copied を立てずエラーを出す', async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error('denied')))
    document.execCommand = vi.fn().mockReturnValue(false)
    const { copied, copyToClipboard } = useClipboardFeedback()
    expect(await copyToClipboard('abc')).toBe(false)
    expect(copied.value).toBe(false)
    expect(show).toHaveBeenCalledWith(i18n.ts._common.copyFailed, 'error')
  })
})
