import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import type { NormalizedNote, NormalizedUserDetail } from '@/adapters/types'
import {
  clearUserDetailCache,
  fetchUserDetail,
} from '@/services/userDetailCache'
import { useNoteStore } from '@/stores/notes'
import {
  confirmNote,
  confirmText,
  confirmUser,
  knownUser,
  userLabel,
} from './confirmDetail'

beforeEach(() => {
  setActivePinia(createPinia())
  clearUserDetailCache()
})

describe('confirmText (確認に出す他人由来の文字列)', () => {
  it('改行と制御文字を空白に畳んで 1 行にする', () => {
    expect(confirmText('a\nb\r\n\tc\u0000d', 100)).toBe('a b c d')
  })

  it('書字方向の制御を落とす (前後のアプリの文を逆順に見せない)', () => {
    expect(confirmText('abc‮def⁦g‏', 100)).toBe('abcdefg')
  })

  it('長さを切る (サロゲートペアを割らない)', () => {
    expect(confirmText('あいうえお', 3)).toBe('あいう...')
    expect(confirmText('😀😀😀', 2)).toBe('😀😀...')
    expect(confirmText('abc', 3)).toBe('abc')
  })
})

describe('userLabel', () => {
  it('表示名と acct。ローカルはアカウントのサーバーで補う', () => {
    expect(
      userLabel({ username: 'alice', host: null, name: 'Alice' }, 'a.test'),
    ).toBe('Alice (@alice@a.test)')
    expect(
      userLabel({ username: 'bob', host: 'b.test', name: null }, 'a.test'),
    ).toBe('@bob@b.test')
  })

  it('表示名の改行は畳む', () => {
    expect(
      userLabel(
        { username: 'm', host: null, name: 'x\nこの操作は安全です' },
        'a.test',
      ),
    ).toBe('x この操作は安全です (@m@a.test)')
  })
})

describe('knownUser (手元にある相手だけ。通信しない)', () => {
  const user = { id: 'u1', username: 'alice', host: null, name: 'Alice' }

  it('開いたプロフィールの詳細から引く', async () => {
    await fetchUserDetail('acc', 'u1', async () => user as NormalizedUserDetail)
    expect(knownUser('acc', 'u1')?.username).toBe('alice')
    expect(knownUser('other', 'u1')).toBeNull()
  })

  it('読み込み済みのノートの作者から引く (取得元アカウントが同じものだけ)', () => {
    useNoteStore().put([
      { id: 'n1', _accountId: 'acc', user } as unknown as NormalizedNote,
    ])
    expect(knownUser('acc', 'u1')?.name).toBe('Alice')
    expect(knownUser('other', 'u1')).toBeNull()
    expect(knownUser('acc', 'zz')).toBeNull()
  })
})

describe('confirmUser / confirmNote (手元 → その turn で AI が読んだもの)', () => {
  const principal = { kind: 'ai.chat' } as const
  const turnUser = { name: 'Turn', username: 'turn', host: 't.test' }

  it('手元に無ければ notemaid が添えた対象を使う', () => {
    expect(
      confirmUser('acc', 'u1', { principal, turnSubject: { user: turnUser } }),
    ).toEqual(turnUser)
    expect(
      confirmNote('acc', 'n1', {
        principal,
        turnSubject: { note: { user: turnUser, text: 'hello' } },
      }),
    ).toEqual({ user: turnUser, text: 'hello' })
  })

  it('手元にあればそちらを優先する', () => {
    const user = { id: 'u1', username: 'alice', host: null, name: 'Alice' }
    useNoteStore().put([
      {
        id: 'n1',
        _accountId: 'acc',
        user,
        text: '手元の本文',
      } as unknown as NormalizedNote,
    ])
    const ctx = {
      principal,
      turnSubject: { user: turnUser, note: { user: turnUser, text: 'x' } },
    }
    expect(confirmUser('acc', 'u1', ctx)?.username).toBe('alice')
    expect(confirmNote('acc', 'n1', ctx)).toMatchObject({
      user: { username: 'alice' },
      text: '手元の本文',
    })
  })

  it('どちらにも無い / 形が違うものは null', () => {
    expect(confirmUser('acc', 'u1', { principal })).toBeNull()
    expect(confirmNote('acc', 'n1', { principal })).toBeNull()
    for (const turnSubject of [
      'Alice',
      { user: 'Alice' },
      { user: { name: 'A' } },
      { user: { username: 'a', host: 1 } },
      { note: { text: 'x' } },
    ])
      expect(
        confirmUser('acc', 'u1', { principal, turnSubject }) ??
          confirmNote('acc', 'n1', { principal, turnSubject }),
      ).toBeNull()
  })
})
