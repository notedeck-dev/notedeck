/**
 * 時系列の小さなグラフ (Dev Dashboard の実行時の計測) の SVG path を組む。
 * 値の列は古い順で、枠 (slots) より少ないときは右端 = 最新に寄せる。
 * null は欠測 (アイドル中でフレーム計測が無い等) で、線をそこで切る。
 */

export interface TrendBox {
  /** 横に並ぶ点の数 (時間窓) */
  slots: number
  /** 縦軸の上端の値 */
  max: number
  /** 縦軸の下端の値 (既定 0)。変化の小さい量を拡大して見るときに上げる */
  min?: number
  width: number
  height: number
}

type Point = [x: number, y: number]

const round = (n: number) => Math.round(n * 100) / 100

function segments(
  values: readonly (number | null)[],
  box: TrendBox,
): Point[][] {
  const step = box.width / Math.max(1, box.slots - 1)
  const offset = box.slots - values.length
  const out: Point[][] = []
  let cur: Point[] = []
  values.forEach((v, i) => {
    if (v === null) {
      if (cur.length > 0) out.push(cur)
      cur = []
      return
    }
    const min = box.min ?? 0
    const ratio = Math.min(1, Math.max(0, (v - min) / (box.max - min || 1)))
    cur.push([round((offset + i) * step), round(box.height * (1 - ratio))])
  })
  if (cur.length > 0) out.push(cur)
  return out
}

const join = (pts: Point[]) => pts.map(([x, y]) => `${x},${y}`).join('L')

export function linePath(
  values: readonly (number | null)[],
  box: TrendBox,
): string {
  return segments(values, box)
    .map((pts) => (pts.length === 1 ? `M${join(pts)}h0` : `M${join(pts)}`))
    .join('')
}

export function areaPath(
  values: readonly (number | null)[],
  box: TrendBox,
): string {
  return segments(values, box)
    .map((pts) => {
      const first = pts[0] as Point
      const last = pts[pts.length - 1] as Point
      return `M${join(pts)}L${last[0]},${box.height}L${first[0]},${box.height}Z`
    })
    .join('')
}

/**
 * 変化の小さい量 (DOM の数やメモリ) を拡大して見るための縦軸。値の幅の 2 割を上下に
 * 空け、値が動いていないときは線が中央に来るようにする
 */
export function trendZoom(series: readonly (readonly (number | null)[])[]): {
  min: number
  max: number
} {
  const known = series.flatMap((s) => s.filter((v): v is number => v !== null))
  if (known.length === 0) return { min: 0, max: 1 }
  const lo = Math.min(...known)
  const hi = Math.max(...known)
  const pad = Math.max((hi - lo) * 0.2, Math.abs(hi) * 0.02, 1e-6)
  return { min: lo - pad, max: hi + pad }
}

/** 縦軸の上端: 値と基準線の最大に 1 割の余白。値が無いときも 0 にしない */
export function trendMax(
  series: readonly (readonly (number | null)[])[],
  refs: readonly number[],
): number {
  const peak = Math.max(
    0,
    ...refs,
    ...series.flatMap((s) => s.filter((v): v is number => v !== null)),
  )
  return peak > 0 ? peak * 1.1 : 1
}
