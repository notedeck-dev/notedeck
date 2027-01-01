/**
 * 経過時間の相対表示 (#704 H)。
 *
 * 表記は画面ごとに持たず、ここを唯一の実装にする。段・丸め方・文言は
 * 本家 Misskey の formatRelativeTime に揃えている (#1045): 本家から来た人が
 * 同じノートを同じ表記で読めるように。
 *
 * 未来向きの表示 (予約投稿の「あと 30 分」) は語彙も丸め方も別物なので
 * scheduleFormat.ts が持つ。こちらは過去向き専用。
 */

import { i18n } from '@/i18n'

// 表示言語が変わったときだけ作り直して使い回す
let formatLang = ''
let ABSOLUTE: Intl.DateTimeFormat

function absoluteFormatter() {
  if (formatLang !== i18n.lang) {
    formatLang = i18n.lang
    ABSOLUTE = new Intl.DateTimeFormat(formatLang, {
      dateStyle: 'medium',
      timeStyle: 'short',
    })
  }
  return ABSOLUTE
}

// ISO 文字列の parse 結果だけを持つ。ラベルは「今との差」で変わるので
// キャッシュすると古い表記が分の境目まで居座る。
// エントリは分ごとに捨てて、長時間動かしたときに無制限に育つのを防ぐ。
const parsedCache = new Map<string, number>()
let lastMinute = -1

/**
 * ISO 文字列または epoch ミリ秒を「5分前」の形にする。
 *
 * `nowMs` は定期更新する ref を渡すためのもの (渡さなければ現在時刻)。
 * 呼び出し側がタイマーで再描画したいとき、その ref をここへ通せば
 * リアクティブな依存になる。
 */
export function formatTime(
  at: string | number | null | undefined,
  nowMs = Date.now(),
): string {
  if (at === null || at === undefined || at === '') return ''
  const currentMinute = Math.floor(nowMs / 60000)

  if (currentMinute !== lastMinute) {
    parsedCache.clear()
    lastMinute = currentMinute
  }

  let atMs: number
  if (typeof at === 'number') {
    atMs = at
  } else {
    const cached = parsedCache.get(at)
    if (cached !== undefined) {
      atMs = cached
    } else {
      atMs = new Date(at).getTime()
      parsedCache.set(at, atMs)
    }
  }
  if (Number.isNaN(atMs)) return ''
  return relative(nowMs - atMs)
}

const MINUTE = 60
const HOUR = 3600
const DAY = 86_400
const WEEK = 604_800
const MONTH = 2_592_000
const YEAR = 31_536_000

function relative(diffMs: number): string {
  // 辞書のキーは別名を介さず書く (使われていないキーの検査が静的な参照を見る)
  const ago = diffMs / 1000
  if (ago >= YEAR) return i18n.tsx._time.yearsAgo({ n: Math.round(ago / YEAR) })
  if (ago >= MONTH)
    return i18n.tsx._time.monthsAgo({ n: Math.round(ago / MONTH) })
  if (ago >= WEEK) return i18n.tsx._time.weeksAgo({ n: Math.round(ago / WEEK) })
  if (ago >= DAY) return i18n.tsx._time.daysAgo({ n: Math.round(ago / DAY) })
  if (ago >= HOUR) return i18n.tsx._time.hoursAgo({ n: Math.round(ago / HOUR) })
  if (ago >= MINUTE)
    return i18n.tsx._time.minutesAgo({ n: Math.floor(ago / MINUTE) })
  if (ago >= 10) return i18n.tsx._time.secondsAgo({ n: Math.floor(ago) })
  // 未来の時刻 (サーバーとの時計ずれ等) は「N分後」にせず現在扱いにする
  return i18n.ts._time.justNow
}

/** <time> の title に出す絶対時刻 ("2025/06/15 20:45")。 */
export function formatAbsoluteTime(
  at: string | number | null | undefined,
): string {
  if (at === null || at === undefined || at === '') return ''
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  return absoluteFormatter().format(date)
}

const YEAR_MS = 365 * 86_400_000

/**
 * ミュートの期限 (#1260) — 「10/18 15:30」のように月日 + 時分だけ (秒なし)。
 * メニューから付けられる期限は最長 1 週間なので年は省くが、API 経由では
 * 任意の期限が入りうるので 1 年以上先なら年も出す (誤読を防ぐ)。
 */
export function formatMuteExpiry(at: number, nowMs = Date.now()): string {
  if (!Number.isFinite(at)) return ''
  const withYear = at - nowMs >= YEAR_MS
  return new Intl.DateTimeFormat(i18n.lang, {
    ...(withYear ? { year: 'numeric' } : {}),
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(at))
}

/** <time datetime> 属性の値 (ISO 8601)。読めない値では属性ごと落とす。 */
export function toDatetimeAttr(
  at: string | number | null | undefined,
): string | undefined {
  if (at === null || at === undefined || at === '') return undefined
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return undefined
  return date.toISOString()
}
