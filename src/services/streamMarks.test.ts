import { describe, expect, it } from 'vitest'
import { groupStreamMarks, type StreamMarkSource } from './streamMarks'

const info = (
  columnId: string,
  accountId: string | null,
  columnType: string,
  subscriptionId: string | null,
  state: StreamMarkSource['state'] = 'live',
): StreamMarkSource => ({
  columnId,
  accountId,
  columnType,
  subscriptionId,
  state,
})

describe('groupStreamMarks', () => {
  it('購読が別々のカラムは 1 つずつ印になる', () => {
    const marks = groupStreamMarks([
      info('c1', 'a', 'timeline', 's1'),
      info('c2', 'a', 'antenna', 's2'),
    ])
    expect(marks.map((m) => m.key)).toEqual(['sub:s1', 'sub:s2'])
    expect(marks.map((m) => m.columnTypes)).toEqual([['timeline'], ['antenna']])
  })

  it('同じ購読を共有するカラム (通知とメンション) は 1 つの印にまとめる', () => {
    const marks = groupStreamMarks([
      info('c1', 'a', 'notifications', 'main-a'),
      info('c2', 'a', 'timeline', 's1'),
      info('c3', 'a', 'mentions', 'main-a'),
    ])
    expect(marks).toHaveLength(2)
    expect(marks[0]).toMatchObject({
      key: 'sub:main-a',
      subscriptionId: 'main-a',
      accountId: 'a',
      columnTypes: ['notifications', 'mentions'],
    })
    expect(marks[1]?.key).toBe('sub:s1')
  })

  it('同じ種別のカラムが同じ購読を共有していても種別は 1 回だけ', () => {
    const marks = groupStreamMarks([
      info('c1', 'a', 'timeline', 's1'),
      info('c2', 'a', 'timeline', 's1'),
    ])
    expect(marks).toHaveLength(1)
    expect(marks[0]?.columnTypes).toEqual(['timeline'])
  })

  it('全アカウント面のカラムはアカウントごとに別の印で、key が重ならない', () => {
    const marks = groupStreamMarks([
      info('c1', 'a', 'timeline', 'sa'),
      info('c1', 'b', 'timeline', 'sb'),
    ])
    expect(marks.map((m) => m.key)).toEqual(['sub:sa', 'sub:sb'])
    expect(marks.map((m) => m.accountId)).toEqual(['a', 'b'])
  })

  it('購読が未確定のカラムはまとめず、カラムとアカウントで key を分ける', () => {
    const marks = groupStreamMarks([
      info('c1', 'a', 'timeline', null),
      info('c1', 'b', 'timeline', null),
      info('c2', 'a', 'timeline', null),
    ])
    expect(marks.map((m) => m.key)).toEqual([
      'col:c1:a',
      'col:c1:b',
      'col:c2:a',
    ])
    expect(marks.every((m) => m.subscriptionId === null)).toBe(true)
  })

  it('まとめた印の状態は、動いているものを優先する', () => {
    const marks = groupStreamMarks([
      info('c1', 'a', 'notifications', 'main-a', 'suspended'),
      info('c2', 'a', 'mentions', 'main-a', 'live'),
    ])
    expect(marks[0]?.state).toBe('live')
  })
})
