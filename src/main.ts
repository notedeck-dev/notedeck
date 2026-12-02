import { createPinia } from 'pinia'
import { createApp } from 'vue'
import { initDeveloperMode } from '@/composables/useDeveloperMode'
import { initLocale } from '@/composables/useLocale'
import { announceWindow } from '@/composables/useRepresentative'
import { i18n } from '@/i18n'
import { whenPermissionsReady } from '@/permissions/store'
import App from './App.vue'
import { ALL_BUILTIN_CAPABILITIES } from './capabilities/builtins'
import { registerCapability } from './capabilities/registry'
import { router, setupFirstRunTutorial } from './router'
import { allowsNativeContextMenu } from './services/nativeContextMenu'
import { initEarlyAccountListener, useAccountsStore } from './stores/accounts'
import { wireAdapterFactory } from './stores/adapterFactoryDeps'
import { useDeckStore } from './stores/deck'
import { useDeckProfileStore } from './stores/deckProfile'
import { useKeybindsStore } from './stores/keybinds'
import { useOfflineModeStore } from './stores/offlineMode'
import { usePerformanceStore } from './stores/performance'
import { useServersStore } from './stores/servers'
import { useSettingsStore } from './stores/settings'
import { useThemeStore } from './stores/theme'
import { useUiStateStore } from './stores/uiState'
import { disableMediaProxy, setMediaProxyToken } from './utils/mediaProxy'
import { printSelfXssWarning } from './utils/selfXssWarning'
import { isTauri } from './utils/settingsFs'
import {
  logStartupSummary,
  markStartup,
  traceStartup,
} from './utils/startupTrace'
import { listenTauri } from './utils/tauriEvents'
import { commands } from './utils/tauriInvoke'
import { isPipWindow } from './windows/kind'
import '@tabler/icons-webfont/dist/tabler-icons.min.css'
import './styles/global.css'

markStartup('main-eval')

// Register builtin AI capabilities (time / account / column / theme) at
// module load. Capability registry は module-scoped で Pinia 非依存だが、
// 各 execute は Pinia store にアクセスするので、実呼び出しは Pinia 初期化後
// (= sendMessage 経由) に限定される。registerCapability は id で overwrite
// するので二重実行しても安全。
for (const cap of ALL_BUILTIN_CAPABILITIES) {
  registerCapability(cap)
}

if (isTauri) {
  // Register the `nd:accounts-early` listener as early as possible so the Rust
  // backend's pre-init emit (src-tauri/src/lib.rs:376) is never missed.
  // Done synchronously at module load — before Pinia, before mount.
  initEarlyAccountListener()

  // バックエンド初期化の致命エラー (DB open 失敗など) を可視化する (#985)。
  // 従来 nd:backend-fatal は購読者ゼロのデッドイベントで、DB が開けなくても
  // ユーザーには何も表示されなかった。toast store は module-scope なので
  // Pinia 初期化前に届いても安全
  void listenTauri('nd:backend-fatal', async (message) => {
    const { useToast } = await import('./stores/toast')
    // 起動直後に届くことがあるので、辞書を読み終えてから文言を引く
    await localeReady
    useToast().show(
      i18n.tsx._main.backendInitFailed({ error: message }),
      'error',
    )
  })

  // 内蔵 HTTP サーバーが中継のポートを取れなかった (#1231)。中継の URL は
  // ポートを使っている別のアプリ (同じ PC の WSL2 の開発版など) に届いて読めない
  // ので元の URL に倒し、対処 (そのアプリを止めて再起動) を知らせる
  void listenTauri('nd:http-relay-unavailable', async (port) => {
    disableMediaProxy()
    const { useToast } = await import('./stores/toast')
    await localeReady
    useToast().show(i18n.tsx._main.httpRelayUnavailable({ port }), 'warning')
  })

  // 直接配布版と Microsoft Store 版を両方入れた端末で、もう一方を開こうとした (#849)。
  // 後から開いた版は起動せずこの版が前に出るが、2 つはデータが別なので、開こうとした版では
  // ないことを知らせる
  void listenTauri('nd:other-distribution-opened', async (other) => {
    const { useToast } = await import('./stores/toast')
    await localeReady
    useToast().show(
      other === 'microsoftStore'
        ? i18n.ts._main.openedStoreWhileDirectRuns
        : i18n.ts._main.openedDirectWhileStoreRuns,
      'warning',
    )
  })

  // Pre-warm Tauri API module (critical path in App.vue onMounted)
  import('@tauri-apps/api/window')

  const isPipRoute = isPipWindow()

  if (!isPipRoute) {
    // Pre-fetch DeckPage chunk so its CSS <link> is inserted early.
    // DeckPage is lazy-imported in the router to preserve CSS Modules injection order,
    // but on Windows WebView2 the CSS load can race with first paint. Triggering the
    // import here (without await) starts the CSS download immediately while the router
    // still controls when the component is actually evaluated.
    import('./views/DeckPage.vue')

    // Pre-fetch most common column chunks so downloads start during Vue bootstrap
    // (normally these don't start until DeckColumnsArea.onMounted).
    if (import.meta.env.PROD) {
      import('./components/deck/DeckTimelineColumn.vue')
      import('./components/deck/DeckNotificationColumn.vue')
    }
  }
}

// Defer non-critical CSS to idle time — KaTeX is not needed at startup
// (Shiki のトークン色は global.css の変数で、別 CSS を持たない #1050)。
// WebView2 など requestIdleCallback 未実装環境ではフォールバック 50ms
// （2000ms は初回描画に数式/コード表示が間に合わず空白が見えてしまう）
const _idle =
  window.requestIdleCallback ??
  ((cb: IdleRequestCallback) => setTimeout(cb, 50))
_idle(() => {
  import('katex/dist/katex.min.css')
})

const app = createApp(App)
const pinia = createPinia()
app.use(pinia)
wireAdapterFactory()

// 表示言語を決めて辞書を読む (#135)。Tauri では下の設定ロードと並列に待つ
const localeReady = traceStartup('settings:locale', initLocale())

// Global error handler — catch unhandled promise rejections
// Vue component errors are caught by onErrorCaptured in App.vue (Vapor Mode compatible)
window.addEventListener('unhandledrejection', (event) => {
  console.error('[unhandled] Promise rejection:', event.reason)
})

// Suppress ResizeObserver loop warnings.
// TanStack Virtual's internal ResizeObserver cascades when dynamic-height items
// (images loading, content expanding) cause layout recalculations within the same frame.
// This is a known, harmless limitation of the ResizeObserver spec with virtual scrollers.
// See: https://github.com/TanStack/virtual/issues/426
const _roError = 'ResizeObserver loop'
window.addEventListener('error', (e) => {
  if (e.message?.startsWith(_roError)) e.stopImmediatePropagation()
})
window.addEventListener('unhandledrejection', (e) => {
  if (
    typeof e.reason?.message === 'string' &&
    e.reason.message.startsWith(_roError)
  )
    e.preventDefault()
})

// 余白の右クリックで WebView 標準メニュー (「再読み込み」等) を出さない (#704)。
// 独自メニューを出す面は先に preventDefault 済みなので bubble の最後で見る。
// ブラウザ (Dev Dashboard 等) では開発の邪魔になるので Tauri だけ
if (isTauri) {
  document.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return
    const sel = window.getSelection()
    const hasSelection =
      !!sel &&
      !sel.isCollapsed &&
      e.target instanceof Node &&
      sel.containsNode(e.target, true)
    const developerMode = useSettingsStore().get('ui.developerMode') === true
    if (!allowsNativeContextMenu(e.target, { hasSelection, developerMode })) {
      e.preventDefault()
    }
  })
}

if (isTauri) {
  // settings.json (single source of truth for scalar preferences) と
  // performance.json5 (CSS render-cost knobs: blur/shadow/animation) を
  // 並列ロード。両者は独立ファイルなので往復遅延を重ねない。
  // 初回 Vue paint 前に完了させて FOUC を防ぐ。画像プロキシのトークン
  // (#1099) も同じ待ちに相乗りする — 無いと初回描画の画像が全部 403 になる
  const settingsStore = useSettingsStore()
  markStartup('settings-await')
  await Promise.all([
    traceStartup('settings:store', settingsStore.load()),
    // この機械の UI の状態 (state/ui.json5、#1333 §3)。ズームは初回描画前に当てる
    traceStartup('settings:ui-state', useUiStateStore().load()),
    // 手動のオフラインモード (Rust が持つこの機械の状態、#1350)。カラムが繋ぎに行く
    // 前に揃える (遅れると、オフラインのまま起動したのにカラムが取りに行く)
    traceStartup('settings:offline', useOfflineModeStore().load()),
    // 窓の名簿に名乗る (#1131)。代表窓かどうかを後続の移行・seed が読む
    traceStartup('settings:window-role', announceWindow()),
    // 表示言語の辞書 (#135)。以降の初期化が出す toast も辞書を引くので先に揃える
    localeReady,
    traceStartup('settings:performance', usePerformanceStore().init()),
    // デッキプロファイル (#1042)。ファイルが唯一の正で、localStorage からの即時復元は
    // 無いので、初回描画が既定デッキで一瞬出ないよう描画前に読み終える。
    // 辞書を待ってから読む: ID が重複したファイルの通知文を辞書から作るので、
    // 辞書より先に読むと例外になり、プロファイルの読み込みごと失敗していた
    traceStartup(
      'settings:profiles',
      localeReady.then(() => useDeckProfileStore().preloadFiles()),
    ),
    // ナビバーの構成 (navbar.json5) も描画前に読む。デッキのマウント後に読むと
    // 既定の並びで描いてからカスタムの並びに差し替わり、項目が動いて見える
    traceStartup('settings:navbar', useDeckStore().initNavbar()),
    traceStartup('settings:media-token', commands.getMediaProxyToken())
      // null = 中継のポートを取れなかった (後から開いたウィンドウ、#1231)
      .then((token) =>
        token === null ? disableMediaProxy() : setMediaProxyToken(token),
      )
      .catch((e) => console.warn('[media-proxy] token unavailable:', e)),
  ])
  markStartup('settings-loaded')

  // Apply cached theme before mount to prevent FOUC
  useThemeStore().init()
  useKeybindsStore().init()

  // Start loading accounts (fire-and-forget). Blocking mount on this invoke
  // would freeze the whole app if Rust AppState init stalls. Instead we rely
  // on the pre-registered `nd:accounts-early` listener (deterministic) and
  // DeckColumn's `requireAccount` guard, which renders a static blank while
  // `accountsStore.isLoaded` is false so no "アカウントが見つかりません" flashes.
  useAccountsStore().loadAccounts()

  // 開発者モードの初期値を一度だけ確定させる (#1034)。アカウントのロードを
  // 待つので fire-and-forget。既存インストールは on、新規は off。
  void initDeveloperMode()

  // 権限ファイルの読込を起動時に始める (#1333 §4)。旧形 (確認スキップが同居) は最初の
  // 読込で state 側へ分かれるので、最初の確認ダイアログまで待たない
  void whenPermissionsReady()

  // データディレクトリの再編 (#1334) で操作が要る人にだけ知らせる。結果は Rust が
  // 1 回だけ返す (複数の窓で重ねて出さない)
  void (async () => {
    try {
      const { commands } = await import('./utils/tauriInvoke')
      const report = await commands.layoutMigrationReport()
      if (report.notices.length === 0) return
      const { useToast } = await import('./stores/toast')
      await localeReady
      for (const n of report.notices) {
        switch (n.kind) {
          case 'shelved':
            useToast().show(
              i18n.tsx._layoutMigration.shelved({ count: n.count, dir: n.dir }),
              'warning',
            )
            break
          case 'symlinkedSettings':
            useToast().show(
              i18n.ts._layoutMigration.symlinkedSettings,
              'warning',
            )
            break
          case 'standaloneStopped':
            useToast().show(i18n.ts._layoutMigration.standaloneStopped, 'info')
            break
          case 'residentAlive':
            useToast().show(i18n.ts._layoutMigration.residentAlive, 'warning')
            break
          case 'failed':
            useToast().show(
              i18n.tsx._layoutMigration.failed({ message: n.message }),
              'error',
            )
            break
        }
      }
    } catch (e) {
      console.warn('[layout] migration report unavailable:', e)
    }
  })()

  // Pre-load server info from DB so ColumnBadges can show icons immediately
  useServersStore().loadCachedServers()
}

// web ビルドは上の設定ロードを通らないのでここで待つ (Tauri では解決済み)
await localeReady

app.use(router)

if (isTauri) {
  // 初回起動 (アカウント 0 件 + チュートリアル未完了) の誘導 (non-blocking)
  setupFirstRunTutorial()
}

app.mount('#app')
markStartup('mounted')

// Self-XSS 対策 (#994)。開発中はコンソールを汚すだけなので本家同様 PROD のみ
if (import.meta.env.PROD) printSelfXssWarning()

// web (ブラウザ) では deck-mounted 系のマークが揃わないことがあるため、
// Tauri のみサマリを deckMounted 経由 (App.vue) で出す。web は mount 時点まで
if (!isTauri) logStartupSummary()
