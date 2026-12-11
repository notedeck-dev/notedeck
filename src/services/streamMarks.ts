/**
 * Stream Inspector の上段に並べる「購読の印」を組む。
 *
 * 印を押して絞り込める単位は購読 (subscriptionId) で、カラムではない。イベントは
 * どのカラム向けかを持たないので、同じ購読を共有するカラム (アカウントの main
 * チャンネルを分け合う通知とメンション、#984) は 1 つの印にまとめる。カラムごとに
 * 印を並べると、1 つ押したら別の印も一緒に切り替わって見える。
 */

type RuntimeState = 'live' | 'warm' | 'suspended'

export interface StreamMarkSource {
  columnId: string
  accountId: string | null
  columnType: string
  subscriptionId: string | null
  state: RuntimeState
}

export interface StreamMark {
  /** 一覧の中で一意 (v-for の key) */
  key: string
  accountId: string | null
  /** 未確定のあいだは null (押しても絞り込めない) */
  subscriptionId: string | null
  /** この購読を使っているカラムの種別。出てきた順で重複なし */
  columnTypes: string[]
  state: RuntimeState
}

const STATE_RANK: Record<RuntimeState, number> = {
  live: 2,
  warm: 1,
  suspended: 0,
}

export function groupStreamMarks(
  infos: readonly StreamMarkSource[],
): StreamMark[] {
  const marks = new Map<string, StreamMark>()
  for (const info of infos) {
    const key = info.subscriptionId
      ? `sub:${info.subscriptionId}`
      : `col:${info.columnId}:${info.accountId ?? ''}`
    const mark = marks.get(key)
    if (!mark) {
      marks.set(key, {
        key,
        accountId: info.accountId,
        subscriptionId: info.subscriptionId,
        columnTypes: [info.columnType],
        state: info.state,
      })
      continue
    }
    if (!mark.columnTypes.includes(info.columnType))
      mark.columnTypes.push(info.columnType)
    if (STATE_RANK[info.state] > STATE_RANK[mark.state]) mark.state = info.state
  }
  return [...marks.values()]
}
