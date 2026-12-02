/**
 * 確認ダイアログに出す「何に対する操作か」の補い。
 *
 * `exec: 'core'` な capability の確認は notemaid が組むが、ノートやユーザーの
 * 中身を知っているのはデバイスだけなので、ID の代わりに出せるものをここで引く。
 * **確認を出すためだけに通信はしない** — 手元 (読み込み済みのノート / 開いた
 * プロフィール) に無ければ null を返し、確認は従来どおり ID で出る。
 *
 * 引く順 (`confirmUser` / `confirmNote`):
 *   1. 手元 — 利用者が画面で見ているもの
 *   2. AI の turn の中で notemaid 自身が Misskey から読んだもの (`ctx.turnSubject`。
 *      AI が tool で見つけただけの対象はデバイスに残らないため)。notemaid が
 *      API の結果から作り、無害化して長さを切ってある (`exec/subjects.rs`)。
 *      モデルが書いた文字列は入らない
 */

import type { NormalizedUser } from '@/adapters/types'
import { variantKey } from '@/services/noteKey'
import { getCachedUserDetail } from '@/services/userDetailCache'
import { acctOf } from '@/services/userRef'
import { useNoteStore } from '@/stores/notes'
import type { CapabilityContext } from './types'

const NAME_MAX = 50

/**
 * 他人由来の文字列 (表示名 / 本文の冒頭) を確認に出せる形にする: 改行と制御文字を
 * 空白に畳み、書字方向の制御 (前後のアプリの文を逆順に見せられる) を落とし、
 * 長さを切る。アプリの文と区別する囲み (引用の枠 / かぎ括弧) は出す側が付ける
 */
export function confirmText(raw: string, max: number): string {
  const line = raw
    .replace(/[؜‎‏‪-‮⁦-⁩]/g, '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim()
  const chars = [...line]
  return chars.length > max ? `${chars.slice(0, max).join('')}...` : line
}

/** 相手の呼び方: `表示名 (@user@host)`、表示名が無ければ acct だけ */
export function userLabel(
  user: Pick<NormalizedUser, 'username' | 'host' | 'name'>,
  accountHost: string,
): string {
  const acct = `@${acctOf(user, accountHost)}`
  const name = user.name ? confirmText(user.name, NAME_MAX) : ''
  return name ? `${name} (${acct})` : acct
}

/** 手元にある相手の情報。開いたプロフィール / ポップアップの詳細か、読み込み済みのノートの作者 */
export function knownUser(
  accountId: string,
  userId: string,
): NormalizedUser | null {
  const detail = getCachedUserDetail(accountId, userId)
  if (detail) return detail
  for (const note of useNoteStore().noteMap.values()) {
    if (note._accountId === accountId && note.user.id === userId)
      return note.user
  }
  return null
}

type SubjectUser = Pick<NormalizedUser, 'username' | 'host' | 'name'>

function turnUser(raw: unknown): SubjectUser | null {
  const u = raw as Record<string, unknown> | null | undefined
  if (typeof u !== 'object' || !u || typeof u.username !== 'string') return null
  if (u.host != null && typeof u.host !== 'string') return null
  return {
    username: u.username,
    host: u.host ?? null,
    name: typeof u.name === 'string' ? u.name : null,
  }
}

/** 確認に出す相手。手元 → その turn で AI が読んだもの、の順 */
export function confirmUser(
  accountId: string,
  userId: string,
  ctx: CapabilityContext | undefined,
): SubjectUser | null {
  return (
    knownUser(accountId, userId) ??
    turnUser((ctx?.turnSubject as { user?: unknown } | undefined)?.user)
  )
}

/** 確認に出すノート (作者と本文)。手元 → その turn で AI が読んだもの、の順 */
export function confirmNote(
  accountId: string,
  noteId: string,
  ctx: CapabilityContext | undefined,
): { user: SubjectUser; text: string | null } | null {
  const local = useNoteStore().noteMap.get(variantKey(accountId, noteId))
  if (local) return { user: local.user, text: local.text }
  const note = (ctx?.turnSubject as { note?: unknown } | undefined)?.note as
    | Record<string, unknown>
    | null
    | undefined
  const user = turnUser(note?.user)
  if (!note || !user) return null
  return { user, text: typeof note.text === 'string' ? note.text : null }
}
