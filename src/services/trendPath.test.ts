import { describe, expect, it } from 'vitest'
import { areaPath, linePath, trendMax, trendZoom } from './trendPath'

const box = { slots: 3, max: 10, width: 100, height: 50 }

describe('linePath', () => {
  it('値の列を左から右へ結ぶ (上が大きい)', () => {
    expect(linePath([0, 5, 10], box)).toBe('M0,50L50,25L100,0')
  })

  it('欠測で線を切り、孤立した点は長さ 0 の線にして見えるようにする', () => {
    expect(linePath([10, null, 0], box)).toBe('M0,0h0M100,50h0')
  })

  it('枠より少ないときは右端 (最新) に寄せる', () => {
    expect(linePath([5, 10], box)).toBe('M50,25L100,0')
  })

  it('上限を超えた値は上端で止める', () => {
    expect(linePath([20, 20, 20], box)).toBe('M0,0L50,0L100,0')
  })
})

describe('areaPath', () => {
  it('線の下を底辺まで閉じる (区切りごと)', () => {
    expect(areaPath([0, 10, null], box)).toBe('M0,50L50,0L50,50L0,50Z')
  })
})

describe('trendZoom', () => {
  it('値の幅の 2 割を上下に空ける', () => {
    expect(trendZoom([[100, 200, null]])).toEqual({ min: 80, max: 220 })
  })

  it('動いていない値は中央に来る', () => {
    const { min, max } = trendZoom([[1000, 1000]])
    expect((min + max) / 2).toBe(1000)
    expect(max).toBeGreaterThan(min)
  })

  it('下端を上げた枠では、その範囲で縦位置を決める', () => {
    expect(linePath([100, 200], { ...box, slots: 2, min: 100, max: 200 })).toBe(
      'M0,50L100,0',
    )
  })
})

describe('trendMax', () => {
  it('値と基準線のうち最大のものに余白を足す', () => {
    expect(trendMax([[1, null, 4]], [8])).toBeCloseTo(8.8)
  })

  it('値が無くても 0 にしない', () => {
    expect(trendMax([[null]], [])).toBe(1)
  })
})
