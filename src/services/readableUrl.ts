/**
 * URL を「人が読む形」にする (#1474)。表示専用で、リンク先には使わない。
 *
 * 本文の URL は mfm-js が ASCII しか URL と見なさないので、日本語ドメインは
 * punycode (`xn--…`)、日本語の path は percent-encoding で届く。そのまま出すと
 * どこへのリンクか読めない。
 */

const BASE = 36
const T_MIN = 1
const T_MAX = 26
const SKEW = 38
const DAMP = 700
const INITIAL_BIAS = 72
const INITIAL_N = 128

function digitOf(code: number): number {
  if (code >= 48 && code <= 57) return code - 22 // 0-9 → 26-35
  if (code >= 65 && code <= 90) return code - 65 // A-Z → 0-25
  if (code >= 97 && code <= 122) return code - 97 // a-z → 0-25
  return BASE
}

function adapt(delta: number, numPoints: number, first: boolean): number {
  let d = first ? Math.floor(delta / DAMP) : delta >> 1
  d += Math.floor(d / numPoints)
  let k = 0
  while (d > ((BASE - T_MIN) * T_MAX) >> 1) {
    d = Math.floor(d / (BASE - T_MIN))
    k += BASE
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + SKEW))
}

/** RFC 3492 の復号。壊れた入力は null */
function decodeLabel(input: string): string | null {
  const output: number[] = []
  const basicEnd = input.lastIndexOf('-')
  for (let j = 0; j < basicEnd; j++) {
    const c = input.charCodeAt(j)
    if (c >= 0x80) return null
    output.push(c)
  }
  let n = INITIAL_N
  let i = 0
  let bias = INITIAL_BIAS
  let index = basicEnd > 0 ? basicEnd + 1 : 0
  if (index >= input.length) return null
  while (index < input.length) {
    const oldI = i
    let w = 1
    for (let k = BASE; ; k += BASE) {
      if (index >= input.length) return null
      const digit = digitOf(input.charCodeAt(index++))
      if (digit >= BASE) return null
      i += digit * w
      const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias
      if (digit < t) break
      w *= BASE - t
    }
    const len = output.length + 1
    bias = adapt(i - oldI, len, oldI === 0)
    n += Math.floor(i / len)
    i %= len
    if (n > 0x10ffff) return null
    output.splice(i++, 0, n)
  }
  return String.fromCodePoint(...output)
}

/** host の `xn--` ラベルを元の文字に戻す。戻せないラベルはそのまま */
export function punycodeToUnicode(host: string): string {
  return host
    .split('.')
    .map((label) =>
      /^xn--/i.test(label) ? (decodeLabel(label.slice(4)) ?? label) : label,
    )
    .join('.')
}

/** 区切りの意味を持つ文字 (`%2F` など) は残して percent-encoding を戻す */
function decodeReadable(part: string): string {
  try {
    return decodeURI(part)
  } catch {
    return part
  }
}

const URL_PARTS =
  /^([a-z][a-z0-9+.-]*:\/\/)((?:[^/?#@]*@)?)([^/?#:]*)(:\d+)?(.*)$/i

/**
 * 表示用の URL。punycode の host と percent-encoding された path / query / hash を
 * 読める形に戻す。組み立て直さず元の文字列の該当箇所だけを置き換えるので、
 * 戻すものが無い URL は 1 文字も変わらない。
 */
export function readableUrl(url: string): string {
  const m = URL_PARTS.exec(url)
  if (!m) return url
  const [, scheme = '', userinfo = '', host = '', port = '', rest = ''] = m
  return (
    scheme + userinfo + punycodeToUnicode(host) + port + decodeReadable(rest)
  )
}
