import { type Platform, platform } from '@tauri-apps/plugin-os'
import { defineStore, storeToRefs } from 'pinia'
import { computed, onScopeDispose, ref } from 'vue'
import type { PostVisibility } from '@/adapters/types'
import { isTauri } from '@/utils/settingsFs'

export function detectPlatformFromUserAgent(
  userAgent: string,
): Platform | null {
  if (/android/i.test(userAgent)) return 'android'
  if (/(iphone|ipad|ipod)/i.test(userAgent)) return 'ios'
  if (/windows/i.test(userAgent)) return 'windows'
  if (/(macintosh|mac os x)/i.test(userAgent)) return 'macos'
  if (/linux/i.test(userAgent)) return 'linux'
  return null
}

function resolvePlatformName(): Platform | null {
  if (isTauri) {
    try {
      return platform()
    } catch {
      // Fallback to user agent if Tauri os plugin internals are unavailable.
    }
  }
  return detectPlatformFromUserAgent(navigator.userAgent)
}

const platformName = resolvePlatformName()
const isMobilePlatform = platformName === 'android' || platformName === 'ios'
const isDesktop = isTauri && !isMobilePlatform

const MOBILE_BREAKPOINT = 420 // 420px 以下をモバイルとみなす（タブレット横持ち等は除外）

/**
 * モバイルサイズ表示にするときのウィンドウサイズ。タイトルバーの「モバイル
 * サイズ」ボタンと、カラムのポップアウト先で共有する (同じスマホ表示なのに
 * 窓の大きさが違うと見比べられない)。幅は MOBILE_BREAKPOINT ちょうど。
 */
export const MOBILE_WINDOW_SIZE = { width: MOBILE_BREAKPOINT, height: 780 }

export interface ComposeRequest {
  text?: string
  cw?: string
  visibility?: PostVisibility
  /** 連合の有無。省略時はアカウントの既定 / 記憶値 */
  localOnly?: boolean
  /** 同じ内容の要求が続いても watch が発火するよう付ける */
  ts?: number
}

export const useUiStore = defineStore('ui', () => {
  const sidebarOpen = ref(true)

  // モバイル (compact) のナビバードロワー開閉。DeckLayout が所有していたが、
  // チュートリアル等が programmatic に開けるよう store に移管 (横断 UI 状態)。
  const mobileDrawerOpen = ref(false)
  /**
   * compact のカラム追加ダイアログが開いているか。
   *
   * desktop はコマンドパレット (commandStore.isOpen) が担うので、ここには
   * 出てこない。チュートリアルが「開いていなければ開く」を判定するために
   * DeckLayout のローカル状態から出した (#1029)。compact のトグルは素通しに
   * 呼ぶと閉じてしまうため。
   */
  const compactAddMenuOpen = ref(false)

  const hasWindow = typeof window !== 'undefined'
  const isNarrowViewport = ref(
    hasWindow && window.innerWidth <= MOBILE_BREAKPOINT,
  )
  let resizeTimer: ReturnType<typeof setTimeout> | null = null
  const onResize = () => {
    if (resizeTimer) return
    resizeTimer = setTimeout(() => {
      resizeTimer = null
      isNarrowViewport.value = window.innerWidth <= MOBILE_BREAKPOINT
    }, 100)
  }
  if (hasWindow) {
    window.addEventListener('resize', onResize)
    onScopeDispose(() => {
      window.removeEventListener('resize', onResize)
      if (resizeTimer) clearTimeout(resizeTimer)
    })
  }

  /** ビューポート幅ベースのレイアウト判定（タブレット横持ち等では false） */
  const isCompactLayout = computed(() => isNarrowViewport.value)

  function toggleSidebar(): void {
    sidebarOpen.value = !sidebarOpen.value
  }

  // --- Reactive signals (replaces window.dispatchEvent event bus) ---

  /** 復帰のたびに増える (発生源は useDeckResume: 可視化 / 時刻ジャンプ / Android onResume / OS の回線復帰、ほかにアプリのオフラインモード解除)。watch して反応する */
  const deckResumeSignal = ref(0)
  function emitDeckResume() {
    deckResumeSignal.value++
  }

  /**
   * 窓が戻るたびに増える (発生源は useDeckResume)。deckResumeSignal と違い
   * オフラインモード中も出る。回線と無関係な復元 (交差判定の張り直し) 用 (#407)
   */
  const windowResumeSignal = ref(0)
  function emitWindowResume() {
    windowResumeSignal.value++
  }

  /**
   * ウィンドウが猶予を超えて隠れている (#986)。発生源は `useAppBackground`。
   * 何を落とすかは `useSystemStateStore().adaptation` が決める
   */
  const isBackground = ref(false)

  /** Set to true when DeckLayout DOM is mounted (used to dismiss splash). */
  const deckMounted = ref(false)

  /** 最初のカラムのノートが描画された (スプラッシュを畳む合図) */
  const firstContentPainted = ref(false)

  /** Incremented when drive files change. Carries accountId. */
  const driveFilesChanged = ref<{ accountId: string; ts: number }>({
    accountId: '',
    ts: 0,
  })
  function emitDriveFilesChanged(accountId: string) {
    driveFilesChanged.value = { accountId, ts: Date.now() }
  }

  /** チャットカラムに落とされたファイル。カラムが自分の id のものだけ拾う */
  const chatFileDrop = ref<{ columnId: string; paths: string[]; ts: number }>({
    columnId: '',
    paths: [],
    ts: 0,
  })
  function emitChatFileDrop(columnId: string, paths: string[]) {
    chatFileDrop.value = { columnId, paths, ts: Date.now() }
  }

  /**
   * 投稿フォームを開く要求 (deep link の `notedeck://compose`、#512)。
   * DeckLayout が購読して開いたら null に戻す。フォームを開くだけで送信はしない
   */
  const composeRequest = ref<ComposeRequest | null>(null)
  function requestCompose(request: ComposeRequest) {
    composeRequest.value = { ...request, ts: Date.now() }
  }

  return {
    isTauri,
    isDesktop,
    isCompactLayout,
    isMobilePlatform,
    platformName,
    sidebarOpen,
    mobileDrawerOpen,
    compactAddMenuOpen,
    toggleSidebar,
    deckResumeSignal,
    emitDeckResume,
    windowResumeSignal,
    emitWindowResume,
    isBackground,
    deckMounted,
    firstContentPainted,
    driveFilesChanged,
    emitDriveFilesChanged,
    chatFileDrop,
    emitChatFileDrop,
    composeRequest,
    requestCompose,
  }
})

/** isCompactLayout を reactive に取得するヘルパー */
export function useIsCompactLayout() {
  const { isCompactLayout } = storeToRefs(useUiStore())
  return isCompactLayout
}
