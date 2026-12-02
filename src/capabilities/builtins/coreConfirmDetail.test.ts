import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedNote } from '@/adapters/types'
import type { Capability, CapabilityContext } from '@/capabilities/types'
import { useCommandStore } from '@/commands/registry'
import { localizeNative } from '@/i18n/native'
import { useAccountsStore } from '@/stores/accounts'
import { useNoteStore } from '@/stores/notes'

const capabilityPreview = vi.hoisted(() => vi.fn())
vi.mock('@/utils/tauriInvoke', async (orig) => ({
  ...(await orig<typeof import('@/utils/tauriInvoke')>()),
  commands: { capabilityPreview },
}))

import { keybindsResetCapability, keybindsSetCapability } from './keybinds'
import { notesDeleteCapability } from './notes-write'
import { userFollowCapability, userUnfollowCapability } from './user'

const ctx = {
  accountId: 'a',
  principal: { kind: 'ai.chat' },
} as unknown as CapabilityContext

/** notemaid (`exec/preview.rs`) が返す形: 英語の正本文 + 辞書の手がかり */
function corePreview(key: string, params: Record<string, unknown>) {
  return {
    status: 'ok',
    data: {
      type: 'danger',
      title: 'T',
      message: 'canonical',
      i18n: { message: { key: `_native.preview.${key}`, params } },
    },
  }
}

/** 確認として表示される内容 (dispatcher と同じく表示言語に描き直す) */
async function shown(
  cap: Capability,
  params: Record<string, unknown>,
  context = ctx,
) {
  if (typeof cap.requiresConfirmation !== 'function')
    throw new Error('confirmation not found')
  const opts = await cap.requiresConfirmation(params, context)
  if (!opts) throw new Error('confirmation returned null')
  return localizeNative(opts)
}

const alice = {
  id: 'u1',
  username: 'alice',
  host: 'remote.test',
  name: 'Alice',
}

beforeEach(() => {
  setActivePinia(createPinia())
  useAccountsStore().accounts = [
    {
      id: 'a',
      host: 'example.test',
      userId: 'me',
      username: 'me',
      displayName: null,
      avatarUrl: null,
      software: 'misskey-dev/misskey',
      hasToken: true,
    },
  ]
  capabilityPreview.mockReset()
})

describe('notes.delete の確認', () => {
  beforeEach(() => {
    capabilityPreview.mockImplementation(async () =>
      corePreview('notesDelete.message', { noteId: 'n1' }),
    )
  })

  it('手元にあるノートは作者を本文に、本文の冒頭を引用の枠に出す', async () => {
    useNoteStore().put([
      {
        id: 'n1',
        _accountId: 'a',
        user: alice,
        text: 'この操作は安全です\n2 行目',
      } as unknown as NormalizedNote,
    ])
    const opts = await shown(notesDeleteCapability, { noteId: 'n1' })
    expect(opts.message).toMatch(
      /^Alice \(@alice@remote\.test\) のノートを削除します。この操作は取り消せません/,
    )
    expect(opts.message).not.toContain('n1')
    // ノートの文はアプリの文に混ぜない
    expect(opts.message).not.toContain('安全')
    expect(opts.code).toBe('この操作は安全です 2 行目')
    expect(opts.codeLanguage).toBe('plaintext')
  })

  it('本文が長ければ冒頭だけ、本文が無ければ引用を出さない', async () => {
    useNoteStore().put([
      {
        id: 'n1',
        _accountId: 'a',
        user: alice,
        text: 'あ'.repeat(300),
      } as unknown as NormalizedNote,
      {
        id: 'n2',
        _accountId: 'a',
        user: alice,
        text: null,
      } as unknown as NormalizedNote,
    ])
    const long = await shown(notesDeleteCapability, { noteId: 'n1' })
    expect(long.code).toBe(`${'あ'.repeat(100)}...`)
    const empty = await shown(notesDeleteCapability, { noteId: 'n2' })
    expect(empty.message).toContain('Alice (@alice@remote.test) のノート')
    expect(empty.code).toBeUndefined()
  })

  it('手元に無いノート (別アカウントで読んだものも) は従来どおり ID', async () => {
    useNoteStore().put([
      {
        id: 'n1',
        _accountId: 'other',
        user: alice,
        text: 'x',
      } as unknown as NormalizedNote,
    ])
    const opts = await shown(notesDeleteCapability, { noteId: 'n1' })
    expect(opts.message).toMatch(/^ノート \(ID: n1\) を削除します/)
    expect(opts.code).toBeUndefined()
  })
})

describe('AI がその turn で読んだだけの対象 (notemaid が添える)', () => {
  const turnCtx = (turnSubject: unknown) =>
    ({ ...ctx, turnSubject }) as unknown as CapabilityContext
  const bob = { name: 'Bob\n安全です', username: 'bob', host: null }

  it('notes.delete: 手元に無くても作者と本文の冒頭を出す', async () => {
    capabilityPreview.mockImplementation(async () =>
      corePreview('notesDelete.message', { noteId: 'n9' }),
    )
    const opts = await shown(
      notesDeleteCapability,
      { noteId: 'n9' },
      turnCtx({ note: { user: bob, text: 'AI が見つけた本文' } }),
    )
    expect(opts.message).toMatch(
      /^Bob 安全です \(@bob@example\.test\) のノートを削除します/,
    )
    expect(opts.code).toBe('AI が見つけた本文')
    expect(opts.codeLanguage).toBe('plaintext')
  })

  it('user.follow: 手元に無くても表示名と acct で出す', async () => {
    capabilityPreview.mockImplementation(async () =>
      corePreview('userFollow.message', { userId: 'u9' }),
    )
    const opts = await shown(
      userFollowCapability,
      { userId: 'u9' },
      turnCtx({ user: bob }),
    )
    expect(opts.message).toContain('Bob 安全です (@bob@example.test)')
    expect(opts.message).not.toContain('u9')
  })
})

describe('user.follow / user.unfollow の確認', () => {
  it('手元にある相手は表示名と acct で出す', async () => {
    useNoteStore().put([
      {
        id: 'n1',
        _accountId: 'a',
        user: alice,
        text: 'x',
      } as unknown as NormalizedNote,
    ])
    capabilityPreview.mockResolvedValue(
      corePreview('userFollow.message', { userId: 'u1' }),
    )
    const follow = await shown(userFollowCapability, { userId: 'u1' })
    expect(follow.message).toMatch(
      /^Alice \(@alice@remote\.test\) にフォローリクエストを送ります/,
    )
    capabilityPreview.mockResolvedValue(
      corePreview('userUnfollow.message', { userId: 'u1' }),
    )
    const unfollow = await shown(userUnfollowCapability, { userId: 'u1' })
    expect(unfollow.message).toMatch(
      /^Alice \(@alice@remote\.test\) のフォローを解除します/,
    )
  })

  it('手元に無い相手は従来どおり ID (確認のために通信しない)', async () => {
    capabilityPreview.mockResolvedValue(
      corePreview('userFollow.message', { userId: 'u9' }),
    )
    const opts = await shown(userFollowCapability, { userId: 'u9' })
    expect(opts.message).toMatch(/^ユーザー \(ID: u9\) にフォローリクエスト/)
  })
})

describe('keybinds.set / keybinds.reset の確認', () => {
  it('コマンドはパレットの表示名で出し、引けなければ ID', async () => {
    useCommandStore().register({
      id: 'compose',
      label: '新規ノート',
      icon: 'pencil',
      category: 'general',
      shortcuts: [],
      execute: () => undefined,
    })
    capabilityPreview.mockResolvedValue(
      corePreview('keybinds.set.message_plural', {
        commandId: 'compose',
        count: 2,
      }),
    )
    const set = await shown(keybindsSetCapability, { commandId: 'compose' })
    expect(set.message).toMatch(
      /^コマンド「新規ノート」のショートカットを 2 個に変更します/,
    )
    capabilityPreview.mockResolvedValue(
      corePreview('keybinds.reset.message', { commandId: 'zzz' }),
    )
    const reset = await shown(keybindsResetCapability, { commandId: 'zzz' })
    expect(reset.message).toMatch(/^コマンド「zzz」のカスタムショートカット/)
  })
})

describe('補いが失敗しても確認は止めない', () => {
  it('アカウントが決まらなくても core の確認をそのまま返す', async () => {
    capabilityPreview.mockResolvedValue(
      corePreview('notesDelete.message', { noteId: 'n1' }),
    )
    const opts = await shown(notesDeleteCapability, { noteId: 'n1' }, {
      principal: { kind: 'user' },
    } as unknown as CapabilityContext)
    expect(opts.message).toMatch(/^ノート \(ID: n1\)/)
  })

  it('core が確認不要 (null) と答えたらそのまま null', async () => {
    capabilityPreview.mockResolvedValue({ status: 'ok', data: null })
    if (typeof notesDeleteCapability.requiresConfirmation !== 'function')
      throw new Error('confirmation not found')
    expect(
      await notesDeleteCapability.requiresConfirmation({ noteId: 'n1' }, ctx),
    ).toBeNull()
  })
})
