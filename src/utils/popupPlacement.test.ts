import { describe, expect, it } from 'vitest'
import { placeBelowOrAbove } from './popupPlacement'

const anchor = (top: number) => ({ top, bottom: top + 40 })

describe('placeBelowOrAbove', () => {
  it('下に収まるならボタンの下に開く', () => {
    expect(placeBelowOrAbove(anchor(100), 376, 860)).toBe(144)
  })

  it('下に収まらず上に収まるならボタンの上に開く', () => {
    // 下: 700 + 40 + 4 + 376 > 860 / 上: 700 - 4 - 376 = 320
    expect(placeBelowOrAbove(anchor(700), 376, 860)).toBe(320)
  })

  it('上下どちらにも収まらないなら画面内に寄せる', () => {
    // 画面 720: 下は 356 + 40 + 4 + 376 > 720、上は 356 - 4 - 376 < 0
    expect(placeBelowOrAbove(anchor(356), 376, 720)).toBe(720 - 376 - 8)
  })

  it('画面より高いポップアップは上端の余白に合わせる', () => {
    expect(placeBelowOrAbove(anchor(100), 500, 400)).toBe(8)
  })
})
