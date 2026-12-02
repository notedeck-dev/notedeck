// 操作部品のアクセシビリティを機械検査に落とす (#704)。
//
// 「アイコンだけのボタンに名前が無い」「div に @click だけ付いていて Tab で
// 届かない」「親の hover でしか現れないボタン」は、画面を見ても気づけず、
// レビューでも毎回は拾えない。テンプレートと <style> から確実に判定できる形だけを
// ここで落とす。
//
// 1. アイコンだけの <button> — 中身が <i> / <svg> と数値の補間だけなら
//    aria-label / title / aria-labelledby のどれかが要る (title は AppTooltip が
//    拾う既存の作法で、読み上げ名にもなる)
// 2. 非対話要素の @click — role + tabindex + @keydown (または @keyup) が要る。
//    次は対象外:
//    - ハンドラの無い @click.stop 等 (伝播を止めるだけ)
//    - .capture / .self (中のリンクへの委譲 / 自分自身の余白だけ)
//    - クラス名に overlay / backdrop を含む要素 (背景クリックで閉じる面。
//      キーボードの経路は Esc)
//    - 祖先が既に対話要素 (button / a / role + tabindex) のもの
// 3. 親の :hover で opacity 0 → 表示にする部品 — 同じ規則に :focus-within /
//    :focus-visible を並べ、@media (hover: none) で常時表示にする。アプリは
//    全 :hover を @media (hover: hover) で包む (vite.config.ts の hoverMediaGuard)
//    ので、これが無いとタッチ環境では一度も現れない
//
// 方針はラチェット。直しきれない既存分は ALLOWED に "パス: 要素" で凍結する
// (要素 = 最初の $style クラス名、無ければタグ名)。

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'vue/compiler-sfc'

const ROOT = resolve(import.meta.dirname, '../..')
const SRC = join(ROOT, 'src')

const ROW_SHORTCUT =
  '行の余白のクリックは近道。キーボードの経路は行の中のボタン / スイッチ'
const CARD_SHORTCUT =
  'カード全体のクリックは近道。キーボードの経路はカード内の名前ボタン'
const POINTER_DISMISS =
  '余白のクリックで開いているポップアップを閉じるだけ (キーボードは Esc)'
const LINK_DELEGATE = '本文中のリンクのクリックを受ける委譲'
const ALLOWED_CLICK: Record<string, string> = {
  'src/components/common/MkAvatar.vue: mkAvatar':
    '汎用の枠。押せるかどうかと役割は使う側が決める',
  'src/components/common/MkMediaVideo.vue: video':
    '面のクリックは再生 / 停止の近道。キーボードの経路は下のコントロール',
  'src/components/common/MkMediaVideo.vue: poster':
    '面のクリックは再生 / 停止の近道。キーボードの経路は下のコントロール',
  'src/components/common/MkNote.vue: article':
    'ノート全体のクリックは詳細への近道。キーボードの経路は時刻のリンクとノートのショートカット',
  'src/components/common/MkPostForm.vue: postForm': POINTER_DISMISS,
  'src/components/common/TitleBarMenu.vue: categoryItem': ROW_SHORTCUT,
  'src/components/common/form/FormSwitchRow.vue: switchRow': ROW_SHORTCUT,
  'src/components/deck/DeckAiColumn.vue: markdownContent': LINK_DELEGATE,
  'src/components/deck/DeckChatColumn.vue: chatBody': POINTER_DISMISS,
  'src/components/deck/DeckColumn.vue: columnHeader':
    'ヘッダーの余白のクリックは先頭へ戻る近道 (本家準拠)。キーボードの経路はカラムのショートカット',
  'src/components/deck/PluginCard.vue: card': CARD_SHORTCUT,
  'src/components/deck/QueryCard.vue: card': CARD_SHORTCUT,
  'src/components/deck/SkillCard.vue: card': CARD_SHORTCUT,
  'src/components/deck/WidgetCard.vue: card': CARD_SHORTCUT,
  'src/components/deck/TimelineFilterPopup.vue: filterItem': ROW_SHORTCUT,
  'src/components/window/PermissionProfileFields.vue: switchRow': ROW_SHORTCUT,
  'src/components/window/PermissionsContent.vue: content':
    '中の入力の変更をまとめて保存に回す委譲 (それ自体は押す対象ではない)',
  'src/components/window/TasksEditorContent.vue: taskHeader': ROW_SHORTCUT,
}
const ALLOWED_ICON_BUTTON: Record<string, string> = {}
const ALLOWED_HOVER_REVEAL: Record<string, string> = {}

function collect(dir: string, ext: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return collect(path, ext)
    return ext.test(entry.name) ? [path] : []
  })
}

const vueFiles = collect(SRC, /\.vue$/)
const rel = (file: string) => relative(ROOT, file)

// --- テンプレート AST (@vue/compiler-dom の形。必要な部分だけ) ---

interface Prop {
  type: number
  name: string
  arg?: { content: string }
  exp?: { content: string }
  modifiers?: { content: string }[]
  loc: { source: string }
}
interface Node {
  type: number
  tag?: string
  tagType?: number
  props?: Prop[]
  children?: Node[]
  branches?: Node[]
  content?: string | { content: string }
}
const ELEMENT = 1
const TEXT = 2
const INTERPOLATION = 5
const ATTRIBUTE = 6
const NATIVE = 0

function attr(node: Node, name: string): Prop | undefined {
  return node.props?.find(
    (p) =>
      (p.type === ATTRIBUTE && p.name === name) ||
      (p.type !== ATTRIBUTE && p.name === 'bind' && p.arg?.content === name),
  )
}
function listeners(node: Node, event: string): Prop[] {
  return (node.props ?? []).filter(
    (p) => p.type !== ATTRIBUTE && p.name === 'on' && p.arg?.content === event,
  )
}
/** v-if の分岐 / v-for の中身も同じ並びとして辿る */
function kids(node: Node): Node[] {
  return [...(node.children ?? []), ...(node.branches ?? [])]
}
function elementName(node: Node): string {
  const classes = (node.props ?? [])
    .filter((p) => p.name === 'class' || p.arg?.content === 'class')
    .map((p) => p.loc.source)
    .join(' ')
  return /\$style\.(\w+)/.exec(classes)?.[1] ?? node.tag ?? ''
}

function walk(
  node: Node,
  ancestors: Node[],
  visit: (node: Node, ancestors: Node[]) => void,
) {
  if (node.type === ELEMENT) visit(node, ancestors)
  const next = node.type === ELEMENT ? [...ancestors, node] : ancestors
  for (const child of kids(node)) walk(child, next, visit)
}

function templateOf(file: string): Node | null {
  const { descriptor } = parse(readFileSync(file, 'utf-8'))
  return (descriptor.template?.ast as unknown as Node | undefined) ?? null
}

// --- 1. アイコンだけのボタン ---

/** 件数などの数値を出しているだけの補間 (名前にならない) */
function isNumericInterpolation(exp: string): boolean {
  return !/i18n/.test(exp) && /(count|length|size|total)\w*\)?$/i.test(exp)
}

function isIconOnly(button: Node): boolean {
  let icon = false
  let named = false
  const scan = (node: Node) => {
    if (node.type === TEXT) {
      if ((node.content as string).trim()) named = true
    } else if (node.type === INTERPOLATION) {
      const exp = (node.content as { content: string }).content
      if (!isNumericInterpolation(exp)) named = true
    } else if (node.type === ELEMENT) {
      if (node.tag === 'i' || node.tag === 'svg') icon = true
      else if (node.tag === 'img') {
        if (attr(node, 'alt')) named = true
        else icon = true
      } else if (node.tagType === NATIVE || node.tag === 'template') {
        kids(node).forEach(scan)
      } else {
        // コンポーネントの中身は分からないので名前ありに倒す
        named = true
      }
    } else {
      kids(node).forEach(scan)
    }
  }
  kids(button).forEach(scan)
  return icon && !named
}

function hasName(node: Node): boolean {
  return (
    ['aria-label', 'aria-labelledby', 'title'].some((n) => attr(node, n)) ||
    // v-bind="obj" は中身が分からないので名前ありに倒す
    (node.props ?? []).some(
      (p) => p.type !== ATTRIBUTE && p.name === 'bind' && !p.arg,
    )
  )
}

// --- 2. 非対話要素の @click ---

const INTERACTIVE_TAGS = new Set([
  'button',
  'a',
  'input',
  'select',
  'textarea',
  'label',
  'summary',
  'option',
])

function isInteractive(node: Node): boolean {
  return (
    INTERACTIVE_TAGS.has(node.tag ?? '') ||
    (!!attr(node, 'role') && !!attr(node, 'tabindex'))
  )
}

function isUnreachableClick(node: Node, ancestors: Node[]): boolean {
  if (node.tagType !== NATIVE || INTERACTIVE_TAGS.has(node.tag ?? '')) {
    return false
  }
  const clicks = listeners(node, 'click').filter(
    (p) =>
      p.exp?.content.trim() &&
      !p.modifiers?.some(
        (m) => m.content === 'capture' || m.content === 'self',
      ),
  )
  if (clicks.length === 0) return false
  if (/overlay|backdrop/i.test(attr(node, 'class')?.loc.source ?? '')) {
    return false
  }
  if (ancestors.some(isInteractive)) return false
  const keyboard =
    listeners(node, 'keydown').length + listeners(node, 'keyup').length > 0
  return !(attr(node, 'role') && attr(node, 'tabindex') && keyboard)
}

// --- 3. 親の hover でしか現れない部品 ---

interface Block {
  header: string
  text: string
}

/** <style> の最上位ブロック (行頭から始まり、行頭の } で終わる) */
function topBlocks(css: string): Block[] {
  const blocks: Block[] = []
  let current: string[] | null = null
  for (const line of css.split('\n')) {
    if (current) {
      current.push(line)
      if (/^\}/.test(line)) {
        blocks.push({ header: current[0] ?? '', text: current.join('\n') })
        current = null
      }
    } else if (/^\S.*\{\s*$/.test(line)) {
      current = [line]
    }
  }
  return blocks
}

function hoverRevealViolations(css: string): string[] {
  const blocks = topBlocks(css)
  const classBlock = (name: string) =>
    blocks.filter((b) => new RegExp(`^\\.${name}\\b`).test(b.header))
  const out: string[] = []
  for (const block of blocks) {
    if (block.header.includes('hover: hover')) continue
    const lines = block.text.split('\n')
    lines.forEach((line, i) => {
      // 親の :hover に続けて子孫を指す選択子 (`.row:hover &` / `&:hover .btn`)
      const m = /:hover\s*(&|[.>+~]|\s\S)/.exec(line)
      if (!m) return
      // 規則の見出し (カンマで続く選択子の並び) と本体
      let start = i
      while (start > 0 && /,\s*$/.test(lines[start - 1] ?? '')) start--
      let end = i
      while (end < lines.length - 1 && !lines[end]?.includes('{')) end++
      const header = lines.slice(start, end + 1).join(' ')
      const body = /\{([^}]*)\}/.exec(lines.slice(end).join('\n'))?.[1] ?? ''
      if (!/\bopacity\s*:/.test(body)) return
      // 対象のクラス: `:hover &` なら外側のブロック、そうでなければ最後のクラス
      const after = line.slice(m.index + ':hover'.length)
      const target = /^\s*&/.test(after)
        ? /^\.([\w-]+)/.exec(block.header)?.[1]
        : [...after.matchAll(/\.([\w-]+)/g)].at(-1)?.[1]
      if (!target) return
      const own = classBlock(target)
      // 元から見えているもの (hover で濃くなるだけ) は対象外
      if (!own.some((b) => /^\s{0,2}opacity:\s*0\s*;/m.test(b.text))) return
      const focus = /:focus-within|:focus-visible/.test(header)
      const touch = blocks.some(
        (b) =>
          b.text.includes('hover: none') &&
          (own.includes(b) || b.text.includes(`.${target}`)),
      )
      if (!focus || !touch) out.push(target)
    })
  }
  return out
}

function styleOf(file: string): string {
  const src = readFileSync(file, 'utf-8')
  return file.endsWith('.vue')
    ? [...src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
        .map((m) => m[1])
        .join('\n')
    : src
}

function expectRatchet(found: string[], allowed: Record<string, string>) {
  const unique = [...new Set(found)].sort()
  expect(unique.filter((k) => !(k in allowed))).toEqual([])
  // 直したのに ALLOWED に残っているものも落とす (凍結の一覧を腐らせない)
  expect(Object.keys(allowed).filter((k) => !unique.includes(k))).toEqual([])
}

describe('操作部品のアクセシビリティ', () => {
  it('検査対象の .vue を取りこぼしていない', () => {
    expect(vueFiles.length).toBeGreaterThan(50)
  })

  it('アイコンだけの <button> は読み上げ名を持つ', () => {
    const found: string[] = []
    for (const file of vueFiles) {
      const ast = templateOf(file)
      if (!ast) continue
      walk(ast, [], (node) => {
        if (node.tag === 'button' && isIconOnly(node) && !hasName(node)) {
          found.push(`${rel(file)}: ${elementName(node)}`)
        }
      })
    }
    expectRatchet(found, ALLOWED_ICON_BUTTON)
  })

  it('非対話要素の @click は role + tabindex + キーボード操作を持つ', () => {
    const found: string[] = []
    for (const file of vueFiles) {
      const ast = templateOf(file)
      if (!ast) continue
      walk(ast, [], (node, ancestors) => {
        if (isUnreachableClick(node, ancestors)) {
          found.push(`${rel(file)}: ${elementName(node)}`)
        }
      })
    }
    expectRatchet(found, ALLOWED_CLICK)
  })

  it('親の hover で現れる部品は focus とタッチ環境でも現れる', () => {
    const found: string[] = []
    for (const file of collect(SRC, /\.(vue|scss|css)$/)) {
      for (const target of hoverRevealViolations(styleOf(file))) {
        found.push(`${rel(file)}: ${target}`)
      }
    }
    expectRatchet(found, ALLOWED_HOVER_REVEAL)
  })

  it('検査が実際に違反を拾う', () => {
    const { descriptor } = parse(
      `<template>
        <button><i class="ti ti-x" /></button>
        <button><i class="ti ti-heart" />{{ note.reactionCount }}</button>
        <button title="x"><i class="ti ti-x" /></button>
        <button><i class="ti ti-x" />{{ label }}</button>
        <div :class="$style.row" @click="open" />
        <div :class="$style.ok" role="button" tabindex="0" @click="open" @keydown.enter="open" />
        <div :class="$style.backdrop" @click="close"><div @click.stop /></div>
      </template>`,
    )
    const ast = descriptor.template?.ast as unknown as Node
    const buttons: boolean[] = []
    const clicks: string[] = []
    walk(ast, [], (node, ancestors) => {
      if (node.tag === 'button') {
        buttons.push(isIconOnly(node) && !hasName(node))
      }
      if (isUnreachableClick(node, ancestors)) clicks.push(elementName(node))
    })
    expect(buttons).toEqual([true, true, false, false])
    expect(clicks).toEqual(['row'])

    const hidden = `
.row {
  display: flex;
}

.btn {
  opacity: 0;

  .row:hover & {
    opacity: 1;
  }
}
`
    expect(hoverRevealViolations(hidden)).toEqual(['btn'])
    const fixed = hidden.replace(
      '  .row:hover & {\n    opacity: 1;\n  }',
      '  .row:hover &,\n  .row:focus-within & {\n    opacity: 1;\n  }\n\n  @media (hover: none) {\n    opacity: 1;\n  }',
    )
    expect(hoverRevealViolations(fixed)).toEqual([])
  })
})
