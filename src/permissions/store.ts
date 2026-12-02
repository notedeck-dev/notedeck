/**
 * principal 別権限プロファイルの保存と解決 (#712 PR 1b)。
 *
 * 保存先は独立ファイル `permissions.json5` — settings.json5 / ai.json5 に
 * 同居させない理由は自己昇格の防止 (theme.write 等でファイルを書ける
 * capability が既にあり、認可データを capability 到達可能なファイルに置くと
 * 書き込み権限のバグ 1 つで権限自体の改変に化ける)。このファイルに対応する
 * write capability は作らない (書けるのは設定 UI と外部エディタのみ)。
 *
 * 旧 `ai.json5` の 3 プロファイル (permissions / heartbeat.permissions /
 * httpApi.permissions) は初回起動時に一度だけここへ移行される。
 */

import JSON5 from 'json5'
import { type Ref, ref } from 'vue'
import {
  CAPABILITY_DECLARATIONS,
  type CapabilityId,
} from '@/capabilities/declarations.generated'
import { i18n } from '@/i18n'
import { stringifyJson5 } from '@/services/json5Document'
import { useToast } from '@/stores/toast'
import {
  isTauri,
  readAiSettings,
  readPermissionsMeta,
  readPermissionsSettingsVersioned,
  writeAiSettings,
  writePermissionsMeta,
  writePermissionsSettings,
} from '@/utils/settingsFs'
import { isConflictError } from '@/utils/tauriInvoke'
import {
  grantedSnapshot,
  normalizeConfirmSkips,
  parsePermissionsMeta,
  sameSnapshot,
  serializePermissionsFile,
  serializePermissionsMeta,
  widenedKeys,
} from './meta'
import type { Principal, ProfiledPrincipalId } from './principal'
import {
  EXTERNAL_DEFAULT_PROFILE,
  EXTERNAL_READ_FLOOR,
  LOCAL_READ_KEYS,
  normalizeProfile,
  PERMISSION_KEYS,
  PERMISSIONS_SCHEMA_VERSION,
  type PermissionKey,
  type PermissionsConfig,
  type PermissionsFileConfig,
  PLUGIN_DEFAULT_PROFILE,
  PROFILED_PRINCIPAL_IDS,
  presetFromMap,
  resolvePermissions,
  THIRD_PARTY_DENY_KEYS,
} from './schema'

/** 欠損時の安全側フォールバック (deny 側 = readonly)。 */
const READONLY_PROFILE: PermissionsConfig = {
  preset: 'readonly',
  custom: {} as never,
}

/**
 * permissions.json5 が壊れて読めないときのフォールバック (#719)。全 principal を
 * readonly に倒す — 新規インストール時デフォルト (plugin = safe + network.external)
 * に倒すと、権限を絞っていたユーザーがファイル破損だけで無言のうちに権限拡大して
 * しまう。破損は異常事態なので最小権限で起動し、ユーザーが設定 UI で復旧できる状態に
 * する (external の Misskey read floor は resolve 時に clampForPrincipal が保証)。
 */
function safeFallbackFile(): PermissionsFileConfig {
  const principals: Record<string, PermissionsConfig> = {}
  for (const id of PROFILED_PRINCIPAL_IDS) {
    principals[id] = normalizeProfile(READONLY_PROFILE, id)
  }
  return {
    schemaVersion: PERMISSIONS_SCHEMA_VERSION,
    principals,
    confirmSkips: {},
  }
}

// --- Defaults ---

/**
 * 新規インストール時のデフォルト。
 *
 * - `ai.chat`: `safe` — AI カラムの tool calling の基本動作 (react / メモ /
 *   クリップ / 下書き / widgets・plugins 書込等の低リスク書込) を初期状態で
 *   妨げない。高リスク (notes.write / account.write / network.external /
 *   vault.use 等) は据え置き opt-in
 * - `plugin`: safe + `network.external` (PLUGIN_DEFAULT_PROFILE #714 followup)
 *   — 外部 API 連携ウィジェットを初期状態で妨げない (http.fetch の都度確認は
 *   残る)。危険権限 (skills.write / tasks.run) は preset に関わらず
 *   clampForPrincipal が恒久 deny する。vault.use は safe で OFF (opt-in) —
 *   接続側の per-connection 開示と合わせた二段 gate (#759)
 * - `ai.heartbeat`: `readonly` — 無人実行は安全側 (#712 §4.4)
 * - `external`: 縮小 custom (#712 §4.4 — 「トークン発行 = Misskey read の
 *   同意」にローカル私的データを含めない)
 * - `scratchpad`: `readonly` — 本人のコードでも全許可 (`user`) は配らない
 *   (#1099)。書き込みは権限ウィンドウ (developer 露出) で明示的に開く
 */
export function defaultPermissionsFile(): PermissionsFileConfig {
  return {
    schemaVersion: PERMISSIONS_SCHEMA_VERSION,
    principals: {
      'ai.chat': { preset: 'safe', custom: {} as never },
      'ai.heartbeat': { preset: 'readonly', custom: {} as never },
      plugin: {
        preset: 'custom',
        custom: { ...PLUGIN_DEFAULT_PROFILE.custom },
      },
      external: {
        preset: 'custom',
        custom: { ...EXTERNAL_DEFAULT_PROFILE.custom },
      },
      scratchpad: { preset: 'readonly', custom: {} as never },
    },
    confirmSkips: {},
  }
}

/**
 * 読み込んだファイルの正規化: 固定 principal の存在保証 + custom map の
 * 欠損キー backfill。未知キー (将来の `plugin:<id>` 等) はそのまま保持する。
 */
export function normalizePermissionsFile(
  parsed: Partial<PermissionsFileConfig> | null | undefined,
): PermissionsFileConfig {
  const base = defaultPermissionsFile()
  const principals: Record<string, PermissionsConfig> = {
    ...(parsed?.principals ?? {}),
  }
  for (const id of PROFILED_PRINCIPAL_IDS) {
    const saved = principals[id] ?? base.principals[id] ?? READONLY_PROFILE
    principals[id] = normalizeProfile(saved, id)
  }
  return {
    schemaVersion: PERMISSIONS_SCHEMA_VERSION,
    principals,
    confirmSkips: normalizeConfirmSkips(parsed?.confirmSkips),
  }
}

// --- 一度きり移行 (ai.json5 → permissions.json5) ---

/** 旧 ai.json5 が持っていた権限系フィールド (移行読込専用)。 */
export interface LegacyAiPermissionFields {
  permissions?: PermissionsConfig
  heartbeat?: { permissions?: PermissionsConfig }
  httpApi?: { permissions?: PermissionsConfig }
}

/**
 * 旧 ai.json5 の 3 プロファイルから permissions.json5 の内容を生成する
 * (#712 §4.4)。純関数 (テスト対象)。
 *
 * - `ai.chat` ← permissions そのまま
 * - `plugin` ← permissions の複製 (第三者 deny floor 等の実効挙動は PR 1c)
 * - `ai.heartbeat` ← resolve(chat) AND resolve(heartbeat) の交差。現状の実効
 *   権限は「絞り込み = heartbeat / enforce = chat」の AND なので、素朴な複製は
 *   権限拡大 (chat=safe/hb=full で今まで拒否された write が無人実行可能) になる
 * - `external` ← httpApi: readonly/safe → LOCAL_READ_KEYS を落とした縮小
 *   custom (意図した縮小・リリースノート明記) / full・custom → そのまま保存
 *   (custom は backfill で deck.read=false が補完される)
 */
export function migrateLegacyPermissions(
  legacy: LegacyAiPermissionFields,
): PermissionsFileConfig {
  const chatRaw = legacy.permissions ?? READONLY_PROFILE
  const chat = normalizeProfile(chatRaw, 'ai.chat')

  // heartbeat: AND 初期化 (実効挙動の厳密保存)
  const hbRaw = legacy.heartbeat?.permissions ?? READONLY_PROFILE
  const hbResolved = resolvePermissions(normalizeProfile(hbRaw, 'ai.heartbeat'))
  const chatResolved = resolvePermissions(chat)
  const andMap = {} as Record<PermissionKey, boolean>
  for (const key of PERMISSION_KEYS) {
    andMap[key] = chatResolved[key] === true && hbResolved[key] === true
  }

  // external: 縮小移行
  const httpRaw = legacy.httpApi?.permissions
  let external: PermissionsConfig
  if (!httpRaw) {
    external = {
      preset: 'custom',
      custom: { ...EXTERNAL_DEFAULT_PROFILE.custom },
    }
  } else if (httpRaw.preset === 'readonly' || httpRaw.preset === 'safe') {
    const custom = resolvePermissions(normalizeProfile(httpRaw, 'external'))
    for (const key of LOCAL_READ_KEYS) custom[key] = false
    external = { preset: 'custom', custom }
  } else {
    // full = 「全部」への明示同意 / custom = 個別編集の明示同意 → そのまま
    // (custom の deck.read 欠損は normalizeProfile が external=false で補完)
    external = normalizeProfile(httpRaw, 'external')
  }

  return {
    schemaVersion: PERMISSIONS_SCHEMA_VERSION,
    principals: {
      'ai.chat': chat,
      'ai.heartbeat': presetFromMap(andMap),
      plugin: { preset: chat.preset, custom: { ...chat.custom } },
      external,
    },
    confirmSkips: {},
  }
}

// --- Composable (singleton) ---
//
// useAiConfig と同型: 全コンポーネントで同じ ref を共有する module-scope
// singleton。権限ウィンドウでの変更が dispatcher の resolve に即反映される。

const _file: Ref<PermissionsFileConfig> = ref(defaultPermissionsFile())
const _initialized: Ref<boolean> = ref(false)
let _initStarted = false
let _initPromise: Promise<void> | null = null
// 進行中の save() の書き込み。reload (再読込) が未完了の書き込みより前の
// 内容を読み戻してメモリ上の変更・確認スキップ記憶を巻き戻さないよう、
// 読込はこれを待ってから走る (#716)。
let _pendingWrite: Promise<unknown> = Promise.resolve()
/** 最後に読んだ / 書いたときの版 (条件付き書込に添える, #1106) */
let _version: string | null = null

/**
 * permissions.json5 の本文 → 正規化済みファイル構造 (純関数)。
 *
 * - パース失敗 (破損) は最小権限 (全 principal readonly) へ倒す (#719)
 * - パースできるが構造が違う (null / 配列 等) は欠損として既定値で埋める
 *
 * Rust 側 external gate (`permissions_profile.rs`) は同じ本文から同じ
 * 解決を独立に行う (#1099)。両者の一致は `golden/vectors.json` で検査する。
 */
export function parsePermissionsFile(content: string): {
  file: PermissionsFileConfig
  error: unknown | null
} {
  try {
    return {
      file: normalizePermissionsFile(
        JSON5.parse(content) as Partial<PermissionsFileConfig>,
      ),
      error: null,
    }
  } catch (e) {
    return { file: safeFallbackFile(), error: e }
  }
}

async function _initFileStorage(): Promise<void> {
  // 進行中の save() の書き込みを待ってから読む (save→reload レースで
  // 未完了の書き込みより前の内容を読み戻さない #716)。
  await _pendingWrite.catch(() => undefined)
  const { content, version } = await readPermissionsSettingsVersioned()
  _version = version
  if (content) {
    const { file, error } = parsePermissionsFile(content)
    if (error !== null) {
      // 破損時はデフォルト (plugin=safe) でなく最小権限へ倒す (#719)
      console.warn('[permissions] failed to parse permissions.json5:', error)
      // 無言で権限を狭めない (#722): ユーザーに最小権限起動を知らせる
      useToast().show(i18n.ts._store.loadFailedMinimal, 'warning')
    }
    await _applyMeta(file, error === null)
    _initialized.value = true
    return
  }

  // permissions.json5 が無い → ai.json5 から一度きり移行
  let migrated = defaultPermissionsFile()
  try {
    const aiContent = await readAiSettings()
    if (aiContent) {
      const parsed = JSON5.parse(aiContent) as LegacyAiPermissionFields &
        Record<string, unknown>
      migrated = migrateLegacyPermissions(parsed)
      // 旧キーを落として ai.json5 を書き戻す (β: dead field を残さない)
      const { permissions: _p, httpApi: _h, ...rest } = parsed
      if (rest.heartbeat && typeof rest.heartbeat === 'object') {
        const { permissions: _hp, ...hbRest } = rest.heartbeat as Record<
          string,
          unknown
        >
        rest.heartbeat = hbRest
      }
      if ('permissions' in parsed || 'httpApi' in parsed) {
        await writeAiSettings(stringifyJson5(rest))
      }
    }
  } catch (e) {
    console.warn('[permissions] migration from ai.json5 failed:', e)
  }
  _file.value = migrated
  try {
    _version = await writePermissionsSettings(
      serializePermissionsFile(_file.value),
      _version,
    )
  } catch (e) {
    console.warn('[permissions] failed to write permissions.json5:', e)
  }
  await _applyMeta(_file.value, true)
  _initialized.value = true
}

/**
 * この機械の状態 (`permissions-meta.json5`、#1333 §4) を方針に重ねる。
 *
 * - `confirmSkips` は状態側が正本。旧形 (permissions.json5 に同居) なら状態側へ
 *   移して permissions.json5 を書き直す
 * - 前回起動時の external / plugin の実効 granted と比べ、広がっていれば 1 回知らせる
 *   (`git pull` や dotfiles マネージャの apply で権限が広がったことに気づけるように)
 */
async function _applyMeta(
  file: PermissionsFileConfig,
  fileIsHealthy: boolean,
): Promise<void> {
  let metaText = ''
  try {
    metaText = await readPermissionsMeta()
  } catch (e) {
    console.warn('[permissions] failed to read permissions-meta.json5:', e)
  }
  const meta = parsePermissionsMeta(metaText)
  const inlineSkips = Object.keys(file.confirmSkips).length > 0
  const migrateInline = metaText.trim().length === 0 && inlineSkips
  _file.value = {
    ...file,
    confirmSkips: migrateInline ? file.confirmSkips : meta.confirmSkips,
  }
  if (!fileIsHealthy) return

  const snapshot = grantedSnapshot(_file.value)
  if (meta.granted) {
    const widened = widenedKeys(meta.granted, snapshot)
    const lines = Object.entries(widened).map(
      ([id, keys]) => `${id}: ${keys.join(', ')}`,
    )
    if (lines.length > 0) {
      useToast().show(
        i18n.tsx._store.permissionsWidened({ changes: lines.join(' / ') }),
        'warning',
      )
    }
  }
  if (migrateInline || !meta.granted || !sameSnapshot(meta.granted, snapshot)) {
    await _writeMeta().catch((e) =>
      console.warn('[permissions] failed to write permissions-meta.json5:', e),
    )
  }
  if (migrateInline) {
    // 同居していた確認の結果を permissions.json5 から外す。初期化は待たない
    // (reload は _pendingWrite を待つので読み戻しの順序は保たれる)
    _pendingWrite = writePermissionsSettings(
      serializePermissionsFile(_file.value),
      _version,
    )
      .then((v) => {
        _version = v
      })
      .catch((e) => {
        console.warn('[permissions] failed to rewrite permissions.json5:', e)
      })
  }
}

/** 状態 (確認スキップ + 実効 granted の写し) を書く。最後に書いた者勝ち */
function _writeMeta(): Promise<void> {
  return writePermissionsMeta(
    serializePermissionsMeta({
      confirmSkips: _file.value.confirmSkips,
      granted: grantedSnapshot(_file.value),
    }),
  )
}

/**
 * permissions.json5 を再読込して singleton に反映する。外部エディタで編集した
 * 場合に AI tool 呼び出し直前のフローで呼ぶ (reloadAiConfig と対)。
 * Rust 側 external gate は同期を待たない — リクエストごとにファイルを直接
 * 読む (#1099) ので、ここで何かを push する必要はない。
 */
export async function reloadPermissionsConfig(): Promise<void> {
  await _initFileStorage()
}

export function usePermissionsConfig() {
  if (!_initStarted) {
    _initStarted = true
    if (isTauri) {
      _initPromise = _initFileStorage().catch((e: unknown) => {
        console.warn('[permissions] initial load failed:', e)
      })
    }
  }

  function save(): void {
    _pendingWrite = writePermissionsSettings(
      serializePermissionsFile(_file.value),
      _version,
    )
      .then(async (v) => {
        _version = v
        // 方針が変わると実効 granted の写しも変わる
        await _writeMeta().catch((e) =>
          console.warn(
            '[permissions] failed to write permissions-meta.json5:',
            e,
          ),
        )
      })
      .catch(async (e: unknown) => {
        if (isConflictError(e)) {
          // 別の書き手が先に書いた (#1106): 最新に揃える。権限は広げる側に
          // 倒さないのが原則なので、こちらの変更は載せ直さない
          console.warn(
            '[permissions] permissions.json5 changed by another writer',
          )
        } else {
          console.warn('[permissions] failed to write permissions.json5:', e)
        }
        // 書けなかった変更をメモリに残すと、UI は絞ったつもりでも Rust 側
        // (ファイルを読む external gate) は旧権限のまま動く (#1099)。永続状態へ
        // 戻して、無言にしない (#722)
        try {
          const { content, version } = await readPermissionsSettingsVersioned()
          _version = version
          if (content) {
            const skips = _file.value.confirmSkips
            _file.value = {
              ...parsePermissionsFile(content).file,
              confirmSkips: skips,
            }
          }
        } catch (e2) {
          console.warn('[permissions] failed to reload after write error:', e2)
        }
        useToast().show(i18n.ts._store.saveFailed, 'error')
      })
  }

  /** 確認の結果だけを書く (方針は触らない) */
  function saveMeta(): void {
    _pendingWrite = _writeMeta().catch((e) => {
      console.warn('[permissions] failed to write permissions-meta.json5:', e)
    })
  }

  return {
    file: _file,
    save,
    saveMeta,
    initialized: _initialized,
  }
}

/**
 * permissions.json5 の初回読込完了を待つ (#716)。起動直後は読込 (async) が
 * 終わる前に autoRun ウィジェット等が dispatch へ到達しうる。デフォルト値
 * (confirmSkips 空・デフォルトプロファイル) での誤判定を防ぐため、dispatcher
 * は判定前にこれを await する。読込不要な環境 (非 Tauri) では即時解決。
 */
export function whenPermissionsReady(): Promise<void> {
  usePermissionsConfig() // 初期化トリガ (singleton)
  return _initPromise ?? Promise.resolve()
}

/** @internal テスト用。state を初期化する。 */
export function _resetPermissionsForTest(): void {
  _file.value = defaultPermissionsFile()
  _initialized.value = false
  _initStarted = false
  _initPromise = null
  _pendingWrite = Promise.resolve()
}

// --- principal → 実効権限の解決 ---

function principalProfileId(principal: Principal): ProfiledPrincipalId | null {
  switch (principal.kind) {
    case 'user':
      return null
    case 'ai.chat':
      return 'ai.chat'
    case 'ai.heartbeat':
      return 'ai.heartbeat'
    case 'plugin':
      return 'plugin'
    case 'external':
      return 'external'
    case 'scratchpad':
      return 'scratchpad'
  }
}

/**
 * principal が従う権限プロファイルを返す。user は null (プロファイル無し =
 * 常時許可)。
 *
 * plugin の分離実効化 (Nd:call の plugin principal 化) は PR 1c — それまで
 * plugin プロファイルは移行で chat 複製として存在するが参照されない。
 */
export function profileFor(principal: Principal): PermissionsConfig | null {
  const id = principalProfileId(principal)
  if (!id) return null
  usePermissionsConfig() // 初期化トリガ (singleton)
  // normalizePermissionsFile が 4 principal の存在を保証するが、
  // 万一欠けていても安全側 (readonly) に倒す — user 扱い (null) にはしない
  return _file.value.principals[id] ?? normalizeProfile(READONLY_PROFILE, id)
}

/**
 * principal 別の floor / ceiling clamp (#712 §3.7 / §3.8 / §5.3 / §6.1)。
 * 保存値は変えず resolve 時にのみ適用する — 権限ウィンドウの表示は
 * disabledKeys 機構が同じ定数を参照して「変更できない事実」を示す。
 *
 * - plugin / external: THIRD_PARTY_DENY_KEYS (AI 指示チャネル + tasks.run) を
 *   恒久 OFF。full preset でも拒否 (「同意しても成立させない」構造的禁止)
 * - external: EXTERNAL_READ_FLOOR (Misskey コンテンツ read 4 キー) を常時 ON
 *
 * plugin の vault.use はここで clamp しない (#759) — Secret Vault 側の
 * per-connection 開示 (`exposedTo: ['plugin']`, default 非開示) が gate になる。
 */
function clampForPrincipal(
  map: Record<PermissionKey, boolean>,
  id: ProfiledPrincipalId,
): Record<PermissionKey, boolean> {
  if (id === 'plugin' || id === 'external') {
    for (const key of THIRD_PARTY_DENY_KEYS) map[key] = false
  }
  if (id === 'external') {
    for (const key of EXTERNAL_READ_FLOOR) map[key] = true
  }
  return map
}

/**
 * principal の実効 granted map。user は null (常時許可の意)。
 * dispatcher の実行時 enforce・一覧フィルタ・meta 系の自己申告が共有する
 * 唯一の判定。
 */
export function resolveFor(
  principal: Principal,
): Record<PermissionKey, boolean> | null {
  const id = principalProfileId(principal)
  if (!id) return null
  if (principal.kind === 'external' && principal.tokenScope) {
    usePermissionsConfig()
    return resolveProfiledIn(_file.value, id, principal.tokenScope)
  }
  return resolveForProfiled(id)
}

/**
 * profiled principal 用の非 null 版 (user を型で除外)。HEARTBEAT daemon の
 * tool 一覧絞り込みなど「必ずプロファイルがある」文脈で使う。
 */
export function resolveForProfiled(
  id: ProfiledPrincipalId,
): Record<PermissionKey, boolean> {
  usePermissionsConfig()
  return resolveProfiledIn(_file.value, id)
}

/**
 * ファイル構造 → principal の実効 granted map (純関数)。Rust 側
 * `permissions_profile::resolve` と同じ意味論 (#1099、golden で一致検査)。
 *
 * `tokenScope` (#1292) は外部トークンの scope。あれば principal の実効権限との
 * AND になる (上限は principal 側のまま)。clamp は principal 側だけに掛ける —
 * read 下限は scope で外せる (post-only のトークンを発行できる) が、恒久 deny は
 * principal 側で既に false なので scope で開くことはない
 */
export function resolveProfiledIn(
  file: PermissionsFileConfig,
  id: ProfiledPrincipalId,
  tokenScope?: PermissionsConfig | null,
): Record<PermissionKey, boolean> {
  const profile = file.principals[id] ?? normalizeProfile(READONLY_PROFILE, id)
  const resolved = clampForPrincipal(resolvePermissions(profile), id)
  if (!tokenScope) return resolved
  const scope = resolvePermissions(tokenScope)
  for (const key of PERMISSION_KEYS) {
    resolved[key] = resolved[key] && scope[key] === true
  }
  return resolved
}

// --- 「今後確認しない」の記憶 (#714) ---
//
// 確認ダイアログで「今後この操作を確認しない」を ON にして許可された
// capability を scope 単位で記憶し、次回以降の確認をスキップする。保存先は
// permissions.json5 — 権限プロファイルと同じく capability から書き換え不能
// (自己昇格防止、ファイル冒頭 doc 参照)。

/**
 * principal の確認スキップ scope。null = スキップ不可 (常に確認)。
 *
 * - `ai.chat` → 'ai.chat' (capability 単位で記憶)
 * - `plugin` → `plugin:<pluginId>` (個体単位 — 1 つのプラグイン / ウィジェット
 *   への同意が他の AiScript に波及しない)
 * - `user` → null (本人操作の confirm は削らない — vault の信頼と同じ規則)
 * - `ai.heartbeat` → null (無人実行。チャットで押した同意の波及はもちろん、
 *   heartbeat 自身のダイアログでの記憶も認めない — 同意すり替え防止 #712 §3.3)
 * - `external` → null (外部アプリの書き込みは都度確認)
 * - `scratchpad` → null (本人のコードだが、記憶を持たせるほどの反復操作面
 *   ではない。必要になったら scope を切る)
 */
export function confirmSkipScope(principal: Principal): string | null {
  switch (principal.kind) {
    case 'ai.chat':
      return 'ai.chat'
    case 'plugin':
      return `plugin:${principal.pluginId}`
    case 'user':
    case 'ai.heartbeat':
    case 'external':
    case 'scratchpad':
      return null
  }
}

/** scope × capability が「今後確認しない」記憶済みかを返す。 */
/**
 * 「次から確認しない」の記憶キー (#1162)。宣言の `confirmKeyParams` があれば引数の値を
 * 混ぜる (`memory.update?target=user`)。notemaid の `confirm_skip_key` と同じ規則
 */
export function confirmSkipKey(
  capabilityId: string,
  params: Record<string, unknown> | undefined,
): string {
  const keyParams =
    CAPABILITY_DECLARATIONS[capabilityId as CapabilityId]?.confirmKeyParams ??
    []
  if (keyParams.length === 0) return capabilityId
  const parts = keyParams.map((k) => {
    const v = params?.[k]
    const s =
      typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v)
    return `${k}=${s}`
  })
  return `${capabilityId}?${parts.join('&')}`
}

/** 記憶キーを表示用に capability の id と引数の部分 (`target=user`) へ分ける */
export function confirmSkipKeyParts(key: string): {
  capabilityId: string
  params: string | null
} {
  const at = key.indexOf('?')
  if (at < 0) return { capabilityId: key, params: null }
  return { capabilityId: key.slice(0, at), params: key.slice(at + 1) }
}

export function isConfirmSkipped(scope: string, capabilityId: string): boolean {
  usePermissionsConfig()
  return _file.value.confirmSkips[scope]?.includes(capabilityId) ?? false
}

/** 「今後確認しない」を記憶して永続化する。 */
export function addConfirmSkip(scope: string, capabilityId: string): void {
  const { file, saveMeta } = usePermissionsConfig()
  const list = file.value.confirmSkips[scope] ?? []
  if (list.includes(capabilityId)) return
  file.value.confirmSkips[scope] = [...list, capabilityId]
  saveMeta()
}

/** 記憶した「今後確認しない」を取り消して永続化する (権限ウィンドウの導線)。 */
export function removeConfirmSkip(scope: string, capabilityId: string): void {
  const { file, saveMeta } = usePermissionsConfig()
  const next = (file.value.confirmSkips[scope] ?? []).filter(
    (id) => id !== capabilityId,
  )
  if (next.length > 0) file.value.confirmSkips[scope] = next
  else delete file.value.confirmSkips[scope]
  saveMeta()
}
