import { nextTick, onScopeDispose, type Ref, watch } from 'vue'
import { waitForAnimations } from '@/utils/motion'
import { pushOverlay } from '@/utils/overlayBackStack'

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Tab を container の中で折り返す。
 *
 * WebKitGTK は modal な dialog の最後の要素で Tab を押すとフォーカスを WebView の
 * 外へ出し、次の Tab で dialog 自身に載せる。どちらもリングの出ない空の一歩に
 * なるので、端では自分で折り返す。dialog でない覆い (投稿フォーム) も同じ規則を使う
 */
export function wrapTabFocus(container: HTMLElement, e: KeyboardEvent) {
  if (e.key !== 'Tab') return
  const focusable = Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE),
  ).filter((node) => node.checkVisibility?.() ?? true)
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (!first || !last) {
    e.preventDefault()
    return
  }
  const active = document.activeElement
  if (e.shiftKey ? active === first || active === container : active === last) {
    e.preventDefault()
    ;(e.shiftKey ? last : first).focus()
  }
}

interface NativeDialogOptions {
  /** Called when user presses Escape (cancel event) */
  onCancel?: () => void
  /** CSS selector for initial focus target inside dialog */
  initialFocus?: string
  /**
   * 退場アニメの上限 (ms)。close() は実際の CSS アニメの終了を待つ。
   * アニメが見つからない / 終わらないときの打ち切りに使う
   */
  leaveDuration?: number
}

/**
 * Vapor-compatible composable wrapping `<dialog>` showModal()/close().
 *
 * Replaces usePortal + useFocusTrap:
 * - showModal() places the dialog in the top layer (no z-index / overflow issues)
 * - Tab は dialog の中で折り返す (onKeydown。modal の既定の挙動には任せない)
 * - cancel event (Escape key) fires onCancel callback
 * - ::backdrop pseudo-element replaces _dialogBackdrop div
 */
export function useNativeDialog(
  dialogRef: Ref<HTMLDialogElement | null>,
  show: Ref<boolean>,
  options: NativeDialogOptions = {},
) {
  const { leaveDuration = 200 } = options
  // 閉じ始めるたびに進める。待っている間に再び開いたら古い待ちを捨てる
  let closeSeq = 0

  function onCancel(e: Event) {
    e.preventDefault()
    options.onCancel?.()
  }

  // Backdrop click: dialog element itself is the backdrop target
  function onClick(e: MouseEvent) {
    if (e.target === dialogRef.value) {
      options.onCancel?.()
    }
  }

  function onKeydown(e: KeyboardEvent) {
    const el = dialogRef.value
    if (el) wrapTabFocus(el, e)
  }

  watch(show, (val) => {
    const seq = ++closeSeq

    const el = dialogRef.value
    if (!el) return

    if (val) {
      if (!el.open) el.showModal()

      // Initial focus
      nextTick(() => {
        if (options.initialFocus) {
          const target = el.querySelector<HTMLElement>(options.initialFocus)
          if (target) {
            target.focus()
            return
          }
        }
      })
    } else {
      // 退場のクラスは次の描画で付くので、それを待ってからアニメの終了を待つ
      void nextTick()
        .then(() => waitForAnimations(el, leaveDuration + 300))
        .then(() => {
          if (seq === closeSeq && el.open) el.close()
        })
    }
  })

  // Android の戻るは overlayBackStack に登録した面しか閉じない。ここで登録すれば
  // useNativeDialog を使う面すべてに効く (Esc と同じ onCancel を呼ぶ)
  let unregisterBack: (() => void) | null = null
  watch(
    show,
    (val) => {
      if (val) {
        const cancel = options.onCancel
        if (cancel && !unregisterBack) unregisterBack = pushOverlay(cancel)
      } else {
        unregisterBack?.()
        unregisterBack = null
      }
    },
    { immediate: true },
  )

  watch(dialogRef, (el, oldEl) => {
    oldEl?.removeEventListener('cancel', onCancel)
    oldEl?.removeEventListener('click', onClick)
    oldEl?.removeEventListener('keydown', onKeydown)
    if (el) {
      el.addEventListener('cancel', onCancel)
      el.addEventListener('click', onClick)
      el.addEventListener('keydown', onKeydown)
      // v-if mount: show watch may have fired before ref was assigned
      if (show.value && !el.open) {
        el.showModal()
        const selector = options.initialFocus
        if (selector) {
          nextTick(() => {
            el.querySelector<HTMLElement>(selector)?.focus()
          })
        }
      }
    }
  })

  onScopeDispose(() => {
    closeSeq++
    unregisterBack?.()
    unregisterBack = null
    dialogRef.value?.removeEventListener('cancel', onCancel)
    dialogRef.value?.removeEventListener('click', onClick)
    dialogRef.value?.removeEventListener('keydown', onKeydown)
    if (dialogRef.value?.open) dialogRef.value.close()
  })
}
