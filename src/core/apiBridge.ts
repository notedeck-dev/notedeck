import { emit } from '@tauri-apps/api/event'
import { events } from '@/bindings'
import { readMetricsSnapshot } from '@/capabilities/builtins/metrics'
import {
  dispatchCapability,
  previewConfirmation,
} from '@/capabilities/dispatcher'
import { sanitizeToolName } from '@/capabilities/identifier'
import { listCapabilities } from '@/capabilities/registry'
import { useCommandStore } from '@/commands/registry'
import {
  beginTurnExecution,
  endTurnExecution,
} from '@/composables/aiTurnExecutions'
import { reloadAiConfig } from '@/composables/useAiConfig'
import { listStreamHealth } from '@/core/streamHealth'
import {
  externalTokenPrincipal,
  type ProfiledPrincipalId,
} from '@/permissions/principal'
import { PERMISSION_KEYS } from '@/permissions/schema'
import {
  reloadPermissionsConfig,
  resolveForProfiled,
} from '@/permissions/store'
import { consumePreapproval, grantPreapproval } from '@/services/acpPreapproval'
import { listBoundedCacheStats } from '@/services/boundedCache'
import { failureMessage } from '@/services/capabilityFailure'
import { useConfirm } from '@/stores/confirm'
import { useDeckStore } from '@/stores/deck'
import { useLogsStore } from '@/stores/logs'
import { useStreamInspectorStore } from '@/stores/streamInspector'
import { listenAddressed } from '@/utils/addressedEvents'
import {
  getStartupDetails,
  getStartupEntries,
  getWebviewFixedCost,
} from '@/utils/startupTrace'

export interface QueryRequest {
  id: string
  type: string
  params: Record<string, unknown>
}

type QueryHandler = (
  params: Record<string, unknown>,
  /** Rust 側で結果を待つ側が居なくなったら abort される (#1188) */
  signal?: AbortSignal,
) => unknown

/**
 * Query Bridge トレース (#977 / #897 の IPC 可視化)。往復ごとに種別と
 * 所要時間を記録するリングバッファ。'querybridge/trace' 自身は記録しない
 * (自己汚染防止)。
 */
const QUERY_TRACE_MAX = 100
const queryTrace: { at: number; type: string; ms: number; error: boolean }[] =
  []

function recordQueryTrace(type: string, ms: number, result: unknown) {
  if (type === 'querybridge/trace') return
  queryTrace.unshift({
    at: Date.now(),
    type,
    ms: Math.round(ms * 10) / 10,
    error:
      typeof result === 'object' &&
      result !== null &&
      !Array.isArray(result) &&
      'error' in result,
  })
  if (queryTrace.length > QUERY_TRACE_MAX) queryTrace.length = QUERY_TRACE_MAX
}

const handlers: Record<string, QueryHandler> = {
  'deck/columns': () => {
    const deck = useDeckStore()
    return deck.columns
  },

  'deck/active': () => {
    const deck = useDeckStore()
    return {
      columnId: deck.activeColumnId,
    }
  },

  'commands/list': () => {
    const commandStore = useCommandStore()
    const cmds = [...commandStore.commands.values()].map((cmd) => ({
      id: cmd.id,
      label: cmd.label,
      icon: cmd.icon,
      category: cmd.category,
      enabled: cmd.enabled?.() !== false,
      visible: cmd.visible !== false,
    }))
    return cmds
  },

  // /api/health のフロント側パート: WebView 死活の証明 + ストリーム接続状態
  'health/streams': () => listStreamHealth(),

  // --- dev ダッシュボード向け読み取り診断 (#977) ---
  // ephemeral トークン (dev) 前提。永続トークン (external principal) には
  // permissions_gate の route_rule が既定 Deny を返すので開かない

  'startup/trace': () => ({
    // 起動 (ページ読み込み) を見分ける印。Dev Dashboard が前回との比較に使う
    timeOrigin: performance.timeOrigin,
    entries: getStartupEntries(),
    details: getStartupDetails(),
    webviewFixedCost: getWebviewFixedCost(),
  }),

  'permissions/resolved': () => {
    const principals: ProfiledPrincipalId[] = [
      'ai.chat',
      'ai.heartbeat',
      'plugin',
      'external',
      'scratchpad',
    ]
    return {
      keys: PERMISSION_KEYS,
      principals: Object.fromEntries(
        principals.map((id) => [id, resolveForProfiled(id)]),
      ),
    }
  },

  // 上限つきキャッシュ (#987) の実測一覧 — 「必ず上限」不変条件の観測面
  'perf/caches': () => listBoundedCacheStats(),

  // 実行時の計測 (#732)。metrics.read と同じ snapshot に DOM の量を足したもの。
  // Dev Dashboard が external の権限 (deck.read) に依らず読めるよう capability を通さない
  'perf/metrics': () => ({
    ...readMetricsSnapshot(),
    // DOM の量 (描画コストの支配項、#1128)。AI に見せる snapshot には入れない
    dom: { elementCount: document.getElementsByTagName('*').length },
  }),

  // フロント in-app ログ (console.warn/error のリング)。統合タイムラインが
  // Rust ログ・SSE とマージして表示する
  'logs/recent': () => useLogsStore().entries,

  'querybridge/trace': () => queryTrace,

  // Stream Inspector (アダプタ層の raw WS イベント) の種別別カウント。
  // SSE 側 (Rust イベントバス) との突き合わせ用。Inspector カラムが
  // 開いているときだけ流入する
  'inspector/recent': () => {
    const buffer = useStreamInspectorStore().buffer
    const counts: Record<string, number> = {}
    for (const entry of buffer) {
      counts[entry.kind] = (counts[entry.kind] ?? 0) + 1
    }
    return {
      total: buffer.length,
      counts,
      oldestTs: buffer.length ? (buffer[buffer.length - 1]?.ts ?? null) : null,
    }
  },

  // --- 外部アプリ向け capability 面 (#709) ---
  // 権限は呼び手の principal のプロファイルで gate される (dispatcher が照合)。
  // principal は Rust 側が永続トークンの種別から決めて渡す: 権限ウィンドウで
  // 発行した外部アプリ用は external、NoteDeck が AI として起動した手元の CLI
  // (ACP、#1104) 用は ai.chat (#1188 — AI 本人を第三者扱いすると記憶 / skill の
  // 書込が恒久 deny で袋小路になる)。
  // カラム追加/削除・コマンド実行の旧 store 直叩きハンドラは #711 で削除済み —
  // 外部からの操作はすべて capabilities/execute (= dispatcher) に一本化する。

  'capabilities/list': () =>
    listCapabilities().map((cap) => ({
      id: cap.id,
      // Anthropic / OpenAI tool 名と同じ sanitized 形式 (外部 AI がそのまま使える)
      name: sanitizeToolName(cap.id),
      label: cap.label,
      category: cap.category,
      description: cap.signature?.description ?? '',
      params: cap.signature?.params ?? {},
      returns: cap.signature?.returns ?? { type: 'void' },
      permissions: cap.permissions ?? [],
      requiresConfirmation: !!cap.requiresConfirmation,
    })),

  'capabilities/execute': async (params, signal) => {
    const kind = params.principal ?? 'external'
    if (kind !== 'external' && kind !== 'ai.chat') {
      return {
        ok: false,
        code: 'permission_denied',
        error: `not a token principal: ${String(kind)}`,
      }
    }
    const capabilityId = params.capabilityId as string
    const capParams = (params.params ?? undefined) as
      | Record<string, unknown>
      | undefined
    // 手元の CLI は tool を呼ぶ前の許可要求 (acp/confirm) で確認を済ませている
    // ことがある (#1191)。一致する記録を 1 回だけ消費して確認を飛ばす。
    // 記録が無ければ従来どおり実行時に確認する
    const preConfirmed =
      kind === 'ai.chat' && consumePreapproval(capabilityId, capParams)
    // どのトークンか (#1292): Rust が検証したトークンの id / 名前 / scope。
    // 外部アプリの実効権限はこの scope との交差になり、帰属表示と著者に名前が出る
    const principal =
      kind === 'external'
        ? externalTokenPrincipal(params.token)
        : ({ kind } as const)
    return await dispatchCapability(
      capabilityId,
      // body 省略時に Rust 側から null が来る → capability には undefined で渡す
      capParams,
      { principal },
      // 手元の CLI からの記憶 / 人格への書込は、記憶を見ずに必ず確認する (#1351)
      preConfirmed
        ? { preConfirmed: true }
        : kind === 'ai.chat'
          ? { viaHarness: true, signal }
          : { signal },
    )
  },

  // --- 手元の CLI (ACP、#1104) の許可要求の段階での確認 (#1191) ---
  // CLI が NoteDeck の tool を呼ぶ前に送ってくる許可要求に対して、権限の判定と
  // 確認ダイアログをここで済ませる (人のペースで待てる段階)。承認なら記録し、
  // 直後の同じ tool 呼び出し (capabilities/execute) が確認なしで通る。
  'acp/confirm': async (params, signal) => {
    if (params.principal !== 'ai.chat') {
      return {
        ok: false,
        code: 'permission_denied',
        error: `not a harness principal: ${String(params.principal)}`,
      }
    }
    const capabilityId = params.capabilityId as string
    const capParams = (params.params ?? undefined) as
      | Record<string, unknown>
      | undefined
    const result = await dispatchCapability(
      capabilityId,
      capParams,
      { principal: { kind: 'ai.chat' } },
      { confirmOnly: true, viaHarness: true, signal },
    )
    // 待つ側が居なくなった要求の承認は残さない (使われない事前承認になる)
    if (result.ok && !signal?.aborted) grantPreapproval(capabilityId, capParams)
    return result
  },

  // --- notecore のターン実行器からの実行要求 (#1133) ---
  // AI principal の認可 (tool 一覧の絞り込みと呼び出しごとの権限検査) と
  // 確認の要否・確認要求は Rust 側で済んでいる。ここでは既存の dispatcher を
  // 同じ principal で走らせ、capability 本体はデバイス側のまま使う。dispatcher
  // の権限検査は Rust の写しとして二重に通す。
  'ai/execute-capability': async (params, signal) => {
    const kind = params.principal
    if (kind !== 'ai.chat' && kind !== 'ai.heartbeat') {
      return {
        ok: false,
        code: 'permission_denied',
        error: `not an AI loop principal: ${String(kind)}`,
      }
    }
    const turnId = String(params.turnId ?? '')
    // 外部エディタで ai.json5 / permissions.json5 を変更した直後でも最新の
    // 設定・権限で判定したいので、tool 実行直前に再読込する (= 再起動不要)。
    // 失敗しても既存 cache で続行する。
    try {
      await reloadAiConfig()
      await reloadPermissionsConfig()
    } catch (e) {
      console.warn('[ai-turn] config reload before dispatch failed:', e)
    }
    const controller = beginTurnExecution(turnId)
    // 待つ側が居なくなった (Rust 側の時間切れ) ときも、ターン中断と同じく確認を閉じる
    const abandon = () => controller.abort()
    if (signal?.aborted) abandon()
    signal?.addEventListener('abort', abandon, { once: true })
    // 返す内容にラベル付きのメモ / skill が含まれたら結果に添える (notecore が
    // 読んだセッションを tainted にする、#1103)
    let taintedResult = false
    try {
      const result = await dispatchCapability(
        params.capabilityId as string,
        (params.params ?? undefined) as Record<string, unknown> | undefined,
        {
          principal: { kind },
          accountId:
            (params.accountId as string | null | undefined) ?? undefined,
        },
        {
          // notecore が確認要求で許可を得た実行。判定が食い違って dispatcher
          // が確認を出す場合 (保険) は、ターン中断で閉じられるようにする
          preConfirmed: params.confirmed === true,
          confirmFn: (opts) =>
            useConfirm().confirmWithDecision(opts, controller.signal),
          tainted: params.tainted === true,
          markTainted: () => {
            taintedResult = true
          },
        },
      )
      return taintedResult ? { ...result, tainted: true } : result
    } finally {
      signal?.removeEventListener('abort', abandon)
      endTurnExecution(turnId, controller)
    }
  },

  // notecore の確認要求に同梱する内容の組み立て (#1133 縦切り 2)。要否は
  // notecore が決め、ここは capability の実装が組む表示内容を返すだけ
  'ai/confirm-preview': async (params) => {
    const kind = params.principal
    if (kind !== 'ai.chat' && kind !== 'ai.heartbeat') {
      return { needsConfirmation: false, allowRemember: false }
    }
    return await previewConfirmation(
      params.capabilityId as string,
      (params.params ?? undefined) as Record<string, unknown> | undefined,
      {
        principal: { kind },
        accountId: (params.accountId as string | null | undefined) ?? undefined,
        turnSubject: params.subject,
      },
      {
        crossAccount: params.crossAccount === true,
        destinationUntrusted: params.destinationUntrusted === true,
      },
    )
  },
}

// E2E の操作口 (#1064)。HTTP に口の無い操作を、利用者がコマンドパレットから選ぶのと
// 同じ経路で起こす。開発ビルドにだけ入り、Rust 側のルートもデバッグビルド +
// `NOTEDECK_E2E_CONTROL=1` でしか開かない (crates/notecore/src/http_server.rs)
if (import.meta.env.DEV) {
  handlers['commands/run'] = async (params) => {
    const id = typeof params.id === 'string' ? params.id : ''
    const command = useCommandStore().commands.get(id)
    if (!command) throw new Error(`unknown command: ${id}`)
    if (command.enabled?.() === false) {
      throw new Error(`command is disabled: ${id}`)
    }
    await command.execute()
    return { ok: true }
  }
}

/**
 * Query type からハンドラを引いて実行する。HTTP API (query_bridge) と
 * テストの共通入口。ハンドラ throw は構造化エラーに変換して返す
 * (= 呼び出し元の HTTP handler が 500 QUERY_FAILED にしない)。
 */
export async function handleQuery(
  type: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const handler = handlers[type]
  if (!handler) return { error: `Unknown query type: ${type}` }
  try {
    return await handler(params, signal)
  } catch (e) {
    return { error: failureMessage(e) }
  }
}

let unlisten: (() => void) | null = null
// 処理中の問い (id → 打ち切りの口)。Rust が「待つ側が居なくなった」と知らせてきたら abort する
const inFlight = new Map<string, AbortController>()

export async function initApiBridge() {
  if (unlisten) return

  // 問いは宛先付きで届く (#1131)。窓ごとに値が違う問いと確認を出し得る問いは
  // 見ている窓、他は代表窓に Rust が振り分ける。自分宛てでなければここに来ない
  const unlistenFn = await listenAddressed(
    events.queryRequest,
    async ({ id, queryType: type, params }) => {
      const started = performance.now()
      // Rust 側の params は JSON 値 (null や配列も型上は来る)。handler はオブジェクト前提
      const record =
        params !== null && typeof params === 'object' && !Array.isArray(params)
          ? (params as Record<string, unknown>)
          : {}
      const abandoned = new AbortController()
      inFlight.set(id, abandoned)
      let result: unknown
      try {
        result = await handleQuery(type, record, abandoned.signal)
      } finally {
        inFlight.delete(id)
      }
      recordQueryTrace(type, performance.now() - started, result)

      // 動的イベント名なので TauriEventPayloads の対象外 (型付け不可)
      await emit(`nd:query-response-${id}`, result)
    },
  )
  // 全窓に届く。自分が処理中の id にだけ反応する
  const unlistenCancelled = await events.queryCancelled.listen((e) => {
    inFlight.get(e.payload.id)?.abort()
  })

  unlisten = () => {
    unlistenFn()
    unlistenCancelled()
  }
}

export function destroyApiBridge() {
  if (unlisten) {
    unlisten()
    unlisten = null
  }
}
