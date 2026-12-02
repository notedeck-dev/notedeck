import { afterEach, describe, expect, it } from 'vitest'
import { formatAbsoluteTime } from '@/utils/formatTime'
import { loadLocale } from '.'
import { localizeNative, nativeField } from './native'

describe('localizeNative', () => {
  afterEach(async () => {
    await loadLocale('ja-JP')
  })

  it('i18n の手がかりがある欄を表示言語で描き直し、ほかの欄は残す', () => {
    const out = localizeNative({
      title: 'Run X?',
      okLabel: 'Run',
      type: 'danger',
      i18n: {
        title: {
          key: '_native.preview.generic.title',
          params: { label: 'X' },
        },
        okLabel: { key: '_native.preview.generic.ok', params: {} },
      },
    })
    expect(out).toEqual({
      title: 'X を実行しますか？',
      okLabel: '実行',
      type: 'danger',
    })
  })

  it('param が手がかりなら、入れ子の文も表示言語で描く (HEARTBEAT の失敗の通知)', () => {
    const out = localizeNative({
      text: 'HEARTBEAT failed: The response timed out',
      i18n: {
        text: {
          key: '_native.heartbeat.failed',
          params: {
            error: { key: '_native.heartbeat.timedOut', params: {} },
          },
        },
      },
    })
    expect(out.text).toBe('HEARTBEAT に失敗しました: 応答待ちの時間切れです')
  })

  it('permissions の param は Misskey の権限キーを表示名にする (未知のキーはそのまま)', () => {
    const out = localizeNative({
      message: 'x',
      i18n: {
        message: {
          key: '_native.preview.misstore.updateConfirmWithPermissions',
          params: {
            name: 'P',
            date: '2026/1/2',
            version: '1',
            permissions: 'write:notes, x:unknown',
          },
        },
      },
    })
    expect(out.message).toContain(
      '新しい権限: ノートを作成・削除する, x:unknown',
    )
  })

  it('capability の param があれば、表示名を表示言語の辞書で引き直す', () => {
    const out = localizeNative({
      title: 'Run Get current time?',
      i18n: {
        title: {
          key: '_native.preview.generic.title',
          params: { label: 'Get current time', capability: 'time.now' },
        },
      },
    })
    expect(out.title).toBe('現在時刻を取得 を実行しますか？')
  })

  it('at の param (ISO の日時) は、ほかの画面と同じ日時表記にする', () => {
    const at = '2026-10-01T03:04:05.000Z'
    const out = localizeNative({
      message: 'canonical',
      i18n: {
        message: {
          key: '_native.preview.memos.revert.message',
          params: { key: 'k', index: 1, at },
        },
      },
    })
    expect(out.message).toContain(`(${formatAbsoluteTime(at)})`)
    expect(out.message).not.toContain(at)
    // 日時として読めない値はそのまま
    const odd = localizeNative({
      message: 'canonical',
      i18n: {
        message: {
          key: '_native.preview.memos.revert.message',
          params: { key: 'k', index: 1, at: '?' },
        },
      },
    })
    expect(odd.message).toContain('(?)')
  })

  it('辞書に無いキーは英語の正本文のまま出す', () => {
    const out = localizeNative({
      title: 'Canonical',
      i18n: { title: { key: '_native.gone', params: {} } },
    })
    expect(out.title).toBe('Canonical')
  })

  it('入れ子のオブジェクトの手がかりも描き直す', () => {
    const out = localizeNative({
      title: 'x',
      installPreview: {
        kind: 'theme',
        description: 'dark theme',
        i18n: {
          description: {
            key: '_native.preview.themes.update.description',
            params: {
              base: { key: '_native.preview.themes.bases.dark', params: {} },
            },
          },
        },
      },
    })
    expect(out).toEqual({
      title: 'x',
      installPreview: { kind: 'theme', description: 'ダークテーマ' },
    })
  })

  it('手がかりが無ければそのまま返す', () => {
    expect(localizeNative({ title: 'x' })).toEqual({ title: 'x' })
  })

  it('nativeField は 1 欄だけ描き直し、元の値は変えない', () => {
    const msg = {
      content: 'Run X?',
      i18n: {
        content: {
          key: '_native.preview.generic.title',
          params: { label: 'X' },
        },
      },
    }
    expect(nativeField(msg, 'content')).toBe('X を実行しますか？')
    expect(msg.content).toBe('Run X?')
    expect(nativeField({ title: 'plain' }, 'title')).toBe('plain')
  })
})
