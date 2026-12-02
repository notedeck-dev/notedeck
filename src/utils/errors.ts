import { i18n } from '@/i18n'

/** 認証エラーの内訳。正本は notecli の `AuthErrorKind`。 */
export type AuthErrorCode =
  | 'AUTH_NO_TOKEN'
  | 'AUTH_MIAUTH_FAILED'
  | 'AUTH_MIAUTH_PENDING'
  | 'AUTH_MIAUTH_MALFORMED'
  | 'AUTH_SESSION_INVALID'
  | 'AUTH_CREDENTIAL_MISSING'

/** 正本は notecli の `NoteDeckError::code()`。 */
export type ErrorCode =
  | 'DATABASE'
  | 'NETWORK'
  | 'JSON'
  | 'ACCOUNT_NOT_FOUND'
  | 'API'
  | 'RATE_LIMITED'
  | AuthErrorCode
  // 手動のオフラインモード中に Misskey への送信を断った (#1350)。認証エラーにも
  // 通信エラーにも数えない (再ログインの案内も、自動の再試行もしない)
  | 'OFFLINE_MODE'
  | 'NO_CONNECTION'
  | 'CONNECTION_CLOSED'
  | 'INVALID_INPUT'
  | 'KEYCHAIN'
  | 'INTERNAL'
  | 'UNKNOWN'

export function authErrorMessage(): string {
  return i18n.ts._errors.authRequired
}

/**
 * 既知の失敗を「何が起きたか + 次の手」の一文にする。toast (`AppError.hint`) と
 * 空表示 (ColumnEmptyState) が同じ文を出すための唯一の対応表。未知は null
 */
export function knownErrorHint(err: AppError): string | null {
  if (err.code === 'OFFLINE_MODE') return i18n.ts._errors.offlineModeHint
  if (err.isAuth) return authErrorMessage()
  if (err.isRateLimited) return i18n.ts._errors.rateLimited
  if (err.isNetwork) return i18n.ts._errors.network
  // Misskey が 5xx で返す内部エラーと、応答を解釈できなかった場合。利用者が
  // 打てる手は同じ (待つ) なので、コードは見せない
  if (err.apiCode === 'INTERNAL_ERROR') return i18n.ts._errors.serverError
  if (err.code === 'JSON') return i18n.ts._errors.invalidResponse
  return null
}

/** サーバーが「この資格情報では通せない」と返すときの Misskey エラーコード */
const AUTH_API_CODES = new Set(['AUTHENTICATION_FAILED', 'CREDENTIAL_REQUIRED'])

/**
 * Rust の利用者向けエラー (`NoteDeckError::Localized`) は、英語の正本文と
 * 表示言語で描き直す手がかり `{ key, params }` を持つ (#135)。辞書を読む前
 * (起動の途中) や辞書に無いキーでは英語の正本文のまま使う
 */
function localizedMessage(hint: unknown, fallback: string): string {
  if (typeof hint !== 'object' || hint === null) return fallback
  const { key, params } = hint as {
    key?: unknown
    params?: Record<string, unknown>
  }
  if (typeof key !== 'string') return fallback
  try {
    return i18n.byKey(key, params ?? {}) ?? fallback
  } catch {
    return fallback
  }
}

export class AppError extends Error {
  readonly code: ErrorCode
  /** Misskey が返した `error.code`。API エラー以外では null */
  readonly apiCode: string | null
  /** レート制限の再試行までの待ち時間 (ms、#1271)。分からない / 制限以外は null */
  readonly retryAfterMs: number | null

  constructor(
    code: ErrorCode,
    message: string,
    apiCode: string | null = null,
    retryAfterMs: number | null = null,
  ) {
    super(message)
    this.code = code
    this.apiCode = apiCode
    this.retryAfterMs = retryAfterMs
    this.name = 'AppError'
  }

  get isNetwork(): boolean {
    return this.code === 'NETWORK' || this.code === 'CONNECTION_CLOSED'
  }

  /** サーバーのレート制限 (HTTP 429)。一時的な状態なので一般エラーの再試行にしない */
  get isRateLimited(): boolean {
    return this.code === 'RATE_LIMITED'
  }

  get isAuth(): boolean {
    if (this.code.startsWith('AUTH_') || this.code === 'ACCOUNT_NOT_FOUND') {
      return true
    }
    // サーバー側のトークン失効はコア層で code='API' に潰れて届くため、
    // サーバー由来の error.code で判定する
    return this.apiCode !== null && AUTH_API_CODES.has(this.apiCode)
  }

  /** toast 用のエラーコード。API エラーならサーバー由来の Misskey コード */
  get displayCode(): string {
    return this.apiCode ?? this.code
  }

  /** 失敗文言に添える一文。既知の失敗は次の手、未知のコードだけコードを見せる */
  get hint(): string {
    return (
      knownErrorHint(this) ??
      i18n.tsx._errors.unknownCode({ code: this.displayCode })
    )
  }

  /** Parse an error from Tauri invoke rejection or any thrown value */
  static from(e: unknown): AppError {
    if (e instanceof AppError) return e
    if (typeof e === 'object' && e !== null && 'code' in e && 'message' in e) {
      const apiCode = (e as { apiCode?: unknown }).apiCode
      const retryAfterMs = (e as { retryAfterMs?: unknown }).retryAfterMs
      const message = extractErrorMessage((e as { message: unknown }).message)
      return new AppError(
        (e as { code: string }).code as ErrorCode,
        localizedMessage((e as { i18n?: unknown }).i18n, message),
        typeof apiCode === 'string' ? apiCode : null,
        typeof retryAfterMs === 'number' ? retryAfterMs : null,
      )
    }
    if (typeof e === 'string') return new AppError('UNKNOWN', e)
    if (e instanceof Error) return new AppError('UNKNOWN', e.message)
    return new AppError('UNKNOWN', extractErrorMessage(e))
  }
}

/**
 * 任意の値から「表示可能なエラーメッセージ文字列」を抽出する。
 * `String({})` が `[object Object]` を返してしまうのを避け、
 * オブジェクトは JSON 表現で読める形に正規化する。
 */
export function extractErrorMessage(e: unknown): string {
  if (e === null) return 'null'
  if (e === undefined) return 'undefined'
  if (typeof e === 'string') return e
  if (typeof e === 'number' || typeof e === 'boolean') return String(e)
  if (e instanceof Error) return e.message
  if (typeof e === 'object') {
    // 既知の shape を優先抽出
    const o = e as Record<string, unknown>
    if (typeof o.message === 'string') return o.message
    if (typeof o.message === 'object' && o.message !== null) {
      return extractErrorMessage(o.message)
    }
    if (typeof o.error === 'string') return o.error
    if (typeof o.detail === 'string') return o.detail
    if (typeof o.code === 'string') return o.code
    // フォールバック: JSON 形式 (循環参照は捕捉)
    try {
      return JSON.stringify(e)
    } catch {
      return Object.prototype.toString.call(e)
    }
  }
  return String(e)
}
