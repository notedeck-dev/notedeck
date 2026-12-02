import JSON5 from 'json5'
import { type Ref, ref } from 'vue'
import type { Connection, ConnectionProtocol, HarnessInfo } from '@/bindings'
import defaultAiJson5 from '@/defaults/ai.json5?raw'
import { i18n } from '@/i18n'
import type { PresetKey } from '@/permissions/schema'
import { stringifyJson5 } from '@/services/json5Document'
import { registerSettingsFileHandler } from '@/services/settingsFileSync'
import {
  isTauri,
  readAiSettingsVersioned,
  writeAiSettings,
} from '@/utils/settingsFs'
import { getStorageJson, removeStorage, STORAGE_KEYS } from '@/utils/storage'
import { commands, isConflictError, unwrap } from '@/utils/tauriInvoke'
import { isHarnessConnectionId } from './useAiHarnesses'

// --- Type definitions ---
//
// 権限系 (PermissionKey / PermissionsConfig / preset 定義) は #712 PR 1b で
// `src/permissions/schema.ts` へ移動した。ai.json5 は AI 固有の設定だけを持つ。

export const DATA_SOURCE_KEYS = [
  'currentAccount',
  'currentColumn',
  'visibleNotes',
  'recentConversation',
] as const
export type DataSourceKey = (typeof DATA_SOURCE_KEYS)[number]

export interface DataSourcesConfig {
  preset: PresetKey
  custom: Record<DataSourceKey, boolean>
}

// --- Heartbeat (Phase 6, #411) ---

/** tick 間隔の最小 / 最大 / デフォルト (分単位)。 */
// 1 分まで下げると API コスト増大に注意 (= デバッグ / アクティブ監視用想定)。
export const HEARTBEAT_INTERVAL_MIN_MINUTES = 1
export const HEARTBEAT_INTERVAL_MAX_MINUTES = 24 * 60
export const HEARTBEAT_INTERVAL_DEFAULT_MINUTES = 30

/**
 * HEARTBEAT_OK 抑制で残りテキストがこの長さ以下なら全体を drop する。
 * OpenClaw の `ackMaxChars` (default 300) と揃える。
 */
export const HEARTBEAT_ACK_MAX_CHARS = 300

/** Cheap Check First (#411) のセーフティ用最小 / 最大 / デフォルト値。 */
export const HEARTBEAT_MAX_SKIP_HOURS_MIN = 1
export const HEARTBEAT_MAX_SKIP_HOURS_MAX = 24 * 7 // 1 週間
export const HEARTBEAT_MAX_SKIP_HOURS_DEFAULT = 24

export const HEARTBEAT_DAILY_MAX_AI_RUNS_MIN = 1
export const HEARTBEAT_DAILY_MAX_AI_RUNS_MAX = 1000
/**
 * 1 日あたりの AI 起動上限のデフォルト。30 分 interval で毎回 AI を
 * 叩いた場合の最大値 (48 = 24h / 0.5h)。Cheap Check で skip された tick
 * はこのカウントには含めない。
 */
export const HEARTBEAT_DAILY_MAX_AI_RUNS_DEFAULT = 48

/** 上限到達時の動作。 */
export type HeartbeatDailyLimitAction = 'warn' | 'disable'

/**
 * 応答の最大トークン。0 = プロバイダーの既定に任せる (= 何も送らない)。
 * 上限はモデル側の上限に当たれば向こうが弾くので、こちらは事故防止の桁だけ。
 */
export const AI_MAX_TOKENS_MIN = 0
export const AI_MAX_TOKENS_MAX = 200_000
/** Anthropic は max_tokens 必須なので、未指定のときはこの値を送る。 */
export const AI_MAX_TOKENS_DEFAULT = 4096

/**
 * tool 呼び出しの上限ラウンド。1 ラウンド = AI が tool を呼び、結果を渡して
 * 再度応答するまで。上げるほど 1 回の依頼で到達できる作業が増える一方、
 * 費用と暴走時の被害も比例して増える。
 */
export const AI_MAX_TOOL_ROUNDS_MIN = 1
export const AI_MAX_TOOL_ROUNDS_MAX = 50
export const AI_MAX_TOOL_ROUNDS_DEFAULT = 10

/**
 * セッションのタイトル生成に使う最大トークン。この上限は thinking を含む
 * 出力全体にかかる一方、タイトルとして拾うのは本文だけなので、reasoning 系
 * モデルでは思考の取り分を見込んで広く取る必要がある。
 */
export const AI_TITLE_MAX_TOKENS_MIN = 16
export const AI_TITLE_MAX_TOKENS_MAX = 8192
export const AI_TITLE_MAX_TOKENS_DEFAULT = 512

/**
 * 応答待ちのアイドルタイムアウト (秒)。バイトが届かなくなってからの計測なので、
 * 健全な長考は切らない。ローカル LLM のように最初のトークンまで待つ実行先では
 * 伸ばす必要が出る。
 */
export const AI_READ_TIMEOUT_MIN_SECONDS = 10
export const AI_READ_TIMEOUT_MAX_SECONDS = 3600
export const AI_READ_TIMEOUT_DEFAULT_SECONDS = 120

/**
 * 生成まわりの調整値。既定のままで使えることを前提に、実行先のモデルに
 * よって既定が合わなくなるものだけを開けている。
 */
export interface GenerationConfig {
  /** 応答の最大トークン。0 = プロバイダー既定に任せる */
  maxTokens: number
  /** tool 呼び出しの上限ラウンド */
  maxToolRounds: number
  /** セッションのタイトル生成に使う最大トークン */
  titleMaxTokens: number
  /** 応答待ちのアイドルタイムアウト (秒) */
  readTimeoutSeconds: number
}

/**
 * 出力先 AI session の routing。OpenClaw HEARTBEAT の `target` と同概念。
 * - `'auto'`: kind='heartbeat' の専用 session を auto-create + 永続使用 (default)
 * - `'none'`: session に append しない (= silent log only)
 * - 任意の文字列 (= session id): 既存 session に明示 pin
 */
export type HeartbeatTarget = 'auto' | 'none' | string

/**
 * Cheap Check First (#411) — tick 開始時に「変化検知」専用の軽量 capability
 * (= cheap=true マーク済み) を呼び、前回値と一致すれば AI 起動を skip して
 * HEARTBEAT_OK 扱いにする機構。
 *
 * Skill 側で `cheapCheckCapabilities: string[]` を frontmatter で宣言した
 * skill にだけ発動する (= opt-in)。宣言なしの skill は従来通り毎回 AI を
 * 叩く。さらに global で `enabled: false` にすれば全 skill で機構を完全停止。
 */
export interface CheapCheckConfig {
  /** false で機構自体を停止 (= 全 skill で常に AI を叩く)。default: true */
  enabled: boolean
  /**
   * 「変化なし」と判定し続けた場合でも、N 時間に 1 回は強制 AI 起動する
   * セーフティ。cheap check が壊れていても定期的に AI が動くことを保証。
   * default: 24 時間 (= 1 日 1 回は最低でも AI 起動)。
   */
  maxSkipHours: number
}

export interface HeartbeatConfig {
  /** false なら daemon は何もしない (default) */
  enabled: boolean
  /** tick 間隔 (分)。MIN <= x <= MAX に clamp */
  intervalMinutes: number
  /**
   * Tick 結果の出力先 AI session。詳細は {@link HeartbeatTarget}。
   * default: `'auto'` (= 専用 Heartbeat session を自動管理)
   */
  target: HeartbeatTarget
  /** Cheap Check First の global 設定。詳細は {@link CheapCheckConfig}。 */
  cheapCheck: CheapCheckConfig
  /**
   * 1 日あたりの AI 起動上限。Cheap Check で skip された tick は除外。
   * default: 48 (= 30 分 interval で毎回叩いた場合の最大値)。
   */
  dailyMaxAiRuns: number
  /**
   * 上限到達時の動作:
   * - `'warn'`: toast 出して **継続** (= AI を呼んで進める)
   * - `'disable'`: toast + `heartbeat.enabled = false` で daemon 自動停止
   */
  onDailyLimit: HeartbeatDailyLimitAction
  /**
   * HEARTBEAT が「重要発見」と判定した内容 (= suppression を通過したテキスト) を
   * OS デスクトップ通知として表示するか。
   *
   * - target='none' のとき (= silent log) は通知も出さない
   * - アプリにフォーカスがあるとき (`document.hasFocus()`) は通知抑制
   *   (sendDesktopNotification 内で判定)
   * - default: true (= 重要発見があれば即気付ける = HEARTBEAT 本来の意義)
   */
  desktopNotification: boolean
  /**
   * 巡回に使う Vault 接続の id (#1321)。空 = チャットの接続 (`activeConnectionId`) に
   * 動的に追従する (複製ではない)。モデルは接続ごとの `models[接続 id]` をそのまま使う
   * (巡回専用のモデルキーは持たない。同じ provider で安いモデルだけ変えたいときは
   * 同じ鍵で接続をもう 1 つ作る)。手元の CLI は選べない
   */
  connectionId: string
}

/**
 * どの skill を heartbeat 対象として実行するかは `SkillMeta.heartbeat` に記録
 * される (= skill 側の責務、ai.json5 では持たない)。MisStore 配布側で
 * frontmatter に `heartbeat: true` を含めて配布できる + ユーザーは
 * スキルカラムから個別に on/off できる。
 */

export interface AiConfig {
  /**
   * 使用する Vault 接続の id (#564)。AI プロバイダーの endpoint / API キー /
   * protocol はこの接続から解決する。空文字 = 未選択 (AI 設定で要選択)。
   */
  activeConnectionId: string
  /**
   * 接続ごとのモデル名。`{ [connectionId]: model }`。Connection 自体は
   * endpoint + secret + protocol のみを持ち、モデル選択は AI 設定の関心。
   */
  models: Record<string, string>
  dataSources: DataSourcesConfig
  heartbeat: HeartbeatConfig
  /** 生成まわりの調整値。詳細は {@link GenerationConfig}。 */
  generation: GenerationConfig
  /**
   * Vault 接続ごとの日次 token 予算 (#1133)。`{ [connectionId]: tokens }`。
   * 0 / 未指定 = 無制限。使用済み + 見込みが超えるターンは provider を呼ばずに
   * 止まる (判定と台帳は notecore)。
   */
  budgets: Record<string, number>
  /**
   * 利用者が足した手元の CLI (#1104)。組み込み (Claude Agent / Codex / OpenCode /
   * Hermes Agent / Grok Build / DeepSeek Harness) 以外の ACP エージェント。検出と起動は Rust 側で、
   * ここは ai.json5 を書き戻すときに落とさないための写し。
   */
  harnesses: CustomHarness[]
  /**
   * このアプリで AI が振る舞う persona (#491)。skill で `isPersona: true`
   * を設定したものから 1 つ選択する。空文字 / 未指定 = 通常の汎用 AI として
   * 動作 (chat / heartbeat / command / task すべて persona なし)。
   *
   * persona は session ごとに切り替えるものではなく、「この AI は誰か」と
   * いう同一性設定として扱う (= AI 設定全体の一部)。
   */
  personaSkillId?: string
  /**
   * 「あなたのことを覚える」(#1162)。false で USER.md の注入と記録を止める
   * (削除はしない。「すべて忘れる」が別)。書くのは notemaid (`maidUserMemorySet`)
   * で、デバイスは ai.json5 の変更通知で追従する。default: true
   */
  userMemory: boolean
  /**
   * 手元の CLI (ACP、#1104) にも、あなたについての記憶 (USER.md) を渡す (#1162)。
   * CLI ベンダーへ送られ CLI 自身の記憶に写り得るので既定 false (opt-in)
   */
  harnessUserMemory: boolean
}

/**
 * AI 設定から解決した「使用する接続 + モデル + protocol」。
 * チャット送信 / ツール整形に必要な情報をまとめたもの。
 */
/** ai.json5 の `harnesses[]` の 1 件 (Rust の `acp::harness::CustomHarness` と同形) */
export interface CustomHarness {
  id: string
  name: string
  command: string
  args: string[]
}

export type ResolvedAiConnection =
  | {
      kind: 'vault'
      /** Rust に渡す接続 id */
      connectionId: string
      connection: Connection
      model: string
      protocol: ConnectionProtocol
    }
  | {
      /** 手元の CLI (#1104)。`harness:<id>`。model は CLI 側が決めるので空でよい */
      kind: 'harness'
      connectionId: string
      /** 一覧が未取得なら null (使えるかは Rust が起動時に判定する) */
      harness: HarnessInfo | null
      model: string
    }

/**
 * `activeConnectionId` から実際の接続を解決する。接続が存在しない /
 * protocol 未設定 (= AI プロバイダーでない) 場合は `null`。
 * `harness:` で始まる id は手元の CLI で、Vault の接続は見ない。
 */
export function resolveAiConnection(
  cfg: AiConfig,
  connections: readonly Connection[],
  harnesses: readonly HarnessInfo[] = [],
): ResolvedAiConnection | null {
  return resolveConnectionId(
    cfg.activeConnectionId,
    cfg,
    connections,
    harnesses,
  )
}

/**
 * 巡回 (HEARTBEAT) が使う接続の id (#1321): `heartbeat.connectionId` が空でなければそれ、
 * 空ならチャットの接続。Rust の `AiConfigLite::heartbeat_connection_id` と同じ規則
 */
export function heartbeatConnectionId(cfg: AiConfig): string {
  return cfg.heartbeat.connectionId || cfg.activeConnectionId
}

/**
 * 巡回の接続を解決する (#1321)。チャットの解決と同じ規則で、見る id だけが違う。
 * 手元の CLI (`harness:`) も `kind: 'harness'` で返るが、巡回の provider にはならない
 * (無人実行の provider にしない規則は Rust が守る。UI は「動きません」と出す)
 */
export function resolveHeartbeatConnection(
  cfg: AiConfig,
  connections: readonly Connection[],
  harnesses: readonly HarnessInfo[] = [],
): ResolvedAiConnection | null {
  return resolveConnectionId(
    heartbeatConnectionId(cfg),
    cfg,
    connections,
    harnesses,
  )
}

function resolveConnectionId(
  id: string,
  cfg: AiConfig,
  connections: readonly Connection[],
  harnesses: readonly HarnessInfo[],
): ResolvedAiConnection | null {
  if (isHarnessConnectionId(id)) {
    const harness = harnesses.find((h) => `harness:${h.id}` === id) ?? null
    return { kind: 'harness', connectionId: id, harness, model: '' }
  }
  const connection = connections.find((c) => c.id === id)
  if (!connection?.protocol) return null
  return {
    kind: 'vault',
    connectionId: connection.id,
    connection,
    model: cfg.models[connection.id] ?? '',
    protocol: connection.protocol,
  }
}

/**
 * 接続を選んだときの `models` (#1321 で接続セクションと HEARTBEAT セクションの共通ヘルパーに):
 * モデル未設定の接続は内蔵テンプレートの `defaultModel` で初期化する。内蔵テンプレから
 * 作った接続は選ぶだけで書き込み無しに動き出せる。設定済みなら触らない
 */
export function modelsAfterSelecting(
  models: Record<string, string>,
  connection: Pick<Connection, 'id' | 'templateId'> | undefined,
  defaultModelOf: (templateId: string) => string | undefined,
): Record<string, string> {
  if (!connection || models[connection.id]) return models
  const defaultModel = connection.templateId
    ? defaultModelOf(connection.templateId)
    : undefined
  if (!defaultModel) return models
  return { ...models, [connection.id]: defaultModel }
}

// --- Preset definitions ---

type ResolvedPreset = Exclude<PresetKey, 'custom'>

const DATA_SOURCE_PRESETS: Record<
  ResolvedPreset,
  Record<DataSourceKey, boolean>
> = {
  readonly: {
    currentAccount: true,
    currentColumn: true,
    visibleNotes: false,
    recentConversation: false,
  },
  safe: {
    currentAccount: true,
    currentColumn: true,
    visibleNotes: true,
    recentConversation: true,
  },
  full: {
    currentAccount: true,
    currentColumn: true,
    visibleNotes: true,
    recentConversation: true,
  },
}

export function resolveDataSources(
  cfg: DataSourcesConfig,
): Record<DataSourceKey, boolean> {
  if (cfg.preset === 'custom') return { ...cfg.custom }
  return { ...DATA_SOURCE_PRESETS[cfg.preset] }
}

/**
 * Switch preset. When switching to 'custom', pre-fill the custom map with
 * the previously resolved values so the user starts from where they were
 * (instead of from an empty / all-false state).
 */
export function setDataSourcePreset(
  cfg: DataSourcesConfig,
  next: PresetKey,
): DataSourcesConfig {
  if (next === 'custom') {
    return { preset: 'custom', custom: resolveDataSources(cfg) }
  }
  return { preset: next, custom: { ...DATA_SOURCE_PRESETS[next] } }
}

// --- Defaults (loaded from src/defaults/ai.json5) ---

const defaultFileConfig: AiConfig = JSON5.parse(defaultAiJson5)

export function defaultConfig(): AiConfig {
  return {
    activeConnectionId: defaultFileConfig.activeConnectionId ?? '',
    models: { ...(defaultFileConfig.models ?? {}) },
    budgets: normalizeBudgets(
      (defaultFileConfig as { budgets?: Record<string, unknown> }).budgets,
    ),
    harnesses: normalizeHarnesses(defaultFileConfig.harnesses),
    dataSources: {
      preset: defaultFileConfig.dataSources.preset,
      custom: { ...defaultFileConfig.dataSources.custom },
    },
    heartbeat: {
      enabled: defaultFileConfig.heartbeat.enabled,
      intervalMinutes: defaultFileConfig.heartbeat.intervalMinutes,
      target: defaultFileConfig.heartbeat.target,
      cheapCheck: {
        enabled: defaultFileConfig.heartbeat.cheapCheck.enabled,
        maxSkipHours: defaultFileConfig.heartbeat.cheapCheck.maxSkipHours,
      },
      dailyMaxAiRuns: defaultFileConfig.heartbeat.dailyMaxAiRuns,
      onDailyLimit: defaultFileConfig.heartbeat.onDailyLimit,
      desktopNotification: defaultFileConfig.heartbeat.desktopNotification,
      connectionId: defaultFileConfig.heartbeat.connectionId ?? '',
    },
    generation: normalizeGenerationConfig(defaultFileConfig.generation),
    userMemory: defaultFileConfig.userMemory !== false,
    harnessUserMemory: defaultFileConfig.harnessUserMemory !== false,
  }
}

function clampInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : NaN
  if (Number.isNaN(n)) return fallback
  return Math.max(min, Math.min(max, Math.floor(n)))
}

/**
 * 設定値の sanity 補正。
 * - intervalMinutes / cheapCheck.maxSkipHours / dailyMaxAiRuns を MIN〜MAX に clamp
 * - target は文字列なら何でも受け取る (空 / null は 'auto' にフォールバック)
 * - onDailyLimit は 'warn' / 'disable' 以外なら 'warn' にフォールバック
 * - connectionId は文字列でなければ空 (= チャットの接続に追従、#1321)
 */
export function normalizeHeartbeatConfig(
  cfg: HeartbeatConfig,
): HeartbeatConfig {
  const interval = clampInt(
    cfg.intervalMinutes,
    HEARTBEAT_INTERVAL_MIN_MINUTES,
    HEARTBEAT_INTERVAL_MAX_MINUTES,
    HEARTBEAT_INTERVAL_DEFAULT_MINUTES,
  )
  const target: HeartbeatTarget =
    typeof cfg.target === 'string' && cfg.target.length > 0
      ? cfg.target
      : 'auto'
  const cheapCheck: CheapCheckConfig = {
    enabled: cfg.cheapCheck?.enabled !== false, // default true
    maxSkipHours: clampInt(
      cfg.cheapCheck?.maxSkipHours,
      HEARTBEAT_MAX_SKIP_HOURS_MIN,
      HEARTBEAT_MAX_SKIP_HOURS_MAX,
      HEARTBEAT_MAX_SKIP_HOURS_DEFAULT,
    ),
  }
  const dailyMaxAiRuns = clampInt(
    cfg.dailyMaxAiRuns,
    HEARTBEAT_DAILY_MAX_AI_RUNS_MIN,
    HEARTBEAT_DAILY_MAX_AI_RUNS_MAX,
    HEARTBEAT_DAILY_MAX_AI_RUNS_DEFAULT,
  )
  const onDailyLimit: HeartbeatDailyLimitAction =
    cfg.onDailyLimit === 'disable' ? 'disable' : 'warn'
  return {
    enabled: !!cfg.enabled,
    intervalMinutes: interval,
    target,
    cheapCheck,
    dailyMaxAiRuns,
    onDailyLimit,
    desktopNotification: cfg.desktopNotification !== false, // default true
    connectionId: typeof cfg.connectionId === 'string' ? cfg.connectionId : '',
  }
}

/**
 * 生成設定の sanity 補正。手編集された ai.json5 も想定して、各値を
 * MIN〜MAX に clamp する (範囲外・非数値は既定値に落とす)。
 */
export function normalizeGenerationConfig(
  cfg: Partial<GenerationConfig> | undefined,
): GenerationConfig {
  return {
    maxTokens: clampInt(
      cfg?.maxTokens,
      AI_MAX_TOKENS_MIN,
      AI_MAX_TOKENS_MAX,
      AI_MAX_TOKENS_DEFAULT,
    ),
    maxToolRounds: clampInt(
      cfg?.maxToolRounds,
      AI_MAX_TOOL_ROUNDS_MIN,
      AI_MAX_TOOL_ROUNDS_MAX,
      AI_MAX_TOOL_ROUNDS_DEFAULT,
    ),
    titleMaxTokens: clampInt(
      cfg?.titleMaxTokens,
      AI_TITLE_MAX_TOKENS_MIN,
      AI_TITLE_MAX_TOKENS_MAX,
      AI_TITLE_MAX_TOKENS_DEFAULT,
    ),
    readTimeoutSeconds: clampInt(
      cfg?.readTimeoutSeconds,
      AI_READ_TIMEOUT_MIN_SECONDS,
      AI_READ_TIMEOUT_MAX_SECONDS,
      AI_READ_TIMEOUT_DEFAULT_SECONDS,
    ),
  }
}

// --- Merge ---

function mergeDataSources(
  base: DataSourcesConfig,
  partial: Partial<DataSourcesConfig> | undefined,
): DataSourcesConfig {
  return {
    preset: partial?.preset ?? base.preset,
    custom: { ...base.custom, ...(partial?.custom ?? {}) },
  }
}

function mergeHeartbeat(
  base: HeartbeatConfig,
  partial: Partial<HeartbeatConfig> | undefined,
): HeartbeatConfig {
  return normalizeHeartbeatConfig({
    enabled: partial?.enabled ?? base.enabled,
    intervalMinutes: partial?.intervalMinutes ?? base.intervalMinutes,
    target: partial?.target ?? base.target,
    cheapCheck: {
      enabled: partial?.cheapCheck?.enabled ?? base.cheapCheck.enabled,
      maxSkipHours:
        partial?.cheapCheck?.maxSkipHours ?? base.cheapCheck.maxSkipHours,
    },
    dailyMaxAiRuns: partial?.dailyMaxAiRuns ?? base.dailyMaxAiRuns,
    onDailyLimit: partial?.onDailyLimit ?? base.onDailyLimit,
    desktopNotification:
      partial?.desktopNotification ?? base.desktopNotification,
    connectionId: partial?.connectionId ?? base.connectionId,
  })
}

/** Deep-merge partial config into defaults. */
function mergeConfig(base: AiConfig, partial: Partial<AiConfig>): AiConfig {
  const result = { ...base, ...partial }
  result.activeConnectionId =
    partial.activeConnectionId ?? base.activeConnectionId
  result.models = { ...base.models, ...(partial.models ?? {}) }
  result.dataSources = mergeDataSources(base.dataSources, partial.dataSources)
  result.heartbeat = mergeHeartbeat(base.heartbeat, partial.heartbeat)
  result.generation = normalizeGenerationConfig({
    ...base.generation,
    ...(partial.generation ?? {}),
  })
  result.budgets = normalizeBudgets({
    ...base.budgets,
    ...(partial.budgets ?? {}),
  })
  result.harnesses = normalizeHarnesses(partial.harnesses ?? base.harnesses)
  result.userMemory = partial.userMemory ?? base.userMemory
  result.harnessUserMemory = partial.harnessUserMemory ?? base.harnessUserMemory
  return result
}

/** 手元の CLI の定義は id と command のある行だけ残す (Rust 側と同じ読み飛ばし) */
export function normalizeHarnesses(raw: unknown): CustomHarness[] {
  if (!Array.isArray(raw)) return []
  const out: CustomHarness[] = []
  for (const v of raw) {
    if (typeof v !== 'object' || v === null) continue
    const h = v as Record<string, unknown>
    if (typeof h.id !== 'string' || typeof h.command !== 'string') continue
    if (h.id.trim() === '' || h.command.trim() === '') continue
    out.push({
      id: h.id,
      name: typeof h.name === 'string' && h.name.trim() !== '' ? h.name : h.id,
      command: h.command,
      args: Array.isArray(h.args)
        ? h.args.filter((a): a is string => typeof a === 'string')
        : [],
    })
  }
  return out
}

/** 予算は非負の整数だけ残す (壊れた値は落とす = 無制限扱い) */
export function normalizeBudgets(
  raw: Record<string, unknown> | undefined,
): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [id, v] of Object.entries(raw ?? {})) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      out[id] = Math.floor(v)
    }
  }
  return out
}

// --- Migration: legacy ai.<provider> keychain → Vault connections (#564) ---
//
// 旧来 AI API キーは OS キーチェーンに `ai.<provider>` で格納し、ai.json5 に
// provider / endpoint / model を持っていた。#564 後続でこれを Vault 接続に
// 統合する: 起動時に `ai.<provider>` を検出し、Vault 接続 (origin=external,
// externalSource=ai-provider) へ移し替え、ai.json5 は activeConnectionId +
// models だけを持つ形に移行する。

/** 旧 ai.json5 が持っていた provider 系フィールド (移行読込専用)。 */
interface LegacyAiProviderFields {
  provider?: 'anthropic' | 'openai' | 'custom'
  anthropic?: { endpoint?: string; model?: string }
  openai?: { endpoint?: string; model?: string }
  custom?: { endpoint?: string; model?: string }
}

/** 旧 localStorage AI 設定 (さらに前の世代)。 */
interface LegacyLocalStorageAiConfig {
  anthropic?: { apiKey?: string }
  openai?: { apiKey?: string }
  custom?: { apiKey?: string }
}

/**
 * さらに前の世代の localStorage AI 設定を消す。localStorage には API キーを
 * 平文で持っていた時期があった (現在は keychain → Vault)。値の移行はもう
 * 行わず、残骸を削除するだけ。
 */
function dropLegacyLocalStorageAiConfig(): void {
  const legacy = getStorageJson<LegacyLocalStorageAiConfig | null>(
    STORAGE_KEYS.aiSettings,
    null,
  )
  if (legacy) removeStorage(STORAGE_KEYS.aiSettings)
}

const LEGACY_PROVIDER_META: Record<
  'anthropic' | 'openai' | 'custom',
  { name: string; protocol: ConnectionProtocol; fallbackBaseUrl: string }
> = {
  anthropic: {
    name: 'Anthropic',
    protocol: 'anthropic',
    fallbackBaseUrl: 'https://api.anthropic.com',
  },
  openai: {
    name: 'OpenAI',
    protocol: 'openai-compat',
    fallbackBaseUrl: 'https://api.openai.com/v1',
  },
  custom: {
    get name() {
      return i18n.ts._useAiConfig.customProviderName
    },
    protocol: 'openai-compat',
    fallbackBaseUrl: '',
  },
}

/**
 * 旧 `ai.<provider>` キーチェーンエントリーを Vault 接続へ移行する。
 *
 * 移行できた接続について `models[connId]` と `activeConnectionId` を埋めて
 * 返す。移行対象が無ければ `null`。Rust 側 `ai_migrate_provider_to_vault` が
 * キーチェーンエントリー不在なら `null` を返すため、キー未設定の provider は
 * 自然にスキップされる。
 */
async function migrateProvidersToVault(
  legacy: LegacyAiProviderFields,
): Promise<{ activeConnectionId: string; models: Record<string, string> }> {
  const models: Record<string, string> = {}
  let activeConnectionId = ''

  for (const key of ['anthropic', 'openai', 'custom'] as const) {
    const meta = LEGACY_PROVIDER_META[key]
    const settings = legacy[key]
    const baseUrl = settings?.endpoint?.trim() || meta.fallbackBaseUrl
    if (!baseUrl) continue // custom で endpoint 未設定なら移行しようがない
    try {
      const migrated = unwrap(
        await commands.aiMigrateProviderToVault(
          key,
          meta.name,
          baseUrl,
          meta.protocol,
        ),
      )
      if (!migrated) continue // キーチェーンに該当エントリー無し
      models[migrated.id] = settings?.model?.trim() ?? ''
      if (legacy.provider === key) activeConnectionId = migrated.id
    } catch (e) {
      console.warn(`[ai-settings] vault migration failed for ${key}:`, e)
    }
  }

  return { activeConnectionId, models }
}

// --- Exposed for tests ---

export const _internal = {
  mergeConfig,
  DATA_SOURCE_PRESETS,
}

// --- Composable (singleton) ---
//
// 全コンポーネントで **同じ** config ref を共有する。pinia store にするほど
// ではないが、composable インスタンスごとに ref を作ると AI 設定 UI で
// permission を変えても DeckAiColumn 側の ref に反映されないバグになる
// (= 再起動しないと反映されない)。モジュールスコープで singleton 化する。

/** notecore の変更通知で読み直す対象 (ルート直下のファイル名) */
const AI_SETTINGS_FILE_NAME = 'ai.json5'

const _config: Ref<AiConfig> = ref(defaultConfig())
const _initialized: Ref<boolean> = ref(false)
let _initStarted = false
/** 最後に読んだ / 書いたときの版 (条件付き書込に添える, #1106) */
let _version: string | null = null
/**
 * 最後に読んだ / 書いた時点の本文 (`stringifyJson5(_config)`)。`save()` はこれと
 * 同じなら書かない (#1333 §2): AI 設定窓の deep watch は読み直しでも発火するので、
 * 読んだだけで書き戻す経路をここで止める
 */
let _savedText: string | null = null

/** ai.json5 の本文 → 設定 (既定値で埋める)。空は既定値 */
export function parseAiConfigText(text: string): AiConfig {
  if (text.trim().length === 0) return defaultConfig()
  return mergeConfig(defaultConfig(), JSON5.parse(text) as Partial<AiConfig>)
}

/** 設定 → ai.json5 の本文 (決定的、#1333 §2) */
export function serializeAiConfig(config: AiConfig): string {
  return stringifyJson5(config)
}

async function _initFileStorage(): Promise<void> {
  dropLegacyLocalStorageAiConfig()
  const { content: aiContent, version } = await readAiSettingsVersioned()
  _version = version
  if (aiContent) {
    try {
      const parsed = JSON5.parse(aiContent) as Partial<AiConfig> &
        LegacyAiProviderFields
      _config.value = mergeConfig(defaultConfig(), parsed)
      // 旧 provider 系フィールドが残っていれば Vault 接続へ一度だけ移行する。
      const hasLegacyFields =
        'provider' in parsed ||
        'anthropic' in parsed ||
        'openai' in parsed ||
        'custom' in parsed
      if (hasLegacyFields) {
        const { activeConnectionId, models } =
          await migrateProvidersToVault(parsed)
        _config.value = {
          ..._config.value,
          activeConnectionId:
            _config.value.activeConnectionId || activeConnectionId,
          models: { ...models, ..._config.value.models },
        }
        // 移行後の形 (provider 系フィールドを含まない) で書き戻し、
        // 次回起動以降は移行をスキップする。
        try {
          _version = await writeAiSettings(
            serializeAiConfig(_config.value),
            _version,
          )
        } catch (e) {
          console.warn('[ai-settings] failed to persist migrated config:', e)
        }
      }
    } catch (e) {
      console.warn('[ai-settings] failed to parse ai.json5:', e)
      _config.value = defaultConfig()
    }
  } else {
    _config.value = defaultConfig()
  }
  _savedText = serializeAiConfig(_config.value)
  _initialized.value = true
}

/**
 * ai.json5 を再読込して singleton config に反映する。外部エディタで
 * 設定ファイルを変更した場合に、AI tool 呼出し直前に呼ぶと最新が反映される。
 */
export async function reloadAiConfig(): Promise<void> {
  await _initFileStorage()
}

export function useAiConfig() {
  if (!_initStarted) {
    _initStarted = true
    if (isTauri) {
      _initFileStorage()
      // notecore が ai.json5 を書いた (HEARTBEAT の自動停止など) → 読み直す
      registerSettingsFileHandler('root', (change) => {
        if (change.name === AI_SETTINGS_FILE_NAME) void reloadAiConfig()
      })
    }
  }

  /**
   * 書き戻す。書けた (または先に書いた側に揃え直した) とき true、書けなかったとき false。
   * notemaid に今の設定で動いてほしい操作 (試走 / 今すぐ巡回、#1321) は、これを待ってから
   * 呼ぶ (保存の debounce より前に送ると前の接続で走る)
   */
  async function save(): Promise<boolean> {
    const text = serializeAiConfig(_config.value)
    // 読んだ / 書いた時点から変わっていないなら書かない (#1333 §2)
    if (text === _savedText) return true
    try {
      _version = await writeAiSettings(text, _version)
      _savedText = text
      return true
    } catch (e) {
      if (isConflictError(e)) {
        // notecore (HEARTBEAT の自動停止など) が先に書いた: 最新に揃える
        console.warn(
          '[ai-settings] ai.json5 changed by another writer; reloading',
        )
        await reloadAiConfig()
        return true
      }
      console.warn('[ai-settings] failed to write ai.json5:', e)
      return false
    }
  }

  return {
    config: _config,
    save,
    mergeConfig,
    initialized: _initialized,
  }
}

/** @internal テスト用。state を初期化する。 */
export function _resetAiConfigForTest(): void {
  _config.value = defaultConfig()
  _initialized.value = false
  _initStarted = false
}
