import { describe, expect, it } from 'vitest'
import { misskeyPermissionLabel } from './misskeyPermissionLabel'

describe('misskeyPermissionLabel', () => {
  it('Misskey の権限キーを表示名にする', () => {
    expect(misskeyPermissionLabel('write:notes')).toBe('ノートを作成・削除する')
    expect(misskeyPermissionLabel('read:page-likes')).toBe(
      'ページのいいねを見る',
    )
  })

  it('辞書に無いキーはそのまま出す', () => {
    expect(misskeyPermissionLabel('write:unknown-thing')).toBe(
      'write:unknown-thing',
    )
    expect(misskeyPermissionLabel('a.b')).toBe('a.b')
    expect(misskeyPermissionLabel('')).toBe('')
  })
})
