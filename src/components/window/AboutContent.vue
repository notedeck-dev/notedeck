<script setup lang="ts">
import { getTauriVersion } from '@tauri-apps/api/app'
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import type { Check, HealthReport, Status } from '@/bindings'
import type { MetricsSnapshot } from '@/capabilities/builtins/metrics'
import { dispatchCapability } from '@/capabilities/dispatcher'
import FormSwitchRow from '@/components/common/form/FormSwitchRow.vue'
import {
  runHealthcheck as runHealthcheckCommand,
  rustcVersion,
} from '@/composables/appDiagnostics'
import { useAppDistribution } from '@/composables/useAppDistribution'
import { useDeveloperMode } from '@/composables/useDeveloperMode'
import { useUpdater } from '@/composables/useUpdater'
import {
  formatHealthDuration,
  getStreamHealth,
  type OverallStreamHealth,
} from '@/core/streamHealth'
import type { QualityLevel } from '@/engine/telemetry/frameTelemetry'
import { i18n } from '@/i18n'
import { buildMisskeyReportText } from '@/services/bugReport'
import { getAccountLabel, useAccountsStore } from '@/stores/accounts'
import { useLogsStore } from '@/stores/logs'
import { useOfflineModeStore } from '@/stores/offlineMode'
import { useUiStore } from '@/stores/ui'
import { useWindowsStore } from '@/stores/windows'
import { AppError } from '@/utils/errors'
import { formatBytes } from '@/utils/format'
import { highlightCode, highlightRevision } from '@/utils/highlight'
import {
  getStartupDetails,
  getStartupEntries,
  getWebviewFixedCost,
} from '@/utils/startupTrace'
import { openSafeUrl } from '@/utils/url'
import { isPipWindow } from '@/windows/kind'
import { version as appVersion } from '../../../package.json'

const emit = defineEmits<{
  close: []
}>()

const tauriVersion = ref('')
const rustVersion = ref('')
const copied = ref(false)
const uiStore = useUiStore()
const windowsStore = useWindowsStore()

const { enabled: developerMode, toggle: toggleDeveloperMode } =
  useDeveloperMode()

const accountsStore = useAccountsStore()

const REPO_URL = 'https://github.com/notedeck-dev/notedeck'
const SITE_URL = 'https://notedeck.io'
const SPONSOR_URL = 'https://github.com/sponsors/hitalin'

// バージョン情報テーブルは普段は畳んでおく (必要なのはバグ報告・コピー時で、
// その2つは表示に依存せず infoRows から本文を生成する)
const infoOpen = ref(false)
// 自己診断 / 起動パフォーマンスも同じ方針で畳む。閉じたままでも要点
// (ステータス / 合計) はヘッダ右端のバッジで分かる
const diagOpen = ref(false)
const startupOpen = ref(false)

// ロゴのイースターエッグ: クリックすると HEARTBEAT にちなんだ鼓動を打つ。
// 一度 class を外してから付け直すことで、連打や中断後も確実に再発火させる
const logoBeating = ref(false)
function beatLogo(): void {
  logoBeating.value = false
  requestAnimationFrame(() => {
    logoBeating.value = true
  })
}

// 自己診断 (#644): notecli doctor + ランタイム状態。About を開いた時に走らせ、
// 「情報をコピー」「バグを報告」の本文に診断を同梱する (VS Code Report Issue モデル)。
const health = shallowRef<HealthReport | null>(null)
const healthLoading = ref(false)
const healthError = ref<string | null>(null)

const STATUS_ICON: Record<Status, string> = {
  ok: 'ti ti-circle-check',
  warn: 'ti ti-alert-triangle',
  fail: 'ti ti-circle-x',
}

const STATUS_SYM: Record<Status, string> = {
  ok: '[OK]  ',
  warn: '[WARN]',
  fail: '[FAIL]',
}

function formatCheck(c: Check): string {
  return `${STATUS_SYM[c.status]} ${c.account ? `${c.account} ` : ''}${c.name}: ${c.message}${c.fix ? ` (→ ${c.fix})` : ''}`
}

// ストリーミング接続の診断 (#698)。doctor の checks と同じ形に整形して
// 合流させる: connected / 状態記録なし (カラム未表示等) は正常として出さず、
// reconnecting / disconnected だけを継続時間つきで出す。恒久障害の
// 「気づき」自体はカラムのオフラインバッジが担い、ここは診断・報告用。
const healthCheckedAt = ref(0)
const streamChecks = computed<Check[]>(() => {
  // 再診断ボタンで継続時間の表示を更新するための依存
  void healthCheckedAt.value
  // 手動オフラインモードは意図した切断なので、障害として診断やバグ報告に
  // 混ぜない
  if (useOfflineModeStore().isOfflineMode) return []
  const checks: Check[] = []
  for (const acc of accountsStore.accounts) {
    if (!acc.hasToken) continue
    const h = getStreamHealth(acc.id)
    if (!h || h.state === 'connected' || h.state === 'initializing') continue
    checks.push({
      name: 'streaming',
      status: h.state === 'disconnected' ? 'fail' : 'warn',
      message:
        h.state === 'disconnected'
          ? i18n.tsx._aboutContent.streamDisconnected({
              duration: formatHealthDuration(h.since),
            })
          : i18n.tsx._aboutContent.streamReconnecting({
              duration: formatHealthDuration(h.since),
            }),
      account: getAccountLabel(acc),
      fix: i18n.ts._aboutContent.streamFix,
    })
  }
  return checks
})

/**
 * 記録されている Rust panic (#644)。adb を繋げない Android でも
 * 「前回落ちた理由」をここから読めるようにするのが主目的。
 * 次の panic が来るまで残るので、いつのものかを日時で示す。
 */
const crashChecks = computed<Check[]>(() => {
  const panic = health.value?.lastPanic
  if (!panic) return []
  // 1 行目に "panicked at <file>:<line>: <msg>" が入る。詳細は診断ログ側で見る
  const headline = panic.message.split('\n')[0]?.trim() ?? 'panic'
  const when =
    panic.at > 0
      ? new Date(panic.at).toLocaleString(i18n.lang)
      : i18n.ts._aboutContent.unknownTime
  return [
    {
      name: 'crash',
      status: 'warn',
      message: i18n.tsx._aboutContent.crashed({ when, headline }),
      fix: i18n.ts._aboutContent.crashFix,
    },
  ]
})

/**
 * AI の別プロセス (notemaid、#1106) の診断。繋がらない / 起動しない / 版が違う /
 * 子が死んだ / 常駐が止まっている / HEARTBEAT が失敗し続けている、を doctor と
 * 同じ形に整形する。事実は Rust (HealthReport.notemaid) が集め、判定はここ
 */
const notemaidChecks = computed<Check[]>(() => {
  const n = health.value?.notemaid
  if (!n) return []
  const checks: Check[] = []
  if (n.fallbackReason) {
    checks.push({
      name: 'ai',
      status: 'warn',
      message: i18n.tsx._aboutContent.aiFallback({ reason: n.fallbackReason }),
      fix: i18n.ts._aboutContent.aiLogFix,
    })
  }
  if (n.relay && n.mode !== 'in-process' && !n.relay.connected) {
    checks.push({
      name: 'ai',
      status: 'fail',
      message: i18n.tsx._aboutContent.aiDisconnected({
        error: n.relay.lastError ?? '',
      }),
      fix: i18n.ts._aboutContent.aiDisconnectedFix,
    })
  }
  if (n.relay?.fingerprintMatch === false) {
    checks.push({
      name: 'ai',
      status: 'warn',
      message: i18n.ts._aiHeartbeatSection.versionMismatch,
    })
  }
  const l = n.launcher
  if (l?.childExited) {
    checks.push({
      name: 'ai',
      status: 'fail',
      message: i18n.tsx._aboutContent.aiChildExited({
        code: l.childExitCode ?? '?',
      }),
      fix: i18n.ts._aboutContent.aiLogFix,
    })
  }
  if (n.mode === 'resident' && l?.resident.installed && !l.resident.active) {
    checks.push({
      name: 'ai',
      status: 'warn',
      message: i18n.tsx._aboutContent.aiResidentInactive({
        detail: l.resident.detail ?? '',
      }),
      fix: i18n.ts._aboutContent.aiDisconnectedFix,
    })
  }
  const hb = n.heartbeat as {
    consecutiveFailures?: number
    lastOutcome?: string | null
    recentFailures?: { message?: string }[]
  } | null
  const failures = hb?.consecutiveFailures ?? 0
  if (failures > 0 || hb?.lastOutcome === 'error') {
    checks.push({
      name: 'heartbeat',
      status: 'warn',
      message: i18n.tsx._aboutContent.aiHeartbeatFailing({
        count: failures,
        message: hb?.recentFailures?.[0]?.message ?? '',
      }),
      fix: i18n.ts._aboutContent.aiHeartbeatFix,
    })
  }
  return checks
})

/** 「AI の実行」の 1 行 (情報の表と、コピーする本文) */
const aiRuntimeLabel = computed(() => {
  const n = health.value?.notemaid
  if (!n) return '...'
  const mode =
    n.mode === 'child'
      ? i18n.ts._aboutContent.aiChild
      : n.mode === 'resident'
        ? i18n.ts._aboutContent.aiResident
        : i18n.ts._aboutContent.aiInProcess
  const version = n.relay?.daemonVersion ? ` v${n.relay.daemonVersion}` : ''
  return `${mode}${version}`
})

/**
 * 「情報をコピー」に載せる、アプリ内の直近の warn / error (最大 30 行)。
 * Android は adb 無しではコンソールが見えないので、AI が応答しない等の原因を
 * ここから持ち出す。ローカルの内容を含むので issue の URL には載せない
 */
const recentLogText = computed(() => {
  const rows = useLogsStore()
    .recent('all', 30)
    .filter((e) => e.level === 'warn' || e.level === 'error')
  return rows
    .map(
      (e) =>
        `${new Date(e.at).toISOString()} ${e.level.toUpperCase()} ${e.message.slice(0, 400)}`,
    )
    .join('\n')
})

/** バグ報告のコピー用: notemaid の事実をそのまま (ローカルのパスを含むので URL には載せない) */
const notemaidFactsText = computed(() => {
  const n = health.value?.notemaid
  if (!n) return ''
  const daemon = n.daemon as {
    pid?: number
    uptimeSeconds?: number
    devices?: number
  } | null
  const hb = n.heartbeat as {
    lastTickAt?: number | null
    lastOutcome?: string | null
    consecutiveFailures?: number
  } | null
  const lines = [
    `mode: ${n.mode}`,
    n.fallbackReason ? `fallback: ${n.fallbackReason}` : null,
    n.relay
      ? `relay: ${n.relay.connected ? 'connected' : 'disconnected'} socket=${n.relay.socket ?? '-'} version=${n.relay.daemonVersion ?? '-'} fingerprint=${n.relay.fingerprintMatch ?? '-'} reconnects=${n.relay.reconnects} gaps=${n.relay.eventGaps}${n.relay.lastError ? ` error=${n.relay.lastError}` : ''}`
      : null,
    n.launcher
      ? `sidecar: ${n.launcher.sidecar ?? '-'}; child: ${n.launcher.childPid ?? '-'}${n.launcher.childExited ? ` (exited ${n.launcher.childExitCode ?? '?'})` : ''}; resident: installed=${n.launcher.resident.installed} active=${n.launcher.resident.active}${n.launcher.resident.detail ? ` (${n.launcher.resident.detail})` : ''}${n.launcher.resident.reason ? ` reason=${n.launcher.resident.reason}` : ''}`
      : null,
    daemon
      ? `daemon: pid=${daemon.pid ?? '-'} uptime=${daemon.uptimeSeconds ?? '-'}s devices=${daemon.devices ?? '-'}`
      : null,
    hb
      ? `heartbeat: lastTick=${hb.lastTickAt ? new Date(hb.lastTickAt).toISOString() : '-'} outcome=${hb.lastOutcome ?? '-'} failures=${hb.consecutiveFailures ?? 0}`
      : null,
    n.logDir ? `log: ${n.logDir}` : null,
    health.value?.layout
      ? `layout: ${health.value.layout.version} root=${health.value.layout.root} config=${health.value.layout.config} data=${health.value.layout.data} state=${health.value.layout.state} cache=${health.value.layout.cache}`
      : null,
  ]
  return lines.filter((l): l is string => l != null).join('\n')
})

// 正常な項目は畳んで、注意・問題だけ出す (健康なら "正常" の一行で済む)。
const problemChecks = computed(() => [
  ...(health.value?.doctor.checks ?? []).filter((c) => c.status !== 'ok'),
  ...streamChecks.value,
  ...crashChecks.value,
  ...notemaidChecks.value,
])

const overallStatus = computed<Status>(() => {
  if (problemChecks.value.some((c) => c.status === 'fail')) return 'fail'
  if (problemChecks.value.some((c) => c.status === 'warn')) return 'warn'
  return 'ok'
})

const healthSummary = computed(() => {
  if (healthLoading.value) return i18n.ts._aboutContent.diagnosing
  if (healthError.value) return i18n.ts._aboutContent.diagnosisFailed
  if (!health.value) return ''
  const fails = problemChecks.value.filter((c) => c.status === 'fail').length
  const warns = problemChecks.value.filter((c) => c.status === 'warn').length
  if (fails > 0) return i18n.tsx._aboutContent.problems_plural({ count: fails })
  if (warns > 0) return i18n.tsx._aboutContent.warnings_plural({ count: warns })
  return i18n.ts._aboutContent.statusOk
})

async function runHealthcheck() {
  if (healthLoading.value) return
  healthLoading.value = true
  healthError.value = null
  healthCheckedAt.value = Date.now()
  try {
    health.value = await runHealthcheckCommand()
  } catch (e) {
    healthError.value = AppError.from(e).message
  } finally {
    healthLoading.value = false
  }
}

// 問題のある行だけをデバッグログ体裁に整形。正常時は空文字なので
// ブロックも本文の診断セクションも出ない。
const checkLines = computed<string>(() =>
  problemChecks.value.map(formatCheck).join('\n'),
)

/**
 * UI 表示とクリップボードコピー用。panic は 1 行に畳むと file:line しか
 * 残らないので backtrace ごと付ける (Android は adb が使えず、これがスタックを
 * 持ち出す唯一の経路になる)。どちらもローカルに留まる用途。
 */
const diagnosticsLog = computed<string>(() => {
  const panic = health.value?.lastPanic
  if (!panic) return checkLines.value
  const parts = [
    checkLines.value,
    '--- last panic ---',
    panic.message.trimEnd(),
  ]
  return parts.filter((p) => p).join('\n\n')
})

/**
 * GitHub issue の URL に載せる分。backtrace は入れない — URL 長を食い潰すうえ、
 * ローカルのパスやユーザー名が外部へ出る。本人が「情報をコピー」から
 * 貼り付けるかどうかを選べる形にする。
 */
const reportDiagnostics = computed<string>(() => checkLines.value)
const {
  isChecking,
  isUpToDate,
  updateAvailable,
  updateVersion,
  isInstalling,
  updateReady,
  downloadProgress,
  updateError,
  checkForUpdate,
  installUpdate,
  restartToUpdate,
} = useUpdater()
const { managesItself, isMicrosoftStore } = useAppDistribution()

const showUpdateSection = computed(
  () => updateAvailable.value || isInstalling.value || updateReady.value,
)
const updateIcon = computed(() => {
  if (updateReady.value) return 'ti ti-refresh'
  if (isInstalling.value) return 'ti ti-download'
  return 'ti ti-arrow-up-circle'
})

const buildDate = __BUILD_DATE__
const gitCommit = __GIT_COMMIT__

// 起動パフォーマンス (#985、#732 の一部)。VS Code の Startup Performance
// 踏襲: 起動クリティカルパスの計測点をウォーターフォール付きの表で出す。
// prod ビルドではコンソールが落ちるため、実機の起動実測はここが唯一の面。
// 値はセッション固有の静的データ (About を開いた時点の記録を表示)。
// 行名は「計測点」ではなく「その行の区間で何をしていたか」で付ける。
// 例: main-eval の mark は評価開始点なので、区間の実体は「そこに到達する
// までのモジュール読み込み + 依存の評価」(dev では vite の変換時間が乗る)
const STARTUP_LABELS: Record<string, string> = {
  get 'main-eval'() {
    return i18n.ts._aboutContent.startupMainEval
  },
  get 'settings-await'() {
    return i18n.ts._aboutContent.startupSettingsAwait
  },
  get 'settings-loaded'() {
    return i18n.ts._aboutContent.startupSettingsLoaded
  },
  get mounted() {
    return i18n.ts._aboutContent.startupMounted
  },
  get 'window-shown'() {
    return i18n.ts._aboutContent.startupWindowShown
  },
  get 'deck-mounted'() {
    return i18n.ts._aboutContent.startupDeckMounted
  },
  get 'column-setup'() {
    return i18n.ts._aboutContent.startupColumnSetup
  },
  get 'column-connect'() {
    return i18n.ts._aboutContent.startupColumnConnect
  },
  get 'cache-loaded'() {
    return i18n.ts._aboutContent.startupCacheLoaded
  },
  get 'first-notes'() {
    return i18n.ts._aboutContent.startupFirstNotes
  },
}

interface StartupRow {
  label: string
  /** 前区間との差 (ms)。計測不能 (リロード後の WebView 起動) は null */
  delta: number | null
  /** プロセス起動からの累計 (ms)。WebView 起動が取れない場合は navigation 起点 */
  cum: number | null
  /** ウォーターフォールバーの位置 (全体比 %) */
  left: string
  width: string
  emphasis: boolean
}

const webviewFixedCost = getWebviewFixedCost()
// セクションを開くたびに最新の計測点を読み直す (deck-mounted のように
// About を開いた後に記録されるマークを取りこぼさないため)
const startupRows = computed<StartupRow[]>(() => {
  void startupOpen.value
  const entries = getStartupEntries()
  if (entries.length === 0) return []
  const base = webviewFixedCost ?? 0
  const total = base + (entries[entries.length - 1]?.at ?? 0)
  const seg = (start: number, end: number) => ({
    left: `${(start / total) * 100}%`,
    // 数 ms の区間も見えるよう最小幅を確保する
    width: `${Math.max(((end - start) / total) * 100, 0.75)}%`,
  })
  const rows: StartupRow[] = [
    {
      label: i18n.ts._aboutContent.startupWebview,
      delta: webviewFixedCost,
      cum: webviewFixedCost,
      ...(webviewFixedCost !== null
        ? seg(0, webviewFixedCost)
        : { left: '0%', width: '0%' }),
      emphasis: false,
    },
  ]
  let prev = 0
  for (const e of entries) {
    rows.push({
      label: STARTUP_LABELS[e.name] ?? e.name,
      delta: Math.round(e.at - prev),
      cum: Math.round(base + e.at),
      ...seg(base + prev, base + e.at),
      emphasis: e.name === 'deck-mounted',
    })
    prev = e.at
  }
  return rows
})

// 区間の内訳 (並行する処理の完了時刻や区間の途中経過)。上の表と同じ累計の
// 時刻で並べる。名前は計測点の識別子のまま出す (開発者向けの面なので訳さない)
const startupDetailRows = computed(() => {
  void startupOpen.value
  const base = webviewFixedCost ?? 0
  return getStartupDetails().map((e) => ({
    name: e.name,
    cum: Math.round(base + e.at),
  }))
})

const startupTotalMs = computed(() => {
  const last = startupRows.value[startupRows.value.length - 1]
  return last?.cum ?? null
})

// 実行時パフォーマンス (#732)。metrics.read capability を UI からも同じ経路で
// 呼び、AI に見せている実測値と同一の snapshot を表示する。point-in-time
// snapshot なので、セクションを開いている間だけ定期更新する (フレーム
// サンプリングは毎秒 + staleness 判定 3 秒なので 2 秒間隔で追えば十分)
const metricsOpen = ref(false)
const metrics = shallowRef<MetricsSnapshot | null>(null)
const metricsError = ref<string | null>(null)
let metricsTimer: ReturnType<typeof setInterval> | null = null

function stopMetricsTimer(): void {
  if (metricsTimer !== null) {
    clearInterval(metricsTimer)
    metricsTimer = null
  }
}

async function refreshMetrics(): Promise<void> {
  const result = await dispatchCapability(
    'metrics.read',
    {},
    { principal: { kind: 'user' } },
  )
  if (result.ok) {
    metrics.value = result.result as MetricsSnapshot
    metricsError.value = null
  } else {
    metricsError.value = result.error
    // 権限拒否・未登録は再試行で変わらないのでポーリングを止める
    if (
      result.code === 'permission_denied' ||
      result.code === 'unknown_capability'
    ) {
      stopMetricsTimer()
    }
  }
}

watch(metricsOpen, (open) => {
  if (open) {
    void refreshMetrics()
    metricsTimer = setInterval(() => void refreshMetrics(), 2_000)
  } else {
    stopMetricsTimer()
  }
})

onUnmounted(stopMetricsTimer)

// 開発者モードを切るとセクションごと消える (v-if) が、開いたままだと
// metricsOpen の watch は動かず、見えない面が metrics.read を叩き続ける
watch(developerMode, (on) => {
  if (!on) metricsOpen.value = false
})

const QUALITY_LABELS: Record<QualityLevel, string> = {
  get low() {
    return i18n.ts._aboutContent.qualityLow
  },
  get balanced() {
    return i18n.ts._aboutContent.qualityBalanced
  },
  get high() {
    return i18n.ts._aboutContent.qualityHigh
  },
}

const STREAM_HEALTH_LABELS: Record<OverallStreamHealth, string> = {
  get unknown() {
    return i18n.ts._aboutContent.streamUnknown
  },
  get initializing() {
    return i18n.ts._aboutContent.streamInitializing
  },
  get healthy() {
    return i18n.ts._aboutContent.streamHealthy
  },
  get degraded() {
    return i18n.ts._aboutContent.streamDegraded
  },
  get offline() {
    return i18n.ts._aboutContent.streamOffline
  },
  get 'manual-offline'() {
    return i18n.ts._aboutContent.streamManualOffline
  },
}

interface MetricsRow {
  label: string
  value: string
  /** 予算比の判定。付けない行 (FPS 等) は素の情報として出す */
  status?: Status
}

const metricsRows = computed<MetricsRow[]>(() => {
  const m = metrics.value
  if (!m) return []
  const ms = (v: number | null) => (v === null ? '—' : `${v.toFixed(1)}ms`)
  const f = m.frame
  // フレーム時間は予算 (1000/リフレッシュレート) 内なら ok、jank 判定と
  // 同じ 2 倍超で fail。fps は「描画作業をした frame 数」なので低くても
  // 問題とは限らず、判定を付けない
  const timeStatus = (v: number | null): Status | undefined =>
    v === null
      ? undefined
      : v <= f.frameBudgetMs
        ? 'ok'
        : v <= f.frameBudgetMs * 2
          ? 'warn'
          : 'fail'
  const jank = f.jankCount ?? 0
  const frameRows: MetricsRow[] = f.available
    ? [
        { label: 'FPS', value: String(f.fps ?? '—') },
        {
          label: i18n.ts._aboutContent.frameTime,
          value: i18n.tsx._aboutContent.frameTimeValue({
            time: ms(f.frameTimeEmaMs),
            budget: ms(f.frameBudgetMs),
          }),
          status: timeStatus(f.frameTimeEmaMs),
        },
        {
          label: i18n.ts._aboutContent.p95FrameTime,
          value: i18n.tsx._aboutContent.p95FrameTimeValue_plural({
            time: ms(f.p95FrameTimeMs),
            count: f.sampleCount,
          }),
          status: timeStatus(f.p95FrameTimeMs),
        },
        {
          label: i18n.ts._aboutContent.frameDrops,
          value: i18n.tsx._aboutContent.frameDropsValue({ count: jank }),
          // 閾値は snapshot が返す実効値 (performance.json5 で変更可能) を
          // 使い、自動調整の判定と診断がずれないようにする
          status:
            jank === 0
              ? 'ok'
              : jank <= f.jankDowngradeThreshold
                ? 'warn'
                : 'fail',
        },
      ]
    : [
        {
          label: i18n.ts._aboutContent.frameMeasurement,
          value: i18n.ts._aboutContent.frameIdle,
        },
      ]
  const memoryRows: MetricsRow[] = []
  // JS ヒープは Chromium 系 WebView のみ。取れない環境では行ごと出さない
  if (m.memory.jsHeap) {
    memoryRows.push({
      label: i18n.ts._aboutContent.jsHeap,
      value: `${formatBytes(m.memory.jsHeap.usedBytes)} / ${formatBytes(m.memory.jsHeap.totalBytes)}`,
    })
  }
  memoryRows.push({
    label: i18n.ts._aboutContent.imageMemory,
    value: i18n.tsx._aboutContent.imageMemoryValue({
      size: formatBytes(m.memory.images.estimatedDecodedBytes),
      urls: m.memory.images.uniqueCount,
      elements: m.memory.images.elementCount,
    }),
  })
  return [
    ...frameRows,
    {
      label: i18n.ts._aboutContent.renderQuality,
      value: (m.adaptiveQuality.autoAdjustEnabled
        ? i18n.tsx._aboutContent.renderQualityAuto
        : i18n.tsx._aboutContent.renderQualityManual)({
        level: QUALITY_LABELS[m.adaptiveQuality.currentLevel],
      }),
    },
    {
      label: i18n.ts._aboutContent.streamConnection,
      value: i18n.tsx._aboutContent.streamConnectionValue_plural({
        health: STREAM_HEALTH_LABELS[m.streaming.overallHealth],
        count: m.streaming.observedConnectionCount,
      }),
    },
    ...memoryRows,
  ]
})

// 「この数値を見てどう設定を動かすか」への橋渡し。自動調整の有無で
// 文言を変える (ありなら品質は勝手に追従するので、手を動かすべきは
// 自動調整が追従しきれない場合だけ)
const metricsAdvice = computed<{ status: Status; text: string } | null>(() => {
  const m = metrics.value
  if (!m) return null
  if (!m.frame.available) {
    return {
      status: 'ok',
      text: i18n.ts._aboutContent.adviceIdle,
    }
  }
  const statuses = metricsRows.value.map((r) => r.status)
  const auto = m.adaptiveQuality.autoAdjustEnabled
  if (statuses.includes('fail')) {
    return {
      status: 'fail',
      text: auto
        ? i18n.ts._aboutContent.adviceFailAuto
        : i18n.ts._aboutContent.adviceFail,
    }
  }
  if (statuses.includes('warn')) {
    return {
      status: 'warn',
      text: i18n.ts._aboutContent.adviceWarn,
    }
  }
  if (m.adaptiveQuality.currentLevel !== 'high') {
    return {
      status: 'ok',
      text: auto
        ? i18n.ts._aboutContent.adviceRoomAuto
        : i18n.ts._aboutContent.adviceRoom,
    }
  }
  return { status: 'ok', text: i18n.ts._aboutContent.adviceGood }
})

const fmtMs = (ms: number) => `${ms.toLocaleString(i18n.lang)}ms`

function getStartupText(): string {
  const lines = startupRows.value.map(
    (r) =>
      `${r.label}: ${r.cum !== null ? fmtMs(r.cum) : i18n.ts._aboutContent.notAvailableAfterReload}${r.delta !== null ? ` (+${fmtMs(r.delta)})` : ''}`,
  )
  if (startupTotalMs.value !== null)
    lines.push(
      i18n.tsx._aboutContent.startupTotal({
        time: fmtMs(startupTotalMs.value),
      }),
    )
  if (startupDetailRows.value.length > 0) {
    lines.push(i18n.ts._aboutContent.startupDetails)
    for (const d of startupDetailRows.value)
      lines.push(`  ${d.name}: ${fmtMs(d.cum)}`)
  }
  return lines.join('\n')
}

function parseWebView(ua: string): string {
  const webkit = ua.match(/AppleWebKit\/([\d.]+)/)
  return webkit ? `WebKit ${webkit[1]}` : 'N/A'
}

function parseOS(ua: string): string {
  const linux = ua.match(/Linux ([^\s;)]+)/)
  if (linux) return `Linux ${linux[1]}`
  const win = ua.match(/Windows NT ([\d.]+)/)
  if (win) return `Windows NT ${win[1]}`
  const mac = ua.match(/Mac OS X ([\d_]+)/)
  if (mac?.[1]) return `macOS ${mac[1].replace(/_/g, '.')}`
  return navigator.platform || 'N/A'
}

const webView = parseWebView(navigator.userAgent)
const os = parseOS(navigator.userAgent)

onMounted(async () => {
  try {
    tauriVersion.value = await getTauriVersion()
  } catch {
    // Fallback for environments where Tauri API is unavailable
  }
  try {
    rustVersion.value = await rustcVersion()
  } catch {
    // Fallback for environments where Tauri API is unavailable
  }
  runHealthcheck()
})

const infoRows = [
  { label: 'Version', get: () => appVersion },
  { label: 'Commit', get: () => gitCommit.slice(0, 12) },
  { label: 'Date', get: () => buildDate },
  { label: 'Tauri', get: () => tauriVersion.value || '...' },
  { label: 'Rust', get: () => rustVersion.value || '...' },
  { label: 'WebView', get: () => webView },
  { label: 'OS', get: () => os },
  { label: 'AI', get: () => aiRuntimeLabel.value },
]

function getInfoText() {
  const info = infoRows.map((r) => `${r.label}: ${r.get()}`).join('\n')
  const diag = diagnosticsLog.value
  const parts = [info]
  if (startupRows.value.length > 0)
    parts.push(`# ${i18n.ts._aboutContent.infoStartup}\n${getStartupText()}`)
  if (notemaidFactsText.value)
    parts.push(`# AI (notemaid)\n\`\`\`\n${notemaidFactsText.value}\n\`\`\``)
  if (recentLogText.value)
    parts.push(
      `# ${i18n.ts._aboutContent.infoRecentLog}\n\`\`\`\n${recentLogText.value}\n\`\`\``,
    )
  if (diag)
    parts.push(
      `# ${i18n.ts._aboutContent.infoDiagnostics}\n\`\`\`\n${diag}\n\`\`\``,
    )
  return parts.join('\n\n')
}

async function copyInfo() {
  await navigator.clipboard.writeText(getInfoText())
  copied.value = true
  setTimeout(() => {
    copied.value = false
  }, 2000)
}

function reportBug() {
  const env = infoRows.map((r) => `- **${r.label}**: ${r.get()}`).join('\n')
  const diag = reportDiagnostics.value
  const diagSection = diag
    ? `\n\n## ${i18n.ts._aboutContent.infoDiagnostics}\n\n\`\`\`\n${diag}\n\`\`\``
    : ''
  // backtrace は URL に載せない。貼るかどうかは本人に委ねる
  const panicNote = health.value?.lastPanic
    ? `\n\n<!-- ${i18n.tsx._aboutContent.issuePanicNote({ copyInfo: i18n.ts._aboutContent.copyInfo })} -->`
    : ''
  const body = `## ${i18n.ts._aboutContent.issueWhat}\n\n<!-- ${i18n.ts._aboutContent.issueWhatHint} -->\n\n## ${i18n.ts._aboutContent.issueSteps}\n\n1.\n2.\n3.\n\n## ${i18n.ts._aboutContent.issueExpected}\n\n<!-- ${i18n.ts._aboutContent.issueExpectedHint} -->\n\n## ${i18n.ts._aboutContent.issueEnvironment}\n\n${env}${diagSection}${panicNote}\n\n## ${i18n.ts._aboutContent.issueScreenshot}\n\n<!-- ${i18n.ts._aboutContent.issueScreenshotHint} -->`
  const url = `${REPO_URL}/issues/new?labels=bug&body=${encodeURIComponent(body)}`
  openSafeUrl(url)
}

// GitHub アカウントを持たない人の受け口 (#1019): 公式 Misskey アカウント宛ての
// ノートの下書きを投稿フォームに開く。PiP (別 WebView) には投稿フォームが無い
const inPip = isPipWindow()
function reportViaMisskey() {
  uiStore.requestCompose({
    text: buildMisskeyReportText({ version: appVersion, os, webView }),
    visibility: 'home',
    // 公式アカウントは別サーバーなので、連合しないと届かない
    localOnly: false,
  })
}
</script>

<template>
  <div :class="$style.aboutContent">
    <!-- 本家 about-misskey ページ踏襲の hero: アイコン + 名前 + バージョン薄字 -->
    <div :class="$style.aboutHero">
      <button type="button" class="_button" :class="$style.logoBtn" aria-label="NoteDeck" @click="beatLogo">
        <img
          src="/favicon.svg"
          :class="[$style.aboutLogo, logoBeating && $style.beating]"
          alt=""
          @animationend="logoBeating = false"
        />
      </button>
      <button
        type="button"
        class="_button"
        :class="$style.aboutTitle"
        :title="i18n.ts._aboutContent.openOfficialSite"
        @click="openSafeUrl(SITE_URL)"
      >
        NoteDeck
      </button>
      <!-- バージョン表記自体がアップデート確認のタッチポイント。更新が待機中は
           アクションを更新セクションに一本化するので、ここは表示だけに戻す
           (モバイルも表示のみ) -->
      <button
        v-if="!uiStore.isMobilePlatform && !showUpdateSection && managesItself"
        type="button"
        class="_button"
        :class="[$style.aboutVersion, isUpToDate && $style.versionOk]"
        :title="i18n.ts._aboutContent.checkForUpdate"
        :disabled="isChecking"
        @click="checkForUpdate(true)"
      >
        v{{ appVersion }}
        <i
          :class="[
            isChecking ? 'ti ti-loader-2 nd-spin' : isUpToDate ? 'ti ti-check' : 'ti ti-refresh',
            $style.versionIcon,
          ]"
        />
        <span v-if="isUpToDate">{{ i18n.ts._aboutContent.upToDate }}</span>
      </button>
      <div v-else :class="$style.aboutVersion">v{{ appVersion }}</div>
      <div v-if="isMicrosoftStore" :class="$style.aboutVersion">
        {{ i18n.ts._aboutContent.updatedByStore }}
      </div>
    </div>

    <!-- アップデートは hero から切り離した独立セクション (VSCode の
         「バッジで気づく → 明示的な行で実行」モデル)。hero にアクションを
         置かないことでチュートリアルとの誤タップも防ぐ -->
    <div v-if="showUpdateSection" :class="$style.formSection">
      <div :class="$style.formSectionLabel">{{ i18n.ts._aboutContent.update }}</div>
      <div :class="$style.sectionBody">
        <div :class="$style.updateRow">
          <i :class="[updateIcon, $style.updateIcon]" />
          <span :class="$style.updateText">
            <template v-if="updateReady">{{ i18n.ts._aboutContent.updateReady }}</template>
            <template v-else-if="isInstalling">{{ i18n.tsx._aboutContent.downloading({ version: updateVersion }) }}</template>
            <template v-else>{{ appVersion }} → {{ updateVersion }}</template>
          </span>
          <span v-if="isInstalling && downloadProgress !== null" :class="$style.updatePercent">
            {{ downloadProgress }}%
          </span>
          <button
            v-else-if="!isInstalling"
            type="button"
            class="_button"
            :class="$style.updateAction"
            @click="updateReady ? restartToUpdate() : installUpdate()"
          >
            {{ updateReady ? i18n.ts._aboutContent.restart : i18n.ts._common.update }}
          </button>
        </div>
        <div v-if="isInstalling" :class="$style.progressTrack">
          <div
            :class="[$style.progressBar, downloadProgress === null && $style.progressIndeterminate]"
            :style="downloadProgress !== null ? { width: `${downloadProgress}%` } : undefined"
          />
        </div>
        <div v-if="updateError" :class="$style.updateError">{{ updateError }}</div>
      </div>
    </div>

    <!-- 開発者モード (#1034)。パレットのトグルコマンドと並ぶ唯一の入口なので、
         off の状態からも見つかる場所に置く。行の型は他の設定と同じスイッチ -->
    <div :class="$style.formSection">
      <div :class="$style.sectionBody">
        <FormSwitchRow
          :label="i18n.ts._aboutContent.developerMode"
          icon="ti-code"
          :on="developerMode"
          @toggle="toggleDeveloperMode"
        />
      </div>
    </div>

    <!-- 本家 about-misskey の projectMembers 踏襲 (行の型は formLink に統一)。
         飛び先を Sponsors にすることで寄付導線を兼ねる -->
    <div :class="$style.formSection">
      <div :class="$style.formSectionLabel">{{ i18n.ts._aboutContent.developer }}</div>
      <div :class="$style.sectionBody">
        <button type="button" class="_button" :class="$style.formLink" @click="openSafeUrl(SPONSOR_URL)">
          <img src="https://github.com/hitalin.png?size=48" :class="$style.devAvatar" alt="" />
          <span>@hitalin</span>
          <span :class="$style.formLinkSuffix">GitHub Sponsors <i class="ti ti-external-link" /></span>
        </button>
      </div>
    </div>

    <!-- 本家 FormSection 踏襲 (DeckServerInfoColumn の formSection と同型) -->
    <div :class="$style.formSection">
      <div :class="$style.infoHead">
        <button
          type="button"
          class="_button"
          :class="[$style.formSectionLabel, $style.infoToggle, infoOpen && $style.infoOpen]"
          @click="infoOpen = !infoOpen"
        >
          {{ i18n.ts._aboutContent.versionInfo }}
          <i class="ti ti-chevron-down" :class="$style.infoChevron" />
        </button>
        <!-- コピーされる本体はこのセクションの infoRows なのでここに置く -->
        <button
          class="_button"
          :class="[$style.infoCopy, copied && $style.infoCopied]"
          :title="copied ? i18n.ts._common.copiedToClipboard : i18n.ts._aboutContent.copyInfo"
          @click="copyInfo"
        >
          <i :class="copied ? 'ti ti-check' : 'ti ti-copy'" />
        </button>
      </div>
      <div v-if="infoOpen" :class="$style.aboutInfo">
        <div v-for="row in infoRows" :key="row.label" :class="$style.aboutRow">
          <span :class="$style.aboutLabel">{{ row.label }}:</span>
          <span :class="$style.aboutValue">{{ row.get() }}</span>
        </div>
      </div>
      <!-- バグ報告はバージョン情報 (と診断結果) を本文に同梱するのでこのセクションに置く -->
      <div :class="$style.sectionBody">
        <button type="button" class="_button" :class="$style.formLink" @click="reportBug">
          <i class="ti ti-bug" :class="$style.formLinkIcon" />
          <span>{{ i18n.ts._aboutContent.reportBug }}</span>
          <span :class="$style.formLinkSuffix">GitHub Issues <i class="ti ti-external-link" /></span>
        </button>
        <button
          v-if="!inPip"
          type="button"
          class="_button"
          :class="$style.formLink"
          :title="i18n.ts._aboutContent.reportViaMisskeyHint"
          @click="reportViaMisskey"
        >
          <i class="ti ti-at" :class="$style.formLinkIcon" />
          <span>{{ i18n.ts._aboutContent.reportViaMisskey }}</span>
          <span :class="$style.formLinkSuffix">Misskey</span>
        </button>
      </div>
    </div>

    <!-- 自己診断 / 起動パフォーマンスは畳んでおく (バージョン情報と同じ
         infoToggle パターン)。閉じたまま要点が分かるよう、ヘッダ右端に
         ステータス / 合計をバッジ的に出す -->
    <div :class="$style.formSection">
      <div :class="$style.infoHead">
        <button
          type="button"
          class="_button"
          :class="[$style.formSectionLabel, $style.infoToggle, diagOpen && $style.infoOpen]"
          @click="diagOpen = !diagOpen"
        >
          {{ i18n.ts._aboutContent.selfDiagnosis }}
          <i class="ti ti-chevron-down" :class="$style.infoChevron" />
        </button>
        <span :class="$style.headBadge">
          <i
            :class="[
              healthLoading ? 'ti ti-loader-2 nd-spin' : healthError ? STATUS_ICON.fail : STATUS_ICON[overallStatus],
              $style.diagIcon,
              !healthLoading && !healthError && $style[overallStatus],
              healthError && $style.fail,
            ]"
          />
          {{ healthSummary }}
        </span>
      </div>
      <div v-if="diagOpen" :class="$style.diag">
        <div :class="$style.diagHead">
          <span :class="$style.diagSummary">{{ problemChecks.length === 0 && !healthError ? i18n.ts._aboutContent.noProblems : healthSummary }}</span>
          <button class="_button" :class="$style.diagRefresh" :disabled="healthLoading" :title="i18n.ts._aboutContent.rediagnose" @click="runHealthcheck">
            <i class="ti ti-refresh" />
          </button>
        </div>
        <div v-if="healthError" :class="$style.diagError">{{ healthError }}</div>
        <!-- 問題のある行だけを log 言語でシンタックスハイライト (正常時は非表示) -->
        <div
          v-else-if="diagnosticsLog"
          :key="`diag-${highlightRevision}`"
          :class="$style.logBlock"
          v-html="highlightCode(diagnosticsLog, 'log')"
        />
      </div>
    </div>

    <!-- VS Code の Startup Performance 踏襲 (#985/#732)。表示のみ・設定なし。
         「情報をコピー」の本文には表示に関係なく同梱されるので、実機確認 issue や
         バグ報告にそのまま貼れる。表示は開発者モードのみ (#1034) — 数値は
         性能 issue の材料で、一般ユーザーが読んで行動できるものではない -->
    <div v-if="developerMode && startupRows.length > 0" :class="$style.formSection">
      <div :class="$style.infoHead">
        <button
          type="button"
          class="_button"
          :class="[$style.formSectionLabel, $style.infoToggle, startupOpen && $style.infoOpen]"
          @click="startupOpen = !startupOpen"
        >
          {{ i18n.ts._aboutContent.startupPerformance }}
          <i class="ti ti-chevron-down" :class="$style.infoChevron" />
        </button>
        <span v-if="startupTotalMs !== null" :class="[$style.headBadge, $style.startupTotal]">{{ fmtMs(startupTotalMs) }}</span>
      </div>
      <div v-if="startupOpen" :class="$style.startupTable">
        <div :class="[$style.startupRow, $style.startupHeader]" aria-hidden="true">
          <span :class="$style.startupLabel">{{ i18n.ts._aboutContent.phase }}</span>
          <span :class="$style.startupTrack" />
          <span :class="$style.startupDelta">{{ i18n.ts._aboutContent.segment }}</span>
          <span :class="$style.startupAt">{{ i18n.ts._aboutContent.cumulative }}</span>
        </div>
        <div
          v-for="row in startupRows"
          :key="row.label"
          :class="[$style.startupRow, row.emphasis && $style.startupEmphasis]"
        >
          <span :class="$style.startupLabel">{{ row.label }}</span>
          <span :class="$style.startupTrack">
            <span
              v-if="row.delta !== null"
              :class="$style.startupSeg"
              :style="{ left: row.left, width: row.width }"
            />
          </span>
          <span :class="$style.startupDelta">{{ row.delta !== null ? `+${fmtMs(row.delta)}` : '—' }}</span>
          <span :class="$style.startupAt">{{ row.cum !== null ? fmtMs(row.cum) : '—' }}</span>
        </div>
        <template v-if="startupDetailRows.length > 0">
          <div :class="[$style.startupRow, $style.startupHeader]">
            <span :class="$style.startupLabel">{{ i18n.ts._aboutContent.startupDetails }}</span>
          </div>
          <div v-for="d in startupDetailRows" :key="d.name" :class="$style.startupRow">
            <span :class="$style.startupLabel">{{ d.name }}</span>
            <span :class="$style.startupTrack" />
            <span :class="$style.startupDelta" />
            <span :class="$style.startupAt">{{ fmtMs(d.cum) }}</span>
          </div>
        </template>
        <div v-if="webviewFixedCost === null" :class="$style.startupNote">
          {{ i18n.ts._aboutContent.webviewStartupNote }}
        </div>
      </div>
    </div>

    <!-- 実行時パフォーマンス (#732)。metrics.read capability の実測値を
         AI と同じ経路で表示する。開いている間だけ定期更新。起動パフォーマンスと
         同じ理由で開発者モードのみ。自己診断は残す — 「何かが壊れている」を
         一般ユーザーが知る唯一の場所で、既定で畳んであるので邪魔にならない -->
    <div v-if="developerMode" :class="$style.formSection">
      <div :class="$style.infoHead">
        <button
          type="button"
          class="_button"
          :class="[$style.formSectionLabel, $style.infoToggle, metricsOpen && $style.infoOpen]"
          @click="metricsOpen = !metricsOpen"
        >
          {{ i18n.ts._aboutContent.runtimePerformance }}
          <i class="ti ti-chevron-down" :class="$style.infoChevron" />
        </button>
        <span v-if="metricsOpen && metrics?.frame.available" :class="$style.headBadge">{{ metrics.frame.fps }}fps</span>
      </div>
      <div v-if="metricsOpen" :class="$style.aboutInfo">
        <div v-if="metricsError" :class="$style.diagError">{{ metricsError }}</div>
        <div v-else-if="!metrics">{{ i18n.ts._aboutContent.measuring }}</div>
        <template v-else>
          <div v-for="row in metricsRows" :key="row.label" :class="$style.aboutRow">
            <span :class="$style.aboutLabel">{{ row.label }}:</span>
            <span :class="$style.aboutValue">
              <i
                v-if="row.status"
                :class="[STATUS_ICON[row.status], $style.diagIcon, $style[row.status]]"
              />
              {{ row.value }}
            </span>
          </div>
        </template>
      </div>
      <div v-if="metricsOpen" :class="$style.sectionBody">
        <div v-if="metrics && metricsAdvice" :class="$style.metricsAdvice">
          <i
            :class="[STATUS_ICON[metricsAdvice.status], $style.diagIcon, $style[metricsAdvice.status]]"
          />
          <span>{{ metricsAdvice.text }}</span>
        </div>
        <button
          type="button"
          class="_button"
          :class="$style.formLink"
          @click="windowsStore.open('performanceEditor')"
        >
          <i class="ti ti-gauge" :class="$style.formLinkIcon" />
          <span>{{ i18n.ts._aboutContent.openPerformanceSettings }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
// ウィンドウ chrome (DeckWindow) の windowBody は overflow: hidden で、
// スクロールは content 側の責務 (NavEditorContent 等と同じ)。
// maxHeight を超えたときに見切れず縦スクロールできるようにする
.aboutContent {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
}

// 本家 about-misskey の hero (container) 踏襲: 中央寄せ、アイコンの下に
// 名前、その下にバージョンを opacity 0.5 で置く
.aboutHero {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 20px 16px 12px;
}

.logoBtn {
  display: block;
  border-radius: var(--nd-radius-lg);
}

.aboutLogo {
  display: block;
  width: 48px;
  height: 48px;
  border-radius: var(--nd-radius-lg);
}

/* 芽のモチーフなので、均一な scale ではなく根元 (m の下端 = viewBox の 416/512)
 * から上へ伸びる二拍 (大・小)。notedeck.io / misstore のヒーローと同じ動き */
.beating {
  transform-origin: 50% 81.25%;
  animation: heartbeat 1.2s ease-in-out;
}

@keyframes heartbeat {
  0%, 100% { transform: scale(1); }
  24% { transform: scaleY(1.07) scaleX(0.985); }
  48% { transform: scale(1); }
  72% { transform: scaleY(1.045) scaleX(0.99); }
}

@media (prefers-reduced-motion: reduce) {
  .beating {
    animation: none;
  }
}

// タイトル自体が公式サイトへの導線 (ロゴは鼓動イースターエッグに割り当て済み)
.aboutTitle {
  @include nd-interactive;
  margin-top: 0.75em;
  color: var(--nd-fg);

  &:hover {
    color: var(--nd-accentText);
    text-decoration: underline;
  }
}

.aboutVersion {
  @include nd-interactive;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--nd-font-md);
  color: var(--nd-fg);
  opacity: 0.5;

  &:hover:not(:disabled) {
    opacity: 0.9;
  }

  &.versionOk {
    color: var(--nd-accentText);
    opacity: 0.9;
  }
}

.versionIcon {
  font-size: var(--nd-font-body);
}

// 更新セクション: formLink と同じ「1 行」の型に揃え、hero には出さない
.updateRow {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--nd-font-body);
}

.updateIcon {
  color: var(--nd-accentText);
}

.updateText {
  flex: 1;
  min-width: 0;
  font-variant-numeric: tabular-nums;
}

.updatePercent {
  font-size: var(--nd-font-md);
  opacity: 0.7;
  font-variant-numeric: tabular-nums;
}

.updateAction {
  padding: 4px 12px;
  border-radius: var(--nd-radius-sm);
  background: var(--nd-accent);
  color: var(--nd-fgOnAccent);
  font-weight: var(--nd-weight-bold);
  font-size: var(--nd-font-md);
  transition: background var(--nd-duration-base);

  &:hover {
    background: color-mix(in srgb, var(--nd-accent) 88%, white);
  }
}

.progressTrack {
  margin-top: 8px;
  height: 2px;
  border-radius: 1px;
  overflow: hidden;
  background: var(--nd-divider);
}

.progressBar {
  height: 100%;
  background: var(--nd-accent);
  transition: width var(--nd-duration-base);
}

// contentLength 不明でパーセントが出せない間は流れるバーで生存を示す
.progressIndeterminate {
  width: 40%;
  animation: about-progress-slide 1.2s ease-in-out infinite;
}

@keyframes about-progress-slide {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(250%);
  }
}

.updateError {
  margin-top: 6px;
  font-size: var(--nd-font-sm);
  color: var(--nd-error, var(--nd-love));
}

// 本家 about-misskey の「I ❤ #Misskey」ボタン (MkButton rounded) 踏襲:
// 中央寄せのピル型ボタン。導線が増えてもピルを足すだけにする。
.aboutLinks {
  display: flex;
  justify-content: center;
  gap: 6px;
  padding: 0 16px 16px;
}

// 本家 FormSection 踏襲 (DeckServerInfoColumn の formSection と同型)
.formSection {
  border-top: solid 0.5px var(--nd-divider);
}

.formSectionLabel {
  font-weight: var(--nd-weight-bold);
  padding: 1em 16px 0;
  font-size: var(--nd-font-md);
}

// セクション本文の共通余白。行 (formLink) はこの中に置く
.sectionBody {
  padding: 10px 16px 14px;
}

.formLink {
  display: flex;
  align-items: center;
  width: 100%;
  box-sizing: border-box;
  padding: 10px 14px;
  background: var(--nd-buttonBg);
  border-radius: var(--nd-radius-sm);
  font-size: var(--nd-font-body);
  color: var(--nd-fg);
  text-align: left;
  transition: background var(--nd-duration-base);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }
}

.formLinkIcon {
  margin-right: 0.75em;
  flex-shrink: 0;
  opacity: 0.75;
}

.formLinkSuffix {
  margin-left: auto;
  opacity: 0.7;
  white-space: nowrap;
  flex-shrink: 0;
  font-size: var(--nd-font-body);
}

// 開発者行のアバター (formLink 行の高さに合わせた小サイズ)
.devAvatar {
  width: 22px;
  height: 22px;
  border-radius: var(--nd-radius-full);
  margin-right: 0.75em;
  flex-shrink: 0;
}

.infoHead {
  position: relative;
}

// 情報コピー (対象 = このセクションの infoRows)。diagRefresh と同型のアイコンボタン
.infoCopy {
  @include nd-interactive;
  position: absolute;
  right: 12px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--nd-fg);
  opacity: 0.6;
  padding: 2px 4px;

  &:hover {
    opacity: 1;
  }

  &.infoCopied {
    color: var(--nd-accentText);
    opacity: 1;
  }
}

// バージョン情報の折りたたみトグル (DeckServerInfoColumn の rulesToggle と同型)
.infoToggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  text-align: left;
  color: var(--nd-fg);
  padding-bottom: 1em;

  &.infoOpen .infoChevron {
    transform: rotate(180deg);
  }
}

.infoChevron {
  opacity: 0.6;
  transition: transform var(--nd-duration-slow);
}

// 本家 MkButton (primary rounded) と同じ色使い: accent 背景 + fgOnAccent 太字、
// hover は明度 +5
.pillBtn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-radius: var(--nd-radius-full);
  background: var(--nd-accent);
  color: var(--nd-fgOnAccent);
  font-weight: var(--nd-weight-bold);
  font-size: var(--nd-font-md);
  transition: background var(--nd-duration-base);

  &:hover {
    background: color-mix(in srgb, var(--nd-accent) 88%, white);
  }
}

.aboutInfo {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 0 16px 12px;
  font-size: var(--nd-font-md);
  font-family: var(--nd-font-mono);
}

.aboutRow {
  display: flex;
  gap: 8px;
}

.aboutLabel {
  color: var(--nd-fg);
  opacity: 0.5;
  min-width: 72px;
}

.aboutValue {
  color: var(--nd-fg);
  user-select: all;
}

.diag {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 16px 14px;
  font-size: var(--nd-font-md);
}

.diagHead {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.diagIcon {
  font-size: 1em;

  &.ok { color: var(--nd-success); }
  &.warn { color: var(--nd-warn); }
  &.fail { color: var(--nd-error); }
}

.diagSummary {
  color: var(--nd-fg);
  font-weight: var(--nd-weight-bold);
}

.diagRefresh {
  @include nd-interactive;
  position: absolute;
  right: 0;
  background: transparent;
  border: none;
  color: var(--nd-fg);
  opacity: 0.6;
  cursor: pointer;
  padding: 2px 4px;

  &:hover { opacity: 1; }
  &:disabled { opacity: 0.3; cursor: default; }
}

.diagError {
  color: var(--nd-error);
  font-size: var(--nd-font-body);
}

// 実測値から設定操作への橋渡し文。数値行 (mono) と区別して通常フォントのまま
.metricsAdvice {
  display: flex;
  gap: 6px;
  align-items: baseline;
  margin-bottom: 8px;
  font-size: var(--nd-font-md);
  line-height: 1.5;
  opacity: 0.85;
}

// 折りたたみヘッダ右端のバッジ (診断ステータス / 起動合計)。
// infoCopy と同じ絶対配置で、トグルのクリック領域を妨げない
.headBadge {
  position: absolute;
  right: 16px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  pointer-events: none;
  font-size: var(--nd-font-sm);
  color: var(--nd-fg);
  opacity: 0.75;
}

// 起動合計 (プロセス起動 → デッキ表示)。これが「起動は一瞬」の実測値
.startupTotal {
  font-weight: var(--nd-weight-bold);
  color: var(--nd-accentText);
  opacity: 1;
  font-family: var(--nd-font-mono);
  font-variant-numeric: tabular-nums;
}

// 起動パフォーマンス (VS Code Startup Performance の表体裁):
// ヘッダ行 + 薄い行区切り + 行ホバー + ウォーターフォールバー。
// 数値は mono + tabular-nums の右揃え
.startupTable {
  display: flex;
  flex-direction: column;
  margin: 8px 16px 14px;
  font-size: var(--nd-font-sm);
  border: 1px solid var(--nd-panelBorder);
  border-radius: var(--nd-radius-sm);
  overflow: hidden;
}

.startupRow {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 6px 10px;
  font-family: var(--nd-font-mono);

  & + & {
    border-top: solid 0.5px var(--nd-divider);
  }

  &:not(.startupHeader):hover {
    background: var(--nd-panelHighlight);
  }
}

.startupHeader {
  font-size: var(--nd-font-body);
  color: var(--nd-fg);
  opacity: 0.5;
  background: var(--nd-panelHighlight);
}

.startupLabel {
  flex: 0 0 8.5em;
  min-width: 0;
  color: var(--nd-fg);
  opacity: 0.8;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

// ウォーターフォールのトラック。セグメント位置は全体 (プロセス起動 →
// デッキ表示) に対する割合
.startupTrack {
  position: relative;
  flex: 1;
  min-width: 40px;
  height: 5px;
  border-radius: var(--nd-radius-xs);
  background: var(--nd-divider);
  opacity: 0.9;
}

.startupSeg {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: var(--nd-radius-xs);
  background: var(--nd-accent);
}

.startupDelta {
  flex: 0 0 68px;
  text-align: right;
  color: var(--nd-fg);
  opacity: 0.55;
  font-variant-numeric: tabular-nums;
}

.startupAt {
  flex: 0 0 62px;
  text-align: right;
  color: var(--nd-fg);
  font-variant-numeric: tabular-nums;
  user-select: all;
}

// 最終行 (デッキ表示) = ユーザーが操作可能になる点を強調する
.startupEmphasis {
  .startupLabel {
    opacity: 1;
    font-weight: var(--nd-weight-bold);
  }

  .startupAt {
    color: var(--nd-accentText);
    font-weight: var(--nd-weight-bold);
  }
}

// 注記は本文フォントのまま (mono は行側にだけ効かせている)
.startupNote {
  padding: 6px 10px 6px;
  border-top: solid 0.5px var(--nd-divider);
  font-size: var(--nd-font-body);
  color: var(--nd-fg);
  opacity: 0.5;
}

.logBlock {
  text-align: left;
  font-size: var(--nd-font-xs);
  line-height: 1.5;
  border-radius: var(--nd-radius-sm);
  border: 1px solid var(--nd-panelBorder);
  overflow: hidden;

  // 面はハイライトの有無とテーマに関係なく揃える (トークン色がダーク固定)
  :global(pre) {
    margin: 0;
    padding: 8px 10px;
    max-height: 200px;
    overflow: auto;
    background: var(--nd-codeEditorBg);
    color: var(--nd-codeEditorFg);
    scrollbar-width: thin;
  }

  :global(code) {
    font-family: var(--nd-font-mono);
    white-space: pre-wrap;
    word-break: break-word;
    user-select: all;
  }
}

</style>
