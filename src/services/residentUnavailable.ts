import type {
  ClientLayerState,
  ResidentError,
  ResidentStatus,
  ResidentUnavailable,
} from '@/bindings'
import { i18n } from '@/i18n'
import { extractErrorMessage } from '@/utils/errors'

const TEXT: Record<Exclude<ResidentUnavailable, 'other'>, () => string> = {
  storeVersion: () =>
    i18n.ts._aiHeartbeatSection._keepRunningUnavailable.storeVersion,
  noSidecar: () =>
    i18n.ts._aiHeartbeatSection._keepRunningUnavailable.noSidecar,
  temporaryPath: () =>
    i18n.ts._aiHeartbeatSection._keepRunningUnavailable.temporaryPath,
  nixStore: () => i18n.ts._aiHeartbeatSection._keepRunningUnavailable.nixStore,
  unsupported: () =>
    i18n.ts._aiHeartbeatSection._keepRunningUnavailable.unsupported,
}

/**
 * 「アプリを終了しても続ける」が使えない理由の 1 文。Rust は種別だけを返し、文は辞書で引く。
 * Rust の英語の理由 (`reason`) を添えるのは、分類できなかったときだけ。
 */
export function residentUnavailableText(
  status: Pick<ResidentStatus, 'unavailable' | 'reason'>,
): string {
  const kind = status.unavailable
  if (kind && kind !== 'other') return TEXT[kind]()
  return i18n.tsx._aiHeartbeatSection.keepRunningUnavailable({
    reason: status.reason ?? '',
  })
}

/**
 * 「アプリを終了しても続ける」の切り替えに失敗したときの 1 文 (`core_set_resident` の Err)。
 * 設定画面とトレイが同じ文を出す。詳細 (`detail`) を添えるのは分類できなかったときだけ
 */
export function residentErrorText(e: unknown): string {
  const err =
    typeof e === 'object' && e !== null && 'kind' in e
      ? (e as ResidentError)
      : null
  switch (err?.kind) {
    case 'unavailable':
      return residentUnavailableText({
        unavailable: err.unavailable,
        reason: err.detail,
      })
    case 'registerFailed':
      return i18n.ts._aiHeartbeatSection._keepRunningFailed.registerFailed
    case 'noAnswer':
      return i18n.ts._aiHeartbeatSection._keepRunningFailed.noAnswer
    case 'unregisterFailed':
      return i18n.ts._aiHeartbeatSection._keepRunningFailed.unregisterFailed
    case 'childFailed':
      return i18n.ts._aiHeartbeatSection._keepRunningFailed.childFailed
    default:
      return i18n.tsx._aiHeartbeatSection.keepRunningFailed({
        reason: err?.detail ?? extractErrorMessage(e),
      })
  }
}

/**
 * AI のプロセスに繋がっていない理由の 1 文。繋ぐ先のパスや OS のエラー (`lastError`) を
 * 添えるのは分類できなかったときだけ (自己診断と Dev Dashboard は `lastError` をそのまま出す)
 */
export function relayDisconnectedText(state: ClientLayerState): string {
  switch (state.lastErrorKind) {
    case 'notRunning':
      return i18n.ts._aiHeartbeatSection._runtimeDisconnected.notRunning
    case 'denied':
      return i18n.ts._aiHeartbeatSection._runtimeDisconnected.denied
    case 'closed':
      return i18n.ts._aiHeartbeatSection._runtimeDisconnected.closed
    default:
      return i18n.tsx._aiHeartbeatSection.runtimeDisconnected({
        reason: state.lastError ?? '',
      })
  }
}
