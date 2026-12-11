import { describe, expect, it } from 'vitest'
import {
  buildWaterfall,
  rotateStartupHistory,
  type StartupTraceData,
} from './startupWaterfall'

const trace = (over: Partial<StartupTraceData> = {}): StartupTraceData => ({
  timeOrigin: 1000,
  webviewFixedCost: 300,
  entries: [
    { name: 'main-eval', at: 200 },
    { name: 'mounted', at: 250 },
  ],
  details: [{ name: 'settings:store', at: 220 }],
  ...over,
})

describe('buildWaterfall', () => {
  it('WebView 起動を先頭に置き、以降をプロセス起動からの時刻に直す', () => {
    const w = buildWaterfall(trace(), null)
    expect(w.totalMs).toBe(550)
    expect(w.phases).toEqual([
      { name: 'webview', startMs: 0, endMs: 300, deltaMs: 300, diffMs: null },
      {
        name: 'main-eval',
        startMs: 300,
        endMs: 500,
        deltaMs: 200,
        diffMs: null,
      },
      { name: 'mounted', startMs: 500, endMs: 550, deltaMs: 50, diffMs: null },
    ])
    expect(w.details).toEqual([
      { name: 'settings:store', atMs: 520, diffMs: null },
    ])
  })

  it('リロード後 (WebView 起動が取れない) は navigation 起点で並べる', () => {
    const w = buildWaterfall(trace({ webviewFixedCost: null }), null)
    expect(w.totalMs).toBe(250)
    expect(w.phases.map((p) => p.name)).toEqual(['main-eval', 'mounted'])
    expect(w.phases[0]).toMatchObject({ startMs: 0, endMs: 200 })
  })

  it('内訳が最後の計測点より後ろなら、合計はそこまで伸ばす', () => {
    const w = buildWaterfall(
      trace({ details: [{ name: 'late', at: 400 }] }),
      null,
    )
    expect(w.totalMs).toBe(700)
  })

  it('前回の同じ名前の区間との差を出す (前回に無い点は null)', () => {
    const prev = trace({
      timeOrigin: 500,
      webviewFixedCost: 280,
      entries: [{ name: 'main-eval', at: 150 }],
      details: [{ name: 'settings:store', at: 200 }],
    })
    const w = buildWaterfall(trace(), prev)
    expect(w.phases.map((p) => p.diffMs)).toEqual([20, 50, null])
    // 内訳は navigation 起点の時刻どうしを比べる (WebView 起動の揺れを混ぜない)
    expect(w.details[0]?.diffMs).toBe(20)
    expect(w.prevTotalMs).toBe(480)
  })

  it('details を返さない古い応答でも組める', () => {
    const { details: _, ...old } = trace()
    expect(buildWaterfall(old, null).details).toEqual([])
  })
})

describe('rotateStartupHistory', () => {
  it('初回は前回なし', () => {
    expect(rotateStartupHistory(null, trace())).toEqual({
      current: trace(),
      previous: null,
    })
  })

  it('同じ起動の取り直しは current だけ差し替える', () => {
    const prev = trace({ timeOrigin: 1 })
    const grown = trace({
      entries: [...trace().entries, { name: 'first-notes', at: 900 }],
    })
    expect(
      rotateStartupHistory({ current: trace(), previous: prev }, grown),
    ).toEqual({ current: grown, previous: prev })
  })

  it('別の起動なら current を previous に送る', () => {
    const next = trace({ timeOrigin: 2000 })
    expect(
      rotateStartupHistory({ current: trace(), previous: null }, next),
    ).toEqual({ current: next, previous: trace() })
  })
})
