// fallback の無い var(--nd-*) は、どこかで定義されている変数だけを指す。
//
// 未定義の変数を fallback 無しで引くと、その宣言は無効になって値が継承か初期値に
// 落ちる (hover の背景が出ない、placeholder が本文と同じ色になる)。エラーにも警告にも
// ならず、見た目でしか気づけないので機械検査に落とす。
//
// 「定義されている」は次のどれか:
// - src のスタイル (css / scss / vue) に `--nd-x:` の宣言がある
// - src の ts / vue に `'--nd-x'` の文字列がある (setProperty / インライン style)
// - 組み込みテーマ (_dark / _light) の props のキー (applier が `--nd-<キー>` で当てる)
//
// 外部のテーマだけが持つ変数を使うときは `var(--nd-x, <fallback>)` と書く。

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import JSON5 from 'json5'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '../..')
const SRC = join(ROOT, 'src')

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(p)
    else if (/\.(ts|vue|css|scss)$/.test(entry.name)) yield p
  }
}

describe('CSS 変数 (--nd-*) の定義', () => {
  it('fallback 無しで引く変数はどこかで定義されている', () => {
    const defined = new Set<string>()
    for (const name of ['_dark.json5', '_light.json5']) {
      const theme = JSON5.parse(
        readFileSync(join(SRC, 'theme', name), 'utf8'),
      ) as { props: Record<string, string> }
      for (const key of Object.keys(theme.props)) defined.add(`--nd-${key}`)
    }
    const uses: { file: string; name: string }[] = []
    for (const file of walk(SRC)) {
      const text = readFileSync(file, 'utf8')
      for (const m of text.matchAll(/(--nd-[\w-]+)\s*:/g)) defined.add(m[1])
      for (const m of text.matchAll(/['"`](--nd-[\w-]+)['"`]/g))
        defined.add(m[1])
      if (file.endsWith('.ts')) continue
      for (const m of text.matchAll(/var\(\s*(--nd-[\w-]+)\s*\)/g))
        uses.push({ file: relative(ROOT, file), name: m[1] })
    }
    const undefinedUses = uses
      .filter((u) => !defined.has(u.name))
      .map((u) => `${u.file}: ${u.name}`)
    expect(undefinedUses).toEqual([])
  })
})
