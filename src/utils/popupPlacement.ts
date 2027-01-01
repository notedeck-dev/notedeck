const GAP = 4
const MARGIN = 8

/**
 * ボタンに付いて開くポップアップの上端 (viewport 座標)。下に収まればボタンの下、
 * 収まらず上に収まればボタンの上、どちらも無理なら画面内に寄せる。
 */
export function placeBelowOrAbove(
  anchor: { top: number; bottom: number },
  height: number,
  viewportHeight: number,
): number {
  const below = anchor.bottom + GAP
  if (below + height <= viewportHeight - MARGIN) return below
  const above = anchor.top - GAP - height
  if (above >= MARGIN) return above
  return Math.max(MARGIN, viewportHeight - height - MARGIN)
}
