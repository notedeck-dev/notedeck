import { describe, expect, it } from 'vitest'
import { i18n } from '@/i18n'
import { AppError, knownErrorHint } from '@/utils/errors'

describe('AppError.from()', () => {
  it('returns same instance for AppError input', () => {
    const err = new AppError('NETWORK', 'timeout')
    expect(AppError.from(err)).toBe(err)
  })

  it('parses Tauri-style {code, message} object', () => {
    const err = AppError.from({
      code: 'AUTH_NO_TOKEN',
      message: 'Unauthorized',
    })
    expect(err.code).toBe('AUTH_NO_TOKEN')
    expect(err.message).toBe('Unauthorized')
    expect(err.apiCode).toBeNull()
  })

  it('i18n の手がかりがあれば表示言語の文言にする (#135)', () => {
    const err = AppError.from({
      code: 'AUTH_CREDENTIAL_MISSING',
      message: 'No API key is set for the connection “x”',
      apiCode: null,
      i18n: { key: '_native.ai.apiKeyMissing', params: { name: 'x' } },
    })
    expect(err.code).toBe('AUTH_CREDENTIAL_MISSING')
    expect(err.message).toBe('接続「x」の API キーが設定されていません')
  })

  it('辞書に無い手がかりは英語の正本文のまま', () => {
    const err = AppError.from({
      code: 'INVALID_INPUT',
      message: 'Canonical',
      i18n: { key: '_native.gone', params: {} },
    })
    expect(err.message).toBe('Canonical')
  })

  it('keeps the server-supplied apiCode', () => {
    const err = AppError.from({
      code: 'API',
      message: 'notes/show: NO_SUCH_NOTE: gone',
      apiCode: 'NO_SUCH_NOTE',
    })
    expect(err.apiCode).toBe('NO_SUCH_NOTE')
    expect(err.displayCode).toBe('NO_SUCH_NOTE')
  })

  it('displayCode falls back to code when the server gave none', () => {
    expect(new AppError('CONNECTION_CLOSED', 'closed').displayCode).toBe(
      'CONNECTION_CLOSED',
    )
  })

  it('wraps plain string as UNKNOWN', () => {
    const err = AppError.from('something went wrong')
    expect(err.code).toBe('UNKNOWN')
    expect(err.message).toBe('something went wrong')
  })

  it('wraps Error instance as UNKNOWN', () => {
    const err = AppError.from(new TypeError('bad type'))
    expect(err.code).toBe('UNKNOWN')
    expect(err.message).toBe('bad type')
  })

  it('wraps null as UNKNOWN', () => {
    const err = AppError.from(null)
    expect(err.code).toBe('UNKNOWN')
    expect(err.message).toBe('null')
  })

  it('wraps undefined as UNKNOWN', () => {
    const err = AppError.from(undefined)
    expect(err.code).toBe('UNKNOWN')
    expect(err.message).toBe('undefined')
  })

  it('wraps number as UNKNOWN', () => {
    const err = AppError.from(42)
    expect(err.code).toBe('UNKNOWN')
    expect(err.message).toBe('42')
  })

  it('isNetwork returns true for NETWORK and CONNECTION_CLOSED', () => {
    expect(new AppError('NETWORK', 'err').isNetwork).toBe(true)
    expect(new AppError('CONNECTION_CLOSED', 'err').isNetwork).toBe(true)
    expect(new AppError('AUTH_NO_TOKEN', 'err').isNetwork).toBe(false)
  })

  it('isAuth returns true for every AUTH_ kind and ACCOUNT_NOT_FOUND', () => {
    expect(new AppError('AUTH_NO_TOKEN', 'err').isAuth).toBe(true)
    expect(new AppError('AUTH_MIAUTH_PENDING', 'err').isAuth).toBe(true)
    expect(new AppError('AUTH_SESSION_INVALID', 'err').isAuth).toBe(true)
    expect(new AppError('AUTH_CREDENTIAL_MISSING', 'err').isAuth).toBe(true)
    expect(new AppError('ACCOUNT_NOT_FOUND', 'err').isAuth).toBe(true)
    expect(new AppError('NETWORK', 'err').isAuth).toBe(false)
  })

  it('isAuth detects token expiry inside API errors', () => {
    // notecli は HTTP 401 を code='API' に潰すため、サーバー由来の apiCode で判定する。
    // message の文言には依存しない
    expect(
      AppError.from({
        code: 'API',
        message: 'サーバーからのメッセージ',
        apiCode: 'AUTHENTICATION_FAILED',
      }).isAuth,
    ).toBe(true)
    expect(
      AppError.from({
        code: 'API',
        message: 'サーバーからのメッセージ',
        apiCode: 'CREDENTIAL_REQUIRED',
      }).isAuth,
    ).toBe(true)
    expect(
      AppError.from({
        code: 'API',
        message: 'notes/timeline: RATE_LIMIT_EXCEEDED: slow down',
        apiCode: 'RATE_LIMIT_EXCEEDED',
      }).isAuth,
    ).toBe(false)
  })
})

describe('AppError: レート制限 (#1271)', () => {
  it('RATE_LIMITED は isRateLimited で、待ち時間を retryAfterMs に持つ', () => {
    const err = AppError.from({
      code: 'RATE_LIMITED',
      message: 'notes/timeline: rate limit exceeded',
      apiCode: 'RATE_LIMIT_EXCEEDED',
      i18n: null,
      retryAfterMs: 7000,
    })
    expect(err.code).toBe('RATE_LIMITED')
    expect(err.isRateLimited).toBe(true)
    expect(err.retryAfterMs).toBe(7000)
    expect(err.isNetwork).toBe(false)
    expect(err.isAuth).toBe(false)
  })

  it('待ち時間が無い (null / 欠落) ときは retryAfterMs が null', () => {
    expect(
      AppError.from({ code: 'RATE_LIMITED', message: 'x', retryAfterMs: null })
        .retryAfterMs,
    ).toBeNull()
    expect(
      AppError.from({ code: 'RATE_LIMITED', message: 'x' }).retryAfterMs,
    ).toBeNull()
  })

  it('一般の API エラーは isRateLimited でない', () => {
    const err = AppError.from({
      code: 'API',
      message: 'x',
      apiCode: 'NO_SUCH_NOTE',
      retryAfterMs: null,
    })
    expect(err.isRateLimited).toBe(false)
    expect(err.retryAfterMs).toBeNull()
  })
})

describe('AppError.hint: 失敗 toast に添える「次の手」', () => {
  it('通信の失敗は回線の確認を案内する', () => {
    expect(new AppError('NETWORK', 'timeout').hint).toBe(
      i18n.ts._errors.network,
    )
    expect(new AppError('CONNECTION_CLOSED', 'x').hint).toBe(
      i18n.ts._errors.network,
    )
  })

  it('レート制限は待つよう案内する', () => {
    expect(new AppError('RATE_LIMITED', 'x').hint).toBe(
      i18n.ts._errors.rateLimited,
    )
  })

  it('オフラインモードは解除を案内する', () => {
    expect(new AppError('OFFLINE_MODE', 'x').hint).toBe(
      i18n.ts._errors.offlineModeHint,
    )
  })

  it('認証切れは再ログインを案内する (サーバー由来の失効も)', () => {
    expect(new AppError('AUTH_NO_TOKEN', 'x').hint).toBe(
      i18n.ts._errors.authRequired,
    )
    expect(new AppError('API', 'x', 'AUTHENTICATION_FAILED').hint).toBe(
      i18n.ts._errors.authRequired,
    )
  })

  it('未知のコードだけコードを見せる', () => {
    expect(new AppError('INTERNAL', 'x').hint).toBe(
      i18n.tsx._errors.unknownCode({ code: 'INTERNAL' }),
    )
    expect(new AppError('API', 'x', 'NO_SUCH_NOTE').hint).toContain(
      'NO_SUCH_NOTE',
    )
  })

  it('サーバー側の内部エラーと読めない応答は生のコードではなく一文にする', () => {
    expect(new AppError('API', 'x', 'INTERNAL_ERROR').hint).toBe(
      i18n.ts._errors.serverError,
    )
    expect(new AppError('JSON', 'x').hint).toBe(i18n.ts._errors.invalidResponse)
  })

  it('knownErrorHint は未知のコードで null', () => {
    expect(knownErrorHint(new AppError('INTERNAL', 'x'))).toBeNull()
    expect(knownErrorHint(new AppError('NETWORK', 'x'))).toBe(
      i18n.ts._errors.network,
    )
  })
})
