#[cfg(not(mobile))]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(not(mobile))]
use std::sync::Arc;
#[cfg(not(mobile))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::Manager;
#[cfg(not(mobile))]
use tauri_plugin_autostart::MacosLauncher;
mod app_dir;
mod client_layer;
mod commands;
mod error;
#[cfg(desktop)]
mod maid_launcher;
#[cfg(desktop)]
mod tray;
/// Public so the `gen-openapi` binary and the OpenAPI snapshot test can call
/// [`http_server::build_openapi`].
/// notecore の HTTP サーバーの再公開。`build_openapi` はアプリのバージョンを埋めた形で
/// 上書きする (examples の gen_openapi / snapshot テスト / get_openapi_spec が使う)。
pub mod http_server {
    pub use notecore::http_server::*;

    pub fn build_openapi() -> utoipa::openapi::OpenApi {
        notecore::http_server::build_openapi(env!("CARGO_PKG_VERSION"))
    }
}
#[cfg(target_os = "android")]
mod android_notify;
#[cfg(target_os = "android")]
mod android_push;
#[cfg(target_os = "android")]
mod android_worker;
#[cfg(target_os = "windows")]
mod hwheel_hook;
mod ipc_index;
mod layout_boot;
#[cfg(target_os = "android")]
mod notify_cursor_file;
mod os_notify;
mod packaged;
mod pending_inbox;
mod push_flow;
mod push_store_file;
mod query_bridge;
mod streaming;
mod system_state;
mod ui_lang;
mod win_chrome;
mod window_events;
mod window_registry;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if let Err(e) = run_inner() {
        eprintln!("Application error: {e}");
        std::process::exit(1);
    }
}

/// 日次ローテートログを何世代残すか。2 週間分。
const LOG_FILE_GENERATIONS: usize = 14;

/// Install the global `tracing` subscriber: stdout plus a daily-rotating
/// `notedeck.log` in the OS log dir (`app_log_dir`). The `EnvFilter` keeps the
/// previous default (`notedeck=info,notecli=info,warn`) and still honors `RUST_LOG`.
/// If the log dir can't be resolved we log to stdout only — logging must never
/// block startup. Called once from `setup`.
/// 書き手を `notemaid::redact::Writer` で包む (保存前の秘匿化、#1164)
struct RedactingLog<M>(M);

impl<'a, M: tracing_subscriber::fmt::MakeWriter<'a>> tracing_subscriber::fmt::MakeWriter<'a>
    for RedactingLog<M>
{
    type Writer = notemaid::redact::Writer<M::Writer>;
    fn make_writer(&'a self) -> Self::Writer {
        notemaid::redact::Writer(self.0.make_writer())
    }
}

fn init_logging(app: &tauri::App) {
    use tracing_subscriber::prelude::*;

    let filter = tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| {
        "notedeck=info,notecli=info,warn"
            .parse()
            .expect("default tracing filter must parse")
    });

    // File layer is optional: skipped if the log dir can't be created.
    let file_layer = app_dir::resolve_log_dir(app)
        .ok()
        .filter(|dir| std::fs::create_dir_all(dir).is_ok())
        .and_then(|dir| {
            // 日次ローテートに世代上限を付ける。無いと notedeck.log.YYYY-MM-DD が永久に増える
            // (常駐運用で小さいディスクを埋める、#1106 §9)。ファイル名は従来と同じ。
            let appender = tracing_appender::rolling::RollingFileAppender::builder()
                .rotation(tracing_appender::rolling::Rotation::DAILY)
                .filename_prefix("notedeck.log")
                .max_log_files(LOG_FILE_GENERATIONS)
                .build(&dir)
                .ok()?;
            let (non_blocking, guard) = tracing_appender::non_blocking(appender);
            // Keep the writer thread alive for the whole process (flushes on drop),
            // mirroring how the tokio runtime handle is leaked above.
            Box::leak(Box::new(guard));
            Some(
                tracing_subscriber::fmt::layer()
                    .with_ansi(false)
                    .with_writer(RedactingLog(non_blocking)),
            )
        });

    tracing_subscriber::registry()
        .with(filter)
        .with(tracing_subscriber::fmt::layer().with_writer(RedactingLog(std::io::stdout)))
        .with(file_layer)
        .init();
}

fn run_inner() -> Result<(), Box<dyn std::error::Error>> {
    // Microsoft Store 版 (#849): WebView のデータと資格情報を、直接配布版と別にする。
    // 窓は setup より前に作られ、WebView2 は環境変数を引数より優先するので、ここ (スレッドを
    // 作る前) で向ける。資格情報の名前は最初の読み書きより前に決める
    if let Some(dirs) = packaged::dirs() {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &dirs.local);
    }
    // 資格情報の名前は、場所が組めたかどうかではなくパッケージの中かどうかで決める。
    // 子の notemaid に渡す名前 (maid_launcher) と同じ条件にしないと、親子で名前空間が割れる
    if !packaged::current().shares_direct_data() {
        notecli::keychain::set_service(packaged::KEYCHAIN_SERVICE);
    }

    // Limit tokio worker threads (~2MB stack per thread).
    // 4 threads balance concurrency (multi-server WS + OGP + DB) vs memory.
    // Leak the runtime so the handle remains valid for the app's lifetime.
    let runtime = Box::leak(Box::new(
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_all()
            .build()?,
    ));
    tauri::async_runtime::set(runtime.handle().clone());

    let mut builder = tauri::Builder::default();

    // 多重起動防止 (#642)。他プラグインより先に登録する必要がある (公式要求)。
    // 2 個目の起動は既存ウィンドウのフォーカスに変換。argv 中の notedeck:// URL は
    // "deep-link" feature が deep-link プラグインの on_open_url へ自動転送するので、
    // ここではフォーカスのみ扱う。
    #[cfg(not(mobile))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            tracing::info!("[single-instance] second launch forwarded: {argv:?}");
            // 直接配布版と Store 版を両方入れた端末では、後から開いた版は起動せずこちらが前に出る
            // (#849)。データは別なので、開こうとした版ではないことを知らせる。リンクや通知からの
            // 起動 (引数に URL が付く) は、動いている版が受け取るのが正しいので知らせない
            if let [second_exe] = argv.as_slice() {
                if let Some(other) =
                    packaged::opened_other_distribution(second_exe, packaged::current())
                {
                    tracing::info!(
                        "[single-instance] the other distribution was opened: {other:?}"
                    );
                    let _ = tauri::Emitter::emit(app, "nd:other-distribution-opened", other);
                }
            }
            // 前に出すのは利用者が見ている窓 (#1131)
            if let Some(roles) = app.try_state::<commands::WindowRoleState>() {
                roles.bring_to_front(app);
            }
        }));
    }

    builder = builder
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_haptics::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_deep_link::init());

    #[cfg(not(mobile))]
    {
        // ウィンドウ位置・サイズの永続化 (#643)。
        // - 対象は main のみ: PiP/デッキ派生ウィンドウはラベルが動的生成
        //   (pip-<ts>-<n>) で復元先が二度とマッチせず、state ファイルに
        //   ゴミが溜まり続けるため除外
        // - VISIBLE は保存しない: close→トレイ hide→Quit で visible=false が
        //   保存されると次回起動が不可視になるため
        // - DECORATIONS も除外 (decorations:false 固定、win_chrome が管理)
        use tauri_plugin_window_state::StateFlags;
        builder = builder
            .plugin(
                tauri_plugin_window_state::Builder::default()
                    .with_state_flags(
                        StateFlags::SIZE
                            | StateFlags::POSITION
                            | StateFlags::MAXIMIZED
                            | StateFlags::FULLSCREEN,
                    )
                    .with_filter(|label| label == "main")
                    .build(),
            )
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init())
            .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            .plugin(tauri_plugin_autostart::init(
                MacosLauncher::LaunchAgent,
                Some(vec!["--minimized"]),
            ));
    }

    let specta_builder = build_specta_builder();

    // Export TS bindings on debug builds so the committed src/bindings.ts stays
    // in sync with the live handlers. Same helper is used by the gen_bindings
    // example and the bindings_snapshot test, so the source list cannot drift.
    #[cfg(debug_assertions)]
    if let Err(e) = export_typescript_bindings("../src/bindings.ts") {
        eprintln!("Failed to export typescript bindings: {e}");
    }

    builder = builder.invoke_handler(specta_builder.invoke_handler());

    // メディア配信は custom protocol を持たない (#921 Phase 3)。全プラット
    // フォームでループバック HTTP (http_server の /proxy/image) に一本化した。
    // cleartext/ATS の localhost 例外は src-tauri/android/ の
    // networkSecurityConfig と src-tauri/Info.plist で許可する。

    // 起動計測 (#985、#732 の最小形) — プロセス起動時刻をページ評価前に注入する。
    // フロントの performance.timeOrigin との差が WebView 起動固定費になり、
    // performance.mark では原理的に観測できない区間を端到端で繋ぐ
    // (読み手は src/utils/startupTrace.ts)。
    {
        let process_start_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        builder = builder.plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("nd-startup-trace")
                .js_init_script(format!("window.__ND_PROCESS_START__ = {process_start_ms};"))
                .build(),
        );
    }

    // セーフモード (#794) — `notedeck --safe-mode` で起動したとき、ページ評価前に
    // フラグを注入する。index.html の boot script がこれを localStorage へ畳み込み、
    // 以降フロントは localStorage だけを見る (解除手順を 1 つに保つため)。
    // 通常起動では何も注入しない。
    if std::env::args().any(|a| a == "--safe-mode") {
        tracing::warn!("[safe-mode] launched with --safe-mode");
        builder = builder.plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("nd-safe-mode")
                .js_init_script("window.__ND_SAFE_MODE_ARG__ = true;")
                .build(),
        );
    }

    #[cfg(not(mobile))]
    let has_tray = Arc::new(AtomicBool::new(false));
    #[cfg(not(mobile))]
    let has_tray_for_setup = has_tray.clone();

    builder = builder.setup(move |app| {
        // Structured logging (#644): stdout (unchanged behavior) + a daily-rotating
        // file in the OS log dir, so background work (notecli wrapper / HEARTBEAT /
        // AI SSE) leaves a trace for bug reports and the healthcheck view.
        // Initialized here (not earlier) because the log dir needs the app handle;
        // if it can't be resolved we fall back to stdout-only so startup never blocks.
        init_logging(app);
        // 配布の形態 (#849)。直接配布版で「外」以外になると updater が止まるので、
        // 問い合わせのログから分かるようにしておく (CI もこの行で確かめる)
        tracing::info!("[packaged] {:?}", packaged::current());

        // panic をログディレクトリに残す。Android は adb を繋げない環境が普通なので、
        // 次回起動時に UI へ出すのが実質唯一のクラッシュ調査手段になる。
        if let Ok(dir) = app_dir::resolve_log_dir(app) {
            notecore::crash_report::install_panic_hook(dir);
        }

        // tauri-specta typed events (e.g. QueryDelta) require the registry to be mounted.
        specta_builder.mount_events(app);

        // OS 通知クリックの受け口 (#754)。Linux/Windows のみ (macOS は署名待ち)。
        #[cfg(any(target_os = "linux", target_os = "windows"))]
        os_notify::init(&app.handle().clone());

        // 見えている通知カラムの口座 (#330 §3.3)。ストリーミングの emitter が抑止に読む
        app.manage(os_notify::VisibleNotificationScopes::process().clone());
        // 窓の名簿と役 (代表窓 / 見ている窓、#1131)。起動時の窓は Tauri が作るので
        // ここで名乗らせる。他の窓は自分で deck_window_announce を呼ぶ
        app.manage(commands::WindowRoleState::default());
        app.manage(window_events::GeometryTracker::default());
        app.state::<commands::WindowRoleState>().announce(
            &app.handle().clone(),
            "main",
            window_registry::WindowKind::Main,
        );

        // ══════════════════════════════════════════════════════════
        // Phase 1: Lightweight init (< 50ms) — window shows immediately after this
        // ══════════════════════════════════════════════════════════

        // Initialize app data directory (must be first — other init depends on it)
        let app_dir = app_dir::resolve_app_dir(app)?;
        std::fs::create_dir_all(&app_dir)?;

        // Initialize platform keychain + filesystem migrations (both lightweight)
        if let Err(e) = notecli::keychain::init_store() {
            tracing::warn!("keychain unavailable ({e})");
        }
        // データディレクトリの再編 (#1334)。旧配置の書き手 (常駐 notemaid) を止めてから、
        // 排他を取って config / data / state / cache に分ける。失敗したら旧配置のまま
        let layout_report = layout_boot::prepare(&app_dir);
        app.manage(layout_boot::LayoutReport(std::sync::Mutex::new(layout_report)));
        // 手動のオフラインモードを、持ち運ぶ設定からこの機械の状態へ 1 回だけ移す (#1350)。
        // 失敗しても起動は止めない (状態が無い間は今までの設定を読む)
        if let Err(e) =
            notecore::offline::migrate(&notecore::app_dir::Layout::from_root(&app_dir))
        {
            tracing::warn!("[offline] cannot move the manual flag to state/: {e}");
        }
        notecore::migrations::run_fs(&app_dir)?;
        // 旧形の connections.json (同意と鍵の有無が同居) は最初の読込で state 側へ分かれる。
        // Vault を使うまで待たず、起動時に 1 回読んで分けておく (#1333 §4)
        if let Err(e) = notecore::vault::connections_store::load(&app_dir) {
            tracing::warn!("[startup] connections.json could not be read: {e}");
        }
        // この端末の構成 (client.json5): AI 系コマンドを in-process で回すか notemaid に中継するか
        let layout = notecore::app_dir::Layout::from_root(&app_dir);
        // 設定フォルダを Git で管理する人のための .gitignore の雛形 (無ければ書く、#1333 §5)
        notecore::settings_store::ensure_gitignore(&layout);
        let configured_backend = notecore::client_config::load(&layout).backend;
        // external gate が permissions.json5 を直接読むための所在 (#1099)
        notecore::permissions_gate::init(&layout);
        // 前回、確認待ちのまま残った AI ターンを閉じる (#1133)
        notemaid::ai_turn::recover(&app_dir);
        // HEARTBEAT の観測値 (直近の失敗など) を状態ファイルから戻す
        notemaid::heartbeat::restore_status(&app_dir);

        // AppState: empty wrapper — commands await until Phase 2 fills it
        let app_state = notecore::context::Core::new_shared();
        app_state.set_app_dir(app_dir.clone());
        app_state.set_app_version(env!("CARGO_PKG_VERSION").to_string());
        app.manage(app_state);

        // クライアント層 (#1106 案 B): AI 系コマンドを別プロセスの notemaid に送る。既定 (auto) は
        // 常駐の notemaid が居れば繋ぎ、居なければ同梱の sidecar を子プロセスで起動する。sidecar が
        // 無い (開発時) / iOS / Android は in-process で回す。データ面は常にこのプロセスで開く。
        // notemaid が出す AI のイベントは同じ名前で WebView に流す
        #[cfg(desktop)]
        let relayed = if let Some(launched) =
            tauri::async_runtime::block_on(maid_launcher::launch(&app_dir, configured_backend))
        {
            let emit_handle = app.handle().clone();
            let state_handle = app.handle().clone();
            let query_handle = app.handle().clone();
            let watch_endpoint = launched.endpoint.clone();
            let relay = client_layer::start(
                launched.endpoint,
                std::sync::Arc::new(move |name, payload| {
                    if let Err(e) = tauri::Emitter::emit(&emit_handle, name, payload) {
                        tracing::warn!(name, "[relay] emit failed: {e}");
                    }
                }),
                std::sync::Arc::new(move |state| {
                    let _ = tauri::Emitter::emit(&state_handle, "nd:client-layer-state", state);
                }),
                std::sync::Arc::new(move |query_type, params, timeout| {
                    let app = query_handle.clone();
                    Box::pin(async move {
                        // 索引の検索だけは WebView に回さず手元の Rust が答える
                        if query_type == notecore::frontend_bridge::ARCHIVE_SEARCH_QUERY {
                            let req = serde_json::from_value(params).map_err(|e| e.to_string())?;
                            return query_bridge::answer_archive_search(&app, req).await;
                        }
                        // 手元の CLI (#1104) に渡す MCP 用トークン (harness 種別) も端末の Rust が発行 / 失効する
                        if query_type == notecore::frontend_bridge::TOKEN_ISSUE_QUERY {
                            let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("AI harness").to_string();
                            return query_bridge::issue_harness_token(&app, &name);
                        }
                        if query_type == notecore::frontend_bridge::TOKEN_REVOKE_QUERY {
                            let id = params.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            return query_bridge::revoke_harness_token(&app, &id);
                        }
                        query_bridge::query_frontend_with_timeout(&app, &query_type, params, timeout).await
                    })
                }),
            );
            let is_child = launched.child.is_some();
            let fallback_app_dir = app_dir.clone();
            maid_launcher::keep(launched.child);
            if is_child {
                // 子が bind するまで裏で待つ。死んだ / 答えないなら中継を無効化して in-process に落とす
                // (デッキ描画はこれを待たない。AI 系の要求は接続を上限つきで待つ)
                tauri::async_runtime::spawn(async move {
                    if !maid_launcher::wait_ready(&watch_endpoint, std::time::Duration::from_secs(8)).await {
                        client_layer::disable("notemaid sidecar did not start; running the AI in-process");
                        maid_launcher::stop();
                        // in-process に落ちたので、notemaid の持ち物の配置 (#1162) はこのプロセスが動かす
                        if let Err(e) = notemaid::migrations::run_fs(&fallback_app_dir) {
                            tracing::warn!("[notemaid] layout migration failed: {e}");
                        }
                    }
                });
            }
            // 常駐の版がこのアプリと違う (更新の直後) なら、同梱の sidecar で起動し直す。1 回だけ
            if !is_child {
                let restarted = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
                relay.set_on_mismatch(std::sync::Arc::new(move || {
                    if restarted.swap(true, std::sync::atomic::Ordering::SeqCst) {
                        return;
                    }
                    tauri::async_runtime::spawn_blocking(|| match maid_launcher::restart_resident() {
                        Ok(()) => tracing::info!("[notemaid] restarted the resident notemaid to match this app"),
                        Err(e) => tracing::warn!("[notemaid] could not restart the resident notemaid: {e}"),
                    });
                }));
            }
            // 接続したら口座の一覧を写す (notemaid は SQLite を開かず、写し (`SyncedAccounts`) を
            // 口座の所在にし、トークンは OS キーチェーンから同じ id で読む)。口座が変わったときは core_sync_accounts が呼ぶ
            let sync_handle = app.handle().clone();
            relay.set_on_connected(std::sync::Arc::new(move || {
                let app = sync_handle.clone();
                tauri::async_runtime::spawn(async move {
                    let Some(relay) = client_layer::relay() else { return };
                    let core = app.state::<commands::AppState>();
                    // 口座の行をそのまま写す (トークン列を含む)。キーチェーンが使える環境では列は空で
                    // notemaid もキーチェーンから読む。無い環境 (WSL2 など) ではこの列が唯一の経路で、
                    // アプリ自身の DB と同じ保護水準 (同じデータディレクトリ、同じユーザー)
                    match core.blocking(|db| db.load_accounts()).await {
                        Ok(list) => {
                            notemaid::redact::register_misskey_tokens(&list);
                            let outcome = relay
                                .request("notemaid.accounts", serde_json::json!({ "accounts": list }), None)
                                .await;
                            if !outcome.ok {
                                tracing::warn!("[notemaid] account sync failed: {:?}", outcome.error);
                            }
                        }
                        Err(e) => tracing::warn!("[notemaid] account list unavailable: {e}"),
                    }
                });
            }));
            true
        } else {
            false
        };
        #[cfg(not(desktop))]
        let relayed = {
            let _ = configured_backend;
            false
        };
        // in-process で AI を回すときは、notemaid の持ち物の配置 (#1162) をこのプロセスが動かす
        // (別プロセスなら lock を取った daemon がやる)
        if !relayed {
            if let Err(e) = notemaid::migrations::run_fs(&app_dir) {
                tracing::warn!("[notemaid] layout migration failed: {e}");
            }
        }

        // Performance config: starts with defaults, updated dynamically via Tauri command
        let shared_perf: notecore::perf_config::SharedPerfConfig =
            std::sync::Arc::new(tokio::sync::RwLock::new(notecore::perf_config::PerformanceConfig::default()));
        let shared_perf_bg = shared_perf.clone();
        app.manage(shared_perf.clone());
        app.state::<commands::AppState>().set_perf(shared_perf);

        // Shared HTTP client (struct construction — fast, no I/O)。
        // ValidatingResolver (#857): メディア・OGP の全 egress で名前解決の
        // 結果を接続前に検証し、private / loopback へ解決される公開ホスト名
        // (DNS rebinding) を弾く。接続プール・並列取得はそのまま。
        // build 失敗時は起動を止める — Client::default() は resolver も timeout も
        // redirect 制限も持たないので、黙って防御なしで動き続けることになる
        let shared_http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .pool_max_idle_per_host(8)
            .pool_idle_timeout(std::time::Duration::from_secs(60))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .redirect(notecore::ssrf::external_redirect_policy(5))
            .dns_resolver(std::sync::Arc::new(notecore::ssrf::ValidatingResolver))
            .build()?;
        app.manage(shared_http.clone());
        app.state::<commands::AppState>().set_http(shared_http.clone());
        app.state::<commands::AppState>()
            .set_event_sink(std::sync::Arc::new(commands::TauriAiEvents(app.handle().clone())));
        // ターン実行器 (#1133) が capability の実行要求を WebView に投げる口。
        // HTTP サーバー (Phase 2) と同じ橋の実装
        app.state::<commands::AppState>()
            .set_frontend_bridge(std::sync::Arc::new(query_bridge::TauriBridge(app.handle().clone())));
        app.state::<commands::AppState>()
            .set_settings_sink(std::sync::Arc::new(commands::TauriSettingsSink(app.handle().clone())));

        // Image cache — 必ず Phase 1 で manage する (#921)。フロントは
        // nd:accounts-early を受けた瞬間にカラムを mount して絵文字を要求する
        // ため、Phase 2 (背景スレッド) に置くと起動直後の要求が 503
        // (media cache not ready) になり、onerror の unknown アイコンが
        // カラム再 mount まで DOM に焼き付く。依存はディレクトリと
        // perf/http client だけなので前倒しできる。
        let image_cache = std::sync::Arc::new(notecore::image_cache::ImageCache::with_client(
            &app_dir,
            shared_http.clone(),
            shared_perf_bg.clone(),
        ));
        app.manage(image_cache.clone());
        app.state::<commands::AppState>().set_image_cache(image_cache.clone());
        // 絵文字辞書到着時の先行取得キュー (worker は Phase 2 の runtime で起動)
        let media_warmer = notecore::media_warm::MediaWarmer::new(image_cache.clone());
        app.manage(media_warmer.clone());
        app.state::<commands::AppState>().set_media_warmer(media_warmer.clone());
        tauri::async_runtime::spawn(async move { media_warmer.spawn_workers() });

        // 終了時のタスク所有 (#1098)。常駐ループはここ経由で spawn し、
        // ExitRequested で begin_shutdown が abort する
        let shutdown = std::sync::Arc::new(notecore::shutdown::Shutdown::new(tauri::async_runtime::handle().inner().clone()));
        app.manage(shutdown.clone());

        // ディスク画像キャッシュの掃除 (#815)。TTL 超過分と上限超過分は
        // read 側では消えないため、起動時と定期実行でここだけが削除口になる
        {
            let sweeper = image_cache.clone();
            shutdown.spawn(async move {
                let interval = std::time::Duration::from_secs(6 * 60 * 60);
                // 初回だけ遅らせる: 起動直後はフロントがカラムを mount して
                // 同じディレクトリから絵文字・アバターを読むため、全走査を
                // 被せると本来支えるはずの読み出しと I/O を奪い合う
                tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                loop {
                    let stats = sweeper.sweep_disk().await;
                    if stats.expired_removed > 0 || stats.evicted_removed > 0 {
                        tracing::info!(
                            expired = stats.expired_removed,
                            evicted = stats.evicted_removed,
                            bytes_after = stats.bytes_after,
                            "image cache swept"
                        );
                    }
                    tokio::time::sleep(interval).await;
                }
            });
        }

        // OS の電源・回線・集中モード状態 (#931 / #935 / #928)。変化時だけ
        // SystemState event を emit する。observe だけで、落とす判断はフロント
        {
            let shared: system_state::SharedSystemState = Default::default();
            app.manage(shared.clone());
            let monitor_app = app.app_handle().clone();
            shutdown.spawn(async move {
                system_state::run_monitor(monitor_app, shared).await;
            });
        }

        // HEARTBEAT の timer (#411 / #1131): in-process 構成では notemaid の HeartbeatTimer
        // をこのプロセスが持つ。組むのは Phase 2 (設定が読める) 以降
        app.manage(commands::HeartbeatTimerState::default());
        // 更新の状態 (#1131): 確認・ダウンロードは Rust が 1 回、窓は写しを描く
        app.manage(commands::UpdaterState::default());

        // Initialize event bus (SSE broadcasting)
        let event_bus = std::sync::Arc::new(notecli::event_bus::EventBus::new());
        app.manage(event_bus.clone());

        // Initialize auth session tracker (replay prevention)

        // Query runtime: stream events から Read Model を materialize し、
        // pending を貯めて 16ms 間隔で query-delta event をバッチ emit する。
        let query_runtime = std::sync::Arc::new(notecore::query_runtime::QueryRuntime::default());
        app.manage(query_runtime.clone());
        app.state::<commands::AppState>().set_query_runtime(query_runtime);
        // 常駐 flusher: notify_one を受けて DELTA_FLUSH_WINDOW スリープ後に
        // drain_pending() を emit。
        let flusher_app = app.app_handle().clone();
        shutdown.spawn(async move {
            commands::run_delta_flusher(flusher_app).await;
        });

        // Generate API token (256-bit CSPRNG) and write to file
        let api_token: String = rand::random::<[u8; 32]>()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let token_path = app_dir.join("api-token");
        std::fs::write(&token_path, &api_token)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&token_path, std::fs::Permissions::from_mode(0o600))?;
        }
        let token_path_str = token_path.to_string_lossy().to_string();

        // 画像プロキシ経路の起動毎トークン (#1099)。WebView には
        // get_media_proxy_token command で渡す (ファイルには書かない)
        let media_proxy_token = http_server::MediaProxyToken(
            rand::random::<[u8; 32]>()
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect(),
        );
        app.manage(media_proxy_token.clone());
        app.manage(commands::HttpRelayUnavailable::default());

        // dev ダッシュボード (#977) のログ tail 用に /api インデックスで開示する
        let log_dir = app_dir::resolve_log_dir(app)
            .ok()
            .map(|p| p.to_string_lossy().to_string());

        // 永続 API トークン (#709): ephemeral と併存する名前付きトークン。
        // ハッシュのみ保存なので読み込みは軽量 (Phase 1 で可)。
        let api_token_store = std::sync::Arc::new(notecore::api_tokens::ApiTokenStore::load(&app_dir));
        app.manage(api_token_store.clone());

        // ══════════════════════════════════════════════════════════
        // Phase 2: Heavy init in background thread (two-stage)
        //
        // Stage 1 — DB ready: DB open → migrations → initialize_db()
        //   Unblocks DB-only commands (load_accounts, cache queries).
        //
        // Stage 2 — Full ready: MisskeyClient + HTTP server → initialize()
        //   Unblocks API commands. Emits "nd:backend-ready" when complete.
        //
        // HTTP bind starts in parallel (no DB needed) so the image proxy
        // is ready before the frontend requests emoji images.
        // ══════════════════════════════════════════════════════════

        let app_handle = app.app_handle().clone();
        let app_dir_bg = app_dir.clone();
        let image_cache_bg = image_cache.clone();
        let shutdown_token = shutdown.token();
        std::thread::spawn(move || {
            // 起動計測 (Rust 側): フロントの startupTrace と突き合わせるため、
            // 各段階の到達をこのスレッド開始からの経過 ms で 1 行ずつ出す
            let boot = std::time::Instant::now();
            let stage = |name: &str| {
                tracing::info!(stage = name, elapsed_ms = boot.elapsed().as_millis() as u64, "[startup]");
            };
            // Parallel: DB open + MisskeyClient init + HTTP bind (all independent)
            let db_path = app_dir_bg.join("notecli.db");
            let db_handle = std::thread::spawn(move || notecli::db::Database::open(&db_path));
            // 門 (#1350): 手動のオフラインモード中は Misskey へ送らない
            let gate = notecore::offline::Gate::for_app_dir(&app_dir_bg);
            let client_gate = gate.clone();
            let client_handle =
                std::thread::spawn(move || notecli::api::MisskeyClient::new(client_gate));
            let http_handle = std::thread::spawn(|| {
                tauri::async_runtime::block_on(http_server::bind())
            });

            let db = match db_handle.join().expect("db open thread panicked") {
                Ok(d) => std::sync::Arc::new(d),
                Err(e) => {
                    // watch channel が埋まらず db()/ready() 系コマンドは無限待機に
                    // なるため、フロントへ明示的に致命エラーを通知する
                    // (V6 級 migration の正常 1 分ブロックとの区別に必要)
                    tracing::error!("Fatal: DB open failed: {e}");
                    let _ = tauri::Emitter::emit(
                        &app_handle,
                        "nd:backend-fatal",
                        format!("database open failed: {}", e.safe_message()),
                    );
                    return;
                }
            };
            let client = match client_handle.join().expect("client init thread panicked") {
                Ok(c) => std::sync::Arc::new(c),
                Err(e) => {
                    tracing::error!("Fatal: MisskeyClient init failed: {e}");
                    return;
                }
            };
            let bound_server = http_handle.join().expect("http bind thread panicked");
            if bound_server.is_none() {
                // 中継のポートを別のアプリ (同じ PC の WSL2 で動く開発版など) が使っている (#1231)。
                // 画面は中継を諦めて元の URL で読み、利用者には対処を知らせる
                app_handle
                    .state::<commands::HttpRelayUnavailable>()
                    .0
                    .store(true, std::sync::atomic::Ordering::Relaxed);
                let _ = tauri::Emitter::emit(&app_handle, "nd:http-relay-unavailable", http_server::PORT);
            }
            stage("db-open");

            // DB migrations + account export (must complete before commands can use credentials)
            notecore::migrations::run_db(&db);
            stage("db-migrated");

            // Stage 1: Signal DB readiness — unblocks DB-only commands (load_accounts, etc.)
            // immediately, without waiting for MisskeyClient or HTTP server.
            let app_state: tauri::State<'_, commands::AppState> = app_handle.state();
            app_state.initialize_db(db.clone());
            stage("stage1-db-ready");

            // V7 で追加した identity 列の backfill (#1058)。migration は列追加だけに
            // して起動をブロックせず、ここで 1 チャンクずつ埋める。各チャンクは
            // 短い tx で writer ロックを持ち、間で yield して WS 取り込みを止めない。
            // 完了前は notecli 側が uri 列でフォールバックする。
            {
                let db = db.clone();
                std::thread::spawn(move || loop {
                    match db.backfill_identity_chunk(2000) {
                        Ok(0) => break,
                        Ok(_) => std::thread::sleep(std::time::Duration::from_millis(20)),
                        Err(e) => {
                            tracing::warn!("identity backfill stopped: {e}");
                            break;
                        }
                    }
                });
            }

            // Streaming manager (depends on DB)。
            // 必ず emit_accounts_early より前に manage する: アカウント一覧を
            // 受けた JS は即カラムを mount して query_subscribe_* を invoke する
            // ため、後に置くと State 未登録で "state not managed" の即時エラー
            // になる race がある (query 購読は初回失敗すると再試行されない)。
            // 端末側の表示言語 (#135)。通知チャネルを作る前に決める
            ui_lang::init(&app_handle);
            let emitter = std::sync::Arc::new(streaming::TauriEmitter::new(
                app_handle.clone(),
                app_state.stream_observation().clone(),
            ));
            let streaming = std::sync::Arc::new(notecli::streaming::StreamingManager::new(
                emitter,
                event_bus.clone(),
                db.clone(),
                gate.clone(),
            ));
            app_handle.manage(streaming.clone());
            app_state.set_streaming(streaming);

            // Emit account list to frontend early — before full AppState.initialize() —
            // so the accounts store can populate without waiting for IPC readiness.
            commands::emit_accounts_early(&app_handle, &db);

            // Stage 2: Signal full AppState — unblocks commands needing MisskeyClient.
            app_state.initialize(db.clone(), client.clone());
            stage("stage2-full-ready");

            // 通知を配る main チャンネルを、カラムではなく口座セッションが張る (#330 §3.1)。
            // 先に永続化された接続モード (polling) を適用してから張る: 逆だと WS が一瞬
            // 開いてから閉じる
            {
                let core: commands::AppState = app_state.inner().clone();
                let heartbeat_app = app_handle.clone();
                tauri::async_runtime::spawn(async move {
                    notecore::stream_mode::apply(&core, true).await;
                    // 掃き出し設定もコアが自分で読んで適用する (#1131)。以前は全窓が
                    // 起動のたびに送っていた
                    if let Err(e) =
                        notecore::commands::admin::apply_eviction_from_settings(&core).await
                    {
                        tracing::warn!("[cache-eviction] apply on startup failed: {e}");
                    }
                    // HEARTBEAT の timer を ai.json5 から組む (#1131)
                    commands::sync_heartbeat_timer(&heartbeat_app);
                    // 更新確認は起動の山を越えてから 1 回 (#1131)。以前は窓ごとに確認していた。
                    // updater プラグインはデスクトップだけ
                    #[cfg(desktop)]
                    {
                        let updater_app = heartbeat_app.clone();
                        tauri::async_runtime::spawn(async move {
                            tokio::time::sleep(std::time::Duration::from_secs(8)).await;
                            commands::check(&updater_app, false).await;
                        });
                    }
                    // オフラインモードのまま起動したら張らない (#1350)。解除したときに
                    // フロントの復帰の信号が張る (`useMainStreamKeeper`)
                    if core.layout().is_ok_and(notecore::offline::manual) {
                        tracing::info!("[stream] offline at boot, main channels not subscribed");
                    } else if let Err(e) = notecore::commands::streaming::stream_subscribe_main_all(&core).await {
                        tracing::warn!("[stream] main for all accounts at boot: {e}");
                    }
                });
            }

            // OGP cache (lazy-loaded on first access via ensure_loaded())
            let ogp_cache = notecore::ogp::OgpCache::with_client(db.clone(), shared_http, shared_perf_bg.clone());
            app_state.set_ogp(ogp_cache.clone());
            app_state.set_hint_sink(std::sync::Arc::new(commands::TauriHintSink(app_handle.clone())));
            app_handle.manage(ogp_cache);

            // Start HTTP API server (attach routes to pre-bound listener)
            // Wait for the server to be ready before signalling the frontend,
            // so the image proxy can serve emoji requests immediately.
            if let Some(server) = bound_server {
                let (ready_tx, ready_rx) = tokio::sync::oneshot::channel::<()>();
                let bridge = std::sync::Arc::new(query_bridge::TauriBridge(app_handle.clone()));
                let status_app = app_handle.clone();
                tauri::async_runtime::spawn(async move {
                    http_server::serve(http_server::ServeConfig {
                        server,
                        app_version: env!("CARGO_PKG_VERSION").to_string(),
                        bridge,
                        db: Some(db),
                        client: Some(client),
                        event_bus,
                        api_token,
                        api_token_store,
                        token_path: token_path_str,
                        log_dir,
                        image_cache: image_cache_bg,
                        media_proxy_token,
                        perf: shared_perf_bg,
                        shutdown: shutdown_token,
                        heartbeat_status: std::sync::Arc::new(|| {
                            Box::pin(commands::heartbeat_snapshot())
                        }),
                        notemaid_status: {
                            let app = status_app.clone();
                            std::sync::Arc::new(move || {
                                let app = app.clone();
                                Box::pin(async move { commands::notemaid_status(&app).await })
                            })
                        },
                    }, ready_tx)
                    .await;
                });
                // Block until routes are built and server is about to accept
                tauri::async_runtime::block_on(async { ready_rx.await.ok() });
            }
            stage("backend-ready");
            let _ = tauri::Emitter::emit(&app_handle, "nd:backend-ready", ());
        });

        // ウィンドウ表示の最後の砦 (#985)。初回表示は App.vue onMounted の
        // getCurrentWindow().show() が唯一の経路で、フロントが mount に到達
        // できない異常時 (JS 例外・チャンク読込失敗・await hang) はウィンドウが
        // 永久に不可視のままになる。可視性をポーリングし、一度でも visible を
        // 観測したら正常起動として解除。期限まで一度も可視にならなかった場合
        // のみ show() する。単発チェックにしないのは、正常起動直後に Boss Key
        // やトレイで隠したウィンドウを誤って再表示しないため。
        // 期限は通常起動の最悪値より十分外側の保険。チューニング禁止。
        // autostart の --minimized (未実装の予約語) を実装する際は要再検討。
        // モバイルは対象外 — is_visible/show が WebviewWindow に存在せず、
        // そもそも可視性を OS が握るので不可視のまま残る状態が起きない。
        #[cfg(desktop)]
        {
            let fuse_handle = app.app_handle().clone();
            std::thread::spawn(move || {
                let poll = std::time::Duration::from_millis(500);
                for _ in 0..20 {
                    std::thread::sleep(poll);
                    let Some(w) = fuse_handle.get_webview_window("main") else {
                        return;
                    };
                    if w.is_visible().unwrap_or(true) {
                        return;
                    }
                }
                if let Some(w) = fuse_handle.get_webview_window("main") {
                    tracing::warn!(
                        "main window never became visible; forcing show (frontend may have failed to mount)"
                    );
                    let _ = w.show();
                }
            });
        }

        // Periodic credential cache cleanup (every 5 minutes)
        shutdown.spawn(async {
            let interval = std::time::Duration::from_secs(5 * 60);
            loop {
                tokio::time::sleep(interval).await;
                commands::cleanup_expired_credentials();
            }
        });

        // Deep link handler: forward notedeck:// URLs to the frontend.
        // Android でも有効 — NotificationWorker の通知クリック (ACTION_VIEW
        // intent) がこの経路で通知カラムを開く (#754)
        {
            use tauri_plugin_deep_link::DeepLinkExt;
            // OS への URL スキーム登録 (runtime API はデスクトップのみ) は
            // best-effort — update-desktop-database (desktop-file-utils) が
            // 無い環境 (最小構成 Linux / CI) では spawn が ENOENT で失敗するが、
            // deep-link 以外の全機能は無関係なので起動を止めない
            // (? で伝播すると setup hook 全体が panic しアプリが死ぬ)
            // Microsoft Store 版はマニフェストの宣言に任せ、実行時には登録しない (#849)。
            // 登録すると、外から起動できないパスを起動先にし、直接配布版の登録も壊す
            let registers_schemes = packaged::current().manages_itself();
            #[cfg(not(mobile))]
            if registers_schemes {
                if let Err(e) = app.deep_link().register("notedeck") {
                    tracing::warn!("[deep-link] scheme registration failed (non-fatal): {e}");
                }
            }
            // Windows toast の protocol 起動用スキーム (#754)。NSIS は conf の
            // schemes から登録するが、dev ビルドでも動くよう runtime でも登録する
            #[cfg(target_os = "windows")]
            if registers_schemes {
                if let Err(e) = app.deep_link().register(os_notify::NOTIFICATION_PROTOCOL) {
                    tracing::warn!("[deep-link] notification scheme registration failed (non-fatal): {e}");
                }
            }
            #[cfg(mobile)]
            let _ = registers_schemes;

            let deep_link_handle = app.app_handle().clone();
            app.deep_link().on_open_url(move |event| {
                let urls = event.urls();
                if let Some(url) = urls.first() {
                    let url_str = url.as_str().to_string();
                    tracing::info!("[deep-link] received: {url_str}");
                    let roles = deep_link_handle.state::<commands::WindowRoleState>();
                    // 前に出すのは利用者が見ている窓 (#1131)。show/set_focus はモバイルの
                    // WebviewWindow に存在しない (Android は intent で既に前面化されている)
                    #[cfg(desktop)]
                    roles.bring_to_front(&deep_link_handle);
                    // Windows の通知 toast クリック (#754): アプリ起動中は
                    // 第 2 インスタンス → single-instance 転送でここに届く。
                    // 復元して通知クリックの経路に流す (他 OS でこのスキームが届く
                    // ことはない — 届いても遷移させず無視)
                    if url.scheme() == os_notify::NOTIFICATION_PROTOCOL {
                        #[cfg(target_os = "windows")]
                        if let Some(ctx) = os_notify::decode_protocol_url(&url_str) {
                            roles.deliver_notification_click(&deep_link_handle, ctx);
                        }
                        return;
                    }
                    // 見ている窓 1 つに届ける。デッキ窓がまだ無ければ預ける
                    roles.deliver_deep_link(&deep_link_handle, url_str);
                }
            });

            // 冷えた起動 (#754 / #1131): 起動引数の URL は on_open_url には流れない
            // (deep-link プラグインがアプリの登録より前に emit する) ので get_current
            // で拾う。デッキ窓はまだ名乗っていないので、通知クリックも notedeck:// も
            // 預かり箱に入り、最初の名乗りで見ている窓へ流れる
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                let roles = app.state::<commands::WindowRoleState>();
                for url in urls {
                    if url.scheme() == os_notify::NOTIFICATION_PROTOCOL {
                        #[cfg(target_os = "windows")]
                        if let Some(ctx) = os_notify::decode_protocol_url(url.as_str()) {
                            roles.deliver_notification_click(&app.handle().clone(), ctx);
                        }
                        continue;
                    }
                    roles.deliver_deep_link(&app.handle().clone(), url.to_string());
                }
            }
        }

        // OS グローバルホットキー (#514) はフロントが keybinds の scope "os-global" から
        // tauri-plugin-global-shortcut に登録する (useOsGlobalShortcuts)。Rust 側は plugin を
        // 立てるだけ

        // System tray (desktop only)。項目の文言とチェック状態はフロントが
        // tray_sync で押し込む (#1174)
        #[cfg(not(mobile))]
        {
            let (menu, tray_menu) = tray::TrayMenu::build(app.handle())?;
            app.manage(tray_menu);

            let icon = app
                .default_window_icon()
                .ok_or("Default window icon not found")?
                .clone();

            match TrayIconBuilder::with_id("main")
                .icon(icon)
                .tooltip("NoteDeck")
                .menu(&menu)
                .on_menu_event(|app, event| {
                    tray::TrayMenu::<tauri::Wry>::on_menu_event(app, event.id.as_ref())
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(w) = app.get_webview_window("main") {
                            if w.is_visible().unwrap_or(false) {
                                let _ = w.hide();
                            } else {
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                    }
                })
                .build(app)
            {
                Ok(_) => {
                    has_tray_for_setup.store(true, Ordering::Relaxed);
                }
                Err(e) => {
                    tracing::warn!("Failed to create tray icon (continuing without it): {e}");
                }
            }
        }

        // Forward WM_MOUSEHWHEEL as Tauri event (Windows WebView2 workaround)
        #[cfg(target_os = "windows")]
        hwheel_hook::install(app.handle());

        // Restore Win11 native chrome (rounded corners, focus-aware border)
        // since `decorations: false` strips them from the OS frame.
        win_chrome::apply_to_main(app.handle());

        // Fit window to monitor if larger than available screen (e.g. low-res VMs).
        // 物理px同士で比較・設定する: monitor.scale_factor() を介した論理px換算は
        // WSLg 等のスケール誤報告で誤縮小の原因になる (#721)。
        #[cfg(not(mobile))]
        if let Some(w) = app.get_webview_window("main") {
            if let (Ok(Some(monitor)), Ok(outer)) = (w.current_monitor(), w.outer_size()) {
                let screen = monitor.size();
                if outer.width > screen.width || outer.height > screen.height {
                    // 誤縮小でモバイルレイアウト (420px 論理) に落ちないよう下限を設ける
                    let scale = monitor.scale_factor();
                    let floor_w = (600.0 * scale) as u32;
                    let floor_h = (480.0 * scale) as u32;
                    let new_w = outer.width.min(screen.width).max(floor_w);
                    let new_h = outer.height.min(screen.height).max(floor_h);
                    let _ = w.set_size(tauri::PhysicalSize::new(new_w, new_h));
                    let _ = w.center();
                }
            }
        }

        Ok(())
    });

    // 窓のイベントは 1 本の dispatcher (#1131 段 4)。CloseRequested / Destroyed /
    // Focused / Moved / Resized の規則は window_events.rs に集める
    {
        #[cfg(not(mobile))]
        let has_tray = has_tray.clone();
        #[cfg(mobile)]
        let has_tray = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        builder = builder.on_window_event(window_events::handler(has_tray));
    }

    let app = builder.build(tauri::generate_context!())?;
    app.run(|app, event| {
        if let tauri::RunEvent::ExitRequested { .. } = event {
            begin_shutdown(app);
        }
    });

    Ok(())
}

/// 終了処理の唯一の入口 (#1098)。追跡中の常駐タスクを abort し、自前の
/// 登録簿を持つもの (HEARTBEAT scheduler / AI ストリーム) も止める。axum は
/// ShutdownToken で自ら graceful に閉じ、export は is_shutting_down() を見て
/// 次の項目へ進まない。
fn begin_shutdown(app: &tauri::AppHandle) {
    tracing::info!("shutdown requested");
    if let Some(s) = app.try_state::<std::sync::Arc<notecore::shutdown::Shutdown>>() {
        s.trigger();
    }
    if let Some(t) = app.try_state::<commands::HeartbeatTimerState>() {
        t.stop();
    }
    notemaid::ai_chat_service::abort_all_streams();
    notemaid::ai_turn::abort_all_turns();
    // in-process の手元の CLI (#1104): 子プロセスを止め、MCP 用トークンを失効させる
    if let Some(bridge) = app
        .try_state::<commands::AppState>()
        .and_then(|s| s.frontend_bridge().ok())
    {
        tauri::async_runtime::block_on(notemaid::acp::shutdown_all(Some(bridge)));
    }
    #[cfg(desktop)]
    maid_launcher::stop();
}

/// Build the tauri-specta builder shared by the runtime, the `gen_bindings`
/// example, and the `bindings_snapshot` test. Keeping the command/event lists
/// in one place is what makes the bindings.ts snapshot meaningful.
pub fn build_specta_builder() -> tauri_specta::Builder<tauri::Wry> {
    tauri_specta::Builder::<tauri::Wry>::new()
        .commands(tauri_specta::collect_commands![
            commands::set_status_bar_style,
            commands::load_accounts,
            commands::delete_account,
            commands::logout_account,
            commands::create_guest_account,
            commands::cache_stats,
            commands::qir_validate,
            commands::qir_search_cache,
            commands::account_cache_count,
            commands::clear_account_cache,
            commands::clear_all_cache,
            commands::apply_eviction_config,
            commands::apply_eviction_from_settings,
            commands::default_eviction_config,
            commands::chat_cache_stats,
            commands::chat_cache_count,
            commands::clear_chat_cache_for_account,
            commands::apply_chat_eviction_config,
            commands::default_chat_eviction_config,
            commands::load_server_detections,
            commands::get_server_detection,
            commands::detect_server,
            commands::api_get_endpoints,
            commands::api_get_endpoint_params,
            commands::api_get_user_policies,
            commands::api_update_user_setting,
            commands::api_get_timeline,
            commands::api_get_user_lists,
            commands::api_get_antennas,
            commands::api_get_antenna,
            commands::api_update_antenna,
            commands::api_get_antenna_notes,
            commands::api_get_favorites,
            commands::api_get_featured_notes,
            commands::api_get_mentions,
            commands::api_get_clips,
            commands::api_get_clip_notes,
            commands::api_get_channels,
            commands::api_search_channels,
            commands::api_get_channel_notes,
            commands::api_get_role_notes,
            commands::api_get_note,
            commands::api_create_note,
            commands::api_create_reaction,
            commands::api_delete_reaction,
            commands::api_vote_poll,
            commands::api_get_note_reactions,
            commands::api_update_note,
            commands::api_upload_file,
            commands::api_upload_file_from_path,
            commands::api_create_favorite,
            commands::api_delete_favorite,
            commands::api_delete_note,
            commands::api_follow_user,
            commands::api_unfollow_user,
            commands::api_invalidate_follower,
            commands::api_update_following,
            commands::api_update_user_memo,
            commands::api_accept_follow_request,
            commands::api_reject_follow_request,
            commands::api_cancel_follow_request,
            commands::api_get_user,
            commands::api_get_user_detail,
            commands::api_get_user_notes,
            commands::api_get_server_emojis,
            commands::api_get_pinned_reactions,
            commands::api_get_notifications,
            commands::api_get_notifications_grouped,
            commands::api_search_notes,
            commands::api_search_notes_hanami,
            commands::api_get_note_children,
            commands::api_get_note_renotes,
            commands::api_get_note_quotes,
            commands::api_get_note_conversation,
            commands::api_lookup_user,
            commands::api_get_cached_timeline,
            commands::api_delete_cached_note,
            commands::api_clear_timeline_cache,
            commands::api_verify_notes,
            commands::api_get_cached_timeline_before,
            commands::api_get_cache_date_range,
            commands::api_search_notes_local,
            commands::api_search_notes_cached_across,
            commands::api_find_notes_by_identity,
            commands::api_note_identity,
            commands::api_pin_note,
            commands::api_unpin_note,
            commands::api_mute_user,
            commands::api_unmute_user,
            commands::api_renote_mute_user,
            commands::api_unrenote_mute_user,
            commands::api_get_muted_users,
            commands::api_get_muted_words,
            commands::api_get_renote_muted_users,
            commands::api_block_user,
            commands::api_unblock_user,
            commands::api_report_user,
            commands::api_add_note_to_clip,
            commands::api_remove_note_from_clip,
            commands::api_add_user_to_list,
            commands::api_remove_user_from_list,
            commands::api_get_following,
            commands::api_get_followers,
            commands::api_get_user_relations,
            commands::api_get_unread_notification_count,
            commands::api_mark_all_notifications_as_read,
            commands::api_read_notifications_on_view,
            commands::api_get_unread_chat,
            commands::api_get_self,
            commands::api_get_drive_folders,
            commands::api_get_drive_files,
            commands::api_delete_drive_file,
            commands::api_create_drive_folder,
            commands::api_update_drive_folder,
            commands::api_delete_drive_folder,
            commands::api_update_drive_file,
            commands::api_move_drive_files,
            commands::api_get_follow_requests,
            commands::api_get_sent_follow_requests,
            commands::api_search_users,
            commands::api_get_roles,
            commands::api_get_role_users,
            commands::api_get_announcements,
            commands::api_read_announcement,
            commands::api_react_chat_message,
            commands::api_unreact_chat_message,
            commands::api_delete_chat_message,
            commands::api_search_chat_messages,
            commands::api_get_chat_availability,
            commands::api_get_chat_room,
            commands::api_get_chat_room_members,
            commands::api_get_chat_room_invitations_outbox,
            commands::api_get_chat_room_invitations_inbox,
            commands::api_get_chat_rooms_joining,
            commands::api_get_chat_rooms_owned,
            commands::api_create_chat_room,
            commands::api_invite_to_chat_room,
            commands::api_ignore_chat_room_invitation,
            commands::api_join_chat_room,
            commands::api_leave_chat_room,
            commands::api_update_chat_room,
            commands::api_delete_chat_room,
            commands::api_mute_chat_room,
            commands::api_search_users_by_query,
            commands::api_search_hashtags,
            commands::api_ap_show,
            commands::api_get_server_stats,
            commands::api_get_meta_detail,
            commands::api_get_user_achievements,
            commands::api_get_user_notes_filtered,
            commands::api_get_user_featured_notes,
            commands::api_get_pages,
            commands::api_get_page,
            commands::api_like_page,
            commands::api_unlike_page,
            commands::api_get_gallery_posts,
            commands::api_like_gallery_post,
            commands::api_unlike_gallery_post,
            commands::api_get_flashes,
            commands::api_get_flash,
            commands::api_like_flash,
            commands::api_unlike_flash,
            commands::api_request,
            // Charts (charts/*)
            commands::api_charts_user_notes,
            commands::api_charts_user_following,
            commands::api_charts_user_pv,
            commands::api_charts_active_users,
            commands::api_charts_notes,
            commands::api_charts_users,
            commands::api_charts_federation,
            commands::api_charts_ap_request,
            commands::api_charts_drive,
            // Federation
            commands::api_get_federation_instances,
            commands::api_get_federation_instance,
            // Drafts
            commands::api_get_drafts,
            commands::api_create_draft,
            commands::api_update_draft,
            commands::api_delete_draft,
            // Clips (extras)
            commands::api_get_clip,
            commands::api_get_my_favorite_clips,
            commands::api_create_clip,
            commands::api_favorite_clip,
            commands::api_unfavorite_clip,
            commands::api_get_user_clips,
            // Editor / detail (raw)
            commands::api_update_page,
            commands::api_update_flash,
            commands::api_get_note_raw,
            commands::api_get_drive_file,
            // Users (raw)
            commands::api_get_user_raw,
            commands::api_probe_users_suspended,
            commands::api_get_user_reactions,
            commands::api_get_user_pages_by,
            commands::api_get_user_flashs,
            commands::api_get_user_gallery_by,
            // Lists (others / detail / favorite)
            commands::api_get_list,
            commands::api_get_user_lists_by,
            commands::api_favorite_list,
            commands::api_unfavorite_list,
            commands::api_fetch_account_theme,
            commands::api_get_registry_value,
            commands::api_set_registry_value,
            commands::api_delete_registry_value,
            commands::api_list_registry_keys,
            commands::api_get_chat_history,
            commands::api_get_chat_user_messages,
            commands::api_get_chat_room_messages,
            commands::api_create_chat_message,
            commands::api_get_cached_chat_history,
            commands::api_get_cached_chat_thread_messages,
            commands::api_get_cached_chat_latest_message_id,
            commands::auth_start,
            commands::auth_complete_and_save,
            commands::stream_connect,
            commands::stream_subscribe_main,
            commands::stream_subscribe_main_all,
            commands::stream_disconnect,
            commands::stream_set_mode,
            commands::stream_sub_note,
            commands::stream_unsub_note,
            commands::stream_chat_read,
            commands::stream_read_notifications,
            commands::stream_observe_start,
            commands::stream_observe_stop,
            commands::fetch_ogp,
            commands::fetch_server_meta,
            commands::fetch_image_base64,
            commands::fetch_image_bytes,
            commands::get_cli_commands,
            commands::app_distribution,
            commands::show_os_notification,
            commands::get_rustc_version,
            ui_lang::set_ui_language,
            commands::get_openapi_spec,
            commands::open_devtools,
            commands::set_visible_notification_scopes,
            commands::deck_window_announce,
            commands::window_roles_current,
            commands::sub_window_create,
            commands::sub_window_close,
            commands::sub_window_list,
            commands::pip_return_to_deck,
            commands::update_state_get,
            commands::update_check,
            commands::update_install,
            commands::update_restart,
            commands::request_notification_permission,
            commands::notification_permission_granted,
            commands::open_os_notification_settings,
            commands::push_overview,
            commands::push_prepare,
            commands::push_disable,
            commands::push_choose_distributor,
            commands::push_attention,
            commands::set_unread_badge,
            commands::export_db,
            commands::import_db,
            commands::save_image_to_file,
            commands::image_cache_stats,
            commands::clear_image_cache,
            commands::warm_media,
            commands::pet_install,
            commands::pet_load,
            commands::pet_clear,
            commands::get_backup_dir,
            commands::backup_create,
            commands::get_export_dir,
            commands::export_files_start,
            commands::export_files_cancel,
            commands::read_image_exif,
            commands::list_settings_files,
            commands::read_settings_file,
            commands::write_settings_file,
            commands::delete_settings_file,
            commands::rename_settings_file,
            commands::read_history_sidecar,
            commands::write_history_sidecar,
            commands::delete_history_sidecar,
            layout_boot::layout_migration_report,
            commands::get_settings_dir,
            commands::get_media_proxy_token,
            commands::get_log_dir,
            commands::open_settings_file_in_editor,
            commands::read_root_settings_file,
            commands::read_root_settings_file_versioned,
            commands::write_root_settings_file,
            commands::read_notedeck_json,
            commands::read_notedeck_json_versioned,
            commands::write_notedeck_json,
            commands::export_settings_json,
            commands::import_settings_json,
            // AI credentials (OS keychain via notecli::keychain)
            // AI chat (LLM streaming via reqwest + emit)
            commands::ai_chat_send,
            commands::ai_chat_cancel,
            commands::ai_turn_run,
            commands::ai_turn_cancel,
            commands::ai_confirm_respond,
            commands::ai_confirm_shown,
            commands::ai_harness_list,
            commands::maid_workspace_list,
            commands::maid_workspace_write,
            commands::maid_user_memory_set,
            commands::maid_heartbeat_steps_seed,
            commands::maid_agents_seed,
            commands::maid_turn_system,
            commands::capability_execute,
            commands::capability_preview,
            commands::ai_sessions_load_all,
            commands::ai_session_get,
            commands::ai_session_create,
            commands::ai_session_append,
            commands::ai_session_remove_messages,
            commands::ai_session_rename,
            commands::ai_session_add_triggered_skills,
            commands::ai_session_delete,
            // HTTP fetch (http.fetch capability / Nd:http)
            commands::http_fetch,
            commands::loopback_consent_status,
            commands::loopback_consent_list,
            commands::loopback_consent_grant,
            commands::loopback_consent_revoke,
            commands::http_loopback_classify,
            commands::plugin_body_hash,
            // HEARTBEAT (#411 Phase 6) — per-column scheduler
            commands::heartbeat_trigger_now,
            commands::heartbeat_probe,
            commands::heartbeat_status,
            commands::heartbeat_notices_since,
            // OS 状態 (#931 / #935 / #928)
            commands::system_state_get,
            commands::offline_mode_get,
            commands::offline_mode_set,
            client_layer::client_layer_state,
            commands::core_resident_status,
            commands::core_set_resident,
            commands::core_sync_accounts,
            commands::tray_sync,
            // Healthcheck (#644) — notecli doctor + ランタイム状態の自己診断
            commands::run_healthcheck,
            commands::health_core,
            // 永続 API トークン (#709) — 外部アプリ向け名前付きトークンの発行/失効
            commands::list_api_tokens,
            commands::create_api_token,
            commands::revoke_api_token,
            // Secret Vault (#564) — 外部サービス接続のメタデータ + secret 管理
            commands::vault_list_connections,
            commands::vault_get_connection,
            commands::vault_upsert_connection,
            commands::vault_upsert_connection_with_secret,
            commands::vault_set_secret,
            commands::vault_get_secret_status,
            commands::vault_delete_secret,
            commands::vault_delete_connection,
            commands::vault_set_exposed,
            commands::vault_set_trusted,
            commands::vault_set_trusted_plugin,
            commands::vault_fetch,
            commands::vault_test_connection,
            commands::ai_migrate_provider_to_vault,
            commands::query_subscribe_timeline,
            commands::query_subscribe_antenna,
            commands::query_subscribe_channel,
            commands::query_subscribe_role,
            commands::query_subscribe_mentions,
            commands::query_subscribe_notifications,
            commands::query_subscribe_chat_user,
            commands::query_subscribe_chat_room,
            commands::query_set_runtime_state,
            commands::query_close,
            commands::query_get_snapshot,
            commands::query_get_read_model_snapshot,
            commands::update_performance_config,
            commands::get_performance_config,
        ])
        .events(tauri_specta::collect_events![
            commands::QueryDeltaEvent,
            commands::NoteCaptureBatchEvent,
            streaming::StreamEnvelope,
            streaming::StreamUnread,
            streaming::StreamStatus,
            streaming::StreamChatMessageReacted,
            streaming::StreamChatMessageUnreacted,
            streaming::StreamEmojiChanged,
            streaming::StreamNewChatMessage,
            commands::ExportProgressEvent,
            commands::SettingsFileChangedEvent,
            commands::HeartbeatEventWire,
            system_state::SystemState,
            commands::OfflineModeChanged,
            commands::WindowRolesChanged,
            commands::AddressedDeepLink,
            commands::NotificationClickAddressed,
            commands::TrayToggle,
            commands::QueryRequest,
            commands::QueryCancelled,
            commands::UpdateState,
            commands::ChildClosed,
            commands::ChildGeometry,
            commands::PipReturnRequested,
            commands::SubWindowsChanged,
        ])
}

/// Export TypeScript bindings to `target`. Runs inside a thread with a 64 MB
/// stack so deeply recursive types (e.g. `NormalizedNote`) can render without
/// blowing the default stack.
pub fn export_typescript_bindings(
    target: impl AsRef<std::path::Path>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let target = target.as_ref().to_path_buf();
    // export はスレッドへ move するので、注釈処理用に手元にも残す
    let export_target = target.clone();
    let join_result = std::thread::Builder::new()
        .stack_size(64 * 1024 * 1024)
        .spawn(move || {
            build_specta_builder().export(
                specta_typescript::Typescript::default()
                    .bigint(specta_typescript::BigIntExportBehavior::Number),
                &export_target,
            )
        })
        .map_err(Box::<dyn std::error::Error + Send + Sync>::from)?
        .join();

    match join_result {
        Ok(Ok(())) => annotate_bindings_with_impl_paths(&target),
        Ok(Err(e)) => Err(format!("specta export error: {e:?}").into()),
        Err(_) => Err("export thread panicked".into()),
    }
}

/// 生成した bindings.ts に Rust 実装の位置を書き加える (#897)。
///
/// tauri-specta はコマンド名の文字列しか出力しないため、フロントから実装へ
/// 飛ぶ手段が無い。ここで `@see` を足して IPC 境界を跨げるようにする。
/// ソースの無い環境 (配布バイナリ) では何もしない。
fn annotate_bindings_with_impl_paths(
    target: &std::path::Path,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let src_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    if !src_root.is_dir() {
        return Ok(());
    }
    let generated = std::fs::read_to_string(target)?;
    let mut locations = ipc_index::collect_command_locations(&src_root);
    // コマンド表 (#1106) 経由のコマンドは本体が notecore にある
    let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    ipc_index::collect_table_locations(
        &manifest.join("../crates/notecore/src/commands/table.rs"),
        "crates/notecore",
        &mut locations,
    );
    ipc_index::collect_table_locations(
        &manifest.join("../crates/notemaid/src/commands/table.rs"),
        "crates/notemaid",
        &mut locations,
    );
    std::fs::write(target, ipc_index::annotate(&generated, &locations))?;
    Ok(())
}
