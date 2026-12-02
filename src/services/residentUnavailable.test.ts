import { describe, expect, it } from 'vitest'
import type { ResidentStatus, ResidentUnavailable } from '@/bindings'
import { i18n } from '@/i18n'
import { residentUnavailableText } from './residentUnavailable'

const status = (
  unavailable: ResidentUnavailable | null,
  reason: string | null = 'no notemaid sidecar next to the app',
): ResidentStatus => ({
  available: false,
  unavailable,
  reason,
  sidecar: null,
  installed: false,
  active: false,
  detail: null,
})

describe('residentUnavailableText', () => {
  it('分類できた理由は辞書の文だけを出し、Rust の英語の理由を混ぜない', () => {
    const t = i18n.ts._aiHeartbeatSection._keepRunningUnavailable
    const kinds: Exclude<ResidentUnavailable, 'other'>[] = [
      'storeVersion',
      'noSidecar',
      'temporaryPath',
      'nixStore',
      'unsupported',
    ]
    for (const kind of kinds) {
      expect(residentUnavailableText(status(kind)), kind).toBe(t[kind])
    }
    const texts = kinds.map((kind) => residentUnavailableText(status(kind)))
    expect(new Set(texts).size).toBe(kinds.length)
    for (const text of texts) expect(text).not.toMatch(/sidecar|notemaid/)
  })

  it('分類できない理由だけ、詳細を添える', () => {
    expect(residentUnavailableText(status('other', 'systemctl: exit 1'))).toBe(
      i18n.tsx._aiHeartbeatSection.keepRunningUnavailable({
        reason: 'systemctl: exit 1',
      }),
    )
    expect(residentUnavailableText(status(null, 'boom'))).toContain('boom')
  })
})
