/**
 * 起動計測 (startupTrace) を Dev Dashboard のウォーターフォールに組む (#985)。
 *
 * 計測点 (entries) は「前の点からの区間」として一列に並び、内訳 (details) は
 * 並行する処理の完了時刻なので、同じ時間軸の別の列に置く。時刻はプロセス起動
 * からの ms に直す (WebView 起動が取れないリロード後は navigation 起点)。
 */

export interface StartupTraceData {
  /** performance.timeOrigin。起動 (ページ読み込み) を見分ける印 */
  timeOrigin?: number
  webviewFixedCost: number | null
  entries: { name: string; at: number }[]
  details?: { name: string; at: number }[]
}

export interface WaterfallPhase {
  name: string
  startMs: number
  endMs: number
  deltaMs: number
  /** 前回の同じ区間との差 (ms)。前回に無ければ null */
  diffMs: number | null
}

export interface WaterfallDetail {
  name: string
  atMs: number
  /** 前回の同じ点との差 (navigation 起点どうし)。前回に無ければ null */
  diffMs: number | null
}

export interface Waterfall {
  totalMs: number
  prevTotalMs: number | null
  phases: WaterfallPhase[]
  details: WaterfallDetail[]
}

/** WebView 起動 (プロセス起動 → navigation 開始) の行の名前 */
export const WEBVIEW_PHASE = 'webview'

function phaseDeltas(t: StartupTraceData): Map<string, number> {
  const deltas = new Map<string, number>()
  if (t.webviewFixedCost !== null) deltas.set(WEBVIEW_PHASE, t.webviewFixedCost)
  let prev = 0
  for (const e of t.entries) {
    deltas.set(e.name, e.at - prev)
    prev = e.at
  }
  return deltas
}

function endOf(t: StartupTraceData): number {
  return (
    (t.webviewFixedCost ?? 0) +
    Math.max(
      0,
      ...t.entries.map((e) => e.at),
      ...(t.details ?? []).map((d) => d.at),
    )
  )
}

export function buildWaterfall(
  cur: StartupTraceData,
  prev: StartupTraceData | null,
): Waterfall {
  const base = cur.webviewFixedCost ?? 0
  const prevDeltas = prev ? phaseDeltas(prev) : null
  const diff = (name: string, delta: number) => {
    const p = prevDeltas?.get(name)
    return p === undefined ? null : Math.round(delta - p)
  }

  const phases: WaterfallPhase[] = []
  if (cur.webviewFixedCost !== null) {
    phases.push({
      name: WEBVIEW_PHASE,
      startMs: 0,
      endMs: Math.round(base),
      deltaMs: Math.round(base),
      diffMs: diff(WEBVIEW_PHASE, base),
    })
  }
  let last = 0
  for (const e of cur.entries) {
    phases.push({
      name: e.name,
      startMs: Math.round(base + last),
      endMs: Math.round(base + e.at),
      deltaMs: Math.round(e.at - last),
      diffMs: diff(e.name, e.at - last),
    })
    last = e.at
  }

  const prevDetails = new Map((prev?.details ?? []).map((d) => [d.name, d.at]))
  const details = (cur.details ?? []).map((d) => {
    const p = prevDetails.get(d.name)
    return {
      name: d.name,
      atMs: Math.round(base + d.at),
      diffMs: p === undefined ? null : Math.round(d.at - p),
    }
  })

  return {
    totalMs: Math.round(endOf(cur)),
    prevTotalMs: prev ? Math.round(endOf(prev)) : null,
    phases,
    details,
  }
}

export interface StartupHistory {
  current: StartupTraceData
  previous: StartupTraceData | null
}

/**
 * 取り直した計測を履歴に入れる。同じ起動 (timeOrigin が同じ) なら current を
 * 差し替えるだけで、別の起動なら今までの current が「前回」になる
 */
export function rotateStartupHistory(
  stored: StartupHistory | null,
  fetched: StartupTraceData,
): StartupHistory {
  if (!stored) return { current: fetched, previous: null }
  if (stored.current.timeOrigin === fetched.timeOrigin)
    return { current: fetched, previous: stored.previous }
  return { current: fetched, previous: stored.current }
}
