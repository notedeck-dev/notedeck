/**
 * チャットの書きかけ (本文と添付) を会話ごとに残す (本家 room.form.vue の
 * chatMessageDrafts)。この機械だけの状態なので localStorage に置く。
 */
import type { NormalizedDriveFile } from '@/adapters/types'
import { getStorageJson, setStorageJson } from '@/utils/storage'

const STORAGE_KEY = 'nd-chat-drafts'

export interface ChatDraft {
  text: string
  file: NormalizedDriveFile | null
}

export function chatDraftKey(
  accountId: string,
  target: { otherId?: string | null; roomId?: string | null },
): string | null {
  if (target.roomId) return `${accountId}:room:${target.roomId}`
  if (target.otherId) return `${accountId}:user:${target.otherId}`
  return null
}

export function loadChatDraft(key: string): ChatDraft | null {
  return getStorageJson<Record<string, ChatDraft>>(STORAGE_KEY, {})[key] ?? null
}

/**
 * 本文も添付も空なら下書きを消す。
 * 入力のたびに呼ばれるので、保存に失敗しても (容量超過・保存不可の環境) 入力は止めない。
 * 失うのは書きかけの復元だけ
 */
export function saveChatDraft(key: string, draft: ChatDraft): void {
  const drafts = getStorageJson<Record<string, ChatDraft>>(STORAGE_KEY, {})
  if (draft.text.trim() || draft.file) drafts[key] = draft
  else delete drafts[key]
  try {
    setStorageJson(STORAGE_KEY, drafts)
  } catch (e) {
    console.warn('[chat] failed to save draft', e)
  }
}
