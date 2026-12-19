import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedDriveFile } from '@/adapters/types'
import { chatDraftKey, loadChatDraft, saveChatDraft } from './chatDrafts'

const file = { id: 'f1', name: 'a.png' } as NormalizedDriveFile

describe('chatDrafts', () => {
  beforeEach(() => localStorage.clear())

  it('会話ごと (アカウント + 相手 / ルーム) に別の鍵になる', () => {
    expect(chatDraftKey('acc1', { otherId: 'u1' })).toBe('acc1:user:u1')
    expect(chatDraftKey('acc1', { roomId: 'r1' })).toBe('acc1:room:r1')
    expect(chatDraftKey('acc2', { otherId: 'u1' })).not.toBe(
      chatDraftKey('acc1', { otherId: 'u1' }),
    )
    expect(chatDraftKey('acc1', {})).toBeNull()
  })

  it('保存した本文と添付を、同じ会話でだけ読み戻せる', () => {
    saveChatDraft('acc1:user:u1', { text: '書きかけ', file })
    expect(loadChatDraft('acc1:user:u1')).toEqual({ text: '書きかけ', file })
    expect(loadChatDraft('acc1:user:u2')).toBeNull()
  })

  it('本文も添付も空になったら下書きを消す', () => {
    saveChatDraft('acc1:user:u1', { text: '書きかけ', file: null })
    saveChatDraft('acc1:user:u1', { text: '  ', file: null })
    expect(loadChatDraft('acc1:user:u1')).toBeNull()
    expect(localStorage.getItem('nd-chat-drafts')).toBe('{}')
  })

  it('保存に失敗しても (容量超過など) 例外を投げず、入力を止めない', () => {
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(() =>
      saveChatDraft('acc1:user:u1', { text: '書きかけ', file: null }),
    ).not.toThrow()
    expect(spy).toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it('壊れた保存値は下書きなしとして扱う', () => {
    localStorage.setItem('nd-chat-drafts', '{broken')
    expect(loadChatDraft('acc1:user:u1')).toBeNull()
  })
})
