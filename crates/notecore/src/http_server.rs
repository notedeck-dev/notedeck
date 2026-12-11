use axum::{
    body::Body,
    extract::{Path, Query, Request, State},
    http::{
        header::{AUTHORIZATION, CONTENT_TYPE},
        HeaderValue, Method, StatusCode,
    },
    middleware::{self, Next},
    response::{IntoResponse, Response},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::sync::Arc;
use tower_http::cors::{AllowOrigin, CorsLayer};
use utoipa::{IntoParams, Modify, OpenApi, ToSchema};
use utoipa_axum::{router::OpenApiRouter, routes};

use subtle::ConstantTimeEq;

use crate::frontend_bridge::{self, FrontendBridge};
use crate::image_cache::ImageCache;
use crate::rate_limit::{self, RateLimiter};
use notecli::api::MisskeyClient;
use notecli::db::Database;
use notecli::event_bus::EventBus;

/// Base OpenAPI metadata (info + tags) for the full NoteDeck API.
///
/// Paths and component schemas are NOT listed here — they are collected
/// structurally via [`OpenApiRouter`] + `routes!` so a route cannot be added
/// without appearing in the spec. NoteDeck owns the complete tag list because
/// it is the host that produces the final merged spec (NoteDeck-specific tags
/// plus the notecli core tags).
#[derive(OpenApi)]
#[openapi(
    info(
        title = "NoteDeck API",
        description = "NoteDeck localhost API — Misskey desktop client control interface",
        license(name = "MIT"),
    ),
    tags(
        (name = "deck", description = "Deck state"),
        (name = "commands", description = "Command execution"),
        (name = "proxy", description = "Image proxy / CDN cache"),
        (name = "accounts", description = "Logged-in accounts"),
        (name = "timeline", description = "Timelines and user notes"),
        (name = "notes", description = "Note read / create / delete / reactions"),
        (name = "users", description = "User profiles"),
        (name = "search", description = "Note search"),
        (name = "events", description = "Server-sent event stream"),
        (name = "capabilities", description = "Capability listing and execution (#709)"),
        (name = "health", description = "Self-diagnosis and readiness"),
        (name = "meta", description = "API discovery and documentation"),
    ),
)]
struct ApiDoc;

struct SecurityAddon;

impl utoipa::Modify for SecurityAddon {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        let components = openapi.components.get_or_insert_with(Default::default);
        components.add_security_scheme(
            "bearer_auth",
            utoipa::openapi::security::SecurityScheme::Http(utoipa::openapi::security::Http::new(
                utoipa::openapi::security::HttpAuthScheme::Bearer,
            )),
        );
    }
}

/// Error response body
#[derive(serde::Serialize, ToSchema)]
struct ApiErrorResponse {
    /// Error code (e.g. "NOT_FOUND", "UNAUTHORIZED")
    error: String,
    /// Human-readable error message
    message: String,
}

/// 配布版 (release ビルド) のポート。外部ツール (Stream Deck / Raycast 拡張など) が
/// この値を前提にしているので変えない
pub const RELEASE_PORT: u16 = 19820;

/// このビルドが待ち受けるポート。開発版 (debug ビルド) は配布版と別のポートにして、
/// 同じ PC で両方を動かしても取り合わないようにする (#1231。WSL2 の開発版は
/// localhost 転送で Windows 側の同じポートも取るので、後から起動した配布版が
/// 中継を持てなくなっていた)。フロントの写しは `src/utils/appHttpPort.ts`
pub const PORT: u16 = if cfg!(debug_assertions) {
    19821
} else {
    RELEASE_PORT
};

/// MCP サーバー (#555) の URL。手元の CLI (#1104) に渡す
pub fn mcp_url() -> String {
    format!("http://127.0.0.1:{PORT}/mcp")
}

// --- NoteDeck-specific state (for deck, commands, proxy routes) ---

#[derive(Clone)]
struct DeckState {
    bridge: Arc<dyn FrontendBridge>,
    api_token: String,
    image_cache: Arc<ImageCache>,
    /// 動画本体の中継 (`/proxy/media`) 用の上流 client。全体の timeout を
    /// 持たない専用のもの (画像側の共有 client とは分ける)
    media_client: Option<reqwest::Client>,
    /// AI (HEARTBEAT / notemaid) の状態。埋め込む側 (notemaid を持つアプリ) が渡す
    heartbeat_status: StatusFn,
    notemaid_status: StatusFn,
}

/// 埋め込む側が答える読み取り専用の状態 (`/api/heartbeat/status` / `/api/notemaid/status`)。
/// notemaid は別プロセスのことがあるので、答えは socket 越しの問い合わせを含みうる
pub type StatusFn = Arc<dyn Fn() -> futures_util::future::BoxFuture<'static, Value> + Send + Sync>;

/// 画像・動画プロキシ (`/proxy/image` / `/proxy/media`) 用の起動毎トークン (#1099)。`<img src>` は
/// Authorization ヘッダーを付けられないので query `t` で運ぶ。WebView は
/// `get_media_proxy_token` command で受け取る — 同一マシンの他ブラウザで
/// 開いたページはこの値を知り得ないので、プロキシを踏み台にできない。
/// ephemeral API トークン (全権) とは分ける: 画像 URL は DOM 中に大量に
/// 露出するので、そこに全権トークンを置かない。
#[derive(Clone)]
pub struct MediaProxyToken(pub String);

/// WebView と dev サーバー以外の origin からの CORS を拒む (#1099)。
/// 以前は permissive だったため、同一マシンのブラウザで開いた任意ページが
/// ループバック API を fetch できた (認証は別途あるが、無認証の面を作らない)。
///
/// - `tauri://localhost` (macOS / iOS / Linux) と `http(s)://tauri.localhost`
///   (Windows / Android) が本番 WebView の origin
/// - `localhost:5173` は `pnpm tauri:dev` の WebView と Dev Dashboard (#977)
const ALLOWED_ORIGINS: &[&str] = &[
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
];

fn cors_layer() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(AllowOrigin::list(
            ALLOWED_ORIGINS.iter().map(|o| HeaderValue::from_static(o)),
        ))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::DELETE,
            Method::PATCH,
        ])
        .allow_headers([AUTHORIZATION, CONTENT_TYPE])
}

// --- Error type ---

struct ApiError {
    status: StatusCode,
    code: String,
    message: String,
}

impl ApiError {
    fn unauthorized() -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            code: "UNAUTHORIZED".to_string(),
            message: "Missing or invalid Bearer token".to_string(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> axum::response::Response {
        let body = json!({ "error": self.code, "message": self.message });
        (self.status, Json(body)).into_response()
    }
}

// --- Routes ---

/// Pre-bound HTTP server ready to serve.
/// Created by [`bind`], consumed by [`serve`].
pub struct BoundServer {
    listener: tokio::net::TcpListener,
}

/// Phase 1: bind the TCP listener (no DB/client needed).
/// Returns `None` if binding fails after retries.
pub async fn bind() -> Option<BoundServer> {
    let addr = SocketAddr::from(([127, 0, 0, 1], PORT));

    const MAX_RETRIES: u32 = 5;
    const RETRY_DELAY: std::time::Duration = std::time::Duration::from_secs(1);
    let mut last_err = None;
    let mut bound = None;
    for attempt in 1..=MAX_RETRIES {
        match tokio::net::TcpListener::bind(addr).await {
            Ok(l) => {
                bound = Some(l);
                break;
            }
            Err(e) => {
                tracing::warn!(attempt, max = MAX_RETRIES, %e, "HTTP bind failed");
                last_err = Some(e);
                if attempt < MAX_RETRIES {
                    tokio::time::sleep(RETRY_DELAY).await;
                }
            }
        }
    }
    let listener = match bound {
        Some(l) => l,
        None => {
            tracing::error!(
                %addr,
                error = %last_err.map(|e| e.to_string()).unwrap_or_default(),
                "giving up on HTTP bind after {MAX_RETRIES} attempts",
            );
            return None;
        }
    };

    tracing::info!(%addr, "HTTP server bound");

    Some(BoundServer { listener })
}

/// Configuration for starting the HTTP server (Phase 2).
pub struct ServeConfig {
    pub server: BoundServer,
    /// `/api` が返すアプリのバージョン (埋め込む側の CARGO_PKG_VERSION)
    pub app_version: String,
    /// 手元側 (WebView / Tauri の managed state) への問い合わせ口 (#1106)
    pub bridge: Arc<dyn FrontendBridge>,
    /// notecli 由来の Misskey API ルート用。中継構成のアプリは DB を持たないので None
    /// (メディアプロキシとデッキ系ルートだけを出す)
    pub db: Option<Arc<Database>>,
    pub client: Option<Arc<MisskeyClient>>,
    pub event_bus: Arc<EventBus>,
    pub api_token: String,
    pub api_token_store: Arc<crate::api_tokens::ApiTokenStore>,
    pub token_path: String,
    pub log_dir: Option<String>,
    pub image_cache: Arc<ImageCache>,
    /// 画像プロキシ経路の起動毎トークン (#1099)
    pub media_proxy_token: MediaProxyToken,
    pub perf: crate::perf_config::SharedPerfConfig,
    /// 終了通知 (#1098)。受けたら新規接続を止めて graceful に閉じる
    pub shutdown: crate::shutdown::ShutdownToken,
    /// `/api/heartbeat/status` が返す AI (HEARTBEAT) の snapshot。notecore は AI を知らないので
    /// 埋め込む側が渡す。notemaid が別プロセスならその申告を返すこと (このプロセスの写しは空)
    pub heartbeat_status: StatusFn,
    /// `/api/notemaid/status` が返す notemaid の所在 (in-process / 子 / 常駐) と中継の状態 (#977)
    pub notemaid_status: StatusFn,
}

/// 永続トークン → ephemeral トークンのブリッジ用 state。
#[derive(Clone)]
struct TokenBridgeState {
    store: Arc<crate::api_tokens::ApiTokenStore>,
    api_token: String,
}

/// 永続 API トークン (#709) を受理する認証ブリッジ。
///
/// Bearer が有効な永続トークンなら Authorization ヘッダを起動毎の ephemeral
/// トークンに書き換えて下流に流す。これで notecli コアルート (accounts /
/// timeline / events 等) と NoteDeck 固有ルートの両方の既存認証がそのまま
/// 通る (notecli 側の変更不要)。無効・無関係な Bearer はそのまま下流の
/// 認証で 401 になる。
async fn persistent_token_middleware(
    State(state): State<TokenBridgeState>,
    mut req: Request,
    next: Next,
) -> Response {
    let presented = req
        .headers()
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));
    let verified = presented.and_then(|token| state.store.verify(token));
    let Some(verified) = verified else {
        return next.run(req).await;
    };
    let bridged = format!("Bearer {}", state.api_token);
    if let Ok(value) = axum::http::HeaderValue::from_str(&bridged) {
        req.headers_mut().insert(AUTHORIZATION, value);
    }
    // 永続トークン由来の目印 (#712 §5.3)。gate はこの extension が付いた
    // リクエストのみ、トークンの種別が決める principal (外部アプリ用は
    // external、手元の CLI 用は ai.chat、#1188) とトークンの scope (#1292) で
    // enforce する — ephemeral 直用 (notecli CLI 等) は local trust として免除
    let token_id = verified.id.clone();
    req.extensions_mut()
        .insert(crate::permissions_gate::PersistentTokenMarker::new(
            verified,
        ));
    let response = next.run(req).await;
    // 失効は即時 (#1292): 接続時にだけ検証していた張りっぱなしの応答 (SSE) も、
    // トークンが失効したら本文を打ち切る
    let store = state.store.clone();
    end_stream_on(
        response,
        async move { store.until_revoked(&token_id).await },
    )
}

/// イベントストリームの応答本文を `until` の解決で打ち切る。通常の応答
/// (本文の長さが決まっているもの) は触らない
fn end_stream_on(
    response: Response,
    until: impl std::future::Future<Output = ()> + Send + 'static,
) -> Response {
    use futures_util::StreamExt;
    let is_event_stream = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| ct.starts_with("text/event-stream"));
    if !is_event_stream {
        return response;
    }
    response.map(|body| Body::from_stream(body.into_data_stream().take_until(until)))
}

/// Phase 2: attach routes and start serving. Requires DB/client.
/// Sends `()` on `ready_tx` once routes are built and the server is about to accept connections.
pub async fn serve(config: ServeConfig, ready_tx: tokio::sync::oneshot::Sender<()>) {
    // Build core Misskey API routes from notecli (OpenApiRouter — route
    // registration and OpenAPI spec generation stay in lockstep).
    // notecli 由来のルートにも NoteDeck の allowlist CORS を掛ける。以前は notecli 側の
    // permissive が残っていて、#1099 の allowlist 化がここだけ効いていなかった (#1106 §9)
    let core_routes = match (config.db, config.client) {
        (Some(db), Some(client)) => {
            let notecli_state = notecli::http_server::AppState::new(
                db,
                client,
                config.event_bus,
                config.api_token.clone(),
            );
            Some(notecli::http_server::build_core_routes(notecli_state).layer(cors_layer()))
        }
        _ => None,
    };

    // 動画の中継用 client。build 失敗時は既定の client に倒さない — 既定は
    // resolver も redirect の検査も持たず、防御なしで動き続けることになる。
    // 代わりに中継だけを止める (route は 502 を返し、WebView は元の URL に戻る)
    let media_client = match crate::media_stream::build_client() {
        Ok(c) => Some(c),
        Err(e) => {
            tracing::error!(%e, "media stream client build failed; /proxy/media disabled");
            None
        }
    };

    // NoteDeck-specific state
    let deck_state = DeckState {
        bridge: config.bridge,
        api_token: config.api_token.clone(),
        image_cache: config.image_cache,
        media_client,
        heartbeat_status: config.heartbeat_status.clone(),
        notemaid_status: config.notemaid_status.clone(),
    };

    let deck_state_for_mcp = deck_state.clone();
    #[cfg(debug_assertions)]
    let deck_state_for_e2e = deck_state.clone();

    // Authenticated NoteDeck-specific routes (deck, commands)
    let deck_routes = deck_openapi_router()
        .layer(middleware::from_fn_with_state(
            deck_state.clone(),
            deck_auth_middleware,
        ))
        .layer(cors_layer())
        .with_state(deck_state.clone());

    // Image proxy: 起動毎のプロキシトークン (query `t`) で守る (#1099)。
    // WebView の <img> が唯一の正規クライアントで、Authorization ヘッダーを
    // 付けられないため Bearer 認証ではなく専用トークン
    let proxy_routes = proxy_openapi_router()
        .layer(middleware::from_fn_with_state(
            config.media_proxy_token.clone(),
            proxy_auth_middleware,
        ))
        .layer(middleware::from_fn(proxy_response_hardening))
        .layer(cors_layer())
        .with_state(deck_state);

    // Merge every annotated route into one OpenApiRouter — the Router half is
    // what we serve. The spec is (re)built via build_openapi() so the served
    // /api/openapi.json, the Tauri command, and the committed snapshot all
    // share a single source of truth.
    // The full spec — single source of truth, also handed to the meta routes
    // so `/api` and `/api/openapi.json` serve it without a second derivation.
    let openapi = Arc::new(build_openapi(&config.app_version));

    // Public meta routes (no auth): `/api` index, raw spec, Scalar UI.
    let meta_routes = meta_openapi_router()
        .layer(cors_layer())
        .with_state(MetaState {
            app_version: config.app_version,
            openapi: openapi.clone(),
            token_path: config.token_path.clone(),
            log_dir: config.log_dir.clone(),
        });

    // Merge every annotated route into one OpenApiRouter and serve the Router
    // half. The spec half is discarded — `build_openapi()` above is canonical
    // (identical content, shared with the snapshot test).
    let mut api_router = OpenApiRouter::with_openapi(ApiDoc::openapi());
    if let Some(core_routes) = core_routes {
        api_router = api_router.merge(core_routes);
    }
    let (api_router, _) = api_router
        .merge(deck_routes)
        .merge(proxy_routes)
        .merge(meta_routes)
        .split_for_parts();

    let mcp_state = McpState {
        deck: deck_state_for_mcp,
        in_flight: Arc::default(),
    };
    // MCP (#555): JSON-RPC なので OpenAPI には載せない。認証と CORS は deck ルートと同じ
    let mcp_routes = Router::new()
        .route(
            "/mcp",
            axum::routing::post(mcp_post)
                .get(mcp_get)
                .delete(mcp_delete),
        )
        .layer(middleware::from_fn_with_state(
            mcp_state.clone(),
            mcp_auth_middleware,
        ))
        .layer(cors_layer())
        .with_state(mcp_state);

    // Rate limiter for upstream Misskey API requests
    let rate_limiter = RateLimiter::new(config.perf);

    let app = Router::new().merge(api_router).merge(mcp_routes);
    #[cfg(debug_assertions)]
    let app = match e2e_control_routes(deck_state_for_e2e) {
        Some(routes) => app.merge(routes),
        None => app,
    };
    let app = app
        // 永続トークン gate (#712 §5.3): 永続トークン由来のリクエストを
        // per-route 対応表で enforce する。persistent_token_middleware (外側)
        // が付けた marker を見るため、その内側に置く
        .layer(middleware::from_fn(
            crate::permissions_gate::persistent_token_gate_middleware,
        ))
        .layer(middleware::from_fn_with_state(
            rate_limiter.clone(),
            rate_limit::rate_limit_middleware,
        ))
        // 永続トークンブリッジは host guard の内側 (= rebinding 拒否後) かつ
        // 各ルートの認証より外側で走る
        .layer(middleware::from_fn_with_state(
            TokenBridgeState {
                store: config.api_token_store.clone(),
                api_token: config.api_token.clone(),
            },
            persistent_token_middleware,
        ))
        .layer(middleware::from_fn(host_guard_middleware));

    // Background cleanup of stale rate-limit entries。終了通知で抜ける
    {
        let limiter = rate_limiter.clone();
        let stop = config.shutdown.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(120));
            let stop = stop.cancelled();
            tokio::pin!(stop);
            loop {
                tokio::select! {
                    _ = interval.tick() => limiter.cleanup().await,
                    _ = &mut stop => break,
                }
            }
        });
    }

    tracing::info!("HTTP server serving");
    ready_tx.send(()).ok();

    if let Err(e) = axum::serve(config.server.listener, app)
        .with_graceful_shutdown(config.shutdown.cancelled())
        .await
    {
        tracing::error!(%e, "HTTP server error");
    }
}

// --- DNS rebinding guard (applied to all routes) ---

/// Reject requests where the Host header does not point to localhost.
/// Prevents DNS rebinding attacks against the internal HTTP API.
async fn host_guard_middleware(req: Request, next: Next) -> Result<Response, Response> {
    let host = req
        .headers()
        .get(axum::http::header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let host_without_port = host.split(':').next().unwrap_or("");

    if matches!(host_without_port, "127.0.0.1" | "localhost" | "[::1]") || host.is_empty() {
        Ok(next.run(req).await)
    } else {
        tracing::warn!(host, "DNS rebinding attempt blocked");
        Err((
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "FORBIDDEN", "message": "Invalid Host header" })),
        )
            .into_response())
    }
}

/// query 文字列から key の値 (最初の 1 件) を取り出す。プロキシトークンは
/// hex 固定なので percent-decode は不要。
fn query_param<'a>(query: Option<&'a str>, key: &str) -> Option<&'a str> {
    query?
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .find(|(k, _)| *k == key)
        .map(|(_, v)| v)
}

/// 画像プロキシ経路の認証 (#1099)。query `t` が起動毎のプロキシトークンと
/// 一致しなければ 403。
async fn proxy_auth_middleware(
    State(token): State<MediaProxyToken>,
    req: Request,
    next: Next,
) -> Result<Response, Response> {
    let presented = query_param(req.uri().query(), "t").unwrap_or("");
    if bool::from(presented.as_bytes().ct_eq(token.0.as_bytes())) {
        Ok(next.run(req).await)
    } else {
        // 出どころを突き止めるため、トークンが無いのか違うのか (古いトークン等) と、
        // どの面が要求したかを残す (#1229)。トークン自体はログに出さない
        let header = |name: &str| {
            req.headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
        };
        tracing::warn!(
            uri = %req.uri().path(),
            reason = if presented.is_empty() { "missing" } else { "mismatch" },
            referer = header("referer"),
            fetch_dest = header("sec-fetch-dest"),
            user_agent = header("user-agent"),
            "media proxy request without a valid token"
        );
        Err((
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "FORBIDDEN", "message": "Invalid media proxy token" })),
        )
            .into_response())
    }
}

/// 中継の応答は上流の中身をそのまま返すので、この origin で文書として
/// 開かれても script を動かせないようにする。上流が HTML / XML などの文書の
/// 型を付けていたら型を外し、CSP の sandbox を付ける。どちらも <img> /
/// <video> / <audio> での表示には効かない。nosniff は付けない: Chromium
/// (WebView2) の ORB は nosniff 付きの octet-stream を cross-origin の画像として
/// 通さなくなり、型を誤って付ける上流の画像が壊れる
async fn proxy_response_hardening(req: Request, next: Next) -> Response {
    let mut resp = next.run(req).await;
    let success = resp.status().is_success();
    let headers = resp.headers_mut();
    if success {
        let is_media = headers
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|ct| {
                let ct = ct.trim().to_ascii_lowercase();
                ct.starts_with("image/") || ct.starts_with("video/") || ct.starts_with("audio/")
            })
            .unwrap_or(true);
        if !is_media {
            headers.insert(
                CONTENT_TYPE,
                HeaderValue::from_static("application/octet-stream"),
            );
        }
    }
    headers.insert(
        axum::http::header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; sandbox"),
    );
    resp
}

// --- Auth middleware for NoteDeck-specific routes ---

async fn deck_auth_middleware(
    State(state): State<DeckState>,
    req: Request,
    next: Next,
) -> Result<Response, Response> {
    let token = req
        .headers()
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));

    match token {
        Some(t) if bool::from(t.as_bytes().ct_eq(state.api_token.as_bytes())) => {
            Ok(next.run(req).await)
        }
        _ => {
            tracing::warn!(uri = %req.uri(), "unauthorized API access attempt");
            Err(ApiError::unauthorized().into_response())
        }
    }
}

// --- QueryBridge handlers (deck state + commands) ---

#[utoipa::path(get, path = "/api/deck/columns", tag = "deck",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Deck columns list"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
    )
)]
async fn get_deck_columns(State(state): State<DeckState>) -> Result<Json<Value>, ApiError> {
    let data = frontend_bridge::query(state.bridge.as_ref(), "deck/columns", json!({}))
        .await
        .map_err(|e| ApiError {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "QUERY_FAILED".to_string(),
            message: e,
        })?;
    Ok(Json(data))
}

#[utoipa::path(get, path = "/api/deck/active", tag = "deck",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Active column info"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
    )
)]
async fn get_deck_active(State(state): State<DeckState>) -> Result<Json<Value>, ApiError> {
    let data = frontend_bridge::query(state.bridge.as_ref(), "deck/active", json!({}))
        .await
        .map_err(|e| ApiError {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "QUERY_FAILED".to_string(),
            message: e,
        })?;
    Ok(Json(data))
}

#[utoipa::path(get, path = "/api/commands", tag = "commands",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Available commands"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
    )
)]
async fn list_commands(State(state): State<DeckState>) -> Result<Json<Value>, ApiError> {
    let data = frontend_bridge::query(state.bridge.as_ref(), "commands/list", json!({}))
        .await
        .map_err(|e| ApiError {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "QUERY_FAILED".to_string(),
            message: e,
        })?;
    Ok(Json(data))
}

// --- E2E の操作口 (#1064) ---
// E2E ハーネス (tests/e2e) が、HTTP に口の無い操作 (オフラインモードの切替など) を
// 起こすためのもの。デバッグビルドにだけコンパイルされ、さらに環境変数
// `NOTEDECK_E2E_CONTROL=1` で起動したときだけルートを足す。配布版には存在しない。
// OpenAPI には載せない。永続トークン (外部アプリ / 手元の CLI) には、対応表に無い
// ルートとして permissions_gate が既定の Deny を返す。

/// E2E の操作口を開くか。デバッグビルドでも、明示されなければ開かない
#[cfg(debug_assertions)]
fn e2e_control_enabled() -> bool {
    std::env::var("NOTEDECK_E2E_CONTROL").as_deref() == Ok("1")
}

#[cfg(debug_assertions)]
fn e2e_control_routes(state: DeckState) -> Option<Router> {
    if !e2e_control_enabled() {
        return None;
    }
    tracing::warn!("[e2e] control routes are enabled (NOTEDECK_E2E_CONTROL=1)");
    Some(
        Router::new()
            .route(
                "/api/e2e/commands/{id}",
                axum::routing::post(e2e_run_command),
            )
            .layer(middleware::from_fn_with_state(
                state.clone(),
                deck_auth_middleware,
            ))
            .layer(cors_layer())
            .with_state(state),
    )
}

/// コマンドパレットのコマンドを id で実行する (利用者がパレットから選ぶのと同じ経路)。
/// 問い合わせの種別を `commands/` にしているのは、見ている窓に届けるため: コマンドは
/// 実行した窓の状態 (アクティブなカラムなど) に作用する
#[cfg(debug_assertions)]
async fn e2e_run_command(
    State(state): State<DeckState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let data = frontend_bridge::query(state.bridge.as_ref(), "commands/run", json!({ "id": id }))
        .await
        .map_err(|e| ApiError {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "QUERY_FAILED".to_string(),
            message: e,
        })?;
    Ok(Json(data))
}

// --- dev ダッシュボード向け読み取り診断 (#977) ---
// ephemeral トークンで読む前提の面。永続トークン (external principal) には
// permissions_gate::route_rule が既定 Deny を返す (マッピング未登録 = 閉)。

#[utoipa::path(get, path = "/api/startup/trace", tag = "dev",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Frontend startup trace marks (navigation-origin ms) and WebView fixed cost"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
    )
)]
async fn get_startup_trace(State(state): State<DeckState>) -> Result<Json<Value>, ApiError> {
    let data = frontend_bridge::query(state.bridge.as_ref(), "startup/trace", json!({}))
        .await
        .map_err(|e| ApiError {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "QUERY_FAILED".to_string(),
            message: e,
        })?;
    Ok(Json(data))
}

#[utoipa::path(get, path = "/api/perf/caches", tag = "dev",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Bounded cache registry stats (name / size / limit, #987)"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
    )
)]
async fn get_perf_caches(State(state): State<DeckState>) -> Result<Json<Value>, ApiError> {
    let data = frontend_bridge::query(state.bridge.as_ref(), "perf/caches", json!({}))
        .await
        .map_err(|e| ApiError {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "QUERY_FAILED".to_string(),
            message: e,
        })?;
    Ok(Json(data))
}

#[utoipa::path(get, path = "/api/perf/metrics", tag = "dev",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Runtime metrics snapshot (frame / quality / streaming / memory, #732). Same shape as the metrics.read capability"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
    )
)]
async fn get_perf_metrics(State(state): State<DeckState>) -> Result<Json<Value>, ApiError> {
    let data = frontend_bridge::query(state.bridge.as_ref(), "perf/metrics", json!({}))
        .await
        .map_err(|e| ApiError {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "QUERY_FAILED".to_string(),
            message: e,
        })?;
    Ok(Json(data))
}

#[utoipa::path(get, path = "/api/perf/media", tag = "dev",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Image proxy runtime snapshot: memory / disk cache, negative cache, in-flight fetches, fetch slots, per-host circuit breaker and 429 throttle"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
    )
)]
async fn get_perf_media(
    State(state): State<DeckState>,
) -> Json<crate::image_cache::MediaProxyStats> {
    Json(state.image_cache.stats().await)
}

#[utoipa::path(get, path = "/api/logs/recent", tag = "dev",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Frontend in-app log ring (console.warn/error wrap)"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
    )
)]
async fn get_logs_recent(State(state): State<DeckState>) -> Result<Json<Value>, ApiError> {
    let data = frontend_bridge::query(state.bridge.as_ref(), "logs/recent", json!({}))
        .await
        .map_err(|e| ApiError {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "QUERY_FAILED".to_string(),
            message: e,
        })?;
    Ok(Json(data))
}

#[utoipa::path(get, path = "/api/querybridge/trace", tag = "dev",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Recent query-bridge round trips with duration (IPC visibility)"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
    )
)]
async fn get_querybridge_trace(State(state): State<DeckState>) -> Result<Json<Value>, ApiError> {
    let data = frontend_bridge::query(state.bridge.as_ref(), "querybridge/trace", json!({}))
        .await
        .map_err(|e| ApiError {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "QUERY_FAILED".to_string(),
            message: e,
        })?;
    Ok(Json(data))
}

#[utoipa::path(get, path = "/api/inspector/recent", tag = "dev",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Stream Inspector (adapter-layer raw WS) event counts by kind, for cross-checking against the SSE stream"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
    )
)]
async fn get_inspector_recent(State(state): State<DeckState>) -> Result<Json<Value>, ApiError> {
    let data = frontend_bridge::query(state.bridge.as_ref(), "inspector/recent", json!({}))
        .await
        .map_err(|e| ApiError {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "QUERY_FAILED".to_string(),
            message: e,
        })?;
    Ok(Json(data))
}

#[utoipa::path(get, path = "/api/heartbeat/status", tag = "dev",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "HEARTBEAT daemon snapshot (last tick, outcome, failure counter) and config"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
    )
)]
async fn get_heartbeat_status(State(state): State<DeckState>) -> Result<Json<Value>, ApiError> {
    Ok(Json((state.heartbeat_status)().await))
}

#[utoipa::path(get, path = "/api/notemaid/status", tag = "dev",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Where notemaid (the AI process) runs, the relay state, and its own status report (#1106)"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
    )
)]
async fn get_notemaid_status(State(state): State<DeckState>) -> Result<Json<Value>, ApiError> {
    Ok(Json((state.notemaid_status)().await))
}

#[utoipa::path(get, path = "/api/permissions/resolved", tag = "dev",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Effective permission grants per profiled principal (#712)"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
    )
)]
async fn get_permissions_resolved(State(state): State<DeckState>) -> Result<Json<Value>, ApiError> {
    let data = frontend_bridge::query(state.bridge.as_ref(), "permissions/resolved", json!({}))
        .await
        .map_err(|e| ApiError {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "QUERY_FAILED".to_string(),
            message: e,
        })?;
    Ok(Json(data))
}

// --- Capability API (#709: 外部アプリ向け操作面) ---
// カラム追加/削除・コマンド実行の旧ルートは #711 で削除した。外部からの操作は
// すべて POST /api/capabilities/{id}/execute (= 権限判定を通る dispatcher) を使う。

/// Capability 実行はユーザー確認ダイアログで人の承認を待ちうるので、query_bridge 既定の
/// 5 秒ではなく人のペースの上限を使う (`/mcp` の tools/call と、手元の CLI に渡す MCP tool の
/// タイムアウトも同じ値)。短いと、こちらが諦めた後に承認されて「失敗と返ったのに後から
/// 反映される」になる (#1188)
pub const CAPABILITY_EXECUTE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30 * 60);

#[utoipa::path(get, path = "/api/capabilities", tag = "capabilities",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Registered capabilities with signatures (id, name, label, category, description, params, returns, permissions, requiresConfirmation)"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
    )
)]
async fn list_capabilities(State(state): State<DeckState>) -> Result<Json<Value>, ApiError> {
    let data = frontend_bridge::query(state.bridge.as_ref(), "capabilities/list", json!({}))
        .await
        .map_err(|e| ApiError {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "QUERY_FAILED".to_string(),
            message: e,
        })?;
    Ok(Json(data))
}

#[utoipa::path(post, path = "/api/capabilities/{capability_id}/execute", tag = "capabilities",
    security(("bearer_auth" = [])),
    params(("capability_id" = String, Path, description = "Capability ID (dotted `notes.create` or sanitized `notes_create`)")),
    request_body(content = Value, description = "Capability params (JSON object, omit for parameterless capabilities)"),
    responses(
        (status = 200, description = "Executed: `{ ok: true, result }`"),
        (status = 400, description = "Preflight (input validation) failed", body = ApiErrorResponse),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
        (status = 403, description = "Denied by httpApi permissions profile", body = ApiErrorResponse),
        (status = 404, description = "Unknown capability", body = ApiErrorResponse),
        (status = 409, description = "User cancelled the confirmation dialog", body = ApiErrorResponse),
    )
)]
async fn execute_capability(
    State(state): State<DeckState>,
    Path(capability_id): Path<String>,
    token: Option<axum::Extension<crate::permissions_gate::PersistentTokenMarker>>,
    body: Option<Json<Value>>,
) -> (StatusCode, Json<Value>) {
    let params = body.map(|Json(v)| v).unwrap_or(Value::Null);
    let data = match state
        .bridge
        .query(
            "capabilities/execute",
            json!({
                "capabilityId": capability_id,
                "params": params,
                "principal": token_principal(token.as_deref()).as_str(),
                "token": token_json(token.as_deref()),
            }),
            CAPABILITY_EXECUTE_TIMEOUT,
        )
        .await
    {
        Ok(data) => data,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "ok": false, "code": "query_failed", "error": e })),
            );
        }
    };

    // DispatchResult (`{ok, result}` / `{ok, code, error}`) を HTTP status に写像する。
    // body はそのまま返す (外部クライアントは code で機械判別できる)。
    match data.get("ok").and_then(Value::as_bool) {
        Some(true) => (StatusCode::OK, Json(data)),
        Some(false) => {
            let status = match data.get("code").and_then(Value::as_str) {
                Some("unknown_capability") => StatusCode::NOT_FOUND,
                Some("permission_denied") => StatusCode::FORBIDDEN,
                Some("preflight_failed") => StatusCode::BAD_REQUEST,
                Some("user_cancelled") => StatusCode::CONFLICT,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            };
            (status, Json(data))
        }
        // frontend が DispatchResult 以外 (handleQuery の error envelope 等) を
        // 返した場合は構造化エラーに正規化する。
        None => {
            let error = data
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("unexpected response from frontend")
                .to_string();
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "ok": false, "code": "execute_failed", "error": error })),
            )
        }
    }
}

/// 永続トークン由来ならそのトークンの principal、ephemeral 直用 (local trust) は
/// 従来どおり external として dispatcher に渡す
fn token_principal(
    token: Option<&crate::permissions_gate::PersistentTokenMarker>,
) -> crate::permissions_profile::PrincipalId {
    token.map_or(crate::permissions_profile::PrincipalId::External, |m| {
        m.principal
    })
}

/// 永続トークン由来ならそのトークンの正体 (id / name / scope、#1292)。
/// ephemeral 直用は Null
fn token_json(token: Option<&crate::permissions_gate::PersistentTokenMarker>) -> Value {
    token.map_or(Value::Null, |m| m.token_json())
}

// --- MCP (#555): 外部の AI エージェントが capability を tool として呼ぶ面 ---

#[derive(Clone)]
struct McpState {
    deck: DeckState,
    in_flight: Arc<crate::mcp::InFlight>,
}

/// deck ルートと同じ Bearer 検査 (state の形だけ違う)
async fn mcp_auth_middleware(
    State(state): State<McpState>,
    req: Request,
    next: Next,
) -> Result<Response, Response> {
    deck_auth_middleware(State(state.deck), req, next).await
}

/// `POST /mcp`: JSON-RPC を 1 つ (か配列) 受けて JSON で答える。通知だけなら 202
async fn mcp_post(
    State(state): State<McpState>,
    headers: axum::http::HeaderMap,
    token: Option<axum::Extension<crate::permissions_gate::PersistentTokenMarker>>,
    body: axum::body::Bytes,
) -> Response {
    let requested = headers
        .get("mcp-protocol-version")
        .and_then(|v| v.to_str().ok());
    let version = crate::mcp::negotiate_version(requested);
    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => {
            return mcp_json(
                StatusCode::BAD_REQUEST,
                version,
                json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": format!("parse error: {e}") } }),
            );
        }
    };
    let app_version = env!("CARGO_PKG_VERSION");
    match crate::mcp::handle_body(
        state.deck.bridge.as_ref(),
        &state.in_flight,
        token_principal(token.as_deref()),
        &token_json(token.as_deref()),
        parsed,
        app_version,
    )
    .await
    {
        Ok(Some(reply)) => mcp_json(StatusCode::OK, version, reply),
        Ok(None) => (StatusCode::ACCEPTED, [("mcp-protocol-version", version)]).into_response(),
        Err(err) => mcp_json(StatusCode::BAD_REQUEST, version, err),
    }
}

fn mcp_json(status: StatusCode, version: &str, body: Value) -> Response {
    (status, [("mcp-protocol-version", version)], Json(body)).into_response()
}

/// サーバー発のストリームは持たない (状態なし)
async fn mcp_get() -> Response {
    (
        StatusCode::METHOD_NOT_ALLOWED,
        [(axum::http::header::ALLOW, "POST, DELETE")],
    )
        .into_response()
}

/// セッションを持たないので、終了要求は受け取るだけ
async fn mcp_delete() -> StatusCode {
    StatusCode::OK
}

// --- Health (#709: readiness + doctor + ストリーム状態) ---

#[utoipa::path(get, path = "/api/health", tag = "health",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Health report: notecli doctor + backendReady + frontendReady + per-account stream states"),
        (status = 401, description = "Unauthorized", body = ApiErrorResponse),
        (status = 500, description = "Healthcheck failed", body = ApiErrorResponse),
    )
)]
async fn get_health(
    State(state): State<DeckState>,
    token: Option<axum::Extension<crate::permissions_gate::PersistentTokenMarker>>,
) -> Result<Json<Value>, ApiError> {
    let mut body = state.bridge.health_report().await.map_err(|e| ApiError {
        status: StatusCode::INTERNAL_SERVER_ERROR,
        code: "HEALTHCHECK_FAILED".to_string(),
        message: e,
    })?;

    // frontend 死活プローブ: WebView (query bridge) が応答するか + ストリーム状態。
    // Rust 側レポートは frontend が死んでいても返せる — それ自体が診断情報。
    // 永続トークン由来でそのトークンの principal に deck.read が無い場合、streams
    // 詳細 (接続先 host 等のローカルデータ) は応答から間引く (#712 §5.3)。
    // self-diagnosis の summary 部 (backendReady / frontendReady 等) は返す
    let may_read_streams = match token.as_deref() {
        None => true,
        Some(m) => crate::permissions_gate::may_read_deck(m).await,
    };

    if let Value::Object(map) = &mut body {
        match frontend_bridge::query(state.bridge.as_ref(), "health/streams", json!({})).await {
            Ok(streams) => {
                map.insert("frontendReady".into(), Value::Bool(true));
                map.insert(
                    "streams".into(),
                    if may_read_streams {
                        streams
                    } else {
                        Value::Null
                    },
                );
            }
            Err(e) => {
                map.insert("frontendReady".into(), Value::Bool(false));
                map.insert("frontendError".into(), Value::String(e));
                map.insert("streams".into(), Value::Null);
            }
        }
    }
    Ok(Json(body))
}

// --- OpenAPI docs ---

/// NoteDeck-specific deck/command routes, as an [`OpenApiRouter`].
/// Used by both [`serve`] (runtime router) and [`build_openapi`] (state-free
/// spec) — `routes!` keeps registration and spec in lockstep.
fn deck_openapi_router() -> OpenApiRouter<DeckState> {
    OpenApiRouter::new()
        .routes(routes!(get_deck_columns))
        .routes(routes!(get_deck_active))
        .routes(routes!(list_commands))
        .routes(routes!(list_capabilities))
        .routes(routes!(execute_capability))
        .routes(routes!(get_health))
        .routes(routes!(get_startup_trace))
        .routes(routes!(get_permissions_resolved))
        .routes(routes!(get_heartbeat_status))
        .routes(routes!(get_notemaid_status))
        .routes(routes!(get_perf_caches))
        .routes(routes!(get_perf_metrics))
        .routes(routes!(get_perf_media))
        .routes(routes!(get_logs_recent))
        .routes(routes!(get_querybridge_trace))
        .routes(routes!(get_inspector_recent))
}

/// Public image / media proxy routes, as an [`OpenApiRouter`].
fn proxy_openapi_router() -> OpenApiRouter<DeckState> {
    OpenApiRouter::new()
        .routes(routes!(proxy_image))
        .routes(routes!(proxy_media))
}

/// Build the full merged OpenAPI spec without any runtime state.
///
/// The single source of truth for the spec: shared by [`serve`]'s
/// `/api/openapi.json`, the `get_openapi_spec` Tauri command, the
/// `gen-openapi` binary, and the snapshot test. Merges NoteDeck's deck / proxy
/// / meta routes and the notecli core routes into the [`ApiDoc`] base, then
/// registers the `bearer_auth` security scheme once.
///
/// Every served route is covered — including the meta endpoints (`/api`,
/// `/api/openapi.json`, `/api/docs`) — so the spec has no gaps.
pub fn build_openapi(app_version: &str) -> utoipa::openapi::OpenApi {
    let mut openapi = ApiDoc::openapi();
    // utoipa は info.version をこのクレートの CARGO_PKG_VERSION で埋めるので、
    // アプリのバージョンで上書きする (openapi.json の snapshot が追う値)
    openapi.info.version = app_version.to_string();
    openapi.merge(deck_openapi_router().split_for_parts().1);
    openapi.merge(proxy_openapi_router().split_for_parts().1);
    openapi.merge(meta_openapi_router().split_for_parts().1);
    openapi.merge(notecli::http_server::core_openapi());
    SecurityAddon.modify(&mut openapi);
    openapi
}

/// State for the public meta routes — carries the generated spec so `/api`
/// and `/api/openapi.json` serve it directly, no second derivation.
#[derive(Clone)]
struct MetaState {
    app_version: String,
    openapi: Arc<utoipa::openapi::OpenApi>,
    token_path: String,
    log_dir: Option<String>,
}

/// Public meta routes (no auth): API discovery, raw spec, Scalar UI.
fn meta_openapi_router() -> OpenApiRouter<MetaState> {
    OpenApiRouter::new()
        .routes(routes!(api_index))
        .routes(routes!(openapi_json))
        .routes(routes!(openapi_docs))
}

#[utoipa::path(
    get, path = "/api", tag = "meta",
    responses((status = 200, description = "API name, version, auth hint, and the \
        full endpoint list derived from this spec")),
)]
async fn api_index(State(state): State<MetaState>) -> Json<Value> {
    Json(json!({
        "name": "notedeck",
        "version": state.app_version,
        // 起動毎トークンの置き場を無認証で開示するのは、同一ユーザーの任意プロセスに全権を
        // 渡すのと同じ (#1106 §9)。必要とするのは dev ダッシュボード (#977) と E2E だけなので
        // debug ビルドに限る。release では永続トークン (#709) を使う
        "auth": if cfg!(debug_assertions) {
            "Bearer token required. Read token from the file at tokenPath."
        } else {
            "Bearer token required. Issue a persistent API token in the app settings."
        },
        "tokenPath": if cfg!(debug_assertions) {
            Value::String(state.token_path)
        } else {
            Value::Null
        },
        // tracing の日次ローテートログ (notedeck.log.YYYY-MM-DD) の置き場。
        // dev ダッシュボード (#977) のログ tail が参照する
        "logDir": state.log_dir,
        "docs": "/api/docs",
        "openapi": "/api/openapi.json",
        "endpoints": notecli::http_server::endpoints_from_spec(&state.openapi),
    }))
}

#[utoipa::path(
    get, path = "/api/openapi.json", tag = "meta",
    responses((status = 200, description = "This OpenAPI 3.1 specification, as JSON")),
)]
async fn openapi_json(State(state): State<MetaState>) -> Json<utoipa::openapi::OpenApi> {
    Json((*state.openapi).clone())
}

#[utoipa::path(
    get, path = "/api/docs", tag = "meta",
    responses((status = 200, description = "Scalar API reference UI (HTML)",
        content_type = "text/html")),
)]
async fn openapi_docs() -> axum::response::Html<&'static str> {
    axum::response::Html(
        r#"<!DOCTYPE html>
<html><head>
<title>NoteDeck API</title>
<meta charset="utf-8">
</head><body>
<script>
// Scalar の自動マウントは #api-reference の直前に mount 先 div を挿入する。
// head に置くと div ごと head 内に入り描画されない (display:none) ため body に置く。
(function() {
  var dark = location.hash !== '#light';
  var el = document.createElement('script');
  el.id = 'api-reference';
  el.dataset.url = '/api/openapi.json';
  el.dataset.configuration = JSON.stringify({ darkMode: dark });
  document.currentScript.after(el);
})();
</script>
<script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
</body></html>"#,
    )
}

// --- Image proxy ---

#[derive(Debug, Deserialize, IntoParams)]
struct ProxyImageParams {
    url: String,
    /// Optional max width for thumbnail generation (e.g. 300)
    w: Option<u32>,
    /// Optional max height (aspect-preserving fit; emoji-style sizing)
    h: Option<u32>,
    /// Optional output format ("webp" to convert)
    format: Option<String>,
    /// `static=1` flattens animated images (GIF / APNG / animated WebP) to
    /// their first frame, like Misskey's media proxy (#931)
    #[serde(rename = "static")]
    static_frame: Option<u8>,
    /// 起動毎の画像プロキシトークン (#1099)。WebView が
    /// `get_media_proxy_token` で受け取って付ける。無効なら 403
    // OpenAPI の params に載せるための宣言。検証は middleware がクエリから直接読む
    #[allow(dead_code)]
    t: Option<String>,
}

#[utoipa::path(get, path = "/proxy/image", tag = "proxy",
    params(ProxyImageParams),
    responses(
        (status = 200, description = "Proxied image (with 3-layer cache)"),
        (status = 304, description = "Not Modified (ETag match)"),
        (status = 403, description = "Missing or invalid media proxy token"),
        (status = 502, description = "Upstream fetch failed"),
    )
)]
async fn proxy_image(
    State(state): State<DeckState>,
    headers: axum::http::HeaderMap,
    Query(params): Query<ProxyImageParams>,
) -> Response {
    use crate::image_cache::StreamingFetchResult;
    use crate::media_proxy::MediaRequest;

    // 変換パラメータ込みのキー / ETag は custom protocol 側と同じ規則を使う
    let req = MediaRequest {
        url: params.url.clone(),
        w: params.w,
        h: params.h,
        format: params.format.clone(),
        static_frame: params.static_frame == Some(1),
    };
    let etag = req.etag();

    // ETag conditional: return 304 if client already has this image
    if let Some(if_none_match) = headers.get("if-none-match").and_then(|v| v.to_str().ok()) {
        if if_none_match == etag {
            return Response::builder()
                .status(StatusCode::NOT_MODIFIED)
                .header("ETag", &etag)
                .header("Cache-Control", "public, max-age=86400, immutable")
                .body(Body::empty())
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
        }
    }

    // Helper: build a plain 200 response from ready bytes
    let ok_response = |data: Vec<u8>, ct: &str, etag: &str| -> Response {
        Response::builder()
            .status(StatusCode::OK)
            .header("Content-Type", ct)
            .header("Cache-Control", "public, max-age=86400, immutable")
            .header("ETag", etag)
            .body(Body::from(data))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
    };

    // Helper macro: resolve CacheEntry → bytes (mem or disk) and build response
    macro_rules! respond_from_cache {
        ($entry:expr, $etag:expr) => {{
            let entry = $entry;
            if let Some(ref mem) = entry.mem_bytes {
                ok_response(mem.as_ref().clone(), &entry.content_type, $etag)
            } else {
                match tokio::fs::read(&entry.path).await {
                    Ok(b) => ok_response(b, &entry.content_type, $etag),
                    Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
                }
            }
        }};
    }

    // 変換要求 (絵文字・アバターのサムネイル): variant キャッシュ経路に
    // 載せる。この route は WebView 全プラットフォームのメディア主経路
    // (#921) なので、リクエスト毎に再変換すると初回表示のたびに decode +
    // WebP エンコードの CPU を払い続けることになる。ensure_media_inner が
    // cache_key で variant を永続化し、2 回目以降はヒットで返る。
    if req.wants_transform() {
        if let Some(entry) = state.image_cache.check_cache_only(&req.cache_key()).await {
            return respond_from_cache!(entry, &etag);
        }
        return match crate::media_proxy::ensure_media_inner(&state.image_cache, &req).await {
            Ok((bytes, content_type)) => ok_response(bytes, &content_type, &etag),
            Err(msg) => {
                tracing::warn!(url = %params.url, error = %msg, "proxy_image: fetch failed");
                (StatusCode::BAD_GATEWAY, msg).into_response()
            }
        };
    }

    // 無変換 (効果音・原寸画像): オリジナルをそのまま配信
    // Phase 1: Check cache (instant response)
    if let Some(entry) = state.image_cache.check_cache_only(&params.url).await {
        return respond_from_cache!(entry, &etag);
    }

    // Phase 2: Fetch from upstream — stream directly for low TTFB
    match state.image_cache.fetch_streaming(&params.url).await {
        Ok(StreamingFetchResult::Cached(entry)) => respond_from_cache!(entry, &etag),
        Ok(StreamingFetchResult::Streaming {
            byte_stream,
            content_type,
        }) => {
            let body = Body::from_stream(byte_stream);
            Response::builder()
                .status(StatusCode::OK)
                .header("Content-Type", &content_type)
                .header("Cache-Control", "public, max-age=86400, immutable")
                .header("ETag", &etag)
                .body(body)
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
        Err(msg) => {
            tracing::warn!(url = %params.url, error = %msg, "proxy_image: upstream fetch failed");
            (StatusCode::BAD_GATEWAY, msg).into_response()
        }
    }
}

// --- Media (video) proxy ---

#[derive(Debug, Deserialize, IntoParams)]
struct ProxyMediaParams {
    /// Upstream media URL (https only, public hosts only)
    url: String,
    /// 起動毎のメディアプロキシトークン (#1099)。`/proxy/image` と同じ値
    // OpenAPI の params に載せるための宣言。検証は middleware がクエリから直接読む
    #[allow(dead_code)]
    t: Option<String>,
}

/// 動画本体の中継。Range をそのまま上流へ転送し、206 / Content-Range /
/// Accept-Ranges を中継する。キャッシュしない (詳細は [`crate::media_stream`])
#[utoipa::path(get, path = "/proxy/media", tag = "proxy",
    params(ProxyMediaParams),
    responses(
        (status = 200, description = "Whole upstream body (no Range, or upstream ignored it)"),
        (status = 206, description = "Partial content relayed from upstream (Range passthrough)"),
        (status = 400, description = "URL is not https or points to a non-public host"),
        (status = 403, description = "Missing or invalid media proxy token"),
        (status = 416, description = "Range not satisfiable (relayed from upstream)"),
        (status = 502, description = "Upstream fetch failed"),
    )
)]
async fn proxy_media(
    State(state): State<DeckState>,
    headers: axum::http::HeaderMap,
    Query(params): Query<ProxyMediaParams>,
) -> Response {
    if let Err(msg) = crate::media_stream::validate_url(&params.url) {
        return (StatusCode::BAD_REQUEST, msg).into_response();
    }
    let Some(client) = state.media_client.as_ref() else {
        return (StatusCode::BAD_GATEWAY, "media proxy unavailable").into_response();
    };
    crate::media_stream::forward(client, &params.url, &headers).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get;
    use tower::ServiceExt;

    /// 開発版は配布版のポートを取らない (#1231)
    #[cfg(debug_assertions)]
    #[test]
    fn debug_build_does_not_use_release_port() {
        assert_ne!(PORT, RELEASE_PORT);
        assert!(mcp_url().ends_with(&format!(":{PORT}/mcp")));
    }

    /// DNS rebinding ガード (#877)。外部公開 API の入口で唯一 state を持たない
    /// middleware なので、ここだけは Router を組んで直接叩ける。
    async fn status_for_host(host: Option<&str>) -> StatusCode {
        let app = Router::new()
            .route("/ping", get(|| async { "pong" }))
            .layer(middleware::from_fn(host_guard_middleware));

        let mut req = Request::builder().uri("/ping");
        if let Some(h) = host {
            req = req.header(axum::http::header::HOST, h);
        }
        app.oneshot(req.body(Body::empty()).unwrap())
            .await
            .expect("router should respond")
            .status()
    }

    /// 中継の応答は、上流が文書の型 (HTML 等) を返しても文書として扱わせず、
    /// 開かれても script を動かせないようにする
    async fn hardened(content_type: &'static str, status: StatusCode) -> Response {
        let app = Router::new()
            .route(
                "/proxy/image",
                get(move || async move {
                    Response::builder()
                        .status(status)
                        .header(CONTENT_TYPE, content_type)
                        .body(Body::from("x"))
                        .unwrap()
                }),
            )
            .layer(middleware::from_fn(proxy_response_hardening));
        let req = Request::builder()
            .uri("/proxy/image")
            .body(Body::empty())
            .unwrap();
        app.oneshot(req).await.expect("router should respond")
    }

    /// 失効の即時化 (#1292): イベントストリームの本文は `until` の解決で終わる。
    /// 長さの決まった通常の応答は触らない
    #[tokio::test]
    async fn event_stream_body_ends_when_the_token_is_revoked() {
        use futures_util::stream;
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        let endless = Body::from_stream(stream::pending::<Result<bytes::Bytes, axum::Error>>());
        let response = Response::builder()
            .header(CONTENT_TYPE, "text/event-stream")
            .body(endless)
            .unwrap();
        let response = end_stream_on(response, async move {
            let _ = rx.await;
        });
        tx.send(()).unwrap();
        let bytes = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            axum::body::to_bytes(response.into_body(), 1024),
        )
        .await
        .expect("stream ends after revocation")
        .unwrap();
        assert!(bytes.is_empty());

        let plain = Response::builder()
            .header(CONTENT_TYPE, "application/json")
            .body(Body::from("{}"))
            .unwrap();
        let plain = end_stream_on(plain, std::future::pending());
        let bytes = axum::body::to_bytes(plain.into_body(), 1024).await.unwrap();
        assert_eq!(&bytes[..], b"{}");
    }

    #[tokio::test]
    async fn proxy_response_is_never_served_as_a_document() {
        let resp = hardened("text/html; charset=utf-8", StatusCode::OK).await;
        assert_eq!(resp.headers()[CONTENT_TYPE], "application/octet-stream");
        let csp = resp.headers()["content-security-policy"].to_str().unwrap();
        assert!(csp.contains("sandbox"), "{csp}");
        assert!(csp.contains("default-src 'none'"), "{csp}");

        // 画像・動画・音声の型はそのまま (SVG の絵文字も <img> で使う)
        for ct in ["image/svg+xml", "image/png", "video/mp4", "audio/mpeg"] {
            let resp = hardened(ct, StatusCode::OK).await;
            assert_eq!(resp.headers()[CONTENT_TYPE], ct);
            assert!(resp.headers().contains_key("content-security-policy"));
        }
        let resp = hardened("application/xml", StatusCode::PARTIAL_CONTENT).await;
        assert_eq!(resp.headers()[CONTENT_TYPE], "application/octet-stream");

        // エラーの本文 (JSON / 文字列) は自前で組んだものなので触らない
        let resp = hardened("application/json", StatusCode::FORBIDDEN).await;
        assert_eq!(resp.headers()[CONTENT_TYPE], "application/json");
    }

    /// 画像プロキシのトークン検査 (#1099)。
    async fn proxy_status_for(query: &str) -> StatusCode {
        let app = Router::new()
            .route("/proxy/image", get(|| async { "img" }))
            .layer(middleware::from_fn_with_state(
                MediaProxyToken("abc123".to_string()),
                proxy_auth_middleware,
            ));
        let req = Request::builder()
            .uri(format!("/proxy/image{query}"))
            .body(Body::empty())
            .unwrap();
        app.oneshot(req)
            .await
            .expect("router should respond")
            .status()
    }

    #[tokio::test]
    async fn proxy_requires_the_boot_token() {
        assert_eq!(
            proxy_status_for("?url=https://x/a.png").await,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            proxy_status_for("?url=https://x/a.png&t=wrong").await,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            proxy_status_for("?url=https://x/a.png&t=abc123").await,
            StatusCode::OK
        );
        // 位置は問わない
        assert_eq!(
            proxy_status_for("?t=abc123&url=https://x/a.png").await,
            StatusCode::OK
        );
    }

    /// 動画の中継 (`/proxy/media`) は画像と同じ router に載せ、同じ
    /// プロキシトークンの検査 (proxy_auth_middleware) を受ける
    #[test]
    fn media_route_is_behind_the_proxy_token() {
        let (_, spec) = proxy_openapi_router().split_for_parts();
        let paths: Vec<&String> = spec.paths.paths.keys().collect();
        assert!(paths.iter().any(|p| *p == "/proxy/media"), "{paths:?}");
        assert!(paths.iter().any(|p| *p == "/proxy/image"), "{paths:?}");
    }

    /// CORS は WebView / dev サーバーの origin だけに開く (#1099)。
    async fn cors_allow_origin_for(origin: &str) -> Option<String> {
        let app = Router::new()
            .route("/ping", get(|| async { "pong" }))
            .layer(cors_layer());
        let req = Request::builder()
            .method(Method::OPTIONS)
            .uri("/ping")
            .header(axum::http::header::ORIGIN, origin)
            .header(axum::http::header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
            .body(Body::empty())
            .unwrap();
        app.oneshot(req)
            .await
            .expect("router should respond")
            .headers()
            .get(axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .map(|v| v.to_str().unwrap_or("").to_string())
    }

    #[tokio::test]
    async fn cors_is_an_allowlist() {
        assert_eq!(
            cors_allow_origin_for("http://tauri.localhost")
                .await
                .as_deref(),
            Some("http://tauri.localhost")
        );
        assert_eq!(
            cors_allow_origin_for("tauri://localhost").await.as_deref(),
            Some("tauri://localhost")
        );
        assert_eq!(
            cors_allow_origin_for("http://localhost:5173")
                .await
                .as_deref(),
            Some("http://localhost:5173")
        );
        assert_eq!(cors_allow_origin_for("https://evil.example").await, None);
        assert_eq!(cors_allow_origin_for("http://localhost:3000").await, None);
    }

    #[tokio::test]
    async fn allows_localhost_hosts() {
        for host in [
            "127.0.0.1",
            "127.0.0.1:19820",
            "localhost",
            "localhost:19820",
        ] {
            assert_eq!(status_for_host(Some(host)).await, StatusCode::OK, "{host}");
        }
    }

    #[tokio::test]
    async fn allows_missing_host_header() {
        // HTTP/2 は Host を送らない (:authority を使う)
        assert_eq!(status_for_host(None).await, StatusCode::OK);
    }

    #[tokio::test]
    async fn rejects_foreign_hosts() {
        for host in [
            "evil.example.com",
            "evil.example.com:19820",
            "192.168.1.10:19820",
        ] {
            assert_eq!(
                status_for_host(Some(host)).await,
                StatusCode::FORBIDDEN,
                "{host}"
            );
        }
    }

    #[tokio::test]
    async fn rejects_bracketed_ipv6() {
        // 現状の記録: ポート除去が最初の ':' で切るので `[::1]` は `[` になり、
        // 許可リストの "[::1]" には到達しない。bind 先は 127.0.0.1 だけなので
        // IPv6 で届くリクエスト自体が無く、安全側に倒れている
        for host in ["[::1]", "[::1]:19820"] {
            assert_eq!(
                status_for_host(Some(host)).await,
                StatusCode::FORBIDDEN,
                "{host}"
            );
        }
    }
}
