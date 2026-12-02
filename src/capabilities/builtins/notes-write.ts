import type { Capability } from '@/capabilities/types'
import { i18n } from '@/i18n'
import { variantKey } from '@/services/noteKey'
import { useAccountsStore } from '@/stores/accounts'
import { useNoteStore } from '@/stores/notes'
import { resolveAccountId } from '../accountContext'
import { confirmText, userLabel } from '../confirmDetail'
import { implementCore } from '../declare'

/** 確認に引用するノート本文の冒頭の長さ */
const NOTE_EXCERPT_MAX = 100

/** `notes.create` — 新規ノートを投稿する */
export const notesCreateCapability = implementCore('notes.create')

/** `notes.react` — ノートにリアクションする */
export const notesReactCapability = implementCore('notes.react')

/** `notes.unreact` — 自分が付けたリアクションを解除する。
 *
 * Misskey の API は `notes/reactions/delete` で reaction 種別を指定せず削除
 * (= 1 ノートに付けられる reaction は 1 つだけだから一意に決まる)。
 * notes.react と対称、可逆操作なので確認 UI は標準 (danger だが内容は軽い)。
 */
export const notesUnreactCapability = implementCore('notes.unreact')

/**
 * `notes.delete` — 自分のノートを削除する (慎重カテゴリ、不可逆)。
 *
 * 削除済みノートは復元できない (Misskey の挙動)。確認 UI は関数形式で
 * `type: 'danger'` を明示し、戻せないことをメッセージに書く。AI が
 * 「整理しといて」と気軽に呼ばないよう、permission も notes.write を要求
 * (= safe preset では通らない)。
 */
export const notesDeleteCapability = implementCore(
  'notes.delete',
  {},
  // 何を消すのか読めるよう、読み込み済みのノートなら作者と本文の冒頭を出す
  (params, ctx) => {
    const accountId = resolveAccountId(params?.accountId, ctx)
    const host = useAccountsStore().accountMap.get(accountId)?.host
    const note =
      typeof params?.noteId === 'string'
        ? useNoteStore().noteMap.get(variantKey(accountId, params.noteId))
        : undefined
    if (!host || !note) return null
    const quote = note.text ? confirmText(note.text, NOTE_EXCERPT_MAX) : ''
    return {
      message: i18n.tsx._native.preview.notesDelete.messageKnown({
        author: userLabel(note.user, host),
      }),
      ...(quote ? { quote } : {}),
    }
  },
)

/**
 * `notes.pin` / `notes.unpin` — 自分のプロファイルにノートを pin / 解除する。
 * 公開プロファイルの top に表示される。可逆操作 (unpin あり) なので確認 UI は
 * 標準 (danger だが内容は軽い)。Misskey の上限は通常 5 件。
 */
export const notesPinCapability = implementCore('notes.pin')

export const notesUnpinCapability = implementCore('notes.unpin')

export const NOTES_WRITE_BUILTIN_CAPABILITIES: readonly Capability[] = [
  notesCreateCapability,
  notesReactCapability,
  notesUnreactCapability,
  notesDeleteCapability,
  notesPinCapability,
  notesUnpinCapability,
]
