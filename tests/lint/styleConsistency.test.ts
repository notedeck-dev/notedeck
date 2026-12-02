// 「同じ状態は同じ見た目」を機械検査に落とす。
//
// 無効・フォーカス・押下・重なり・スクロールバーは、部品ごとに数値を直書きすると
// 画面ごとに少しずつ違う見た目になる (無効の薄さが 6 通り、押下の縮みが 4 通り)。
// 定義は src/styles/ に 1 つずつ置き、各部品はそれを引く。
//
// - disabled-opacity: `:disabled` / `[disabled]` / `[aria-disabled]` の規則で opacity の
//   数値を直書きしない (--nd-disabled-opacity / --nd-disabled-opacity-dim)
// - outline-none: `outline: none` / `outline: 0` を書いたら、同じファイルの同じ部品に
//   :focus / :focus-visible / :focus-within の代わりの表示を置く
// - active-scale: `:active` の規則で 1 未満の scale を直書きしない (--nd-active-scale*)
// - z-index: 0〜2 以外の z-index を直書きしない (--nd-z-*)
// - scrollbar: scrollbar-color / scrollbar-width: thin は global.css の既定だけ
//   (隠す = scrollbar-width: none は可)
// - touch-target: <button> に付くクラスの規則が width / height とも固定 px で、
//   小さい方が 28px 未満なら `@include touch-target` を持つ (タッチ環境でだけ
//   当たり判定を広げる。src/styles/_buttons.scss)。行ベースの近似で、入れ子の規則と
//   幅が成り行きのピル型は見ない。こちらの凍結は "パス: クラス名"
// - icon-opacity: 同じく <button> に付く固定寸法のクラスの規則で、静止時の opacity を
//   数値で直書きしない (--nd-icon-opacity*。0 と 1 は可)
//
// 方針はラチェット。直しきれない既存分は ALLOWED に "パス: 規則" で凍結する。

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '../..')
const SRC = join(ROOT, 'src')

const CONTAINER =
  'プログラムからフォーカスを移すだけの容器 (シート / メニュー / スクロール領域)。操作対象は中の項目で、項目側がリングを持つ'
const EDITING =
  '編集中だけ現れる欄。現れている間は常にアクセント色の枠で囲まれている'
const LOCAL_Z =
  '部品の中だけの重なり順 (貼り付くヘッダー・バナー・つまみ)。全体の層 (--nd-z-*) とは別'
const ALLOWED: Record<string, string> = {
  'src/components/common/AccountPickerSheet.vue: outline-none': CONTAINER,
  'src/components/common/CommandPalette.vue: outline-none': EDITING,
  'src/components/common/CommandPalette.vue: scrollbar':
    'IDE 面の候補リスト。面の色に合わせた専用のつまみ色',
  'src/components/common/MkAutocompletePopup.vue: z-index': LOCAL_Z,
  'src/components/common/MkPostForm.vue: disabled-opacity':
    '投稿ボタンだけ 0.7 のまま据え置き (本家の投稿フォーム由来の値とみられる。寄せるなら画面確認とセット)',
  'src/components/common/MkPostForm.vue: outline-none':
    '投稿フォームの本文・CW・予約日時の欄。フォーム全体が 1 つの入力面で、欄ごとの枠を持たない',
  'src/components/common/MkPostForm.vue: z-index': LOCAL_Z,
  'src/components/common/notifications/NotificationCenter.vue: outline-none':
    CONTAINER,
  'src/components/common/notifications/NotificationInboxList.vue: outline-none':
    CONTAINER,
  'src/components/deck/DeckColumn.vue: z-index': LOCAL_Z,
  'src/components/deck/DeckLaunchPad.vue: outline-none': CONTAINER,
  'src/components/deck/DeckLayout.vue: outline-none': CONTAINER,
  'src/components/deck/DeckNavbar.vue: z-index': LOCAL_Z,
  'src/components/deck/DeckProfileMenu.vue: outline-none': CONTAINER,
  'src/components/deck/DeckSettingsMenu.vue: outline-none': CONTAINER,
  'src/components/deck/DeckStackCell.vue: z-index': LOCAL_Z,
  'src/components/deck/DeckWindow.vue: z-index': LOCAL_Z,
  'src/components/deck/NavAccountMenu.vue: outline-none': CONTAINER,
  'src/components/deck/NewNotesBanner.vue: z-index': LOCAL_Z,
  'src/components/deck/column-common.module.scss: z-index': LOCAL_Z,
  'src/components/dev/DevDashboard.vue: z-index': LOCAL_Z,
  'src/components/window/GalleryDetailContent.vue: outline-none': CONTAINER,
  'src/components/window/NoteDetailContent.vue: z-index': LOCAL_Z,
  'src/components/window/PluginsContent.vue: outline-none': EDITING,
  'src/components/window/WidgetEditContent.vue: outline-none': EDITING,
  'src/components/window/ai-settings/AiPersonalitySection.vue: outline-none':
    EDITING,
  'src/components/window/user-profile/UserProfileHero.vue: z-index': LOCAL_Z,
  'src/components/window/user-profile/UserProfileNotesList.vue: z-index':
    LOCAL_Z,
  'src/views/NoteDetailPage.vue: z-index': LOCAL_Z,
  'src/views/UserProfilePage.vue: z-index': LOCAL_Z,
}

const CORNER =
  '親の角に重ねた削除ボタン (position: absolute)。広げると親 (ドラッグ / 選択の対象) を覆う'
const OWN_AFTER = '::after を見た目に使っている (mixin と両立しない)'
const ALLOWED_TOUCH: Record<string, string> = {
  'src/components/common/form/FormSwitch.vue: track':
    'スイッチ (40x22)。行ごと押せる使い方 (FormSwitchRow) が主で、上下に並ぶ行の間隔を使う側が決める',
  'src/components/deck/DeckNavbar.vue: subButtonClickable':
    '幅だけ細い帯 (24x42)。高さは足りていて、横は隣のナビ項目に重なる',
  'src/components/deck/DeckStreamInspectorColumn.vue: mark': OWN_AFTER,
  'src/components/dev/DevDashboard.vue: navToggle':
    '開発用のダッシュボード (ブラウザでだけ開く)',
  'src/components/tutorial/TutorialContent.vue: dot': OWN_AFTER,
  'src/components/window/NavEditorContent.vue: tabRemoveBtn': CORNER,
  'src/components/window/PostFormEditorContent.vue: removeBtn': CORNER,
  'src/components/window/ProfileEditorContent.vue: removeBtn': CORNER,
}

const ALLOWED_ICON_OPACITY: Record<string, string> = {
  'src/components/deck/DeckStreamInspectorColumn.vue: mark':
    '購読の印。有効 / 無効を濃さで見分けるので、アイコンボタンの段より濃い',
  'src/components/dev/DevDashboard.vue: navToggle':
    '開発用のダッシュボード (ブラウザでだけ開く)',
}

interface Decl {
  /** 入れ子の外側から順に並べたセレクタ */
  chain: string[]
  prop: string
  value: string
}

function styleFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...styleFiles(path))
    else if (/\.(vue|css|scss)$/.test(entry.name)) out.push(path)
  }
  return out
}

/** 入れ子 (SCSS) を追いながら宣言を列挙する。`@include x` は prop '@include' で返す */
function declarations(file: string, src = readFileSync(file, 'utf-8')): Decl[] {
  const css = (
    file.endsWith('.vue')
      ? [...src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
          .map((m) => m[1])
          .join('\n')
      : src
  )
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  const out: Decl[] = []
  const chain: string[] = []
  let buf = ''
  let paren = 0
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]
    if (ch === '(' || (ch === '{' && css[i - 1] === '#')) paren++
    else if (paren > 0 && (ch === ')' || ch === '}')) paren--
    else if (paren === 0 && ch === '{') {
      chain.push(buf.trim().replace(/\s+/g, ' '))
      buf = ''
      continue
    } else if (paren === 0 && (ch === '}' || ch === ';')) {
      const text = buf.trim().replace(/\s+/g, ' ')
      const decl = text.match(/^([\w-]+)\s*:\s*(.+)$/)
      const include = text.match(/^@include\s+(.+)$/)
      if (decl) out.push({ chain: [...chain], prop: decl[1], value: decl[2] })
      else if (include)
        out.push({ chain: [...chain], prop: '@include', value: include[1] })
      buf = ''
      if (ch === '}') chain.pop()
      continue
    }
    buf += ch
  }
  return out
}

/** `:not(...)` の中は「その状態ではない」なので外して見る */
const own = (selector: string) => selector.replace(/:not\([^()]*\)/g, '')
const last = (d: Decl) => own(d.chain[d.chain.length - 1] ?? '')

const FOCUS = /:focus(-visible|-within)?\b/
const FOCUS_SHOWN =
  /^(outline|box-shadow|border(-[a-z]+)*|background(-color)?)$/

/**
 * `outline: none` の代わりの表示があるか。同じ部品 (先頭のクラス名が同じ) の
 * :focus 系の規則か、枠なしの入力欄を包む側の :focus-within (ファイル内のどれか)
 */
function hasFocusAlternative(none: Decl, all: Decl[]): boolean {
  const name = none.chain.join(' ').match(/\.[\w-]+/)?.[0] ?? ''
  return all.some((d) => {
    const selector = d.chain.join(' ')
    const shown =
      (FOCUS_SHOWN.test(d.prop) && !/^(none|0)$/.test(d.value)) ||
      (d.prop === '@include' && /^nd-(focus-ring|interactive)/.test(d.value))
    return (
      shown &&
      (selector.includes(':focus-within') ||
        (FOCUS.test(selector) && selector.includes(name)))
    )
  })
}

const RULES: Record<string, (all: Decl[], rel: string) => boolean> = {
  'disabled-opacity': (all) =>
    all.some(
      (d) =>
        d.prop === 'opacity' &&
        /:disabled|\[disabled|\[aria-disabled/.test(last(d)) &&
        /^[\d.]+%?$/.test(d.value),
    ),
  'outline-none': (all) =>
    all.some(
      (d) =>
        d.prop === 'outline' &&
        /^(none|0)$/.test(d.value) &&
        !hasFocusAlternative(d, all),
    ),
  'active-scale': (all) =>
    all.some(
      (d) =>
        /:active\b/.test(own(d.chain.join(' '))) &&
        ((d.prop === 'transform' && /scale\(\s*0?\.\d+\s*\)/.test(d.value)) ||
          (d.prop === 'scale' && /^0?\.\d+$/.test(d.value))),
    ),
  'z-index': (all) =>
    all.some(
      (d) =>
        d.prop === 'z-index' &&
        /^-?\d+$/.test(d.value) &&
        ![0, 1, 2].includes(Number(d.value)),
    ),
  scrollbar: (all, rel) =>
    rel !== 'src/styles/global.css' &&
    all.some(
      (d) =>
        d.prop === 'scrollbar-color' ||
        (d.prop === 'scrollbar-width' && d.value !== 'none'),
    ),
}

function findViolations(): Set<string> {
  const found = new Set<string>()
  for (const file of styleFiles(SRC)) {
    const rel = relative(ROOT, file)
    const all = declarations(file)
    for (const [name, broken] of Object.entries(RULES))
      if (broken(all, rel)) found.add(`${rel}: ${name}`)
  }
  return found
}

describe('状態の見た目の一貫性', () => {
  const found = findViolations()

  it('無効・フォーカス・押下・重なり・スクロールバーの直書きは ALLOWED 以外に無い', () => {
    const fresh = [...found].filter((k) => !(k in ALLOWED)).sort()
    expect(fresh).toEqual([])
  })

  it('ALLOWED は実在する違反だけを挙げる (直したら消す)', () => {
    const stale = Object.keys(ALLOWED).filter((k) => !found.has(k))
    expect(stale).toEqual([])
  })
})

/**
 * <button> に付く固定寸法のクラスのうち、小さいのに touch-target を持たないもの (small) と、
 * 静止時の opacity を数値で直書きしているもの (opacity)
 */
function findFixedSizeButtons(): { small: Set<string>; opacity: Set<string> } {
  const found = new Set<string>()
  const opacity = new Set<string>()
  const px = (d?: Decl) =>
    d && /^\d+px$/.test(d.value) ? Number.parseInt(d.value, 10) : null
  for (const file of styleFiles(SRC)) {
    if (!file.endsWith('.vue')) continue
    const src = readFileSync(file, 'utf-8')
    const template = src.replace(/<style[\s\S]*$/, '')
    const buttons = new Set(
      [...template.matchAll(/<button\b[^>]*>/g)].flatMap((tag) =>
        [...tag[0].matchAll(/\$style\.(\w+)/g)].map((m) => m[1]),
      ),
    )
    const rules = new Map<string, Decl[]>()
    for (const d of declarations(file, src)) {
      const name = d.chain.length === 1 && /^\.(\w+)$/.exec(d.chain[0])?.[1]
      if (name && buttons.has(name))
        rules.set(name, [...(rules.get(name) ?? []), d])
    }
    for (const [name, decls] of rules) {
      const width = px(decls.find((d) => d.prop === 'width'))
      const height = px(decls.find((d) => d.prop === 'height'))
      if (width === null || height === null) continue
      const resting = decls.find((d) => d.prop === 'opacity')?.value ?? ''
      if (/^0?\.\d+$/.test(resting))
        opacity.add(`${relative(ROOT, file)}: ${name}`)
      if (Math.min(width, height) >= 28) continue
      const widened = decls.some(
        (d) => d.prop === '@include' && d.value.startsWith('touch-target'),
      )
      if (!widened) found.add(`${relative(ROOT, file)}: ${name}`)
    }
  }
  return { small: found, opacity }
}

describe('固定寸法のボタン', () => {
  const { small: found, opacity } = findFixedSizeButtons()

  it('28px 未満の固定寸法のボタンは touch-target を持つ (ALLOWED_TOUCH 以外)', () => {
    const fresh = [...found].filter((k) => !(k in ALLOWED_TOUCH)).sort()
    expect(fresh).toEqual([])
  })

  it('ALLOWED_TOUCH は実在する違反だけを挙げる (直したら消す)', () => {
    const stale = Object.keys(ALLOWED_TOUCH).filter((k) => !found.has(k))
    expect(stale).toEqual([])
  })

  it('静止時の opacity は --nd-icon-opacity* を使う (ALLOWED_ICON_OPACITY 以外)', () => {
    const fresh = [...opacity]
      .filter((k) => !(k in ALLOWED_ICON_OPACITY))
      .sort()
    expect(fresh).toEqual([])
  })

  it('ALLOWED_ICON_OPACITY は実在する違反だけを挙げる (直したら消す)', () => {
    const stale = Object.keys(ALLOWED_ICON_OPACITY).filter(
      (k) => !opacity.has(k),
    )
    expect(stale).toEqual([])
  })
})
