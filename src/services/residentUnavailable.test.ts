import { describe, expect, it } from 'vitest'
import type {
  ClientLayerState,
  RelayErrorKind,
  ResidentError,
  ResidentFailure,
  ResidentStatus,
  ResidentUnavailable,
} from '@/bindings'
import { i18n } from '@/i18n'
import {
  relayDisconnectedText,
  residentErrorText,
  residentUnavailableText,
} from './residentUnavailable'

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

describe('residentErrorText', () => {
  const error = (
    kind: ResidentFailure,
    detail = 'notemaid service enable failed: exit 1',
    unavailable: ResidentUnavailable | null = null,
  ): ResidentError => ({ kind, unavailable, detail })

  it('分類できた失敗は辞書の文だけを出し、Rust の英語の詳細を混ぜない', () => {
    const t = i18n.ts._aiHeartbeatSection._keepRunningFailed
    const kinds = [
      'registerFailed',
      'noAnswer',
      'unregisterFailed',
      'childFailed',
    ] as const
    for (const kind of kinds) {
      expect(residentErrorText(error(kind)), kind).toBe(t[kind])
    }
    const texts = kinds.map((kind) => residentErrorText(error(kind)))
    expect(new Set(texts).size).toBe(kinds.length)
    for (const text of texts) expect(text).not.toMatch(/sidecar|notemaid/)
  })

  it('常駐できない環境は、補足と同じ文を出す', () => {
    expect(
      residentErrorText(error('unavailable', 'in the Nix store', 'nixStore')),
    ).toBe(i18n.ts._aiHeartbeatSection._keepRunningUnavailable.nixStore)
  })

  it('分類できない失敗だけ、詳細を添える', () => {
    expect(residentErrorText(error('other', 'XDG_RUNTIME_DIR'))).toBe(
      i18n.tsx._aiHeartbeatSection.keepRunningFailed({
        reason: 'XDG_RUNTIME_DIR',
      }),
    )
    // コマンドの外で落ちた (IPC の失敗など) ときも文にする
    expect(residentErrorText('ipc broke')).toBe(
      i18n.tsx._aiHeartbeatSection.keepRunningFailed({ reason: 'ipc broke' }),
    )
  })
})

describe('relayDisconnectedText', () => {
  const state = (
    lastErrorKind: RelayErrorKind | null,
    lastError: string | null = '/run/user/1000/notemaid.sock: No such file',
  ): ClientLayerState => ({
    backend: 'resident',
    connected: false,
    socket: '/run/user/1000/notemaid.sock',
    daemonVersion: null,
    fingerprintMatch: null,
    lastError,
    lastErrorKind,
    reconnects: 0,
    eventGaps: 0,
  })

  it('分類できた理由は辞書の文だけを出し、socket のパスや OS のエラーを混ぜない', () => {
    const t = i18n.ts._aiHeartbeatSection._runtimeDisconnected
    const kinds = ['notRunning', 'denied', 'closed'] as const
    for (const kind of kinds) {
      expect(relayDisconnectedText(state(kind)), kind).toBe(t[kind])
    }
    expect(new Set(kinds.map((k) => t[k])).size).toBe(kinds.length)
  })

  it('分類できない理由だけ、詳細を添える', () => {
    expect(relayDisconnectedText(state('other', 'pipe: os error 231'))).toBe(
      i18n.tsx._aiHeartbeatSection.runtimeDisconnected({
        reason: 'pipe: os error 231',
      }),
    )
    expect(relayDisconnectedText(state(null, 'boom'))).toContain('boom')
  })
})
