<script setup lang="ts">
import { getTauriVersion } from '@tauri-apps/api/app'
import { computed, onMounted, ref, shallowRef } from 'vue'
import type { Check, HealthReport, Status } from '@/bindings'
import FormSwitchRow from '@/components/common/form/FormSwitchRow.vue'
import {
  runHealthcheck as runHealthcheckCommand,
  rustcVersion,
} from '@/composables/appDiagnostics'
import { useAppDistribution } from '@/composables/useAppDistribution'
import { useDeveloperMode } from '@/composables/useDeveloperMode'
import { useUpdater } from '@/composables/useUpdater'
import { formatHealthDuration, getStreamHealth } from '@/core/streamHealth'
import { i18n } from '@/i18n'
import { buildMisskeyReportText } from '@/services/bugReport'
import { getAccountLabel, useAccountsStore } from '@/stores/accounts'
import { useLogsStore } from '@/stores/logs'
import { useOfflineModeStore } from '@/stores/offlineMode'
import { useUiStore } from '@/stores/ui'
import { AppError } from '@/utils/errors'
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

const { enabled: developerMode, toggle: toggleDeveloperMode } =
  useDeveloperMode()

const accountsStore = useAccountsStore()

const REPO_URL = 'https://github.com/notedeck-dev/notedeck'
const SITE_URL = 'https://notedeck.io'
const SPONSOR_URL = 'https://github.com/sponsors/hitalin'

// バージョン情報テーブルは普段は畳んでおく (必要なのはバグ報告・コピー時で、
// その2つは表示に依存せず infoRows から本文を生成する)
const infoOpen = ref(false)
// 自己診断も同じ方針で畳む。閉じたままでも要点 (ステータス) はヘッダ右端の
// バッジで分かる
const diagOpen = ref(false)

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

// 起動計測 (#985)。表やウォーターフォールは Dev Dashboard の「起動計測」に
// あり、ここでは「情報をコピー」に同梱する文面だけを組む (配布版の実測を
// issue に貼るための口)。行名は「計測点」ではなく「その行の区間で何を
// していたか」で付ける。例: main-eval の mark は評価開始点なので、区間の
// 実体は「そこに到達するまでのモジュール読み込み + 依存の評価」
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
}

const webviewFixedCost = getWebviewFixedCost()
// コピーのたびに読み直す (About を開いた後に記録される計測点を取りこぼさない)
function startupRows(): StartupRow[] {
  const entries = getStartupEntries()
  if (entries.length === 0) return []
  const base = webviewFixedCost ?? 0
  const rows: StartupRow[] = [
    {
      label: i18n.ts._aboutContent.startupWebview,
      delta: webviewFixedCost,
      cum: webviewFixedCost,
    },
  ]
  let prev = 0
  for (const e of entries) {
    rows.push({
      label: STARTUP_LABELS[e.name] ?? e.name,
      delta: Math.round(e.at - prev),
      cum: Math.round(base + e.at),
    })
    prev = e.at
  }
  return rows
}

const fmtMs = (ms: number) => `${ms.toLocaleString(i18n.lang)}ms`

function getStartupText(): string {
  const rows = startupRows()
  const lines = rows.map(
    (r) =>
      `${r.label}: ${r.cum !== null ? fmtMs(r.cum) : i18n.ts._aboutContent.notAvailableAfterReload}${r.delta !== null ? ` (+${fmtMs(r.delta)})` : ''}`,
  )
  const total = rows[rows.length - 1]?.cum ?? null
  if (total !== null)
    lines.push(i18n.tsx._aboutContent.startupTotal({ time: fmtMs(total) }))
  // 区間の内訳 (並行する処理の完了時刻や区間の途中経過)。名前は計測点の
  // 識別子のまま出す (開発者向けなので訳さない)
  const details = getStartupDetails()
  if (details.length > 0) {
    const base = webviewFixedCost ?? 0
    lines.push(i18n.ts._aboutContent.startupDetails)
    for (const d of details)
      lines.push(`  ${d.name}: ${fmtMs(Math.round(base + d.at))}`)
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
  const startupText = getStartupText()
  if (startupText)
    parts.push(`# ${i18n.ts._aboutContent.infoStartup}\n${startupText}`)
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

    <!-- 自己診断は畳んでおく (バージョン情報と同じ infoToggle パターン)。
         閉じたまま要点が分かるよう、ヘッダ右端にステータスをバッジ的に出す。
         「何かが壊れている」を一般ユーザーが知る場所なので、開発者モードに
         隠さない。起動と実行時の計測値は Dev Dashboard にある (読んで行動できる
         のは開発者だけ。配布版の起動計測は「情報をコピー」に同梱) -->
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
  @include btn-primary-fill;
  padding: 4px 12px;
  border-radius: var(--nd-radius-sm);
  font-weight: var(--nd-weight-bold);
  font-size: var(--nd-font-md);
  transition: background var(--nd-duration-base);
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

  // 本家 /about と同じ行間 (FormLink を並べる _gaps_s = 10px)
  & + & {
    margin-top: 10px;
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
  @include btn-primary-fill;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-radius: var(--nd-radius-full);
  font-weight: var(--nd-weight-bold);
  font-size: var(--nd-font-md);
  transition: background var(--nd-duration-base);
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
  &:disabled { opacity: var(--nd-disabled-opacity-dim); cursor: default; }
}

.diagError {
  color: var(--nd-error);
  font-size: var(--nd-font-body);
}

// 折りたたみヘッダ右端のバッジ (診断ステータス)。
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
  }

  :global(code) {
    font-family: var(--nd-font-mono);
    white-space: pre-wrap;
    word-break: break-word;
    user-select: all;
  }
}

</style>
