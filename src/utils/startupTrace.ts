/**
 * 起動クリティカルパスの計測点 (#985、#732 の最小形)。
 *
 * boot script → main.ts 評価 → settings await → mount → window.show →
 * deck mount の各点を performance.mark で記録し、deck 表示到達時に
 * 1 行のサマリを出す。P1 縮小版 (settings command の async 化等) や
 * P3 縮小版 (カラム接続の段階化) の採否は、この実測値を根拠に判断する。
 *
 * Rust プロセス起動からの端到端は、js_init_script で注入される
 * `__ND_PROCESS_START__` (epoch ms) と performance.timeOrigin の差で
 * WebView 起動固定費として補完する (#985 で issue が見落としていた支配項)。
 *
 * 表示面は 3 つ: dev コンソールの 1 行サマリ (logStartupSummary)、Dev Dashboard の
 * 「起動計測」(ウォーターフォールと前回比)、About の「情報をコピー」に同梱する文面。
 * prod では console も Dev Dashboard も無いので、最後のものが唯一の面。
 */

declare global {
  interface Window {
    __ND_PROCESS_START__?: number
  }
}

const marks = new Map<string, number>()

/**
 * 計測点を記録する。同名の再呼び出しは初回優先で無視し、新規に記録した
 * ときだけ true を返す (全カラムが打つ `first-notes` の初回判定に使う)
 */
export function markStartup(name: string): boolean {
  if (marks.has(name)) return false
  marks.set(name, performance.now())
  performance.mark(`nd:startup:${name}`)
  return true
}

/**
 * 区間の内訳を記録する。計測点 (markStartup) は「前の点からの区間」として
 * 一列に読むので、並行して走る処理の完了時刻や区間の途中経過をそこへ混ぜると
 * 区間の意味が変わる。内訳は別の列に置き、累計の時刻だけを並べて見る。
 * 同名は初回優先 (全カラムが打つ点は最初の 1 つだけ残る)
 */
const details = new Map<string, number>()

export function markStartupDetail(name: string): void {
  if (details.has(name)) return
  details.set(name, performance.now())
}

/** 約束が決着した時刻を内訳に記録する (成否は変えずそのまま返す) */
export function traceStartup<T>(name: string, p: Promise<T>): Promise<T> {
  return p.finally(() => markStartupDetail(name))
}

/** 記録済みの内訳 (navigation 起点 ms) を時刻順で返す */
export function getStartupDetails(): { name: string; at: number }[] {
  return [...details.entries()]
    .map(([name, at]) => ({ name, at }))
    .sort((a, b) => a.at - b.at)
}

/** 記録済みの計測点 (navigation 起点 ms) を時刻順で返す */
export function getStartupEntries(): { name: string; at: number }[] {
  return [...marks.entries()]
    .map(([name, at]) => ({ name, at }))
    .sort((a, b) => a.at - b.at)
}

/**
 * WebView 起動固定費 (プロセス起動 → navigation 開始) の ms。
 * リロードでは timeOrigin だけが更新され、注入されたプロセス起動時刻との
 * 差が「プロセス起動からの経過時間」という無意味な値になるため、
 * 初回ナビゲーション以外は null。
 */
export function getWebviewFixedCost(): number | null {
  const nav = performance.getEntriesByType('navigation')[0] as
    | PerformanceNavigationTiming
    | undefined
  if (nav?.type !== 'navigate' || !window.__ND_PROCESS_START__) return null
  return Math.round(performance.timeOrigin - window.__ND_PROCESS_START__)
}

/**
 * deck 表示到達時と初回ノート表示時に呼ぶ。dev ではコンソールにサマリを
 * 出す。`deck-mounted` は DeckLayout のマウントであってノートが見えた時刻
 * ではないので、その先の区間 (カラムの接続〜DB キャッシュ描画) は
 * `first-notes` で測る
 */
export function logStartupSummary(): void {
  if (!import.meta.env.DEV) return
  const webviewFixedCost = getWebviewFixedCost()
  const points = getStartupEntries()
    .map(({ name, at }) => `${name}=${Math.round(at)}ms`)
    .join(' ')
  const detailPoints = getStartupDetails()
    .map(({ name, at }) => `${name}=${Math.round(at)}ms`)
    .join(' ')
  if (detailPoints) console.info(`[startup:detail] ${detailPoints}`)
  console.info(
    `[startup] ${points}${webviewFixedCost !== null ? ` (webview fixed startup cost ~${webviewFixedCost}ms)` : ''}`,
  )
}
