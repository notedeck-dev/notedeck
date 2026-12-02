import type { ResidentStatus, ResidentUnavailable } from '@/bindings'
import { i18n } from '@/i18n'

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
export function residentUnavailableText(status: ResidentStatus): string {
  const kind = status.unavailable
  if (kind && kind !== 'other') return TEXT[kind]()
  return i18n.tsx._aiHeartbeatSection.keepRunningUnavailable({
    reason: status.reason ?? '',
  })
}
