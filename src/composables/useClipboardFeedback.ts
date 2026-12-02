import { ref } from 'vue'
import { i18n } from '@/i18n'
import { useToast } from '@/stores/toast'

/** クリップボードへ書く。書けたかどうかを返す */
export async function writeClipboardText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Fallback for mobile WebView where clipboard API may be restricted
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.cssText = 'position:fixed;opacity:0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  }
}

/** メニュー項目からのコピー用。結果を toast で知らせる */
export async function copyWithToast(
  text: string,
  message: string = i18n.ts._common.copiedToClipboard,
): Promise<boolean> {
  const ok = await writeClipboardText(text)
  if (ok) useToast().show(message)
  else useToast().show(i18n.ts._common.copyFailed, 'error')
  return ok
}

/** メニュー項目からの共有用。利用者のキャンセルは黙って終え、失敗だけ toast で知らせる */
export async function shareWithToast(data: ShareData): Promise<void> {
  try {
    await navigator.share(data)
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return
    useToast().show(i18n.ts._common.shareFailed, 'error')
  }
}

/**
 * Clipboard copy/import with timed feedback state.
 *
 * Returns reactive flags (`copied`, `imported`, `importError`) that
 * auto-reset after `duration` ms, plus `showCopied()` / `showImported()` /
 * `showImportError()` helpers.
 */
export function useClipboardFeedback(duration = 2000) {
  const copied = ref(false)
  const imported = ref(false)
  const importError = ref(false)

  function showCopied() {
    copied.value = true
    setTimeout(() => {
      copied.value = false
    }, duration)
  }

  function showImported() {
    imported.value = true
    setTimeout(() => {
      imported.value = false
    }, duration)
  }

  function showImportError() {
    importError.value = true
    setTimeout(() => {
      importError.value = false
    }, duration)
  }

  async function copyToClipboard(text: string): Promise<boolean> {
    const ok = await writeClipboardText(text)
    if (ok) showCopied()
    else useToast().show(i18n.ts._common.copyFailed, 'error')
    return ok
  }

  async function readFromClipboard(): Promise<string | null> {
    try {
      return await navigator.clipboard.readText()
    } catch {
      return null
    }
  }

  return {
    copied,
    imported,
    importFeedback: imported,
    importError,
    showCopied,
    showImported,
    showImportError,
    copyToClipboard,
    readFromClipboard,
  }
}
