<script setup lang="ts">
import { json as jsonLang } from '@codemirror/lang-json'
import {
  computed,
  defineAsyncComponent,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
  watch,
} from 'vue'
import type { HeartbeatStatus } from '@/bindings'
import type { MetricsSnapshot } from '@/capabilities/builtins/metrics'
import FormSelect from '@/components/common/form/FormSelect.vue'
import DevTrendChart from '@/components/dev/DevTrendChart.vue'
import { i18n } from '@/i18n'
import { nativeField } from '@/i18n/native'
import {
  buildWaterfall,
  rotateStartupHistory,
  type StartupHistory,
  type StartupTraceData,
  WEBVIEW_PHASE,
} from '@/services/startupWaterfall'
import { formatTime } from '@/utils/formatTime'

/**
 * Dev Dashboard (#977) — ブラウザ (5173) から実行中アプリの内蔵 HTTP サーバー
 * (#940) を覗く開発者ダッシュボード。認証は Vite の dev proxy が
 * tokenPath から Bearer を注入する (vite.config.ts)。
 *
 * external API の dogfooding クライアントを兼ねる: ここで不足を踏んだら、
 * それが内蔵 HTTP サーバー側の次の改善点になる。
 */

interface ApiIndex {
  name?: string
  version?: string
}

interface DeckColumn {
  id: string
  type: string
  accountId: string | null
  active?: boolean
  name?: string | null
}

interface SseRow {
  seq: number
  ts: number
  time: string
  type: string
  data: string
  expanded: boolean
}

// JSON 表示は RawJsonView と同じ CodeMirror でシンタックスハイライトする
const CodeEditor = defineAsyncComponent(
  () => import('@/components/deck/widgets/CodeEditor.vue'),
)
// MFM プレビューは MkMfm (+ KaTeX / shiki の遅延読み込み) を抱えるので開いたときだけ
const DevMfmPreview = defineAsyncComponent(
  () => import('@/components/dev/DevMfmPreview.vue'),
)
const lang = jsonLang()

// --- OpenClaw Control UI 流のビュー切替 (サイドバー + 単一ペイン) ---

type ViewId =
  | 'overview'
  | 'sse'
  | 'timeline'
  | 'inspector'
  | 'caps'
  | 'perms'
  | 'startup'
  | 'runtime'
  | 'heartbeat'
  | 'notemaid'
  | 'caches'
  | 'media'
  | 'qbtrace'
  | 'mcp'
  | 'mfm'

const activeView = ref<ViewId>('overview')

/** ナビに常に出すビュー。それ以外は本体と同じ「もっと」のランチャーに入れる */
const PRIMARY_VIEWS: ReadonlySet<ViewId> = new Set([
  'overview',
  'sse',
  'timeline',
  'caps',
  'startup',
  'runtime',
  'heartbeat',
])

const NAV_GROUPS: {
  label: string
  items: { id: ViewId; icon: string; label: string }[]
}[] = [
  {
    get label() {
      return i18n.ts._devDashboard.navObserve
    },
    items: [
      {
        id: 'overview',
        icon: 'ti ti-layout-columns',
        get label() {
          return i18n.ts._common.overview
        },
      },
      {
        id: 'sse',
        icon: 'ti ti-broadcast',
        get label() {
          return i18n.ts._devDashboard.sseEvents
        },
      },
      {
        id: 'timeline',
        icon: 'ti ti-terminal-2',
        get label() {
          return i18n.ts._devDashboard.unifiedTimeline
        },
      },
      {
        id: 'inspector',
        icon: 'ti ti-search',
        get label() {
          return i18n.ts._devDashboard.inspector
        },
      },
    ],
  },
  {
    get label() {
      return i18n.ts._common.run
    },
    items: [
      { id: 'caps', icon: 'ti ti-bolt', label: 'Capabilities' },
      { id: 'mcp', icon: 'ti ti-plug-connected', label: 'MCP' },
      { id: 'mfm', icon: 'ti ti-text-caption', label: 'MFM' },
      {
        id: 'perms',
        icon: 'ti ti-shield-lock',
        get label() {
          return i18n.ts._devDashboard.effectivePermissions
        },
      },
    ],
  },
  {
    get label() {
      return i18n.ts._devDashboard.navDiagnose
    },
    items: [
      {
        id: 'startup',
        icon: 'ti ti-rocket',
        get label() {
          return i18n.ts._devDashboard.startup
        },
      },
      {
        id: 'runtime',
        icon: 'ti ti-activity',
        get label() {
          return i18n.ts._devDashboard.runtime
        },
      },
      { id: 'heartbeat', icon: 'ti ti-heartbeat', label: 'HEARTBEAT' },
      { id: 'notemaid', icon: 'ti ti-robot', label: 'notemaid' },
      {
        id: 'caches',
        icon: 'ti ti-database',
        get label() {
          return i18n.ts._devDashboard.navCaches
        },
      },
      {
        id: 'media',
        icon: 'ti ti-photo',
        get label() {
          return i18n.ts._devDashboard.navMedia
        },
      },
      { id: 'qbtrace', icon: 'ti ti-arrows-left-right', label: 'Query Bridge' },
    ],
  },
]

const primaryGroups = computed(() =>
  NAV_GROUPS.map((g) => ({
    label: g.label,
    items: g.items.filter((i) => PRIMARY_VIEWS.has(i.id)),
  })).filter((g) => g.items.length > 0),
)

const moreItems = computed(() =>
  NAV_GROUPS.flatMap((g) => g.items).filter((i) => !PRIMARY_VIEWS.has(i.id)),
)

// 「もっと」のランチャー (本体の DeckLaunchPad と同じ見た目)。押したボタンの高さに出す
const moreAnchorY = ref<number | null>(null)

function toggleMore(e: MouseEvent) {
  if (moreAnchorY.value !== null) {
    moreAnchorY.value = null
    return
  }
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  moreAnchorY.value = rect.top + rect.height / 2
}

function selectFromMore(id: ViewId) {
  moreAnchorY.value = null
  selectView(id)
}

function selectView(id: ViewId) {
  activeView.value = id
  // 開いたときに取得する遅延ロード系ビュー
  if (id === 'overview') refreshOverview()
  if (id === 'startup') fetchStartup()
  if (id === 'notemaid') fetchNotemaid()
  if (id === 'media') fetchMedia()
  if (id === 'mcp') fetchMcpTools()
  if (id === 'perms') fetchPerms()
  if (id === 'caches') fetchCaches()
  if (id === 'qbtrace') fetchQbTrace()
  if (id === 'inspector') fetchInspector()
}

/** アプリ (内蔵 HTTP サーバー) への到達性。切断時は OpenClaw 流のアンバーピルを出す */
const appReachable = ref(true)

// ナビの開閉 (Misskey ナビバー式)。folded は幅 56px のアイコン列になる
const navCollapsed = ref(localStorage.getItem('nd-control-nav') === 'collapsed')

function toggleNav() {
  navCollapsed.value = !navCollapsed.value
  try {
    localStorage.setItem(
      'nd-control-nav',
      navCollapsed.value ? 'collapsed' : 'open',
    )
  } catch {
    // localStorage 不可なら永続化だけ諦める
  }
}

const app = ref<ApiIndex | null>(null)
const columns = ref<DeckColumn[]>([])
const health = ref('')
const showHealth = ref(false)

interface StreamHealthRow {
  accountId: string
  state: string
  since: number
}

const streams = ref<StreamHealthRow[]>([])

/**
 * /api/health は notecli doctor (アカウントごとに Misskey へ meta と /i を投げる) を
 * 含むので、周期ポーリングには載せず、概要を開いたときと「更新」でだけ取る
 */
async function fetchHealth() {
  try {
    const res = await fetch('/api/health')
    if (!res.ok) return
    const data = (await res.json()) as { streams?: unknown }
    health.value = JSON.stringify(data, null, 2)
    streams.value = Array.isArray(data.streams)
      ? (data.streams as StreamHealthRow[])
      : []
  } catch {
    // アプリ未起動 — 次の「更新」で再試行
  }
}

function refreshOverview() {
  refreshStatus()
  fetchHealth()
  // タイルに出す各ビューの要点 (起動 / 実行時 / キャッシュ / 画像プロキシ)
  fetchStartup()
  runtimeTick = 0
  fetchRuntime()
}
const spec = ref('')
const showSpec = ref(false)

async function toggleSpec() {
  showSpec.value = !showSpec.value
  if (showSpec.value && !spec.value) {
    try {
      const res = await fetch('/api/openapi.json')
      if (res.ok) spec.value = JSON.stringify(await res.json(), null, 2)
    } catch {
      // アプリ未起動 — 次のトグルで再試行
    }
  }
}

// --- 起動計測 (#985) ---
// startupTrace の表示面。About には出さない (読んで行動できるのは開発者だけ。
// 配布版の値は About の「情報をコピー」で取る)。開くたびに取り直し、前回の起動を
// localStorage に 1 つ残して区間ごとの差を並べる (単発の値では退行に気づけない)

const STARTUP_HISTORY_KEY = 'nd-control-startup'

function loadStartupHistory(): StartupHistory | null {
  try {
    const raw = localStorage.getItem(STARTUP_HISTORY_KEY)
    return raw ? (JSON.parse(raw) as StartupHistory) : null
  } catch {
    return null
  }
}

const startupHistory = ref<StartupHistory | null>(loadStartupHistory())

const waterfall = computed(() => {
  const h = startupHistory.value
  return h ? buildWaterfall(h.current, h.previous) : null
})

/** 時間軸上の位置 (合計に対する %)。数 ms の区間も見えるよう最小幅を持たせる */
function wfSpan(startMs: number, endMs: number) {
  const total = Math.max(1, waterfall.value?.totalMs ?? 1)
  return {
    left: `${(startMs / total) * 100}%`,
    width: `${Math.max(((endMs - startMs) / total) * 100, 0.5)}%`,
  }
}

/** 最長の区間 = いちばん先に見るべき行 */
const wfHottest = computed(() =>
  Math.max(0, ...(waterfall.value?.phases ?? []).map((p) => p.deltaMs)),
)

function fmtDiff(diff: number | null): string {
  if (diff === null) return '—'
  return `${diff > 0 ? '+' : ''}${diff}ms`
}

// 起動ごとの揺れより小さい差に色を付けない
const DIFF_NOISE_MS = 20

async function fetchStartup() {
  try {
    const res = await fetch('/api/startup/trace')
    if (!res.ok) return
    const fetched = (await res.json()) as StartupTraceData
    if (fetched.entries.length === 0) return
    startupHistory.value = rotateStartupHistory(startupHistory.value, fetched)
    try {
      localStorage.setItem(
        STARTUP_HISTORY_KEY,
        JSON.stringify(startupHistory.value),
      )
    } catch {
      // localStorage 不可なら前回比だけ諦める
    }
  } catch {
    // アプリ未起動
  }
}

// --- 実行時の計測 (#732) ---
// metrics.read capability と同じ snapshot (AI に見せている実測値) + DOM の量。
// capability を通すと external の権限 (deck.read) が無い構成で見えないので、専用の
// 読み取り口で取る。point-in-time の値は単発では読めない (揺れか傾向か分からない) ので、
// ビューを開いている間だけ 1 秒ごとに取って直近の推移を持つ。閉じている間は取らない
// (取ること自体がアプリ側の仕事を増やす)

const RUNTIME_SLOTS = 120
const RUNTIME_INTERVAL_MS = 1000

type RuntimeSample = MetricsSnapshot & { dom?: { elementCount: number } }

const runtimeHistory = shallowRef<RuntimeSample[]>([])
const runtime = computed(
  () => runtimeHistory.value[runtimeHistory.value.length - 1] ?? null,
)
const runtimeError = ref<string | null>(null)
let runtimeTimer: ReturnType<typeof setInterval> | null = null
let runtimeTick = 0

async function fetchRuntime() {
  // キャッシュと画像プロキシは動きが遅いので 5 回に 1 回
  if (runtimeTick++ % 5 === 0) {
    fetchCaches()
    fetchMedia()
  }
  try {
    const res = await fetch('/api/perf/metrics')
    if (!res.ok) {
      runtimeError.value = `HTTP ${res.status}`
      return
    }
    const sample = (await res.json()) as RuntimeSample
    runtimeHistory.value = [...runtimeHistory.value, sample].slice(
      -RUNTIME_SLOTS,
    )
    runtimeError.value = null
  } catch (e) {
    runtimeError.value = String(e)
  }
}

function stopRuntimeTimer() {
  if (runtimeTimer) clearInterval(runtimeTimer)
  runtimeTimer = null
}

watch(activeView, (id) => {
  stopRuntimeTimer()
  if (id !== 'runtime') return
  runtimeTick = 0
  fetchRuntime()
  runtimeTimer = setInterval(fetchRuntime, RUNTIME_INTERVAL_MS)
})

/** 推移の 1 系列 (古い順)。フレーム系はアイドル中 null になる */
function runtimeSeries(pick: (s: RuntimeSample) => number | null | undefined) {
  return runtimeHistory.value.map((s) => pick(s) ?? null)
}

const MB = 1024 * 1024
const fmtMs1 = (v: number) => `${v.toFixed(1)}ms`
const fmtInt = (v: number) => Math.round(v).toLocaleString(i18n.lang)
const fmtMb = (v: number) => `${v.toFixed(1)} MB`

/** フレーム時間の予算比。予算内 = 通常、2 倍以内 = warn、超えたら err (jank 判定と同じ) */
function frameTone(v: number | null | undefined): 'warn' | 'err' | undefined {
  const budget = runtime.value?.frame.frameBudgetMs
  if (v == null || budget === undefined || v <= budget) return undefined
  return v <= budget * 2 ? 'warn' : 'err'
}

function jankTone(v: number | null | undefined): 'warn' | 'err' | undefined {
  const threshold = runtime.value?.frame.jankDowngradeThreshold
  if (!v || threshold === undefined) return undefined
  return v > threshold ? 'err' : 'warn'
}

/** いまの状態を一言で (数値を見てどうすべきかの橋渡し) */
const runtimeVerdict = computed<{
  tone: 'ok' | 'warn' | 'err'
  icon: string
  text: string
} | null>(() => {
  const f = runtime.value?.frame
  if (!f) return null
  if (!f.available)
    return {
      tone: 'ok',
      icon: 'ti ti-player-pause',
      text: i18n.ts._devDashboard.verdictIdle,
    }
  const tones = [
    frameTone(f.frameTimeEmaMs),
    frameTone(f.p95FrameTimeMs),
    jankTone(f.jankCount),
  ]
  if (tones.includes('err'))
    return {
      tone: 'err',
      icon: 'ti ti-alert-triangle',
      text: i18n.ts._devDashboard.verdictFail,
    }
  if (tones.includes('warn'))
    return {
      tone: 'warn',
      icon: 'ti ti-alert-circle',
      text: i18n.ts._devDashboard.verdictWarn,
    }
  return {
    tone: 'ok',
    icon: 'ti ti-circle-check',
    text: i18n.ts._devDashboard.verdictGood,
  }
})

/**
 * 概要のタイル。値を見せるだけでなく、押すとその詳細のビューへ飛ぶ入口にする
 * (概要 = 全ビューの要点の一覧)
 */
const overviewTiles = computed(() => {
  const r = runtime.value
  const fullest = fullestCaches.value[0]
  const hb = heartbeat.value
  const tiles: {
    view: ViewId
    icon: string
    value: string
    unit?: string
    label: string
    tone?: 'statusOk' | 'statusWarn' | 'statusErr'
    spark?: boolean
  }[] = [
    {
      view: 'sse',
      icon: 'ti ti-broadcast',
      value: String(sseRatePerMin.value),
      unit: '/min',
      label: `events · ${sseCount.value}`,
      spark: true,
    },
    {
      view: 'timeline',
      icon: 'ti ti-alert-triangle',
      value: String(timelineErrorCount.value),
      label: 'errors',
      tone: timelineErrorCount.value > 0 ? 'statusErr' : undefined,
    },
    {
      view: 'timeline',
      icon: 'ti ti-alert-circle',
      value: String(timelineWarnCount.value),
      label: 'warnings',
      tone: timelineWarnCount.value > 0 ? 'statusWarn' : undefined,
    },
    {
      view: 'caps',
      icon: 'ti ti-bolt',
      value: String(capabilities.value.length),
      label: 'capabilities',
    },
    {
      view: 'startup',
      icon: 'ti ti-rocket',
      value: waterfall.value ? fmtInt(waterfall.value.totalMs) : '—',
      unit: 'ms',
      label: 'startup',
    },
    {
      view: 'runtime',
      icon: 'ti ti-activity',
      value: r?.frame.available ? fmtMs1(r.frame.frameTimeEmaMs ?? 0) : 'idle',
      label: 'frame time',
      tone:
        frameTone(r?.frame.frameTimeEmaMs) === 'err'
          ? 'statusErr'
          : frameTone(r?.frame.frameTimeEmaMs) === 'warn'
            ? 'statusWarn'
            : undefined,
    },
    {
      view: 'runtime',
      icon: 'ti ti-sitemap',
      value: r?.dom ? fmtInt(r.dom.elementCount) : '—',
      label: 'DOM elements',
    },
    {
      view: 'heartbeat',
      icon: 'ti ti-heartbeat',
      value: hb?.config?.enabled ? 'on' : 'off',
      label: 'HEARTBEAT',
      tone: hb?.config?.enabled ? 'statusOk' : undefined,
    },
    {
      view: 'caches',
      icon: 'ti ti-database',
      value: fullest ? String(Math.round(fullest.ratio * 100)) : '—',
      unit: '%',
      label: fullest ? `fullest cache · ${fullest.name}` : 'caches',
      tone: fullest && fullest.ratio >= 1 ? 'statusWarn' : undefined,
    },
    {
      view: 'media',
      icon: 'ti ti-photo',
      value: media.value ? formatBytes(media.value.memBytes) : '—',
      label: 'image proxy memory',
    },
  ]
  return tiles
})

/** 上限に近い順のキャッシュ (#987)。満杯が続くものは上限か刈り方の見直し候補 */
const fullestCaches = computed(() =>
  caches.value
    .filter((c) => c.limit > 0)
    .map((c) => ({ ...c, ratio: c.size / c.limit }))
    .sort((a, b) => b.ratio - a.ratio)
    .slice(0, 8),
)

const meterWidth = (ratio: number) => ({
  transform: `scaleX(${Math.min(1, Math.max(0, ratio))})`,
})

// --- HEARTBEAT 状態 (#411) ---
// daemon の silent fail 防止機構 (連続失敗 auto-disable) の観測面

/**
 * `/api/heartbeat/status` は notemaid の `HeartbeatStatus` (specta 型) をそのまま返す (#1321)。
 * WebView の `heartbeat_status` command と同じ型なので、投影を 2 つ持たない
 */
type HeartbeatStatusView = Omit<HeartbeatStatus, 'config'> & {
  /** 直近の実行で notemaid が読んだ設定の断面 (未実行なら null)。Rust では JSON のまま */
  config: {
    enabled: boolean
    intervalMinutes: number
    target: string
    dailyMaxAiRuns: number
  } | null
}

// heartbeat の中身は refreshStatus の 5 秒ポーリングが埋める
// (ステータスバーにも常時出すためビュー表示と独立に取得する)
const heartbeat = ref<HeartbeatStatusView | null>(null)

const heartbeatFailures = computed(() =>
  [...(heartbeat.value?.recentFailures ?? [])].reverse(),
)

// --- notemaid (#1106) ---
// AI の別プロセスがどこで動いているか (in-process / 子 / 常駐)、中継の状態、
// notemaid 自身の申告。About の自己診断の notemaid 部分と同じ値

interface NotemaidStatusView {
  mode: string
  fallbackReason: string | null
  relay: {
    backend: string
    connected: boolean
    socket: string | null
    daemonVersion: string | null
    fingerprintMatch: boolean | null
    lastError: string | null
    reconnects: number
    eventGaps: number
  } | null
  launcher?: {
    sidecar: string | null
    childPid: number | null
    childExited: boolean
    childExitCode: number | null
    resident: {
      available: boolean
      reason: string | null
      installed: boolean
      active: boolean
      detail: string | null
    }
  } | null
  daemon: Record<string, unknown> | null
  logDir: string | null
}

const notemaid = ref<NotemaidStatusView | null>(null)
const notemaidLoading = ref(false)

async function fetchNotemaid() {
  notemaidLoading.value = true
  try {
    const res = await fetch('/api/notemaid/status')
    if (res.ok) notemaid.value = await res.json()
  } catch {
    // アプリ未起動
  } finally {
    notemaidLoading.value = false
  }
}

/** 表の 1 行に出す値 (null は —、真偽は yes / no) */
function cell(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'boolean') return v ? 'yes' : 'no'
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

const notemaidRows = computed<[string, unknown][]>(() => {
  const n = notemaid.value
  if (!n) return []
  const rows: [string, unknown][] = [
    ['mode', n.mode],
    ['fallbackReason', n.fallbackReason],
  ]
  if (n.relay) {
    rows.push(
      ['relay.connected', n.relay.connected],
      ['relay.socket', n.relay.socket],
      ['relay.daemonVersion', n.relay.daemonVersion],
      ['relay.fingerprintMatch', n.relay.fingerprintMatch],
      ['relay.lastError', n.relay.lastError],
      ['relay.reconnects', n.relay.reconnects],
      ['relay.eventGaps', n.relay.eventGaps],
    )
  }
  if (n.launcher) {
    rows.push(
      ['launcher.sidecar', n.launcher.sidecar],
      ['launcher.childPid', n.launcher.childPid],
      ['launcher.childExited', n.launcher.childExited],
      ['launcher.childExitCode', n.launcher.childExitCode],
      ['resident.available', n.launcher.resident.available],
      ['resident.reason', n.launcher.resident.reason],
      ['resident.installed', n.launcher.resident.installed],
      ['resident.active', n.launcher.resident.active],
    )
  }
  if (n.daemon) {
    for (const key of [
      'pid',
      'version',
      'uptimeSeconds',
      'devices',
      'ready',
      'dataDir',
    ])
      rows.push([`daemon.${key}`, n.daemon[key]])
  }
  rows.push(['logDir', n.logDir])
  return rows
})

// --- 画像プロキシ (#921 / #987) ---
// 「画像が出ない」を上流の失敗 / breaker / 429 throttle / 並列度の詰まりに切り分ける

interface MediaProxyStatsView {
  memItems: number
  memBytes: number
  memMaxBytes: number
  diskFiles: number
  diskBytes: number
  diskMaxBytes: number
  negativeEntries: number
  inflight: number
  fetchLimit: number
  fetchAvailable: number
  breakerThreshold: number
  breakerDurationMs: number
  hosts: {
    host: string
    consecutiveFailures: number
    trippedMsAgo: number | null
    throttledMs: number | null
  }[]
}

const media = ref<MediaProxyStatsView | null>(null)

async function fetchMedia() {
  try {
    const res = await fetch('/api/perf/media')
    if (res.ok) media.value = await res.json()
  } catch {
    // アプリ未起動
  }
}

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${n} B`
}

// --- MCP (#555) ---
// 外部の AI エージェントに見えている tool の一覧 (tools/list)。実行は
// Capabilities 実行盤と同じ dispatcher に届くので、ここでは一覧だけを読む

interface McpTool {
  name: string
  description?: string
  inputSchema?: unknown
}

const mcpTools = ref<McpTool[]>([])
const mcpError = ref('')
const mcpSelected = ref('')
const mcpSelectedTool = computed(
  () => mcpTools.value.find((t) => t.name === mcpSelected.value) ?? null,
)

async function fetchMcpTools() {
  mcpError.value = ''
  try {
    const res = await fetch('/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      }),
    })
    const body = (await res.json()) as {
      result?: { tools?: McpTool[] }
      error?: { message?: string }
    }
    if (body.error) mcpError.value = body.error.message ?? `HTTP ${res.status}`
    mcpTools.value = body.result?.tools ?? []
  } catch (e) {
    mcpError.value = String(e)
  }
}

function relativeTime(epochMs: number | null): string {
  if (epochMs === null) return '—'
  return formatTime(epochMs)
}

// SSE ビューア。EventSource は event: 名ごとの addEventListener が必要で
// 動的な main-{eventType} を受けられないため、fetch + ReadableStream で
// SSE をパースする (Authorization は proxy が注入するので相対 fetch でよい)
const SSE_BUFFER_MAX = 300
const sseRows = ref<SseRow[]>([])
const sseState = ref<'stopped' | 'connecting' | 'open'>('stopped')
const sseFilter = ref('')
const sseCount = ref(0)
const sseTypeCounts = ref<Record<string, number>>({})
const sseRatePerMin = ref(0)
let sseRecentTimes: number[] = []
let sseAbort: AbortController | null = null
let sseSeq = 0
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let statusTimer: ReturnType<typeof setInterval> | null = null

/** 到着数の多い順の種別チップ (クリックでフィルタ適用) */
const sseTopTypes = computed(() =>
  Object.entries(sseTypeCounts.value)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6),
)

function filterByType(type: string) {
  sseFilter.value = type
  connectSse()
}

async function refreshStatus() {
  try {
    const [indexRes, colsRes, hbRes] = await Promise.all([
      fetch('/api'),
      fetch('/api/deck/columns'),
      fetch('/api/heartbeat/status'),
    ])
    appReachable.value = indexRes.ok
    if (indexRes.ok) app.value = await indexRes.json()
    if (colsRes.ok) {
      const data: unknown = await colsRes.json()
      if (Array.isArray(data)) columns.value = data as DeckColumn[]
    }
    if (hbRes.ok) heartbeat.value = await hbRes.json()
  } catch {
    // アプリ再起動中など — 次の周期更新で回復する
    appReachable.value = false
  }
}

function pushRow(type: string, data: string) {
  sseCount.value++
  sseTypeCounts.value[type] = (sseTypeCounts.value[type] ?? 0) + 1
  const now = Date.now()
  sseRecentTimes.push(now)
  while (sseRecentTimes.length && now - (sseRecentTimes[0] ?? now) > 60_000)
    sseRecentTimes.shift()
  sseRatePerMin.value = sseRecentTimes.length
  sseRows.value.unshift({
    seq: ++sseSeq,
    ts: now,
    time: new Date(now).toLocaleTimeString(i18n.lang, { hour12: false }),
    type,
    data,
    expanded: false,
  })
  if (sseRows.value.length > SSE_BUFFER_MAX)
    sseRows.value.length = SSE_BUFFER_MAX
}

async function connectSse() {
  stopSse()
  sseState.value = 'connecting'
  const ctrl = new AbortController()
  sseAbort = ctrl
  const filter = sseFilter.value.trim()
  const url = filter
    ? `/api/events?type=${encodeURIComponent(filter)}`
    : '/api/events'
  try {
    const res = await fetch(url, { signal: ctrl.signal })
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
    sseState.value = 'open'
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      // SSE はイベント間を空行で区切る。':' 始まり行は keep-alive コメント
      for (;;) {
        const sep = buf.indexOf('\n\n')
        if (sep < 0) break
        const block = buf.slice(0, sep)
        buf = buf.slice(sep + 2)
        let type = 'message'
        const dataLines: string[] = []
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) type = line.slice(6).trim()
          else if (line.startsWith('data:'))
            dataLines.push(line.slice(5).trim())
        }
        if (dataLines.length) pushRow(type, dataLines.join('\n'))
      }
    }
    throw new Error('stream closed')
  } catch {
    if (ctrl.signal.aborted) return // 手動停止
    // アプリ再起動等による切断 — 少し待って自動再接続
    sseState.value = 'connecting'
    reconnectTimer = setTimeout(connectSse, 3000)
  }
}

function stopSse() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  sseAbort?.abort()
  sseAbort = null
  sseState.value = 'stopped'
}

function clearSse() {
  sseRows.value = []
  sseCount.value = 0
  sseTypeCounts.value = {}
  sseRecentTimes = []
  sseRatePerMin.value = 0
}

/** バッファを古い順の JSON Lines でダウンロード (バグ報告への添付用) */
function exportSse() {
  const lines = [...sseRows.value].reverse().map((r) =>
    JSON.stringify({
      time: r.time,
      type: r.type,
      data: tryParseJson(r.data),
    }),
  )
  downloadText(`sse-events-${Date.now()}.jsonl`, lines.join('\n'))
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function downloadText(filename: string, text: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: 'application/x-ndjson' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

function toggleRow(row: SseRow) {
  row.expanded = !row.expanded
}

function prettyData(row: SseRow): string {
  try {
    return JSON.stringify(JSON.parse(row.data), null, 2)
  } catch {
    return row.data
  }
}

// --- Capabilities 実行盤 ---
// external principal として dispatcher を通る = 権限ゲート (#712) と
// 確認ダイアログの実挙動をそのまま目視テストできる

interface Capability {
  id: string
  name: string
  label: string
  category: string
  description: string
  params: Record<string, unknown>
  returns: unknown
  permissions: string[]
  requiresConfirmation: boolean
}

const capabilities = ref<Capability[]>([])
const selectedCapId = ref('')
const selectedCap = computed(
  () => capabilities.value.find((c) => c.id === selectedCapId.value) ?? null,
)
const capParams = ref('{}')
const capResult = ref('')
const capStatus = ref<number | null>(null)
const capRunning = ref(false)
const capCategories = computed(() => {
  const map = new Map<string, Capability[]>()
  for (const c of capabilities.value) {
    const list = map.get(c.category) ?? []
    list.push(c)
    map.set(c.category, list)
  }
  return [...map.entries()]
})

async function loadCapabilities() {
  try {
    const res = await fetch('/api/capabilities')
    if (res.ok) {
      const data: unknown = await res.json()
      if (Array.isArray(data)) capabilities.value = data as Capability[]
    }
  } catch {
    // アプリ未起動
  }
}

function onSelectCap() {
  capResult.value = ''
  capStatus.value = null
  capParams.value = '{}'
}

// 実行履歴 (直近 20 件)。クリックで結果を呼び戻せる
interface CapHistoryEntry {
  seq: number
  time: string
  capId: string
  status: number | null
  result: string
}

const CAP_HISTORY_MAX = 20
const capHistory = ref<CapHistoryEntry[]>([])
let capHistSeq = 0

function restoreCapHistory(entry: CapHistoryEntry) {
  if (capabilities.value.some((c) => c.id === entry.capId))
    selectedCapId.value = entry.capId
  capStatus.value = entry.status
  capResult.value = entry.result
}

async function executeCap() {
  const cap = selectedCap.value
  if (!cap || capRunning.value) return
  capRunning.value = true
  capResult.value = ''
  capStatus.value = null
  try {
    const parsed: unknown = capParams.value.trim()
      ? JSON.parse(capParams.value)
      : null
    const res = await fetch(
      `/api/capabilities/${encodeURIComponent(cap.id)}/execute`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      },
    )
    capStatus.value = res.status
    capResult.value = JSON.stringify(await res.json(), null, 2)
  } catch (e) {
    capResult.value = String(e)
  } finally {
    capRunning.value = false
    capHistory.value.unshift({
      seq: ++capHistSeq,
      time: new Date().toLocaleTimeString(i18n.lang, { hour12: false }),
      capId: cap.id,
      status: capStatus.value,
      result: capResult.value,
    })
    if (capHistory.value.length > CAP_HISTORY_MAX)
      capHistory.value.length = CAP_HISTORY_MAX
  }
}

// --- principal 別実効権限 (#712) ---
// 実行盤で 403 が返ったとき「なぜ deny か」をその場で照合するための
// 読み取りマトリクス。選択中 capability の要求キー行をハイライトする

interface ResolvedPermissions {
  keys: string[]
  principals: Record<string, Record<string, boolean>>
}

const PERM_PRINCIPALS = [
  'ai.chat',
  'ai.heartbeat',
  'plugin',
  'external',
  'scratchpad',
]

const perms = ref<ResolvedPermissions | null>(null)

async function fetchPerms() {
  try {
    const res = await fetch('/api/permissions/resolved')
    if (res.ok) perms.value = await res.json()
  } catch {
    // アプリ未起動
  }
}

// --- Rust ログ tail ---
// /dev/logs は Vite dev server の面 (vite.config.ts)。tracing の
// 日次ローテートログを SSE で流してくる。イベント名なしなので EventSource でよい

interface LogRow {
  seq: number
  ts: number
  line: string
  level: 'error' | 'warn' | 'info' | 'debug'
}

const LOG_BUFFER_MAX = 500
const logRows = ref<LogRow[]>([])
const logState = ref<'stopped' | 'connecting' | 'open'>('stopped')
const logFilter = ref('')
const logWarnOnly = ref(false)
let logEs: EventSource | null = null
let logSeq = 0

// tracing 行頭の ISO タイムスタンプ (統合タイムラインのソート基準)
const LOG_ISO_RE = /^(\d{4}-\d{2}-\d{2}T[0-9:.]+Z)/

// --- 統合タイムライン ---
// Rust ログ (SSE tail) + Rust イベントバス (SSE) + フロント in-app ログを
// 単一時系列にマージし、「どの層でイベントが消えたか」を 1 画面で追う

interface FrontLogEntry {
  at: number
  level: 'warn' | 'error'
  scope?: string
  message: string
}

interface UnifiedRow {
  key: string
  ts: number
  source: 'rust' | 'sse' | 'front'
  label: string
  text: string
  level: 'error' | 'warn' | 'info' | 'debug'
}

const timelineSources = ref({ rust: true, sse: true, front: true })
const frontRows = ref<FrontLogEntry[]>([])
let frontTimer: ReturnType<typeof setInterval> | null = null

// --- 見た目まわり (#977 UI 磨き) ---

/** SSE 流量スパークライン用の 1 秒 tick (バケット再計算の駆動) */
const nowTick = ref(Date.now())
let tickTimer: ReturnType<typeof setInterval> | null = null

const SPARK_BUCKETS = 30
const SPARK_BUCKET_MS = 2000

/** 直近 60 秒の到着数を 2 秒バケットに畳んだ正規化列 (0..1) */
const sparkBars = computed(() => {
  const now = nowTick.value
  const buckets = new Array(SPARK_BUCKETS).fill(0) as number[]
  for (const t of sseRecentTimes) {
    const idx = SPARK_BUCKETS - 1 - Math.floor((now - t) / SPARK_BUCKET_MS)
    if (idx >= 0 && idx < SPARK_BUCKETS) buckets[idx] = (buckets[idx] ?? 0) + 1
  }
  const max = Math.max(1, ...buckets)
  return buckets.map((n) => n / max)
})

/** イベント種別 → 安定した色相 (同じ種別は常に同じ色で追える) */
function typeColor(type: string): string {
  let h = 0
  for (let i = 0; i < type.length; i++) h = (h * 31 + type.charCodeAt(i)) % 360
  return `hsl(${h} 65% 62%)`
}

// VSCode 風ステータスバーのカウント (統合タイムラインの Rust + フロント分)
const timelineErrorCount = computed(() => {
  let n = 0
  for (const r of logRows.value) if (r.level === 'error') n++
  for (const e of frontRows.value) if (e.level === 'error') n++
  return n
})

const timelineWarnCount = computed(() => {
  let n = 0
  for (const r of logRows.value) if (r.level === 'warn') n++
  for (const e of frontRows.value) if (e.level === 'warn') n++
  return n
})

async function refreshFrontLogs() {
  try {
    const res = await fetch('/api/logs/recent')
    if (res.ok) {
      const data: unknown = await res.json()
      if (Array.isArray(data)) frontRows.value = data as FrontLogEntry[]
    }
  } catch {
    // アプリ再起動中など — 次の周期更新で回復する
  }
}

// SSE 行の開閉状態 (unifiedRows は computed で作り直されるため外に持つ)。
// バッファ落ちした行のキーが残るが、上限で丸ごと捨てて有界にする
const expandedUnified = ref<Set<string>>(new Set())

function toggleUnifiedRow(row: UnifiedRow) {
  if (row.source !== 'sse') return
  const next = new Set(expandedUnified.value)
  if (next.has(row.key)) next.delete(row.key)
  else {
    if (next.size > 50) next.clear()
    next.add(row.key)
  }
  expandedUnified.value = next
}

function prettyText(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}

const unifiedRows = computed<UnifiedRow[]>(() => {
  const q = logFilter.value.trim().toLowerCase()
  const warnOnly = logWarnOnly.value
  const src = timelineSources.value
  const rows: UnifiedRow[] = []
  if (src.rust) {
    for (const r of logRows.value)
      rows.push({
        key: `r${r.seq}`,
        ts: r.ts,
        source: 'rust',
        label: r.level.toUpperCase(),
        text: r.line,
        level: r.level,
      })
  }
  if (src.sse) {
    for (const r of sseRows.value)
      rows.push({
        key: `s${r.seq}`,
        ts: r.ts,
        source: 'sse',
        label: r.type,
        text: r.data,
        level: 'info',
      })
  }
  if (src.front) {
    for (const [i, e] of frontRows.value.entries()) {
      rows.push({
        key: `f${e.at}-${i}`,
        ts: e.at,
        source: 'front',
        label: e.level.toUpperCase(),
        text: (e.scope ? `[${e.scope}] ` : '') + e.message,
        level: e.level,
      })
    }
  }
  const filtered = rows.filter((r) => {
    if (warnOnly && r.level !== 'error' && r.level !== 'warn') return false
    return (
      !q ||
      r.text.toLowerCase().includes(q) ||
      r.label.toLowerCase().includes(q)
    )
  })
  filtered.sort((a, b) => b.ts - a.ts)
  return filtered.slice(0, LOG_BUFFER_MAX)
})

function detectLevel(line: string): LogRow['level'] {
  const m = line.match(/\b(ERROR|WARN|INFO|DEBUG|TRACE)\b/)
  const level = m?.[1]?.toLowerCase()
  if (level === 'error' || level === 'warn' || level === 'debug') return level
  return 'info'
}

function connectLogs() {
  stopLogs()
  logState.value = 'connecting'
  const es = new EventSource('/dev/logs')
  logEs = es
  es.onopen = () => {
    logState.value = 'open'
  }
  es.onmessage = (e) => {
    const iso = e.data.match(LOG_ISO_RE)?.[1]
    logRows.value.unshift({
      seq: ++logSeq,
      ts: iso ? Date.parse(iso) : Date.now(),
      line: e.data,
      level: detectLevel(e.data),
    })
    if (logRows.value.length > LOG_BUFFER_MAX)
      logRows.value.length = LOG_BUFFER_MAX
  }
  es.onerror = () => {
    // EventSource は自動再接続する
    logState.value = 'connecting'
  }
}

function stopLogs() {
  logEs?.close()
  logEs = null
  logState.value = 'stopped'
}

function clearLogs() {
  logRows.value = []
}

// --- キャッシュ観測 (#987) / Query Bridge トレース / Inspector 突き合わせ ---

interface CacheStat {
  name: string
  size: number
  limit: number
}

const caches = ref<CacheStat[]>([])

async function fetchCaches() {
  try {
    const res = await fetch('/api/perf/caches')
    if (res.ok) {
      const data: unknown = await res.json()
      if (Array.isArray(data)) caches.value = data as CacheStat[]
    }
  } catch {
    // アプリ未起動
  }
}

interface QbTraceRow {
  at: number
  type: string
  ms: number
  error: boolean
}

const qbTrace = ref<QbTraceRow[]>([])

async function fetchQbTrace() {
  try {
    const res = await fetch('/api/querybridge/trace')
    if (res.ok) {
      const data: unknown = await res.json()
      if (Array.isArray(data)) qbTrace.value = data as QbTraceRow[]
    }
  } catch {
    // アプリ未起動
  }
}

interface InspectorRecent {
  total: number
  counts: Record<string, number>
  oldestTs: number | null
}

const inspector = ref<InspectorRecent | null>(null)

async function fetchInspector() {
  try {
    const res = await fetch('/api/inspector/recent')
    if (res.ok) inspector.value = await res.json()
  } catch {
    // アプリ未起動
  }
}

onMounted(() => {
  document.title = 'NoteDeck Control'
  refreshOverview()
  statusTimer = setInterval(refreshStatus, 5000)
  connectSse()
  loadCapabilities()
  connectLogs()
  refreshFrontLogs()
  frontTimer = setInterval(refreshFrontLogs, 3000)
  // スパークラインの時間窓を進め、静かな期間も流量表示を減衰させる
  tickTimer = setInterval(() => {
    nowTick.value = Date.now()
    while (
      sseRecentTimes.length &&
      nowTick.value - (sseRecentTimes[0] ?? 0) > 60_000
    )
      sseRecentTimes.shift()
    sseRatePerMin.value = sseRecentTimes.length
  }, 1000)
})

onUnmounted(() => {
  document.title = 'NoteDeck'
  if (statusTimer) clearInterval(statusTimer)
  if (frontTimer) clearInterval(frontTimer)
  if (tickTimer) clearInterval(tickTimer)
  stopRuntimeTimer()
  stopSse()
  stopLogs()
})
</script>

<template>
  <div :class="$style.control">
    <div v-if="!appReachable" :class="$style.reconnectPill">
      <i class="ti ti-plug-x" /> {{ i18n.ts._devDashboard.appDisconnected }}
    </div>

    <div :class="$style.body">
      <!-- 本体のナビバー (DeckNavbar) と同じ見た目: 上部のアイコン + 状態、pill の項目、
           区切り線、下部の主ボタン、右端に突き出た開閉タブ -->
      <aside :class="[$style.sidebar, navCollapsed && $style.sidebarCollapsed]">
        <div :class="$style.navBody">
          <div :class="$style.navTop">
            <span :class="$style.instanceBtn">
              <img
                src="/favicon.svg"
                alt="NoteDeck"
                :class="[$style.instanceIcon, sseState === 'open' && $style.logoLive]"
              />
            </span>
            <span
              v-if="!navCollapsed"
              :class="[$style.topBtn, appReachable ? $style.topOnline : $style.topOffline]"
              :title="appReachable ? 'app: connected' : i18n.ts._devDashboard.appDisconnected"
            >
              <i :class="appReachable ? 'ti ti-wifi' : 'ti ti-wifi-off'" />
            </span>
            <span
              v-if="!navCollapsed"
              :class="[$style.topBtn, sseState === 'open' ? $style.topLive : $style.topIdle]"
              :title="`SSE: ${sseState === 'open' ? 'LIVE' : sseState}`"
            >
              <i :class="sseState === 'open' ? 'ti ti-bolt' : 'ti ti-bolt-off'" />
            </span>
          </div>
          <nav :class="$style.nav">
            <template v-for="(group, gi) in primaryGroups" :key="group.label">
              <div v-if="gi > 0" :class="$style.navDivider" />
              <div :class="$style.navSection" role="group" :aria-label="group.label">
                <button
                  v-for="item in group.items"
                  :key="item.id"
                  type="button"
                  :class="[
                    $style.navItem,
                    activeView === item.id && $style.navItemActive,
                  ]"
                  :title="item.label"
                  @click="selectView(item.id)"
                >
                  <i :class="item.icon" />
                  <span v-if="!navCollapsed" :class="$style.navLabel">{{ item.label }}</span>
                  <i
                    v-if="
                      item.id === 'heartbeat' &&
                      heartbeat?.config?.enabled &&
                      !navCollapsed
                    "
                    class="ti ti-heartbeat"
                    :class="[$style.beat, $style.navItemSuffix]"
                  />
                </button>
              </div>
            </template>
            <div :class="$style.navSection">
              <button
                type="button"
                :class="[
                  $style.navItem,
                  (moreAnchorY !== null || !PRIMARY_VIEWS.has(activeView)) && $style.navItemActive,
                ]"
                :title="i18n.ts._deckNavbar.more"
                :aria-expanded="moreAnchorY !== null"
                @click="toggleMore"
              >
                <i class="ti ti-grid-dots" />
                <span v-if="!navCollapsed" :class="$style.navLabel">{{ i18n.ts._deckNavbar.more }}</span>
              </button>
            </div>
          </nav>
          <div
            :class="[$style.navSection, $style.navBottom]"
            role="group"
            :aria-label="i18n.ts._devDashboard.resources"
          >
            <a
              :class="$style.postBtn"
              href="/api/docs"
              target="_blank"
              rel="noopener"
              :title="i18n.ts._devDashboard.apiDocs"
            >
              <i class="ti ti-book-2" />
              <span v-if="!navCollapsed" :class="$style.navLabel">{{ i18n.ts._devDashboard.apiDocs }}</span>
            </a>
            <button
              type="button"
              :class="[$style.navItem, $style.navAccount]"
              :title="`NoteDeck v${app?.version ?? '—'}`"
              @click="selectView('overview')"
            >
              <i class="ti ti-app-window" />
              <span v-if="!navCollapsed" :class="$style.navLabel">v{{ app?.version ?? '—' }}</span>
            </button>
          </div>
        </div>
        <div :class="$style.subButtons">
          <div :class="$style.subButton">
            <svg viewBox="0 0 16 64" :class="$style.subButtonShape" aria-hidden="true">
              <g transform="matrix(0.333333,0,0,0.222222,0.000895785,21.3333)">
                <path d="M47.488,7.995C47.79,10.11 47.943,12.266 47.943,14.429C47.997,26.989 47.997,84 47.997,84C47.997,84 44.018,118.246 23.997,133.5C-0.374,152.07 -0.003,192 -0.003,192L-0.003,-96C-0.003,-96 0.151,-56.216 23.997,-37.5C40.861,-24.265 46.043,-1.243 47.488,7.995Z" fill="currentColor" />
              </g>
            </svg>
            <button
              type="button"
              :class="$style.subButtonClickable"
              :title="navCollapsed ? i18n.ts._devDashboard.expandNav : i18n.ts._devDashboard.collapseNav"
              @click="toggleNav"
            >
              <i :class="navCollapsed ? 'ti ti-chevron-right' : 'ti ti-chevron-left'" />
            </button>
          </div>
        </div>
      </aside>

      <div
        v-if="moreAnchorY !== null"
        :class="$style.moreOverlay"
        @click.self="moreAnchorY = null"
        @keydown.esc="moreAnchorY = null"
      >
        <div
          class="_popup"
          :class="$style.morePopup"
          :style="{ top: `${moreAnchorY}px`, left: `${navCollapsed ? 88 : 258}px` }"
        >
          <div :class="$style.moreGrid">
            <button
              v-for="item in moreItems"
              :key="item.id"
              type="button"
              :class="[$style.moreItem, activeView === item.id && $style.moreItemActive]"
              @click="selectFromMore(item.id)"
            >
              <i :class="item.icon" />
              <span>{{ item.label }}</span>
            </button>
          </div>
        </div>
      </div>

      <main :class="$style.content">
        <section v-if="activeView === 'overview'" :class="$style.view">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-layout-columns" /> {{ i18n.ts._common.overview }}
              </h2>
              <p :class="$style.viewDesc">
                {{ i18n.ts._devDashboard.overviewDesc }}<template v-if="app?.version"> · v{{ app.version }}</template>
              </p>
            </div>
            <div :class="$style.viewActions">
              <button type="button" :class="$style.btn" @click="refreshOverview">
                <i class="ti ti-refresh" /> {{ i18n.ts._devDashboard.refresh }}
              </button>
            </div>
          </header>
          <div :class="$style.tiles">
            <button
              v-for="tile in overviewTiles"
              :key="tile.label"
              type="button"
              :class="$style.tile"
              @click="selectView(tile.view)"
            >
              <i :class="[tile.icon, $style.tileIcon]" />
              <span :class="[$style.statValue, tile.tone && $style[tile.tone]]">{{ tile.value }}<small v-if="tile.unit">{{ tile.unit }}</small></span>
              <span :class="$style.statLabel">{{ tile.label }}</span>
              <span v-if="tile.spark" :class="[$style.spark, $style.tileSpark]">
                <span
                  v-for="(h, si) in sparkBars"
                  :key="si"
                  :class="$style.sparkBar"
                  :style="{ height: `${Math.max(8, h * 100)}%` }"
                />
              </span>
            </button>
          </div>
          <div :class="$style.card">
            <p :class="$style.cardTitle">{{ i18n.tsx._devDashboard.deckColumns_plural({ count: columns.length }) }}</p>
            <div :class="$style.tableWrap">
              <table :class="$style.table">
                <thead>
                  <tr><th>type</th><th>id</th><th>account</th></tr>
                </thead>
                <tbody>
                  <tr v-for="col in columns" :key="col.id">
                    <td>{{ col.type }}</td>
                    <td :class="$style.mono">{{ col.id }}</td>
                    <td :class="$style.mono">{{ col.accountId ?? '(cross-account)' }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <div :class="$style.card">
            <p :class="$style.cardTitle">{{ i18n.ts._devDashboard.streams }}</p>
            <div v-if="streams.length" :class="$style.tableWrap">
              <table :class="$style.table">
                <thead>
                  <tr><th>account</th><th>state</th><th>since</th></tr>
                </thead>
                <tbody>
                  <tr v-for="st in streams" :key="st.accountId">
                    <td :class="$style.mono">{{ st.accountId }}</td>
                    <td
                      :class="[
                        $style.mono,
                        st.state === 'connected' ? $style.statusOk : $style.statusWarn,
                      ]"
                    >
                      <span :class="$style.stateCell">
                        <span :class="[$style.led, st.state === 'connected' && $style.ledOpen]" />
                        {{ st.state }}
                      </span>
                    </td>
                    <td :class="$style.mono">{{ relativeTime(st.since) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-else :class="$style.emptyBox">
              <i class="ti ti-plug" />
              {{ i18n.ts._devDashboard.noStreams }}
            </div>
          </div>
          <div :class="$style.card">
            <p :class="$style.cardTitle">{{ i18n.ts._devDashboard.rawData }}</p>
            <button
              type="button"
              :class="$style.summary"
              @click="showHealth = !showHealth"
            >
              <i :class="showHealth ? 'ti ti-chevron-down' : 'ti ti-chevron-right'" />
              /api/health
            </button>
            <CodeEditor
              v-if="showHealth && health"
              :model-value="health"
              :language="lang"
              read-only
              auto-height
            />
            <button type="button" :class="$style.summary" @click="toggleSpec">
              <i :class="showSpec ? 'ti ti-chevron-down' : 'ti ti-chevron-right'" />
              /api/openapi.json
            </button>
            <CodeEditor
              v-if="showSpec && spec"
              :model-value="spec"
              :language="lang"
              read-only
              max-height="48vh"
            />
          </div>
        </section>

        <section v-if="activeView === 'startup'" :class="$style.view">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-rocket" /> {{ i18n.ts._devDashboard.startup }}
              </h2>
              <p :class="$style.viewDesc">
                {{ i18n.ts._devDashboard.startupDesc }}
              </p>
            </div>
            <div :class="$style.viewActions">
              <button type="button" :class="$style.btn" @click="fetchStartup">
                <i class="ti ti-refresh" /> {{ i18n.ts._devDashboard.refresh }}
              </button>
            </div>
          </header>
          <template v-if="waterfall">
            <div :class="$style.statCards">
              <div :class="$style.statCard">
                <span :class="$style.statValue">{{ waterfall.totalMs }}<small>ms</small></span>
                <span :class="$style.statLabel">{{ i18n.ts._devDashboard.untilLastMark }}</span>
              </div>
              <div v-if="waterfall.prevTotalMs !== null" :class="$style.statCard">
                <span
                  :class="[
                    $style.statValue,
                    waterfall.totalMs - waterfall.prevTotalMs > DIFF_NOISE_MS && $style.statusWarn,
                  ]"
                >{{ fmtDiff(waterfall.totalMs - waterfall.prevTotalMs) }}</span>
                <span :class="$style.statLabel">{{ i18n.ts._devDashboard.vsPrevious }}</span>
              </div>
              <div :class="$style.statCard">
                <span :class="$style.statValue">{{ startupHistory?.current.webviewFixedCost ?? '—' }}<small>ms</small></span>
                <span :class="$style.statLabel">{{ i18n.ts._devDashboard.webviewFixedCost }}</span>
              </div>
            </div>
            <div :class="$style.card">
              <p :class="$style.cardTitle">{{ i18n.ts._devDashboard.waterfall }}</p>
              <div :class="$style.tableWrap">
                <table :class="$style.table">
                  <thead>
                    <tr>
                      <th>mark</th>
                      <th :class="$style.wfTrackCell" />
                      <th :class="$style.num">+Δ</th>
                      <th :class="$style.num">at</th>
                      <th :class="$style.num">{{ i18n.ts._devDashboard.vsPrevious }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="row in waterfall.phases" :key="row.name">
                      <td :class="$style.mono">{{ row.name === WEBVIEW_PHASE ? i18n.ts._devDashboard.webviewPhase : row.name }}</td>
                      <td :class="$style.wfTrackCell">
                        <span :class="$style.wfTrack">
                          <span
                            :class="[$style.wfSeg, row.deltaMs === wfHottest && $style.wfSegHot]"
                            :style="wfSpan(row.startMs, row.endMs)"
                          />
                        </span>
                      </td>
                      <td :class="[$style.mono, $style.num]">+{{ row.deltaMs }}ms</td>
                      <td :class="[$style.mono, $style.num]">{{ row.endMs }}ms</td>
                      <td
                        :class="[
                          $style.mono,
                          $style.num,
                          row.diffMs !== null && row.diffMs > DIFF_NOISE_MS && $style.statusWarn,
                          row.diffMs !== null && row.diffMs < -DIFF_NOISE_MS && $style.statusOk,
                        ]"
                      >{{ fmtDiff(row.diffMs) }}</td>
                    </tr>
                    <!-- 並行する処理の完了時刻。区間ではないので、同じ時間軸の上の「点」で出す -->
                    <tr v-if="waterfall.details.length > 0" :class="$style.groupRow">
                      <td colspan="5">{{ i18n.ts._devDashboard.startupDetails }}</td>
                    </tr>
                    <tr v-for="row in waterfall.details" :key="row.name">
                      <td :class="$style.mono">{{ row.name }}</td>
                      <td :class="$style.wfTrackCell">
                        <span :class="$style.wfTrack">
                          <span :class="$style.wfPoint" :style="{ left: wfSpan(row.atMs, row.atMs).left }" />
                        </span>
                      </td>
                      <td />
                      <td :class="[$style.mono, $style.num]">{{ row.atMs }}ms</td>
                      <td
                        :class="[
                          $style.mono,
                          $style.num,
                          row.diffMs !== null && row.diffMs > DIFF_NOISE_MS && $style.statusWarn,
                          row.diffMs !== null && row.diffMs < -DIFF_NOISE_MS && $style.statusOk,
                        ]"
                      >{{ fmtDiff(row.diffMs) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </template>
          <div v-else :class="$style.emptyBox">
            <i class="ti ti-rocket" />
            {{ i18n.ts._devDashboard.noStartupData }}
          </div>
        </section>

        <section v-if="activeView === 'runtime'" :class="$style.view">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-activity" /> {{ i18n.ts._devDashboard.runtime }}
              </h2>
              <p :class="$style.viewDesc">
                {{ i18n.ts._devDashboard.runtimeDesc }}
              </p>
            </div>
          </header>
          <div v-if="runtimeError" :class="$style.emptyBox">
            <i class="ti ti-alert-triangle" />
            {{ runtimeError }}
          </div>
          <template v-else-if="runtime">
            <div
              v-if="runtimeVerdict"
              :class="[$style.verdict, $style[`verdict-${runtimeVerdict.tone}`]]"
            >
              <i :class="runtimeVerdict.icon" />
              <span>{{ runtimeVerdict.text }}</span>
            </div>
            <div :class="$style.statCards">
              <div :class="$style.statCard">
                <span :class="$style.statValue">{{ runtime.frame.fps ?? '—' }}</span>
                <span :class="$style.statLabel">FPS</span>
              </div>
              <div :class="$style.statCard">
                <span :class="$style.statValue">{{ runtime.frame.frameBudgetMs.toFixed(1) }}<small>ms</small></span>
                <span :class="$style.statLabel">frame budget</span>
              </div>
              <div :class="$style.statCard">
                <span :class="$style.statValue">{{ runtime.adaptiveQuality.currentLevel }}<small>{{ runtime.adaptiveQuality.autoAdjustEnabled ? ' auto' : ' manual' }}</small></span>
                <span :class="$style.statLabel">quality</span>
              </div>
              <div :class="$style.statCard">
                <span
                  :class="[
                    $style.statValue,
                    runtime.streaming.overallHealth === 'offline'
                      ? $style.statusErr
                      : runtime.streaming.overallHealth === 'degraded' && $style.statusWarn,
                  ]"
                >{{ runtime.streaming.overallHealth }}</span>
                <span :class="$style.statLabel">
                  streams ·
                  {{ runtime.streaming.byState.connected }} connected /
                  {{ runtime.streaming.byState.reconnecting }} reconnecting /
                  {{ runtime.streaming.byState.disconnected }} disconnected
                </span>
              </div>
              <div :class="$style.statCard">
                <span :class="$style.statValue">{{ runtime.memory.images.uniqueCount }}<small> URL / {{ runtime.memory.images.elementCount }} img</small></span>
                <span :class="$style.statLabel">images</span>
              </div>
            </div>
            <div :class="$style.trendGrid">
              <DevTrendChart
                title="frame time"
                :series="[
                  { label: 'EMA', values: runtimeSeries((s) => s.frame.frameTimeEmaMs) },
                  { label: 'p95', values: runtimeSeries((s) => s.frame.p95FrameTimeMs) },
                ]"
                :refs="[
                  { value: runtime.frame.frameBudgetMs, label: 'budget', tone: 'warn' },
                  { value: runtime.frame.frameBudgetMs * 2, label: 'jank (2x)', tone: 'err' },
                ]"
                :slots="RUNTIME_SLOTS"
                :interval-ms="RUNTIME_INTERVAL_MS"
                :format="fmtMs1"
                :tone="frameTone(runtime.frame.frameTimeEmaMs)"
                :empty-label="i18n.ts._devDashboard.frameIdle"
              />
              <DevTrendChart
                title="FPS"
                :series="[{ label: 'fps', values: runtimeSeries((s) => s.frame.fps) }]"
                :slots="RUNTIME_SLOTS"
                :interval-ms="RUNTIME_INTERVAL_MS"
                :format="fmtInt"
                :empty-label="i18n.ts._devDashboard.frameIdle"
              />
              <DevTrendChart
                title="jank / s"
                :series="[{ label: 'jank', values: runtimeSeries((s) => s.frame.jankCount) }]"
                :refs="[
                  { value: runtime.frame.jankDowngradeThreshold, label: 'downgrade', tone: 'err' },
                ]"
                :slots="RUNTIME_SLOTS"
                :interval-ms="RUNTIME_INTERVAL_MS"
                :format="fmtInt"
                :tone="jankTone(runtime.frame.jankCount)"
                :empty-label="i18n.ts._devDashboard.frameIdle"
              />
              <DevTrendChart
                title="DOM elements"
                :series="[{ label: 'elements', values: runtimeSeries((s) => s.dom?.elementCount) }]"
                :slots="RUNTIME_SLOTS"
                :interval-ms="RUNTIME_INTERVAL_MS"
                :format="fmtInt"
              />
              <DevTrendChart
                :title="i18n.ts._devDashboard.imageMemory"
                :series="[{ label: 'decoded', values: runtimeSeries((s) => s.memory.images.estimatedDecodedBytes / MB) }]"
                :slots="RUNTIME_SLOTS"
                :interval-ms="RUNTIME_INTERVAL_MS"
                :format="fmtMb"
              />
              <!-- JS ヒープは Chromium 系 WebView だけ (WebKit では取れない) -->
              <DevTrendChart
                v-if="runtime.memory.jsHeap"
                title="JS heap"
                :series="[
                  { label: 'used', values: runtimeSeries((s) => (s.memory.jsHeap ? s.memory.jsHeap.usedBytes / MB : null)) },
                  { label: 'total', values: runtimeSeries((s) => (s.memory.jsHeap ? s.memory.jsHeap.totalBytes / MB : null)) },
                ]"
                :slots="RUNTIME_SLOTS"
                :interval-ms="RUNTIME_INTERVAL_MS"
                :format="fmtMb"
              />
            </div>
            <div :class="$style.trendGrid">
              <div v-if="fullestCaches.length > 0" :class="$style.card">
                <p :class="$style.cardTitle">{{ i18n.ts._devDashboard.fullestCaches }}</p>
                <div v-for="c in fullestCaches" :key="c.name" :class="$style.meterRow">
                  <span :class="[$style.mono, $style.meterName]">{{ c.name }}</span>
                  <span :class="$style.meter">
                    <span
                      :class="[$style.meterFill, c.ratio >= 1 && $style.meterFull]"
                      :style="meterWidth(c.ratio)"
                    />
                  </span>
                  <span :class="[$style.mono, $style.meterValue]">{{ c.size }}/{{ c.limit }}</span>
                </div>
              </div>
              <div v-if="media" :class="$style.card">
                <p :class="$style.cardTitle">{{ i18n.ts._devDashboard.navMedia }}</p>
                <div :class="$style.meterRow">
                  <span :class="[$style.mono, $style.meterName]">memory</span>
                  <span :class="$style.meter">
                    <span :class="$style.meterFill" :style="meterWidth(media.memBytes / media.memMaxBytes)" />
                  </span>
                  <span :class="[$style.mono, $style.meterValue]">{{ formatBytes(media.memBytes) }}/{{ formatBytes(media.memMaxBytes) }}</span>
                </div>
                <div :class="$style.meterRow">
                  <span :class="[$style.mono, $style.meterName]">disk</span>
                  <span :class="$style.meter">
                    <span :class="$style.meterFill" :style="meterWidth(media.diskBytes / media.diskMaxBytes)" />
                  </span>
                  <span :class="[$style.mono, $style.meterValue]">{{ formatBytes(media.diskBytes) }}/{{ formatBytes(media.diskMaxBytes) }}</span>
                </div>
                <div :class="$style.meterRow">
                  <span :class="[$style.mono, $style.meterName]">fetch slots</span>
                  <span :class="$style.meter">
                    <span :class="$style.meterFill" :style="meterWidth((media.fetchLimit - media.fetchAvailable) / media.fetchLimit)" />
                  </span>
                  <span :class="[$style.mono, $style.meterValue]">{{ media.fetchLimit - media.fetchAvailable }}/{{ media.fetchLimit }}</span>
                </div>
              </div>
            </div>
          </template>
          <div v-else :class="$style.emptyBox">
            <i class="ti ti-activity" />
            {{ i18n.ts._devDashboard.noRuntimeData }}
          </div>
        </section>

        <section v-if="activeView === 'heartbeat'" :class="$style.view">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-heartbeat" :class="heartbeat?.config?.enabled && $style.beat" />
                HEARTBEAT
              </h2>
              <p :class="$style.viewDesc">
                {{ i18n.ts._devDashboard.heartbeatDesc }}
              </p>
            </div>
          </header>
          <template v-if="heartbeat">
            <div :class="$style.statCards">
              <div :class="$style.statCard">
                <span
                  :class="[
                    $style.statValue,
                    heartbeat.mounted && heartbeat?.config?.enabled && $style.statusOk,
                  ]"
                >{{ heartbeat.mounted ? (heartbeat?.config?.enabled ? 'ON' : 'OFF') : '—' }}</span>
                <span :class="$style.statLabel">{{ heartbeat.running ? i18n.ts._devDashboard.daemonTickRunning : 'daemon' }}</span>
              </div>
              <div :class="$style.statCard">
                <span :class="$style.statValue">{{ relativeTime(heartbeat.lastTickAt) }}</span>
                <span :class="$style.statLabel">{{ heartbeat.lastTickSource ? i18n.tsx._devDashboard.lastTickWithSource({ source: heartbeat.lastTickSource }) : i18n.ts._devDashboard.lastTick }}</span>
              </div>
              <div :class="$style.statCard">
                <span
                  :class="[
                    $style.statValue,
                    heartbeat.consecutiveFailures > 0 && $style.statusWarn,
                  ]"
                >{{ heartbeat.consecutiveFailures }}</span>
                <span :class="$style.statLabel">{{ i18n.ts._devDashboard.consecutiveFailures }}</span>
              </div>
              <div :class="$style.statCard">
                <span :class="$style.statValue">{{ heartbeat.dailyCount }}<small>/{{ heartbeat?.config?.dailyMaxAiRuns }}</small></span>
                <span :class="$style.statLabel">{{ i18n.ts._devDashboard.aiRunsToday }}</span>
              </div>
            </div>
            <div :class="$style.card">
              <p :class="$style.cardTitle">{{ i18n.ts._devDashboard.configAndLastOutcome }}</p>
              <div :class="$style.tableWrap">
                <table :class="$style.table">
                  <tbody>
                    <tr>
                      <td>interval / target</td>
                      <td :class="$style.mono">{{ i18n.tsx._devDashboard.intervalAndTarget({ minutes: heartbeat?.config?.intervalMinutes ?? '', target: heartbeat?.config?.target ?? '' }) }}</td>
                    </tr>
                    <tr>
                      <td>{{ i18n.ts._devDashboard.lastOutcome }}</td>
                      <td :class="$style.mono">{{ heartbeat.lastOutcome ?? '—' }}</td>
                    </tr>
                    <!-- 巡回に使う AI (#1321)。表示用の断面だけで接続 id は来ない -->
                    <tr>
                      <td>{{ i18n.ts._devDashboard.heartbeatProvider }}</td>
                      <td :class="$style.mono">{{ heartbeat.provider ? `${heartbeat.provider.name} · ${heartbeat.provider.model}${heartbeat.provider.local ? ' · local' : ''}` : '—' }}</td>
                    </tr>
                    <tr v-if="heartbeat.waiting">
                      <td>{{ i18n.ts._devDashboard.heartbeatWaiting }}</td>
                      <td :class="$style.mono">{{ nativeField(heartbeat.waiting, 'message') }}</td>
                    </tr>
                    <tr v-if="heartbeat.usage">
                      <td>usage</td>
                      <td :class="$style.mono">{{ heartbeat.usage.inputTokens }} / ~{{ heartbeat.usage.estimatedInputTokens }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
            <div v-if="heartbeatFailures.length" :class="$style.card">
              <p :class="$style.cardTitle">{{ i18n.ts._devDashboard.recentFailures }}</p>
              <div :class="$style.tableWrap">
                <table :class="$style.table">
                  <thead>
                    <tr><th>time</th><th>source</th><th>message</th></tr>
                  </thead>
                  <tbody>
                    <tr v-for="(f, i) in heartbeatFailures" :key="`${f.at}-${i}`" :title="f.signature">
                      <td :class="$style.mono">{{ relativeTime(f.at) }}</td>
                      <td :class="$style.mono">{{ f.source }}</td>
                      <td :class="[$style.mono, $style.logError]">{{ f.message }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </template>
          <div v-else :class="$style.emptyBox">
            <i class="ti ti-heartbeat" />
            {{ i18n.ts._devDashboard.noHeartbeatState }}
          </div>
        </section>

        <section v-if="activeView === 'notemaid'" :class="$style.view">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-robot" /> notemaid
              </h2>
              <p :class="$style.viewDesc">
                {{ i18n.ts._devDashboard.notemaidDesc }}
              </p>
            </div>
            <div :class="$style.viewActions">
              <button type="button" :class="$style.btn" :disabled="notemaidLoading" @click="fetchNotemaid">
                <i class="ti ti-refresh" /> {{ i18n.ts._devDashboard.refresh }}
              </button>
            </div>
          </header>
          <template v-if="notemaid">
            <div :class="$style.statCards">
              <div :class="$style.statCard">
                <span :class="$style.statValue">{{ notemaid.mode }}</span>
                <span :class="$style.statLabel">mode</span>
              </div>
              <div v-if="notemaid.relay" :class="$style.statCard">
                <span
                  :class="[
                    $style.statValue,
                    notemaid.relay.connected ? $style.statusOk : $style.statusErr,
                  ]"
                >{{ notemaid.relay.connected ? 'connected' : 'down' }}</span>
                <span :class="$style.statLabel">relay</span>
              </div>
              <div v-if="notemaid.relay?.fingerprintMatch === false" :class="$style.statCard">
                <span :class="[$style.statValue, $style.statusWarn]">mismatch</span>
                <span :class="$style.statLabel">fingerprint</span>
              </div>
            </div>
            <div :class="$style.card">
              <div :class="$style.tableWrap">
                <table :class="$style.table">
                  <tbody>
                    <tr v-for="[k, v] in notemaidRows" :key="k">
                      <td :class="$style.mono">{{ k }}</td>
                      <td :class="$style.mono">{{ cell(v) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </template>
          <div v-else :class="$style.emptyBox">
            <i class="ti ti-robot" />
            {{ i18n.ts._devDashboard.noNotemaidState }}
          </div>
        </section>

        <section v-if="activeView === 'media'" :class="$style.view">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-photo" /> {{ i18n.ts._devDashboard.media }}
              </h2>
              <p :class="$style.viewDesc">
                {{ i18n.ts._devDashboard.mediaDesc }}
              </p>
            </div>
            <div :class="$style.viewActions">
              <button type="button" :class="$style.btn" @click="fetchMedia">
                <i class="ti ti-refresh" /> {{ i18n.ts._devDashboard.refresh }}
              </button>
            </div>
          </header>
          <template v-if="media">
            <div :class="$style.statCards">
              <div :class="$style.statCard">
                <span :class="$style.statValue">{{ formatBytes(media.memBytes) }}<small>/{{ formatBytes(media.memMaxBytes) }}</small></span>
                <span :class="$style.statLabel">memory · {{ media.memItems }}</span>
              </div>
              <div :class="$style.statCard">
                <span :class="$style.statValue">{{ formatBytes(media.diskBytes) }}<small>/{{ formatBytes(media.diskMaxBytes) }}</small></span>
                <span :class="$style.statLabel">disk · {{ media.diskFiles }}</span>
              </div>
              <div :class="$style.statCard">
                <span
                  :class="[$style.statValue, media.fetchAvailable === 0 && $style.statusWarn]"
                >{{ media.fetchLimit - media.fetchAvailable }}<small>/{{ media.fetchLimit }}</small></span>
                <span :class="$style.statLabel">{{ i18n.ts._devDashboard.fetchSlots }}</span>
              </div>
              <div :class="$style.statCard">
                <span :class="$style.statValue">{{ media.inflight }}</span>
                <span :class="$style.statLabel">in-flight</span>
              </div>
              <div :class="$style.statCard">
                <span :class="[$style.statValue, media.negativeEntries > 0 && $style.statusWarn]">{{ media.negativeEntries }}</span>
                <span :class="$style.statLabel">{{ i18n.ts._devDashboard.negativeCache }}</span>
              </div>
            </div>
            <div :class="$style.card">
              <p :class="$style.cardTitle">{{ i18n.tsx._devDashboard.breakerHosts({ threshold: media.breakerThreshold, seconds: Math.round(media.breakerDurationMs / 1000) }) }}</p>
              <div v-if="media.hosts.length" :class="$style.tableWrap">
                <table :class="$style.table">
                  <thead>
                    <tr><th>host</th><th>failures</th><th>breaker</th><th>429 throttle</th></tr>
                  </thead>
                  <tbody>
                    <tr v-for="h in media.hosts" :key="h.host">
                      <td :class="$style.mono">{{ h.host }}</td>
                      <td :class="[$style.mono, h.consecutiveFailures > 0 && $style.logWarn]">{{ h.consecutiveFailures }}</td>
                      <td :class="[$style.mono, h.trippedMsAgo !== null && $style.logError]">{{ h.trippedMsAgo !== null ? `tripped ${Math.round(h.trippedMsAgo / 1000)}s ago` : '—' }}</td>
                      <td :class="[$style.mono, h.throttledMs !== null && $style.logWarn]">{{ h.throttledMs !== null ? `${Math.ceil(h.throttledMs / 1000)}s` : '—' }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div v-else :class="$style.emptyBox">
                <i class="ti ti-circle-check" />
                {{ i18n.ts._devDashboard.noBreakerHosts }}
              </div>
            </div>
          </template>
          <div v-else :class="$style.emptyBox">
            <i class="ti ti-photo" />
            {{ i18n.ts._devDashboard.noMediaStats }}
          </div>
        </section>

        <section v-if="activeView === 'mcp'" :class="$style.view">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-plug-connected" /> MCP
              </h2>
              <p :class="$style.viewDesc">
                {{ i18n.tsx._devDashboard.mcpDesc_plural({ count: mcpTools.length }) }}
              </p>
            </div>
            <div :class="$style.viewActions">
              <button type="button" :class="$style.btn" @click="fetchMcpTools">
                <i class="ti ti-refresh" /> {{ i18n.ts._devDashboard.refresh }}
              </button>
            </div>
          </header>
          <div v-if="mcpError" :class="[$style.card, $style.logError]">{{ mcpError }}</div>
          <div v-if="mcpTools.length" :class="$style.card">
            <FormSelect v-model="mcpSelected" :class="$style.capSelect">
              <option value="" disabled>{{ i18n.ts._devDashboard.selectTool }}</option>
              <option v-for="t in mcpTools" :key="t.name" :value="t.name">{{ t.name }}</option>
            </FormSelect>
            <template v-if="mcpSelectedTool">
              <p :class="$style.capDesc">{{ mcpSelectedTool.description }}</p>
              <CodeEditor
                :model-value="JSON.stringify(mcpSelectedTool.inputSchema ?? {}, null, 2)"
                :language="lang"
                read-only
                auto-height
              />
            </template>
          </div>
          <div v-else-if="!mcpError" :class="$style.emptyBox">
            <i class="ti ti-plug-connected" />
            {{ i18n.ts._devDashboard.noMcpTools }}
          </div>
        </section>

        <section v-if="activeView === 'caches'" :class="$style.view">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-database" /> {{ i18n.ts._devDashboard.caches }}
              </h2>
              <p :class="$style.viewDesc">
                {{ i18n.ts._devDashboard.cachesDesc }}
              </p>
            </div>
            <div :class="$style.viewActions">
              <button type="button" :class="$style.btn" @click="fetchCaches">
                <i class="ti ti-refresh" /> {{ i18n.ts._devDashboard.refresh }}
              </button>
            </div>
          </header>
          <div v-if="caches.length" :class="$style.card">
            <div :class="$style.tableWrap">
              <table :class="$style.table">
                <thead>
                  <tr><th>name</th><th>size</th><th>limit</th><th>usage</th><th /></tr>
                </thead>
                <tbody>
                  <tr v-for="(c, i) in caches" :key="`${c.name}-${i}`">
                    <td :class="$style.mono">{{ c.name }}</td>
                    <td :class="$style.mono">{{ c.size }}</td>
                    <td :class="$style.mono">{{ c.limit }}</td>
                    <td :class="$style.mono">{{ Math.round((c.size / Math.max(1, c.limit)) * 100) }}%</td>
                    <td :class="$style.barCell">
                      <span
                        :class="[$style.bar, c.size / c.limit > 0.9 && $style.barHot]"
                        :style="{ width: `${Math.min(100, (c.size / Math.max(1, c.limit)) * 100)}%` }"
                      />
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <div v-else :class="$style.emptyBox">
            <i class="ti ti-database" />
            {{ i18n.ts._devDashboard.noCaches }}
          </div>
        </section>

        <section v-if="activeView === 'mfm'" :class="$style.view">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-text-caption" /> {{ i18n.ts._devMfm.title }}
              </h2>
              <p :class="$style.viewDesc">
                {{ i18n.ts._devMfm.desc }}
              </p>
            </div>
          </header>
          <DevMfmPreview />
        </section>
        <section v-if="activeView === 'qbtrace'" :class="$style.view">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-arrows-left-right" /> {{ i18n.ts._devDashboard.qbTrace }}
              </h2>
              <p :class="$style.viewDesc">
                {{ i18n.ts._devDashboard.qbTraceDesc }}
              </p>
            </div>
            <div :class="$style.viewActions">
              <button type="button" :class="$style.btn" @click="fetchQbTrace">
                <i class="ti ti-refresh" /> {{ i18n.ts._devDashboard.refresh }}
              </button>
            </div>
          </header>
          <div v-if="qbTrace.length" :class="$style.card">
            <div :class="$style.tableWrap">
              <table :class="$style.table">
                <thead>
                  <tr><th>time</th><th>type</th><th>ms</th></tr>
                </thead>
                <tbody>
                  <tr v-for="(t, i) in qbTrace" :key="`${t.at}-${i}`">
                    <td :class="$style.mono">{{ new Date(t.at).toLocaleTimeString(i18n.lang, { hour12: false }) }}</td>
                    <td :class="[$style.mono, t.error && $style.logError]">{{ t.type }}</td>
                    <td
                      :class="[
                        $style.mono,
                        t.ms >= 50 ? $style.logError : t.ms >= 10 ? $style.logWarn : '',
                      ]"
                    >{{ t.ms }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <div v-else :class="$style.emptyBox">
            <i class="ti ti-arrows-left-right" />
            {{ i18n.ts._devDashboard.noQbTrace }}
          </div>
        </section>

        <section v-if="activeView === 'inspector'" :class="$style.view">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-search" /> {{ i18n.ts._devDashboard.inspector }}
              </h2>
              <p :class="$style.viewDesc">
                {{ i18n.ts._devDashboard.inspectorDesc }}
              </p>
            </div>
            <div :class="$style.viewActions">
              <button type="button" :class="$style.btn" @click="fetchInspector">
                <i class="ti ti-refresh" /> {{ i18n.ts._devDashboard.refresh }}
              </button>
            </div>
          </header>
          <div :class="$style.inspectorCompare">
            <div :class="$style.card">
              <p :class="$style.cardTitle">{{ inspector?.total ? i18n.tsx._devDashboard.adapterLayerCount_plural({ count: inspector.total }) : i18n.ts._devDashboard.adapterLayer }}</p>
              <div v-if="inspector?.total" :class="$style.tableWrap">
                <table :class="$style.table">
                  <tbody>
                    <tr v-for="(n, kind) in inspector.counts" :key="kind">
                      <td :class="$style.mono">{{ kind }}</td>
                      <td :class="$style.mono">{{ n }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div v-else :class="$style.emptyBox">
                <i class="ti ti-plug" />
                {{ i18n.ts._devDashboard.bufferEmpty }}
              </div>
            </div>
            <div :class="$style.card">
              <p :class="$style.cardTitle">{{ i18n.tsx._devDashboard.sseEventBusCount_plural({ count: sseCount }) }}</p>
              <div v-if="sseTopTypes.length" :class="$style.tableWrap">
                <table :class="$style.table">
                  <tbody>
                    <tr v-for="[t, n] in sseTopTypes" :key="t">
                      <td :class="$style.mono" :style="{ color: typeColor(t) }">{{ t }}</td>
                      <td :class="$style.mono">{{ n }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div v-else :class="$style.emptyBox">
                <i class="ti ti-broadcast" />
                {{ i18n.ts._devDashboard.nothingReceived }}
              </div>
            </div>
          </div>
        </section>

        <section v-if="activeView === 'sse'" :class="[$style.view, $style.viewStream]">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-broadcast" /> {{ i18n.ts._devDashboard.sseEvents }}
                <span :class="[$style.sseBadge, sseState === 'open' && $style.sseOpen]">{{ sseState }}</span>
              </h2>
              <p :class="$style.viewDesc">
                {{ i18n.tsx._devDashboard.sseDesc({ count: sseCount, rate: sseRatePerMin }) }}
              </p>
            </div>
            <div :class="$style.viewActions">
              <span :class="$style.spark" :title="i18n.ts._devDashboard.last60sRate">
                <span
                  v-for="(h, i) in sparkBars"
                  :key="i"
                  :class="$style.sparkBar"
                  :style="{ height: `${Math.max(8, h * 100)}%`, opacity: h > 0 ? 1 : 0.25 }"
                />
              </span>
            </div>
          </header>
        <div :class="$style.sseControls">
          <input
            v-model="sseFilter"
            :class="$style.filterInput"
            :placeholder="i18n.ts._devDashboard.sseFilterPlaceholder"
            @keydown.enter="connectSse"
          />
          <button type="button" :class="$style.btn" @click="connectSse">{{ i18n.ts._devDashboard.applyReconnect }}</button>
          <button type="button" :class="$style.btn" @click="stopSse">{{ i18n.ts._devDashboard.stop }}</button>
          <button type="button" :class="$style.btn" @click="clearSse">{{ i18n.ts._common.clear }}</button>
          <button
            type="button"
            :class="$style.btn"
            :disabled="!sseRows.length"
            :title="i18n.ts._devDashboard.downloadJsonl"
            @click="exportSse"
          >
            <i class="ti ti-download" /> JSONL
          </button>
        </div>
        <div v-if="sseTopTypes.length" :class="$style.chipRow">
          <span :class="$style.rateChip">{{ sseRatePerMin }}/min</span>
          <button
            v-for="[t, n] in sseTopTypes"
            :key="t"
            type="button"
            :class="$style.typeChip"
            :style="{ color: typeColor(t) }"
            :title="i18n.ts._devDashboard.filterByType"
            @click="filterByType(t)"
          >
            {{ t }} ×{{ n }}
          </button>
        </div>
        <div :class="[$style.card, $style.cardStream]">
        <div :class="$style.sseList">
          <div
            v-for="row in sseRows"
            :key="row.seq"
            :class="[$style.sseRow, nowTick - row.ts < 1200 && $style.rowNew]"
          >
            <button
              type="button"
              :class="$style.sseRowHead"
              @click="toggleRow(row)"
            >
              <span :class="$style.sseTime">{{ row.time }}</span>
              <span :class="$style.sseType" :style="{ color: typeColor(row.type) }">{{ row.type }}</span>
              <code :class="$style.sseData">{{ row.data }}</code>
            </button>
            <CodeEditor
              v-if="row.expanded"
              :model-value="prettyData(row)"
              :language="lang"
              read-only
              auto-height
            />
          </div>
          <div v-if="!sseRows.length" :class="$style.emptyBox">
            <i class="ti ti-broadcast" />
            {{ i18n.ts._devDashboard.waitingForEvents }}
          </div>
        </div>
        </div>
      </section>

        <section v-if="activeView === 'caps'" :class="$style.view">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-bolt" /> Capabilities
              </h2>
              <p :class="$style.viewDesc">
                {{ i18n.tsx._devDashboard.capsDesc_plural({ count: capabilities.length }) }}
              </p>
            </div>
          </header>
          <div :class="$style.card">
            <p :class="$style.cardTitle">Capability</p>
            <FormSelect
              v-model="selectedCapId"
              :class="$style.capSelect"
              @change="onSelectCap"
            >
              <option value="" disabled>{{ i18n.ts._devDashboard.selectCapability }}</option>
              <optgroup
                v-for="[cat, caps] in capCategories"
                :key="cat"
                :label="cat"
              >
                <option v-for="c in caps" :key="c.id" :value="c.id">
                  {{ c.id }} — {{ c.label }}
                </option>
              </optgroup>
            </FormSelect>
            <template v-if="selectedCap">
              <p :class="$style.capDesc">
                {{ selectedCap.description || selectedCap.label }}
              </p>
              <p :class="$style.capMeta">
                <span
                  v-for="p in selectedCap.permissions"
                  :key="p"
                  :class="$style.permChip"
                >{{ p }}</span>
                <span
                  v-if="selectedCap.requiresConfirmation"
                  :class="$style.confirmChip"
                >{{ i18n.ts._devDashboard.requiresConfirmation }}</span>
              </p>
              <details v-if="Object.keys(selectedCap.params).length">
                <summary :class="$style.summary">{{ i18n.ts._devDashboard.paramsSchema }}</summary>
                <CodeEditor
                  :model-value="JSON.stringify(selectedCap.params, null, 2)"
                  :language="lang"
                  read-only
                  auto-height
                />
              </details>
            </template>
          </div>
          <div v-if="selectedCap" :class="$style.card">
            <p :class="$style.cardTitle">{{ i18n.ts._devDashboard.paramsAndRun }}</p>
            <CodeEditor v-model="capParams" :language="lang" auto-height />
            <div :class="$style.sseControls">
              <button
                type="button"
                :class="$style.btn"
                :disabled="capRunning"
                @click="executeCap"
              >
                <i class="ti ti-player-play" /> {{ capRunning ? i18n.ts._devDashboard.running : i18n.ts._common.run }}
              </button>
              <span
                v-if="capStatus !== null"
                :class="[
                  $style.capStatus,
                  capStatus < 300
                    ? $style.statusOk
                    : capStatus < 500
                      ? $style.statusWarn
                      : $style.statusErr,
                ]"
              >
                HTTP {{ capStatus }}
              </span>
            </div>
            <CodeEditor
              v-if="capResult"
              :model-value="capResult"
              :language="lang"
              read-only
              auto-height
            />
          </div>
          <div v-if="capHistory.length" :class="$style.card">
            <p :class="$style.cardTitle">{{ i18n.ts._devDashboard.runHistory }}</p>
            <div :class="$style.capHistory">
              <button
                v-for="h in capHistory"
                :key="h.seq"
                type="button"
                :class="$style.capHistoryRow"
                :title="i18n.ts._devDashboard.restoreResult"
                @click="restoreCapHistory(h)"
              >
                <span :class="$style.sseTime">{{ h.time }}</span>
                <span :class="[$style.mono, $style.capHistoryId]">{{ h.capId }}</span>
                <span
                  :class="[
                    $style.capStatus,
                    h.status !== null && h.status < 300
                      ? $style.statusOk
                      : h.status !== null && h.status < 500
                        ? $style.statusWarn
                        : $style.statusErr,
                  ]"
                >{{ h.status ?? 'ERR' }}</span>
              </button>
            </div>
          </div>
        </section>

        <section v-if="activeView === 'perms'" :class="$style.view">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-shield-lock" /> {{ i18n.ts._devDashboard.effectivePermissions }}
              </h2>
              <p :class="$style.viewDesc">
                {{ selectedCap ? i18n.tsx._devDashboard.permsDescSelected({ id: selectedCap.id }) : i18n.ts._devDashboard.permsDesc }}
              </p>
            </div>
            <div :class="$style.viewActions">
              <button type="button" :class="$style.btn" @click="fetchPerms">
                <i class="ti ti-refresh" /> {{ i18n.ts._devDashboard.refresh }}
              </button>
            </div>
          </header>
          <div v-if="perms" :class="[$style.card, $style.tableWrap]">
            <table :class="$style.table">
              <thead>
                <tr>
                  <th>permission</th>
                  <th v-for="p in PERM_PRINCIPALS" :key="p">{{ p }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="key in perms.keys"
                  :key="key"
                  :class="selectedCap?.permissions.includes(key) && $style.permRowRelevant"
                >
                  <td :class="$style.mono">{{ key }}</td>
                  <td
                    v-for="p in PERM_PRINCIPALS"
                    :key="p"
                    :class="perms.principals[p]?.[key] ? $style.permOk : $style.permNo"
                  >
                    {{ perms.principals[p]?.[key] ? '✓' : '–' }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section v-if="activeView === 'timeline'" :class="[$style.view, $style.viewStream]">
          <header :class="$style.viewHead">
            <div>
              <h2 :class="$style.viewTitle">
                <i class="ti ti-terminal-2" /> {{ i18n.ts._devDashboard.unifiedTimeline }}
                <span :class="[$style.sseBadge, logState === 'open' && $style.sseOpen]">rust: {{ logState }}</span>
              </h2>
              <p :class="$style.viewDesc">
                {{ i18n.ts._devDashboard.unifiedTimelineDesc }}
              </p>
            </div>
          </header>
        <div :class="$style.sseControls">
          <input
            v-model="logFilter"
            :class="$style.filterInput"
            :placeholder="i18n.ts._devDashboard.logFilterPlaceholder"
          />
          <button
            type="button"
            :class="[$style.btn, logWarnOnly && $style.btnActive]"
            :title="i18n.ts._devDashboard.warnOnly"
            @click="logWarnOnly = !logWarnOnly"
          >
            WARN+
          </button>
          <button type="button" :class="$style.btn" @click="connectLogs">{{ i18n.ts._devDashboard.reconnect }}</button>
          <button type="button" :class="$style.btn" @click="stopLogs">{{ i18n.ts._devDashboard.stop }}</button>
          <button type="button" :class="$style.btn" @click="clearLogs">{{ i18n.ts._common.clear }}</button>
        </div>
        <div :class="$style.chipRow">
          <label
            v-for="(label, key) in { rust: i18n.ts._devDashboard.rustLog, sse: 'SSE', front: i18n.ts._devDashboard.front }"
            :key="key"
            :class="$style.sourceToggle"
          >
            <input v-model="timelineSources[key]" type="checkbox" />
            {{ label }}
          </label>
        </div>
        <div :class="[$style.card, $style.cardStream]">
        <div :class="$style.sseList">
          <div
            v-for="row in unifiedRows"
            :key="row.key"
            :class="[
              $style.logLine,
              nowTick - row.ts < 1200 && $style.rowNew,
              row.level === 'error'
                ? $style.logError
                : row.level === 'warn'
                  ? $style.logWarn
                  : '',
            ]"
          >
            <!-- SSE 行はペイロードが長いのでデフォルト 1 行、クリックで展開 -->
            <button
              v-if="row.source === 'sse'"
              type="button"
              :class="$style.unifiedRowHead"
              @click="toggleUnifiedRow(row)"
            >
              <span :class="[$style.sourceBadge, $style.sourceSse]">{{ row.source }}</span>
              <span :class="$style.sseTime">{{ new Date(row.ts).toLocaleTimeString(i18n.lang, { hour12: false }) }}</span>
              <span :class="$style.sseType" :style="{ color: typeColor(row.label) }">{{ row.label }}</span>
              <span :class="$style.unifiedSseText">{{ row.text }}</span>
            </button>
            <template v-else>
              <span
                :class="[
                  $style.sourceBadge,
                  row.source === 'front' ? $style.sourceFront : $style.sourceRust,
                ]"
              >{{ row.source }}</span> <span :class="$style.sseTime">{{ new Date(row.ts).toLocaleTimeString(i18n.lang, { hour12: false }) }}</span> <span :class="$style.sseType">{{ row.label }}</span> {{ row.text }}
            </template>
            <CodeEditor
              v-if="row.source === 'sse' && expandedUnified.has(row.key)"
              :model-value="prettyText(row.text)"
              :language="lang"
              read-only
              auto-height
            />
          </div>
          <p v-if="!unifiedRows.length" :class="$style.sseEmpty">
            {{ i18n.ts._devDashboard.waitingForLogs }}
          </p>
        </div>
        </div>
      </section>
      </main>
    </div>

  </div>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
.control {
  position: relative;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--nd-bg);
  color: var(--nd-fg);
  overflow: hidden;
}

.body {
  flex: 1;
  min-height: 0;
  display: flex;
}

/* サイドバーは本体のナビバー (DeckNavbar.vue) の寸法と色をそのまま写す:
   境界線なしの面、80px の上部、左右 16px インセットの pill、0.5px の区切り線、
   グラデーションの主ボタン、右端に突き出た開閉タブ */
.sidebar {
  --nav-surface: color-mix(in srgb, var(--nd-navBg) 50%, var(--nd-deckBg));

  position: relative;
  z-index: 1;
  flex: 0 0 250px;
  display: flex;
  background: var(--nav-surface);
}

.navBody {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}

.navTop {
  flex-shrink: 0;
  display: flex;
  height: 80px;
  padding-left: 6px;
}

.instanceBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 1;
}

.instanceIcon {
  width: 38px;
  aspect-ratio: 1;
  border-radius: var(--nd-radius-md);
  user-select: none;
  transition: filter var(--nd-duration-slow) ease-out;
}

/* 本体では オフライン / リアルタイム の切替が並ぶ位置。ここではアプリと SSE の接続状態 */
.topBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 1;
  color: var(--nd-navFg, var(--nd-fg));

  i {
    font-size: 20px;
  }
}

.topOnline {
  color: var(--nd-accentText);
}

.topOffline {
  color: var(--nd-error);
}

.topLive {
  color: var(--nd-warn);
}

.topIdle {
  color: var(--nd-modePolling);
}

.nav {
  flex: 1;
  min-height: 0;
  overflow: hidden auto;
}

.navSection {
  display: flex;
  flex-direction: column;
  padding: 0 16px;
}

.navBottom {
  flex-shrink: 0;
  padding-top: 20px;
  padding-bottom: 20px;
}

.navDivider {
  height: 0;
  border-top: solid 0.5px var(--nd-divider);
  margin: 16px;
}

.navLabel {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.navItem {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 0 12px;
  line-height: 2.85rem;
  border: none;
  border-radius: var(--nd-radius-full);
  background: none;
  color: var(--nd-navFg, var(--nd-fg));
  font-size: var(--nd-font-body);
  white-space: nowrap;
  text-align: left;
  text-decoration: none;
  cursor: pointer;
  transition: background var(--nd-duration-base), color var(--nd-duration-base);

  i {
    flex-shrink: 0;
    width: 32px;
    font-size: 22px;
    text-align: center;
    opacity: 0.7;
  }

  /* hover / 選択中はアクセント色 + accentedBg の pill (本体と同じ) */
  &:hover {
    background: var(--nd-accentedBg);
    color: var(--nd-accentText);

    i {
      opacity: 1;
    }
  }

  &:focus-visible {
    @include nd-focus-ring-inset;
  }
}

.navItemActive {
  background: var(--nd-accentedBg);
  color: var(--nd-accentText);

  i {
    opacity: 1;
  }
}

.navItemSuffix {
  margin-left: auto;
  width: auto;
}

/* 本体の「ノート」ボタンと同じ主ボタン (高さ 40px の pill) */
.postBtn {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 40px;
  padding: 0 12px;
  box-sizing: border-box;
  border-radius: var(--nd-radius-full);
  background: linear-gradient(90deg, var(--nd-buttonGradateA, var(--nd-accent)), var(--nd-buttonGradateB, var(--nd-accentDarken)));
  color: var(--nd-fgOnAccent);
  font-weight: var(--nd-weight-bold);
  font-size: var(--nd-font-body);
  white-space: nowrap;
  text-decoration: none;
  transition: transform var(--nd-duration-fast) var(--nd-ease-spring);

  &:hover {
    transform: scale(1.03);
    box-shadow: 0 4px 12px color-mix(in srgb, var(--nd-accent) 40%, transparent);
  }

  &:active {
    transform: scale(var(--nd-active-scale));
  }

  &:focus-visible {
    @include nd-focus-ring;
  }

  i {
    flex-shrink: 0;
    width: 32px;
    font-size: var(--nd-font-2xl);
    text-align: center;
  }
}

/* 本体のアカウントボタンの位置 (主ボタンから 20px 離れて最下部) */
.navAccount {
  margin-top: 20px;
}

/* 右端に突き出た開閉タブ */
.subButtons {
  --sub-button-width: 20px;

  position: absolute;
  right: 0;
  bottom: 80px;
  translate: 100% 0;
  z-index: 11;
}

.subButton {
  display: block;
  position: relative;
  width: var(--sub-button-width);
  height: 50px;
  align-content: center;
}

.subButtonShape {
  position: absolute;
  z-index: 0;
  top: 0;
  bottom: 0;
  left: 0;
  margin: auto;
  width: var(--sub-button-width);
  height: calc(var(--sub-button-width) * 4);
  pointer-events: none;
  color: var(--nav-surface);
}

.subButtonClickable {
  position: absolute;
  z-index: 1;
  display: block;
  width: 24px;
  height: 42px;
  top: 0;
  bottom: 0;
  left: -4px;
  margin: auto;
  padding: 0;
  border: none;
  background: none;
  font-size: 13px;
  color: var(--nd-navFg, var(--nd-fg));
  cursor: pointer;

  i {
    margin-left: -4px;
    opacity: 0.7;
    transition: opacity var(--nd-duration-base);
  }

  &:hover i {
    opacity: 1;
  }

  &:focus-visible {
    @include nd-focus-ring-inset;
  }
}

/* 「もっと」のランチャー: 本体の DeckLaunchPad と同じ 100px のマス目 */
.moreOverlay {
  position: fixed;
  inset: 0;
  z-index: 20;
}

.morePopup {
  position: fixed;
  width: min(460px, calc(100vw - 280px));
  max-height: calc(100vh - 32px);
  padding: 24px;
  box-sizing: border-box;
  color: var(--nd-fg);
  /* 下のグラフや表が透けると読めないので、ここは不透明な面にする */
  background: var(--nd-panel);
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-sheet);
  overflow: auto;
  transform: translateY(-50%);
  transform-origin: left center;
  animation: kf-more-in var(--nd-duration-medium) var(--nd-ease-menu);
}

@keyframes kf-more-in {
  from {
    opacity: 0;
    transform: translateY(-50%) scale(0.85);
  }
}

.moreGrid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(100px, 1fr));
}

.moreItem {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100px;
  padding: 10px 4px;
  border: none;
  border-radius: var(--nd-radius-lg);
  background: none;
  color: var(--nd-fg);
  cursor: pointer;
  transition: background var(--nd-duration-fast), color var(--nd-duration-fast);

  &:hover {
    background: var(--nd-accentedBg);
    color: var(--nd-accentText);
  }

  &:focus-visible {
    @include nd-focus-ring-inset;
  }

  i {
    font-size: 24px;
    height: 24px;
    line-height: 1;
  }

  span {
    margin-top: 12px;
    font-size: var(--nd-font-sm);
    line-height: 1.5em;
    text-align: center;
    text-wrap: balance;
  }
}

.moreItemActive {
  color: var(--nd-accentText);
}

/* アイコンのみ。寸法は本体の折りたたみ (幅 80px、52px の円) に合わせる */
.sidebarCollapsed {
  flex-basis: 80px;

  .navBody {
    overflow: visible;
  }

  .navTop {
    height: auto;
    padding: 20px 0;
    justify-content: center;
  }

  .instanceIcon {
    width: 30px;
  }

  .navSection {
    padding: 0;
    align-items: center;
  }

  .navItem,
  .postBtn {
    justify-content: center;
    padding: 0;
    width: 52px;
    height: 52px;
    margin: 0 auto;
    border-radius: 50%;

    i {
      width: auto;
      font-size: 22px;
    }
  }

  .navAccount {
    margin-top: 20px;
  }

  .navDivider {
    width: calc(100% - 32px);
    margin: 8px auto;
  }
}

.content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  /* 全角はアプリ既定スタックのうち最も一般的なもの (mac=Hiragino Sans /
     Win=BIZ UDGothic) を明示。等幅データは --nd-font-mono のまま */
  font-family: 'Hiragino Sans', 'BIZ UDGothic', 'Segoe UI', sans-serif;
  font-size: 14px;
  /* 計器盤らしさ: 上からのアクセント色の薄い光と、細かい点の格子 */
  background:
    radial-gradient(
      ellipse 900px 320px at 30% -80px,
      color-mix(in srgb, var(--nd-accent) 9%, transparent),
      transparent
    ),
    radial-gradient(
      circle at 1px 1px,
      color-mix(in srgb, var(--nd-fg) 7%, transparent) 1px,
      transparent 0
    )
    0 0 / 22px 22px,
    var(--nd-bg);
}

.view {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px 22px;
  overflow-y: auto;
  animation: viewIn var(--nd-duration-base) var(--nd-ease-pop);
}

/* ビュー切替の合図 (機能的アニメ: 「切り替わった」を伝える) */
@keyframes viewIn {
  from {
    opacity: 0;
    transform: translateY(2px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

/* ストリーム系ビューは内側のリストが唯一のスクロール面 */
.viewStream {
  overflow: hidden;
}

/* --- ビュー共通プリミティブ --- */

.viewHead {
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.viewTitle {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 1.3rem;
  font-weight: var(--nd-weight-bold);
  letter-spacing: -0.01em;
  color: var(--nd-fgHighlighted);

  /* アイコンは本体のナビ項目と同じアクセントの面に載せる */
  i {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: var(--nd-radius-md);
    background: var(--nd-accentedBg);
    color: var(--nd-accentText);
    font-size: 1.25rem;
  }
}

.viewDesc {
  margin-top: 6px;
  max-width: 80ch;
  line-height: 1.5;
  font-size: 0.8rem;
  opacity: 0.6;
}

.viewActions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.card {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius);
  background:
    linear-gradient(var(--nd-panelHighlight), transparent 42px),
    var(--nd-panel);
  transition: border-color var(--nd-duration-base) ease-out;

  &:hover {
    border-color: color-mix(in srgb, var(--nd-accent) 20%, var(--nd-divider));
  }
}

/* ストリームリストをカードとして包む版 (flex で残り高さを占有) */
.cardStream {
  flex: 1;
  min-height: 0;
  padding: 0;
  overflow: hidden;
}

.cardTitle {
  font-size: 0.78rem;
  font-weight: var(--nd-weight-bold);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  opacity: 0.55;
  user-select: none;
}

.emptyBox {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 36px 16px;
  opacity: 0.5;
  font-size: 0.85rem;

  i {
    font-size: 1.8rem;
    opacity: 0.7;
  }
}

/* 切断時のアンバーピル (OpenClaw の "Gateway connection lost" の意匠) */
.reconnectPill {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 10;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 14px;
  border-radius: var(--nd-radius-full);
  background: var(--nd-warn);
  color: #1a1a1a;
  font-size: 0.78rem;
  font-weight: var(--nd-weight-bold);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
}

.statCards {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  flex: none;
}

.statCard {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 112px;
  padding: 12px 16px 10px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius);
  background:
    linear-gradient(var(--nd-panelHighlight), transparent 42px),
    var(--nd-panel);
  overflow: hidden;

  /* 上辺のアクセントの細い光 */
  &::before {
    content: '';
    position: absolute;
    inset: 0 0 auto;
    height: 2px;
    background: linear-gradient(90deg, var(--nd-accent), transparent 70%);
    opacity: 0.55;
  }
}

/* 概要のタイル: 値 + 行き先。押すとそのビューへ飛ぶ */
.tiles {
  flex: none;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 12px;
}

.tile {
  @extend .statCard;

  padding-right: 44px;
  color: var(--nd-fg);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    transform var(--nd-duration-fast) var(--nd-ease-spring),
    border-color var(--nd-duration-base) ease-out;

  &:hover {
    transform: translateY(-2px);
    border-color: color-mix(in srgb, var(--nd-accent) 45%, var(--nd-divider));

    .tileIcon {
      opacity: 1;
    }
  }

  &:focus-visible {
    @include nd-focus-ring;
  }
}

.tileIcon {
  position: absolute;
  top: 12px;
  right: 14px;
  font-size: 1.25rem;
  color: var(--nd-accentText);
  opacity: 0.6;
  transition: opacity var(--nd-duration-base);
}

.tileSpark {
  position: absolute;
  right: 14px;
  bottom: 12px;
  height: 18px;
  margin: 0;
}

.stateCell {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

/* 表の中の小見出し行 (起動計測の「内訳」) */
.groupRow td {
  padding-top: 14px;
  font-size: 0.72rem;
  font-weight: var(--nd-weight-bold);
  letter-spacing: 0.04em;
  opacity: 0.55;
}

.statValue {
  font-family: var(--nd-font-mono);
  font-size: 1.5rem;
  line-height: 1.2;
  font-weight: var(--nd-weight-bold);
  font-variant-numeric: tabular-nums;
  color: var(--nd-fgHighlighted);

  small {
    font-size: 0.72rem;
    font-weight: var(--nd-weight-regular);
    opacity: 0.6;
    margin-left: 1px;
  }
}

.statLabel {
  font-size: 0.7rem;
  opacity: 0.6;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.logoLive {
  filter: drop-shadow(0 0 8px color-mix(in srgb, var(--nd-accent) 55%, transparent));
}

.led {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--nd-fg);
  opacity: 0.3;
  flex: none;
  transition: background var(--nd-duration-base) ease-out;
}

.ledOpen {
  background: var(--nd-success);
  opacity: 1;
  animation: ledPulse 2s ease-out infinite;
}

@keyframes ledPulse {
  0%,
  100% {
    box-shadow: 0 0 2px var(--nd-success);
  }
  50% {
    box-shadow: 0 0 8px var(--nd-success);
  }
}

.panelTitle {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 0.95rem;
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fgHighlighted);
}

.panelIcon {
  color: var(--nd-accentText);
  font-size: 1rem;
}

.spark {
  display: flex;
  align-items: flex-end;
  gap: 1px;
  height: 16px;
  margin-left: auto;
  flex: none;
}

.sparkBar {
  width: 3px;
  border-radius: 1px;
  background: var(--nd-accent);
  transition: height var(--nd-duration-slow) ease-out;
}

.tableWrap {
  overflow-x: auto;
}

.table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.86rem;

  th,
  td {
    padding: 6px 10px;
    text-align: left;
    border-bottom: 1px solid var(--nd-divider);
    white-space: nowrap;
  }

  th {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--nd-panel);
    font-size: 0.72rem;
    font-weight: var(--nd-weight-bold);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    opacity: 0.55;
  }

  tbody tr {
    transition: background var(--nd-duration-base) ease-out;

    &:last-child td {
      border-bottom: none;
    }

    &:hover {
      background: var(--nd-panelHighlight);
    }
  }
}

.mono {
  font-family: var(--nd-font-mono);
  font-size: 0.75rem;
}

.summary {
  @include nd-interactive;
  display: flex;
  align-items: center;
  gap: 4px;
  align-self: flex-start;
  border: none;
  background: none;
  color: var(--nd-fg);
  cursor: pointer;
  font-size: 0.86rem;
  opacity: 0.7;

  &:hover {
    opacity: 1;
  }
}

.sseBadge {
  font-size: 0.7rem;
  font-weight: var(--nd-weight-bold);
  padding: 2px 8px;
  border-radius: var(--nd-radius-full);
  background: var(--nd-buttonBg);
  opacity: 0.8;
}

.sseOpen {
  background: var(--nd-success);
  color: #fff;
  opacity: 1;
}

.sseCount {
  font-size: 0.75rem;
  font-weight: var(--nd-weight-regular);
  opacity: 0.5;
  font-variant-numeric: tabular-nums;
}

.sseControls {
  display: flex;
  gap: 8px;
  flex: none;
}

.filterInput {
  flex: 1;
  min-width: 0;
  padding: 6px 10px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-md);
  background: var(--nd-bg);
  color: var(--nd-fg);
  font-family: var(--nd-font-mono);
  font-size: 0.8rem;
  transition: border-color var(--nd-duration-base) ease-out;

  &:focus-visible {
    outline: none;
    border-color: var(--nd-focusRing);
  }
}

.btn {
  padding: 6px 12px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius-md);
  background: var(--nd-buttonBg);
  color: var(--nd-fg);
  font-size: 0.8rem;
  cursor: pointer;
  transition:
    background var(--nd-duration-base) ease-out,
    border-color 150ms ease-out;

  &:hover {
    background: var(--nd-buttonHoverBg, var(--nd-buttonBg));
    border-color: color-mix(in srgb, var(--nd-accent) 35%, var(--nd-divider));
  }

  &:focus-visible {
    @include nd-focus-ring;
  }

  &:disabled {
    opacity: var(--nd-disabled-opacity);
    cursor: default;
  }
}

.sseList {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

/* 新着ハイライト: 到着 1 秒間だけ着色し transition で退色する。
   CSS animation だと行挿入のたびに既存行でも再始動してしまうため、
   recency クラス + transition で表現する */
.rowNew {
  background: var(--nd-accentedBg);
}

.sseRow {
  border-bottom: 1px solid var(--nd-divider);
  transition: background var(--nd-duration-slow) ease-out;
}

.sseRowHead {
  @include nd-interactive;
  display: flex;
  align-items: baseline;
  gap: 10px;
  width: 100%;
  padding: 4px 6px;
  border: none;
  background: none;
  color: var(--nd-fg);
  text-align: left;
  cursor: pointer;

  &:hover {
    background: var(--nd-buttonBg);
  }
}

.sseTime {
  font-family: var(--nd-font-mono);
  font-size: 0.72rem;
  opacity: 0.5;
  flex: none;
}

.sseType {
  font-family: var(--nd-font-mono);
  font-size: 0.75rem;
  font-weight: var(--nd-weight-bold);
  color: var(--nd-accentText);
  flex: none;
}

.sseData {
  font-family: var(--nd-font-mono);
  font-size: 0.72rem;
  opacity: 0.75;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sseEmpty {
  padding: 24px;
  text-align: center;
  font-size: 0.85rem;
  opacity: 0.5;
}

.capSelect select {
  font-family: var(--nd-font-mono);
  font-size: 0.8rem;
}

.capDesc {
  font-size: 0.86rem;
  opacity: 0.75;
}

.capMeta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.permChip {
  padding: 2px 8px;
  border-radius: var(--nd-radius-full);
  background: var(--nd-buttonBg);
  font-family: var(--nd-font-mono);
  font-size: 0.7rem;
}

.confirmChip {
  padding: 2px 8px;
  border-radius: var(--nd-radius-full);
  background: var(--nd-warn);
  color: #fff;
  font-size: 0.7rem;
}

.capStatus {
  align-self: center;
  font-family: var(--nd-font-mono);
  font-size: 0.8rem;
  opacity: 0.7;
}

.logLine {
  padding: 1px 6px;
  font-family: var(--nd-font-mono);
  font-size: 0.72rem;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
  border-bottom: 1px solid var(--nd-divider);
  transition: background var(--nd-duration-slow) ease-out;
}

.logError {
  color: #f66;
}

.logWarn {
  color: #da3;
}

.permOk {
  color: var(--nd-success);
}

.permNo {
  opacity: 0.35;
}

.permRowRelevant {
  background: color-mix(in srgb, var(--nd-accent) 12%, transparent);
}

.btnActive {
  background: var(--nd-accent);
  color: #fff;
  border-color: var(--nd-accent);
}

.chipRow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  flex: none;
}

.rateChip {
  font-family: var(--nd-font-mono);
  font-size: 0.7rem;
  opacity: 0.5;
  font-variant-numeric: tabular-nums;
}

.typeChip {
  @include nd-interactive;
  padding: 2px 8px;
  border: none;
  border-radius: var(--nd-radius-full);
  background: var(--nd-buttonBg);
  color: var(--nd-accentText);
  font-family: var(--nd-font-mono);
  font-size: 0.7rem;
  cursor: pointer;

  &:hover {
    background: var(--nd-buttonHoverBg, var(--nd-buttonBg));
  }
}

.capHistory {
  display: flex;
  flex-direction: column;
  flex: none;
  max-height: 130px;
  overflow-y: auto;
  border-top: 1px solid var(--nd-divider);
}

.capHistoryRow {
  @include nd-interactive;
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 2px 6px;
  border: none;
  background: none;
  color: var(--nd-fg);
  text-align: left;
  font-size: 0.75rem;
  cursor: pointer;

  &:hover {
    background: var(--nd-buttonBg);
  }
}

.capHistoryId {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.unifiedRowHead {
  display: flex;
  align-items: baseline;
  gap: 6px;
  width: 100%;
  padding: 0;
  border: none;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.unifiedSseText {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.75;
}

.sourceToggle {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 0.75rem;
  opacity: 0.8;
  cursor: pointer;
  user-select: none;
}

.sourceBadge {
  display: inline-block;
  min-width: 40px;
  text-align: center;
  padding: 0 6px;
  border-radius: var(--nd-radius-full);
  font-size: 0.65rem;
  font-weight: var(--nd-weight-bold);
}

.sourceRust {
  background: var(--nd-buttonBg);
  opacity: 0.8;
}

.sourceSse {
  background: color-mix(in srgb, var(--nd-accent) 25%, transparent);
  color: var(--nd-accentText);
}

.sourceFront {
  background: color-mix(in srgb, #4a9eda 25%, transparent);
  color: #4a9eda;
}

.inspectorCompare {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  flex: none;
  max-height: 40%;
  overflow-y: auto;
}

.barCell {
  width: 30%;
  min-width: 60px;
}

.bar {
  display: block;
  height: 6px;
  min-width: 2px;
  border-radius: var(--nd-radius-xs);
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--nd-accent) 55%, transparent),
    var(--nd-accent)
  );
  transition: width var(--nd-duration-slow) ease-out;
}

// 起動計測のウォーターフォール: 行ごとに同じ時間軸 (プロセス起動 → 最後の点) を持つ
.wfTrackCell {
  width: 45%;
  min-width: 120px;
}

.wfTrack {
  position: relative;
  display: block;
  height: 8px;
  border-radius: var(--nd-radius-xs);
  background: color-mix(in srgb, var(--nd-divider) 60%, transparent);
}

.wfSeg {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: var(--nd-radius-xs);
  background: var(--nd-accent);
  opacity: 0.6;
}

.wfSegHot {
  opacity: 1;
}

.wfPoint {
  position: absolute;
  top: -2px;
  bottom: -2px;
  width: 2px;
  background: var(--nd-accent);
}

.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

// 実行時の計測: いまの状態の一言
.verdict {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border: 1px solid var(--nd-divider);
  border-radius: var(--nd-radius);
  background: var(--nd-panel);
  font-size: 0.85rem;

  > i {
    font-size: 1.1rem;
  }
}

.verdict-ok > i {
  color: var(--nd-success);
}

.verdict-warn > i {
  color: var(--nd-warn);
}

.verdict-err > i {
  color: var(--nd-error);
}

.trendGrid {
  flex: none;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 12px;
}

// 充填率のメーター (上限に対する現在量)
.meterRow {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 0.72rem;
}

.meterName {
  flex: 0 0 40%;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meter {
  flex: 1;
  height: 6px;
  border-radius: var(--nd-radius-xs);
  background: color-mix(in srgb, var(--nd-divider) 60%, transparent);
  overflow: hidden;
}

.meterFill {
  display: block;
  height: 100%;
  background: var(--nd-accent);
  transform-origin: left;
  transition: transform var(--nd-duration-slow) ease-out;
}

.meterFull {
  background: var(--nd-warn);
}

.meterValue {
  flex: none;
  min-width: 84px;
  text-align: right;
  font-variant-numeric: tabular-nums;
  opacity: 0.75;
}

.barHot {
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--nd-warn) 55%, transparent),
    var(--nd-warn)
  );
}

.statusOk {
  color: var(--nd-success);
}

.statusWarn {
  color: var(--nd-warn);
}

.statusErr {
  color: var(--nd-error);
}

/* HEARTBEAT 有効時の鼓動。ハートのアイコンなので心拍 lub-dub のまま (ロゴは根元から伸びる別の動き) */
.beat {
  display: inline-block;
  color: var(--nd-accentText);
  animation: kf-beat 1.4s cubic-bezier(0.4, 0, 0.2, 1) infinite;
  transform-origin: center;
}

@keyframes kf-beat {
  0%,
  55%,
  100% {
    transform: scale(1);
  }
  10% {
    transform: scale(1.25);
  }
  22% {
    transform: scale(1);
  }
  32% {
    transform: scale(1.12);
  }
  44% {
    transform: scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .ledOpen,
  .beat {
    animation: none;
  }

  .sseRow,
  .logLine {
    transition: none;
  }

  .sparkBar,
  .bar,
  .instanceIcon,
  .navItem,
  .btn,
  .filterInput {
    transition: none;
  }
}
</style>
