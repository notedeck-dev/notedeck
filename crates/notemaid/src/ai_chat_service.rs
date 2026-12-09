//! AI チャットストリーミングの domain service (#782 R5)。
//!
//! commands/ai_chat.rs から吸い上げた実体: 透過リトライ状態機械 (#646)、
//! SSE パース、Anthropic / OpenAI 互換の tool_use ビルダー、ストリーム台帳
//! (ACTIVE_STREAMS)、secret redaction、専用 HTTP クライアント。
//! コマンド層は start_stream / cancel_stream への薄い委譲のみ。

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use specta::Type;
use tokio::task::JoinHandle;

use notecli::error::NoteDeckError;

use crate::ai_affinity::{affinity_id, ConversationKey};

use notecore::error::Result;

/// In-flight chat streaming tasks keyed by `stream_id`. Used by `ai_chat_cancel`
/// to abort the background SSE consumer for a specific stream (e.g. when the
/// user switches to a different AI session mid-response).
static ACTIVE_STREAMS: LazyLock<Mutex<HashMap<String, JoinHandle<()>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Lock `ACTIVE_STREAMS`, recovering from poisoning. Poisoned のまま放置すると
/// register/cancel が silent no-op になり、abort 不能な zombie task が残るため。
fn active_streams() -> std::sync::MutexGuard<'static, HashMap<String, JoinHandle<()>>> {
    ACTIVE_STREAMS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn register_stream(stream_id: String, handle: JoinHandle<()>) {
    if let Some(prev) = active_streams().insert(stream_id, handle) {
        // Same stream_id already in flight (shouldn't happen normally) —
        // abort the older one to keep the map clean.
        prev.abort();
    }
}

fn deregister_stream(stream_id: &str) {
    active_streams().remove(stream_id);
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum AiChatRole {
    System,
    User,
    Assistant,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct AiChatMessage {
    pub role: AiChatRole,
    pub content: String,
    /// AI が呼び出した tool の id (Anthropic `toolu_...` / OpenAI `call_...`)。
    /// 同一 message が tool_use を含む assistant ターンであることを示す。
    /// content と併用された場合は「テキスト + tool_use」の混在 message として
    /// provider に投げる。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_use_id: Option<String>,
    /// tool_use の name (capability id)。tool_use_id とセット。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_use_name: Option<String>,
    /// tool_use の入力 JSON。tool_use_id とセット。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_use_input: Option<serde_json::Value>,
    /// tool_result メッセージのときに、対応する tool_use の id を指す。
    /// 設定されている場合 content は実行結果テキスト、role は user 想定。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_result_for: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Type, Default, Serialize)]
pub struct AiChatRequest {
    pub stream_id: String,
    /// 使用する Vault 接続 (#564 後続)。endpoint / 認証 / protocol は
    /// この接続から Rust 側で解決する。secret はフロントには渡らない。
    pub connection_id: String,
    pub model: String,
    pub messages: Vec<AiChatMessage>,
    pub system: Option<String>,
    pub max_tokens: Option<u32>,
    /// 応答待ちのアイドルタイムアウト (ミリ秒)。None / 範囲外は既定の 120 秒。
    pub read_timeout_ms: Option<u64>,
    /// Provider 形式 (Anthropic or OpenAI) の生 tool definition 配列。
    /// フロントが provider に応じて事前変換した形で渡す。空 / None なら
    /// tool calling は無効 (= 既存挙動と同じ)。
    pub tools: Option<serde_json::Value>,
    /// 書込先の NoteDeck セッション (手元の CLI が自分のセッションと対応づけるため、#1104)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// どの会話の一部としてプロバイダーに見せるか (#1160)。会話を知っている層
    /// (ターン実行器 / HEARTBEAT / 1 往復の入口) が決め、wire (フロント・外部) からは
    /// 指定できない。宛先がプロバイダー固有の会話 ID ヘッダーを要求するときだけ使う
    #[serde(skip)]
    #[specta(skip)]
    pub affinity: Option<ConversationKey>,
}

/// Wire-format event sent over the `nd:ai-chat-event` channel.
/// Flat shape (rather than tagged enum) for stable specta TS bindings.
#[derive(Debug, Clone, Serialize, Type)]
pub struct AiChatEvent {
    pub stream_id: String,
    /// `"delta" | "done" | "error" | "tool_use" | "usage"`。手元の CLI (#1104) は
    /// 自分で回した tool を `"tool_call"` (tool_use_* の欄) / `"tool_call_result"`
    /// (tool_use_id + text、失敗は error) で流し、ターン実行器が通常経路と同じ
    /// tool_use / tool_result のカードに写す
    pub kind: String,
    /// Present when `kind == "delta"`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Present when `kind == "error"`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// `error` を表示言語で描き直す手がかり (#135)。定型のエラーにだけ付く
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_i18n: Option<Value>,
    /// Tool use call id (Anthropic `toolu_...`, OpenAI `call_...`).
    /// Present when `kind == "tool_use"`. Frontend echoes this back as
    /// `tool_result.tool_use_id` to close the round-trip.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_use_id: Option<String>,
    /// Capability id (= tool name) requested by the AI.
    /// Present when `kind == "tool_use"`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_use_name: Option<String>,
    /// Parsed JSON object passed as the tool input.
    /// Present when `kind == "tool_use"`. Empty object if AI omitted args.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_use_input: Option<serde_json::Value>,
    /// provider が返した token 使用量 (`kind == "usage"`。同じラウンドで複数回
    /// 来うる: 入力が先、出力は累積)。返さない provider では来ない
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<crate::ai_budget::TokenUsage>,
    /// `kind == "confirm_request"` (手元の CLI からの許可要求、#1104)。ターンの
    /// `confirm_request` と同じ形でデバイスの確認ダイアログに写す
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirm_request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirm_items: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at_ms: Option<u64>,
}

/// ストリームのイベントの届け先。Tauri 側は `nd:ai-chat-event` へ emit する実装を渡す。
/// この service は Tauri を知らない (#1106)。
pub trait AiChatSink: Send + Sync + 'static {
    fn emit(&self, event: AiChatEvent);
}
const ANTHROPIC_VERSION: &str = "2023-06-01";
/// Time allowed to establish the TCP+TLS connection.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// Per-read idle timeout for the SSE body. Unlike a total timeout this does NOT
/// kill a healthy long generation — it only fires when no bytes arrive for this
/// long, so a silently-dropped mid-stream connection is still bounded.
const READ_TIMEOUT: Duration = Duration::from_secs(120);
/// リクエストが指定できるアイドルタイムアウトの範囲。フロント側の設定
/// (`AI_READ_TIMEOUT_MIN_SECONDS` / `MAX`) と同じ幅。範囲外は既定に落とす。
const MIN_READ_TIMEOUT_MS: u64 = 10_000;
const MAX_READ_TIMEOUT_MS: u64 = 3_600_000;
const DEFAULT_MAX_TOKENS: u32 = 4096;
/// Hard cap on the total bytes (system + all message contents) sent in one
/// chat request. Prevents accidental paste-of-a-huge-file and runaway costs.
const MAX_REQUEST_BYTES: usize = 256 * 1024;
/// 透過リトライ (#646 §A) の最大再送回数。early-drop (UI に何も emit する前の
/// network/stream エラー) のときだけ同一 body を再送する。一度でも delta /
/// tool_use / error を emit した後は再送しない — 重複表示と、tool_use 再 emit
/// による write capability の二重実行 (#646 §C) を防ぐため。
const MAX_TRANSPARENT_RETRIES: u32 = 2;

/// 1 attempt の失敗。`retryable` は network/timeout/reset 系 (送信時 or
/// stream 中の chunk エラー) のみ true。HTTP status エラーは terminal
/// (4xx は再送しても同じ結果、429/5xx はユーザー側の再試行導線に委ねる)。
struct AttemptError {
    message: String,
    /// 表示言語で描き直す手がかり (#135)。定型のエラーにだけ付く
    i18n: Option<Value>,
    retryable: bool,
    /// 失敗の種別 (#1321)。送信時の reqwest のエラーにだけ付く
    kind: Option<ErrorKind>,
}

/// 失敗の種別 (#1321)。HEARTBEAT が「到達不能 (待機)」「応答待ちの時間切れ」「宛先の検査で
/// 拒まれた (設定の誤り)」を見分けるために運ぶ。`retryable` (再送判定) とは別で、
/// 受信途中の切断や HTTP の失敗には付かない
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    /// 何も受け取る前の接続の失敗 (接続拒否 / 名前解決の失敗 / 接続確立の時間切れ)
    Transport,
    /// 応答待ちの時間切れ (ヘッダーが届く前も含む)
    Timeout,
    /// 名前解決の結果が内部アドレスで resolver が拒んだ (設定の誤り)
    Blocked,
}

impl ErrorKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Transport => "transport",
            Self::Timeout => "timeout",
            Self::Blocked => "blocked",
        }
    }
}

impl AttemptError {
    fn localized(t: notecore::i18n::Text) -> Self {
        Self {
            message: t.text,
            i18n: Some(t.i18n),
            retryable: false,
            kind: None,
        }
    }
    /// 受信途中 (`bytes_stream()` の chunk) の失敗。切断は種別無し (予算を消費済みの失敗として
    /// 数える) だが、応答待ちの時間切れだけは `timeout` を立てる (状態行の一文のため、#1321)
    fn stream_failed(e: reqwest::Error) -> Self {
        Self {
            message: describe_stream_error(&e),
            i18n: None,
            retryable: true,
            kind: e.is_timeout().then_some(ErrorKind::Timeout),
        }
    }
    /// 送信 (`send()`) の失敗。reqwest の種別を見て `kind` を立てる (#1321)。判定順は
    /// resolver の拒否 → `is_connect()` → `is_timeout()` (接続確立の時間切れは connect と
    /// timeout の両方が true になり、到達不能側が正しい)
    fn send_failed(e: reqwest::Error) -> Self {
        let kind = if notecore::ssrf::blocked_address_in(&e).is_some() {
            Some(ErrorKind::Blocked)
        } else if e.is_connect() {
            Some(ErrorKind::Transport)
        } else if e.is_timeout() {
            Some(ErrorKind::Timeout)
        } else {
            None
        };
        Self {
            message: describe_send_error(&e),
            i18n: None,
            // 宛先の検査で拒まれたものは再送しても同じ
            retryable: kind != Some(ErrorKind::Blocked),
            kind,
        }
    }
}

/// 1 ラウンドの失敗。`message` は英語の正本文 (定型でないエラーはプロバイダー等の
/// 文そのまま)、`i18n` はデバイスが表示言語で描き直す手がかり (#135)、`kind` は
/// 送信時の失敗の種別 (#1321、無ければ None)
#[derive(Debug, Clone, PartialEq)]
pub struct RoundError {
    pub message: String,
    pub i18n: Option<Value>,
    pub kind: Option<ErrorKind>,
}

impl RoundError {
    /// 表示言語で組み直すときに param として渡す値 (手がかりがあればそれ、無ければ文)
    pub fn as_param(&self) -> Value {
        self.i18n
            .clone()
            .unwrap_or_else(|| Value::String(self.message.clone()))
    }
}

impl From<String> for RoundError {
    fn from(message: String) -> Self {
        Self {
            message,
            i18n: None,
            kind: None,
        }
    }
}

impl From<AttemptError> for RoundError {
    fn from(e: AttemptError) -> Self {
        Self {
            message: e.message,
            i18n: e.i18n,
            kind: e.kind,
        }
    }
}

impl std::fmt::Display for RoundError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

/// Equal jitter backoff (#640 §E と同方針): sleep ∈ [base/2, base]、
/// base = 500ms * 2^(attempt-1)。floor があるので即時失敗 (RST 等) でも
/// hot-retry バーストにならない。
fn backoff_bounds_ms(attempt: u32) -> (u64, u64) {
    let base = 500u64 << (attempt - 1);
    (base / 2, base)
}

async fn backoff_sleep(attempt: u32) {
    use rand::Rng as _;
    let (lo, hi) = backoff_bounds_ms(attempt);
    let ms = rand::rng().random_range(lo..=hi);
    tokio::time::sleep(Duration::from_millis(ms)).await;
}

/// AI ストリーミング専用 HTTP クライアント。
///
/// 共有 `reqwest::Client` (lib.rs の `shared_http`) を使うと、HTTP/2 の
/// RST_STREAM や connection pool の半閉じ接続再利用が原因で
/// "error decoding response body" / "os error 103" になるケースが発生する
/// (大きい tool_result を AI が処理した後の長いレスポンス中に多い)。それを避けるため:
///
/// - `http1_only()` で HTTP/2 を無効化 (SSE は HTTP/1.1 chunked が安定)
/// - `pool_max_idle_per_host(0)` で idle 接続を保持しない。AI は低頻度なので毎回
///   新規接続のコストは無視でき、モバイルで NAT が切った半閉じ接続を次リクエストで
///   掴む事故 (#508 の os error 103 の一因) を防げる
/// - total timeout は持たない。代わりに `connect_timeout` (接続確立) と
///   `read_timeout` (チャンク間 idle) を使う。total timeout だと健全な長文生成が
///   180s で問答無用に切られていた (#508 の「長文応答で切れる」直因)。read_timeout
///   は無音が続いたときだけ発火するので長文生成自体は切らない
///
/// `read_timeout` は `ClientBuilder` にしか無く request 単位で変えられないので、
/// 秒数ごとに Client を作って使い回す。実際に現れる値は設定に入れた 1〜2 種で、
/// `reqwest::Client` の clone は内部 Arc の複製で安い。
static STREAMING_CLIENTS: OnceLock<Mutex<HashMap<u64, reqwest::Client>>> = OnceLock::new();

/// 鍵は JS 側が渡す任意の readTimeoutMs なので実質無限。使い回しの利益は
/// 接続プールだけで小さい (pool_max_idle_per_host(0) なので実質ゼロ) ため、
/// 溢れたら全部捨てて作り直す (#1098)
const STREAMING_CLIENT_CAP: usize = 8;

fn streaming_client(read_timeout: Duration) -> reqwest::Client {
    // ミリ秒のまま鍵にする。秒に丸めると 10_001ms と 10_999ms が同じ
    // クライアント (= 片方が意図しないタイムアウト) を共有してしまう
    let key = read_timeout.as_millis() as u64;
    // poisoned のまま諦めると AI が二度と繋がらなくなるので、中身を取り出して続行する
    let mut map = STREAMING_CLIENTS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if !map.contains_key(&key) && map.len() >= STREAMING_CLIENT_CAP {
        map.clear();
    }
    map.entry(key)
        .or_insert_with(|| {
            reqwest::Client::builder()
                .http1_only()
                .pool_max_idle_per_host(0)
                .connect_timeout(CONNECT_TIMEOUT)
                .read_timeout(read_timeout)
                .user_agent("notedeck-ai-streaming")
                // 名前解決の結果を接続前に検査する (#1315)。この client は長寿命なので
                // pin せず解決のたびに検証する (メディアプロキシと同じ `ValidatingResolver`)。
                // 環境変数のプロキシに流れると宛先をこちらで解決しなくなり検査が効かない
                // ので `no_proxy` (Vault の外向き fetch と同じ)
                .dns_resolver(Arc::new(notecore::ssrf::ValidatingResolver))
                .no_proxy()
                // redirect は追わない (#1160): ホストをまたぐ redirect で API キーと会話
                // ID が持ち越され、「宛先ホストで決める」が崩れる。3xx は明示エラーにする
                // ([`reject_redirect`])
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .expect("failed to build AI streaming client")
        })
        .clone()
}

/// リクエストが指定したアイドルタイムアウト。未指定 / 範囲外は既定値。
fn resolve_read_timeout(req: &AiChatRequest) -> Duration {
    match req.read_timeout_ms {
        Some(ms) if (MIN_READ_TIMEOUT_MS..=MAX_READ_TIMEOUT_MS).contains(&ms) => {
            Duration::from_millis(ms)
        }
        _ => READ_TIMEOUT,
    }
}

/// reqwest::Error の Display は短すぎて診断に使えない (例:
/// "error decoding response body" だけで原因不明)。`std::error::Error::source`
/// を辿って full chain を `⇐` 区切りで連結する。
/// 送信時の失敗 (接続拒否 / 名前解決 / 時間切れ)。原因の連鎖を `describe_stream_error` と
/// 同じ形で添える (reqwest の Display だけでは「error sending request」で原因が消える)
fn describe_send_error(e: &reqwest::Error) -> String {
    use std::fmt::Write as _;
    let mut details = format!("network error: {e}");
    let mut source: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(e);
    while let Some(s) = source {
        let _ = write!(details, " ⇐ {s}");
        source = s.source();
    }
    details
}

fn describe_stream_error(e: &reqwest::Error) -> String {
    use std::fmt::Write as _;
    let mut details = format!("stream error: {e}");
    let mut source: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(e);
    while let Some(s) = source {
        let _ = write!(details, " ⇐ {s}");
        source = s.source();
    }
    details
}

/// 宛先がプロバイダー固有の会話 ID ヘッダーを要求するなら、その (名前, 値) (#1160)。
/// ヘッダー名は宛先ホストで引き、値は接続 ID と会話の鍵から導出する。鍵を持たない
/// リクエスト (想定外の入口) は stream ID を鍵にして、ヘッダー無しの 400 にはしない。
fn affinity_header(req: &AiChatRequest, endpoint: &str) -> Option<(&'static str, String)> {
    let name = notecore::connection_templates::affinity_header_for(endpoint)?;
    let fallback;
    let key = match &req.affinity {
        Some(key) => key,
        None => {
            fallback = ConversationKey::Stream(req.stream_id.clone());
            &fallback
        }
    };
    Some((name, affinity_id(&req.connection_id, key)))
}

/// 3xx は追わない (#1160)。リダイレクト先のホストを含む明示エラーにする (301/302 は
/// POST が GET に化けるので元々動いておらず、307/308 で動いていた構成はこれで気付ける)。
fn reject_redirect(resp: &reqwest::Response, request_url: &str) -> Option<AttemptError> {
    if !resp.status().is_redirection() {
        return None;
    }
    let location = resp
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let host = reqwest::Url::parse(request_url)
        .ok()
        .and_then(|base| base.join(location).ok())
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_else(|| "?".to_string());
    Some(AttemptError::localized(notecore::i18n::text(
        "_native.ai.redirectNotFollowed",
        json!({ "status": resp.status().as_u16(), "host": host }),
    )))
}

/// リクエストの入力検証 (model / サイズ上限)。ターン実行器 (#1133) とも共有する。
pub fn validate_request(req: &AiChatRequest) -> Result<()> {
    if req.model.trim().is_empty() {
        return Err(NoteDeckError::InvalidInput("model is empty".into()));
    }
    let total_bytes: usize = req.messages.iter().map(|m| m.content.len()).sum::<usize>()
        + req.system.as_deref().map(str::len).unwrap_or(0);
    if total_bytes > MAX_REQUEST_BYTES {
        return Err(notecore::i18n::error(
            "INVALID_INPUT",
            "_native.ai.requestTooLarge",
            json!({ "size": total_bytes / 1024, "max": MAX_REQUEST_BYTES / 1024 }),
        ));
    }
    Ok(())
}

/// Vault 接続を解決した結果。endpoint / protocol はメタデータから、secret は
/// OS キーチェーンから。secret はこの Rust 側だけで展開しフロントには返さない。
#[derive(Clone)]
pub struct ResolvedConnection {
    pub protocol: notecore::vault::ConnectionProtocol,
    pub endpoint: String,
    pub api_key: String,
    /// この端末の中で動くサービス (#880)。OpenAI 互換の要求に usage を返す指定
    /// (`stream_options.include_usage`) を送るのはローカル接続だけ (#1321)
    pub local: bool,
}

impl std::fmt::Debug for ResolvedConnection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ResolvedConnection")
            .field("protocol", &self.protocol)
            .field("endpoint", &self.endpoint)
            .finish_non_exhaustive()
    }
}

/// 接続の URL を Vault の外向き fetch (`vault_fetch`) と同じ規則で検査する (#1315)。
/// scheme は http / https、host は SSRF の一次検査 (loopback / private / reserved TLD /
/// IP literal)、ポートはブラウザが繋がないものを拒む。許可ホストが設定されていれば
/// その中に居ることも求める (空なら接続の URL の host だけ、`Connection::allowed_hosts`
/// の規約どおり)。名前解決後の IP は [`streaming_client`] の resolver が接続のたびに検査する。
fn check_endpoint(base_url: &str, allowed_hosts: &[String]) -> Result<()> {
    let host = reqwest::Url::parse(base_url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_default();
    notecore::ssrf::validate_external_url(base_url).map_err(|reason| {
        notecore::i18n::error(
            "INVALID_INPUT",
            "_native.ai.endpointDenied",
            json!({ "host": host, "reason": reason }),
        )
    })?;
    if !allowed_hosts.is_empty() && !notecore::ssrf::host_in_allowed(&host, allowed_hosts) {
        return Err(notecore::i18n::error(
            "INVALID_INPUT",
            "_native.ai.hostNotAllowed",
            json!({ "host": host }),
        ));
    }
    Ok(())
}

/// ローカル接続 (この端末の中で動くサービス、#880) の宛先検査。保存時に正規化済みの
/// loopback の IP literal (ポート明示、自アプリのポート以外) だけを通す。許可ホストは
/// 見ない (宛先は URL の host:port そのもの)。名前解決は起きないので resolver も関与しない
fn check_local_endpoint(base_url: &str) -> Result<()> {
    let host = reqwest::Url::parse(base_url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_default();
    let reason = match notecore::ssrf::normalize_loopback_url(base_url) {
        Ok(Some(_)) => return Ok(()),
        Ok(None) => "a local connection must point at this device".to_string(),
        Err(reason) => reason,
    };
    Err(notecore::i18n::error(
        "INVALID_INPUT",
        "_native.ai.endpointDenied",
        json!({ "host": host, "reason": reason }),
    ))
}

/// AI プロバイダーの Vault 接続を解決する。
pub fn resolve_connection(app_dir: &Path, connection_id: &str) -> Result<ResolvedConnection> {
    let file = notecore::vault::connections_store::load(app_dir)
        .map_err(|e| NoteDeckError::InvalidInput(e.to_string()))?;
    let connection = file
        .connections
        .iter()
        .find(|c| c.id == connection_id)
        .ok_or_else(|| {
            notecore::i18n::error("INVALID_INPUT", "_native.ai.connectionNotFound", json!({}))
        })?
        .clone();
    let protocol = connection.protocol.ok_or_else(|| {
        notecore::i18n::error("INVALID_INPUT", "_native.ai.notAiProvider", json!({}))
    })?;
    // キーを開く前に宛先を検査する。内部アドレスや許可外のホストへは秘密を持ち出さない (#1315)。
    // ローカル接続 (#880) だけは loopback を、保存時に正規化された形に限って通す
    if connection.local {
        check_local_endpoint(&connection.base_url)?;
    } else {
        check_endpoint(&connection.base_url, &connection.allowed_hosts)?;
    }
    let api_key = {
        use notecore::vault::SecretBackend as _;
        match notecore::vault::KeychainBackend.load(connection_id, "primary") {
            Ok(Some(s)) => {
                use secrecy::ExposeSecret as _;
                s.expose_secret().to_string()
            }
            Ok(None) => String::new(),
            // ローカル接続 (#880) は secret 任意なので、キーチェーンが使えない環境
            // (secret service の無い Linux 等) でも止めない
            Err(e) if connection.local => {
                tracing::debug!("keychain unavailable for local connection {connection_id}: {e}");
                String::new()
            }
            Err(e) => return Err(NoteDeckError::InvalidInput(e.to_string())),
        }
    };
    // ローカル接続は認証なし (secret 無し) でよい (#880)。Ollama は認証ヘッダーを見ない
    if api_key.is_empty() && !connection.local {
        return Err(notecore::i18n::error(
            "AUTH_CREDENTIAL_MISSING",
            "_native.ai.apiKeyMissing",
            json!({ "name": connection.name }),
        ));
    }
    // 以後セッション / ログに平文で残らないよう覚える (#1164)
    crate::redact::register(crate::redact::Kind::Vault, &api_key);
    Ok(ResolvedConnection {
        protocol,
        endpoint: connection.base_url.clone(),
        api_key,
        local: connection.local,
    })
}

/// 1 ラウンド (1 リクエスト分の SSE) を走らせる。delta / tool_use は sink に
/// 流れ、done / error は戻り値で表す。透過リトライ込み。
pub async fn run_round(
    req: &AiChatRequest,
    conn: &ResolvedConnection,
    sink: &dyn AiChatSink,
) -> std::result::Result<(), RoundError> {
    match conn.protocol {
        notecore::vault::ConnectionProtocol::Anthropic => {
            run_anthropic(req, &conn.endpoint, &conn.api_key, sink).await
        }
        notecore::vault::ConnectionProtocol::OpenaiCompat => {
            run_openai_compat(req, &conn.endpoint, &conn.api_key, conn.local, sink).await
        }
    }
}

/// ストリーミングチャットを開始する。入力検証 → 接続解決 (Vault / 手元の CLI) →
/// ランナーを background task で起動し、ストリーム台帳に登録する。
/// 即座に返り、以後のイベントは `nd:ai-chat-event` に流れる。
pub async fn start_stream(
    sink: Arc<dyn AiChatSink>,
    app_dir: &Path,
    _client: reqwest::Client,
    mut req: AiChatRequest,
) -> Result<()> {
    // 手元の CLI (#1104): 呼び出しごとに専用の CLI を起動して 1 ターンだけ答えさせ、
    // 終わったら (中断でも) プロセスごと捨てる (#1463)。
    // 入力に他人の本文が入り、見ている人もいないので、本文だけを返させる: NoteDeck の
    // capability (MCP) は渡さず、作業ディレクトリは空、tool を使い始めたら打ち切る
    let harness = match crate::acp::harness_id(&req.connection_id) {
        Some(id) => {
            let custom = crate::ai_config::load_from_app_dir(app_dir).harnesses;
            let info = crate::acp::harness::find(&custom, id)
                .ok_or_else(|| NoteDeckError::InvalidInput(format!("unknown CLI harness: {id}")))?;
            // model は CLI 側が決める。呼び出し側の指定は使わない
            req.model = info.name.clone();
            req.session_id = None;
            Some(info)
        }
        None => None,
    };
    validate_request(&req)?;
    // 1 往復の経路は会話を持たない。呼び出しごとに新しい会話として見せる (#1160)
    req.affinity = Some(ConversationKey::Stream(req.stream_id.clone()));
    // 作業ディレクトリは呼び出しごとに別の空の場所にして、終わったら (中断でも) 消す。
    // 使い回すと、事前に許可された書込が打ち切りより先に済んだとき、次の呼び出しがそれを読める
    let single_shot_dir = harness.as_ref().map(|_| {
        let parent = crate::acp::single_shot_workspace(app_dir);
        remove_stale_dirs(&parent, STALE_SINGLE_SHOT_DIR);
        RemoveDirOnDrop(parent.join(uuid::Uuid::new_v4().to_string()))
    });
    let provider: Arc<dyn crate::ai_turn::ProviderRound> = match harness {
        Some(info) => Arc::new(crate::acp::AcpProvider {
            harness: info,
            // チャットの CLI とは別のプロセス: 作業ディレクトリが起動時から空になり、
            // provider が捨てられた時点で CLI も終わる (セッションを溜めない)
            registry: Arc::new(crate::acp::Registry::default()),
            // MCP も確認も無いので橋は使わない
            bridge: Arc::new(notecore::frontend_bridge::NoDeviceBridge),
            workspace: single_shot_dir
                .as_ref()
                .map(|d| d.0.clone())
                .unwrap_or_default(),
            persona_dir: crate::workspace::dir(app_dir),
            mcp_url: None,
            unattended: true,
        }),
        None => Arc::new(crate::ai_turn::VaultProvider(resolve_connection(
            app_dir,
            &req.connection_id,
        )?)),
    };

    let stream_id = req.stream_id.clone();
    let stream_id_for_task = stream_id.clone();

    let handle = tokio::spawn(async move {
        // CLI を先に捨ててから作業ディレクトリを消す (宣言の逆順に drop される)
        let _single_shot_dir = single_shot_dir;
        let provider = provider;
        match provider.run(&req, sink.as_ref()).await {
            Ok(()) => emit_done(sink.as_ref(), &stream_id_for_task),
            Err(e) => emit_error(sink.as_ref(), &stream_id_for_task, e),
        }
        deregister_stream(&stream_id_for_task);
    });

    register_stream(stream_id, handle);

    Ok(())
}

/// 1 往復の CLI の作業ディレクトリ (#1463)。捨てるときに中身ごと消す
struct RemoveDirOnDrop(std::path::PathBuf);

impl Drop for RemoveDirOnDrop {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// これより古い 1 往復の作業ディレクトリは持ち主がいない (CLI の 1 ターンの上限は 30 分)
const STALE_SINGLE_SHOT_DIR: Duration = Duration::from_secs(60 * 60);

/// 異常終了で消し損ねた作業ディレクトリを片付ける。並列の呼び出しが使っている最中の
/// ものを消さないよう、古いものだけ
fn remove_stale_dirs(parent: &Path, older_than: Duration) {
    let Ok(entries) = std::fs::read_dir(parent) else {
        return;
    };
    for entry in entries.flatten() {
        let age = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok());
        if age.is_some_and(|a| a >= older_than) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// 終了処理 (#1098): 進行中の全ストリームを中断する。
pub fn abort_all_streams() {
    let handles: Vec<JoinHandle<()>> = active_streams().drain().map(|(_, h)| h).collect();
    for h in handles {
        h.abort();
    }
}

/// 進行中ストリームを中断する。冪等 — 完了済み / 未登録なら no-op。
pub fn cancel_stream(stream_id: &str) {
    let handle = active_streams().remove(stream_id);
    if let Some(h) = handle {
        h.abort();
    }
}

fn emit_delta(sink: &dyn AiChatSink, stream_id: &str, text: String) {
    sink.emit(AiChatEvent {
        stream_id: stream_id.to_string(),
        kind: "delta".into(),
        text: Some(text),
        error_i18n: None,
        error: None,
        tool_use_id: None,
        tool_use_name: None,
        tool_use_input: None,
        usage: None,
        confirm_request_id: None,
        confirm_items: None,
        expires_at_ms: None,
    });
}

fn emit_usage(sink: &dyn AiChatSink, stream_id: &str, usage: crate::ai_budget::TokenUsage) {
    sink.emit(AiChatEvent {
        stream_id: stream_id.to_string(),
        kind: "usage".into(),
        text: None,
        error_i18n: None,
        error: None,
        tool_use_id: None,
        tool_use_name: None,
        tool_use_input: None,
        usage: Some(usage),
        confirm_request_id: None,
        confirm_items: None,
        expires_at_ms: None,
    });
}

fn emit_done(sink: &dyn AiChatSink, stream_id: &str) {
    sink.emit(AiChatEvent {
        stream_id: stream_id.to_string(),
        kind: "done".into(),
        text: None,
        error_i18n: None,
        error: None,
        tool_use_id: None,
        tool_use_name: None,
        tool_use_input: None,
        usage: None,
        confirm_request_id: None,
        confirm_items: None,
        expires_at_ms: None,
    });
}

fn emit_error(sink: &dyn AiChatSink, stream_id: &str, e: RoundError) {
    sink.emit(AiChatEvent {
        stream_id: stream_id.to_string(),
        kind: "error".into(),
        text: None,
        error: Some(e.message),
        error_i18n: e.i18n,
        tool_use_id: None,
        tool_use_name: None,
        tool_use_input: None,
        usage: None,
        confirm_request_id: None,
        confirm_items: None,
        expires_at_ms: None,
    });
}

fn emit_tool_use(
    sink: &dyn AiChatSink,
    stream_id: &str,
    id: String,
    name: String,
    input: serde_json::Value,
) {
    sink.emit(AiChatEvent {
        stream_id: stream_id.to_string(),
        kind: "tool_use".into(),
        text: None,
        error_i18n: None,
        error: None,
        tool_use_id: Some(id),
        tool_use_name: Some(name),
        tool_use_input: Some(input),
        usage: None,
        confirm_request_id: None,
        confirm_items: None,
        expires_at_ms: None,
    });
}

fn role_str(r: &AiChatRole) -> &'static str {
    match r {
        AiChatRole::System => "system",
        AiChatRole::User => "user",
        AiChatRole::Assistant => "assistant",
    }
}

/// AiChatMessage を Anthropic Messages API の 1 message に変換する。
///
/// - 通常 (text のみ): `{role, content: "..."}`
/// - tool_use を含む assistant: `{role: "assistant", content: [{type: "text", ...}, {type: "tool_use", id, name, input}]}`
/// - tool_result の user: `{role: "user", content: [{type: "tool_result", tool_use_id, content}]}`
fn anthropic_message(m: &AiChatMessage) -> serde_json::Value {
    use serde_json::json;

    if let Some(tool_use_id) = m.tool_use_id.as_deref() {
        let mut blocks: Vec<serde_json::Value> = Vec::new();
        if !m.content.is_empty() {
            blocks.push(json!({"type": "text", "text": m.content}));
        }
        blocks.push(json!({
            "type": "tool_use",
            "id": tool_use_id,
            "name": m.tool_use_name.as_deref().unwrap_or(""),
            "input": m
                .tool_use_input
                .clone()
                .unwrap_or_else(|| json!({})),
        }));
        return json!({"role": role_str(&m.role), "content": blocks});
    }
    if let Some(tool_use_id) = m.tool_result_for.as_deref() {
        return json!({
            "role": role_str(&m.role),
            "content": [{
                "type": "tool_result",
                "tool_use_id": tool_use_id,
                "content": m.content,
            }]
        });
    }
    json!({"role": role_str(&m.role), "content": m.content})
}

/// AiChatMessage を OpenAI Chat Completions API の 1 message に変換する。
///
/// - 通常 (text のみ): `{role, content: "..."}`
/// - tool_use を含む assistant: `{role: "assistant", content: <text or null>, tool_calls: [{id, type: "function", function: {name, arguments: <stringified JSON>}}]}`
/// - tool_result: `{role: "tool", tool_call_id, content: "..."}`
fn openai_message(m: &AiChatMessage) -> serde_json::Value {
    use serde_json::json;

    if let Some(tool_use_id) = m.tool_use_id.as_deref() {
        let arguments = serde_json::to_string(m.tool_use_input.as_ref().unwrap_or(&json!({})))
            .unwrap_or_else(|_| "{}".to_string());
        let content_value = if m.content.is_empty() {
            serde_json::Value::Null
        } else {
            json!(m.content)
        };
        return json!({
            "role": "assistant",
            "content": content_value,
            "tool_calls": [{
                "id": tool_use_id,
                "type": "function",
                "function": {
                    "name": m.tool_use_name.as_deref().unwrap_or(""),
                    "arguments": arguments,
                }
            }]
        });
    }
    if let Some(tool_call_id) = m.tool_result_for.as_deref() {
        return json!({
            "role": "tool",
            "tool_call_id": tool_call_id,
            "content": m.content,
        });
    }
    json!({"role": role_str(&m.role), "content": m.content})
}

fn parse_sse_blocks(buf: &mut String) -> Vec<String> {
    let mut blocks = Vec::new();
    while let Some(pos) = buf.find("\n\n") {
        blocks.push(buf[..pos].to_string());
        buf.drain(..pos + 2);
    }
    blocks
}

// --- Anthropic Messages API ---

async fn run_anthropic(
    req: &AiChatRequest,
    endpoint: &str,
    api_key: &str,
    sink: &dyn AiChatSink,
) -> std::result::Result<(), RoundError> {
    let mut has_emitted = false;
    let mut attempt: u32 = 0;
    loop {
        match run_anthropic_attempt(req, endpoint, api_key, sink, &mut has_emitted).await {
            Ok(()) => return Ok(()),
            Err(e) => {
                if has_emitted || !e.retryable || attempt >= MAX_TRANSPARENT_RETRIES {
                    return Err(e.into());
                }
                attempt += 1;
                tracing::warn!(
                    attempt,
                    "ai stream early-drop, transparent retry: {}",
                    e.message
                );
                backoff_sleep(attempt).await;
            }
        }
    }
}

async fn run_anthropic_attempt(
    req: &AiChatRequest,
    endpoint: &str,
    api_key: &str,
    sink: &dyn AiChatSink,
    has_emitted: &mut bool,
) -> std::result::Result<(), AttemptError> {
    let url = format!("{}/v1/messages", endpoint.trim_end_matches('/'));
    let body = anthropic_body(req);

    let mut request = streaming_client(resolve_read_timeout(req))
        .post(&url)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .header("content-type", "application/json");
    // 認証なしのローカル接続 (#880) では空の x-api-key を送らない (OpenAI 互換側と同じ)
    if !api_key.is_empty() {
        request = request.header("x-api-key", api_key);
    }
    if let Some((name, value)) = affinity_header(req, endpoint) {
        request = request.header(name, value);
    }
    let resp = request
        .json(&body)
        .send()
        .await
        .map_err(AttemptError::send_failed)?;

    if let Some(e) = reject_redirect(&resp, &url) {
        return Err(e);
    }
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let text = resp.text().await.unwrap_or_default();
        return Err(AttemptError::localized(format_http_error(status, &text)));
    }

    let mut stream = resp.bytes_stream();
    let mut buf = String::new();
    // 失敗した attempt の組み立て途中 tool_use はここで捨てられる (再 attempt は
    // fresh な builder で始まる) ので、incomplete な tool_use_id が確定することはない。
    let mut tool_builder: Option<AnthropicToolUseBuilder> = None;
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(AttemptError::stream_failed)?;
        buf.push_str(&String::from_utf8_lossy(&bytes));
        for block in parse_sse_blocks(&mut buf) {
            handle_anthropic_block(&block, sink, &req.stream_id, &mut tool_builder, has_emitted);
        }
    }
    Ok(())
}

/// Anthropic tool_use の SSE ストリームを assembling する一時状態。
/// content_block_start で `{id, name}` を取り、input_json_delta を
/// 連結し、content_block_stop で完成した tool_use イベントを emit する。
struct AnthropicToolUseBuilder {
    id: String,
    name: String,
    input_json_buf: String,
}

fn handle_anthropic_block(
    block: &str,
    sink: &dyn AiChatSink,
    stream_id: &str,
    tool_builder: &mut Option<AnthropicToolUseBuilder>,
    has_emitted: &mut bool,
) {
    let mut data: Option<&str> = None;
    for line in block.lines() {
        if let Some(rest) = line.strip_prefix("data:") {
            data = Some(rest.trim());
        }
    }
    let Some(data) = data else { return };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(data) else {
        return;
    };
    let Some(t) = value.get("type").and_then(|v| v.as_str()) else {
        return;
    };
    match t {
        "content_block_start" => {
            let cb = value.get("content_block");
            let block_type = cb.and_then(|c| c.get("type")).and_then(|v| v.as_str());
            if block_type == Some("tool_use") {
                let id = cb
                    .and_then(|c| c.get("id"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let name = cb
                    .and_then(|c| c.get("name"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                *tool_builder = Some(AnthropicToolUseBuilder {
                    id,
                    name,
                    input_json_buf: String::new(),
                });
            }
        }
        "content_block_delta" => {
            let delta_type = value.pointer("/delta/type").and_then(|v| v.as_str());
            if delta_type == Some("text_delta") {
                if let Some(text) = value.pointer("/delta/text").and_then(|v| v.as_str()) {
                    *has_emitted = true;
                    emit_delta(sink, stream_id, text.to_string());
                }
            } else if delta_type == Some("input_json_delta") {
                if let Some(b) = tool_builder.as_mut() {
                    if let Some(partial) = value
                        .pointer("/delta/partial_json")
                        .and_then(|v| v.as_str())
                    {
                        b.input_json_buf.push_str(partial);
                    }
                }
            }
        }
        "content_block_stop" => {
            if let Some(b) = tool_builder.take() {
                let input = if b.input_json_buf.is_empty() {
                    serde_json::json!({})
                } else {
                    serde_json::from_str::<serde_json::Value>(&b.input_json_buf)
                        .unwrap_or_else(|_| serde_json::json!({}))
                };
                *has_emitted = true;
                emit_tool_use(sink, stream_id, b.id, b.name, input);
            }
        }
        "error" => {
            if let Some(msg) = value.pointer("/error/message").and_then(|v| v.as_str()) {
                // SSE error イベントも UI に届く = このターンは透過リトライ不可
                *has_emitted = true;
                emit_error(sink, stream_id, format!("Anthropic: {msg}").into());
            }
        }
        // usage: message_start に入力、message_delta に累積出力 (#1133 予算)
        "message_start" => {
            if let Some(n) = value
                .pointer("/message/usage/input_tokens")
                .and_then(|v| v.as_u64())
            {
                emit_usage(
                    sink,
                    stream_id,
                    crate::ai_budget::TokenUsage {
                        input_tokens: n,
                        output_tokens: 0,
                        estimated: false,
                    },
                );
            }
        }
        "message_delta" => {
            if let Some(n) = value
                .pointer("/usage/output_tokens")
                .and_then(|v| v.as_u64())
            {
                emit_usage(
                    sink,
                    stream_id,
                    crate::ai_budget::TokenUsage {
                        input_tokens: 0,
                        output_tokens: n,
                        estimated: false,
                    },
                );
            }
        }
        _ => {}
    }
}

/// Anthropic Messages API のリクエスト body。並列 tool_use は許す
/// (ターン実行器が 1 ラウンドの複数 tool_use を全部実行する、#1133)。
fn anthropic_body(req: &AiChatRequest) -> serde_json::Value {
    use serde_json::json;

    let messages: Vec<serde_json::Value> = req
        .messages
        .iter()
        .filter(|m| !matches!(m.role, AiChatRole::System))
        .map(anthropic_message)
        .collect();

    let mut body = json!({
        "model": req.model,
        "max_tokens": req.max_tokens.unwrap_or(DEFAULT_MAX_TOKENS),
        "messages": messages,
        "stream": true,
    });
    if let Some(sys) = req.system.as_deref().filter(|s| !s.is_empty()) {
        body["system"] = json!(sys);
    }
    if let Some(tools) = req.tools.as_ref() {
        if !is_empty_array(tools) {
            body["tools"] = tools.clone();
        }
    }
    body
}

/// OpenAI Chat Completions 互換のリクエスト body。
/// OpenAI 互換の要求本文。`include_usage` はローカル接続 (#880) だけ true: usage を
/// 最終チャンクに載せる指定 (`stream_options.include_usage`) は厳格な互換サーバーが
/// 拒むので非ローカルには送らず、Ollama 等のローカルには送って切り詰めの検知に使う (#1321)
fn openai_body(req: &AiChatRequest, include_usage: bool) -> serde_json::Value {
    use serde_json::json;

    let mut messages: Vec<serde_json::Value> = Vec::new();
    if let Some(sys) = req.system.as_deref().filter(|s| !s.is_empty()) {
        messages.push(json!({"role": "system", "content": sys}));
    }
    for m in &req.messages {
        messages.push(openai_message(m));
    }
    let mut body = json!({
        "model": req.model,
        "messages": messages,
        "stream": true,
    });
    if include_usage {
        body["stream_options"] = json!({ "include_usage": true });
    }
    if let Some(mt) = req.max_tokens {
        body["max_tokens"] = json!(mt);
    }
    if let Some(tools) = req.tools.as_ref() {
        if !is_empty_array(tools) {
            body["tools"] = tools.clone();
        }
    }
    body
}

fn is_empty_array(v: &serde_json::Value) -> bool {
    v.as_array().map(|a| a.is_empty()).unwrap_or(false)
}

// --- OpenAI Chat Completions (and OpenAI-compatible) ---

async fn run_openai_compat(
    req: &AiChatRequest,
    endpoint: &str,
    api_key: &str,
    local: bool,
    sink: &dyn AiChatSink,
) -> std::result::Result<(), RoundError> {
    let mut has_emitted = false;
    let mut attempt: u32 = 0;
    loop {
        match run_openai_compat_attempt(req, endpoint, api_key, local, sink, &mut has_emitted).await
        {
            Ok(()) => return Ok(()),
            Err(e) => {
                if has_emitted || !e.retryable || attempt >= MAX_TRANSPARENT_RETRIES {
                    return Err(e.into());
                }
                attempt += 1;
                tracing::warn!(
                    attempt,
                    "ai stream early-drop, transparent retry: {}",
                    e.message
                );
                backoff_sleep(attempt).await;
            }
        }
    }
}

async fn run_openai_compat_attempt(
    req: &AiChatRequest,
    endpoint: &str,
    api_key: &str,
    local: bool,
    sink: &dyn AiChatSink,
    has_emitted: &mut bool,
) -> std::result::Result<(), AttemptError> {
    let url = format!("{}/chat/completions", endpoint.trim_end_matches('/'));
    let body = openai_body(req, local);

    let mut request = streaming_client(resolve_read_timeout(req))
        .post(&url)
        .header("content-type", "application/json")
        .json(&body);
    if !api_key.is_empty() {
        request = request.header("authorization", format!("Bearer {api_key}"));
    }
    if let Some((name, value)) = affinity_header(req, endpoint) {
        request = request.header(name, value);
    }
    let resp = request.send().await.map_err(AttemptError::send_failed)?;

    if let Some(e) = reject_redirect(&resp, &url) {
        return Err(e);
    }
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let text = resp.text().await.unwrap_or_default();
        return Err(AttemptError::localized(format_http_error(status, &text)));
    }

    let mut stream = resp.bytes_stream();
    let mut buf = String::new();
    // OpenAI は同 message 内で複数 tool_calls を index 別に送ってくるので
    // index ごとの builder を Vec で持つ。今回は単一前提で実装するが、
    // Vec のままにしておくと将来複数対応への拡張が容易。
    let mut tool_builders: Vec<OpenAiToolCallBuilder> = Vec::new();
    'outer: while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(AttemptError::stream_failed)?;
        buf.push_str(&String::from_utf8_lossy(&bytes));
        for block in parse_sse_blocks(&mut buf) {
            for line in block.lines() {
                let Some(data) = line.strip_prefix("data:") else {
                    continue;
                };
                let data = data.trim();
                if data == "[DONE]" {
                    break 'outer;
                }
                let Ok(value) = serde_json::from_str::<serde_json::Value>(data) else {
                    continue;
                };
                if let Some(text) = value
                    .pointer("/choices/0/delta/content")
                    .and_then(|v| v.as_str())
                {
                    *has_emitted = true;
                    emit_delta(sink, &req.stream_id, text.to_string());
                }
                accumulate_openai_tool_calls(&value, &mut tool_builders);
                if let Some(u) = value.get("usage").filter(|u| u.is_object()) {
                    emit_usage(
                        sink,
                        &req.stream_id,
                        crate::ai_budget::TokenUsage {
                            input_tokens: u
                                .get("prompt_tokens")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0),
                            output_tokens: u
                                .get("completion_tokens")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0),
                            estimated: false,
                        },
                    );
                }
                if let Some(reason) = value
                    .pointer("/choices/0/finish_reason")
                    .and_then(|v| v.as_str())
                {
                    if reason == "tool_calls" {
                        flush_openai_tool_calls(
                            sink,
                            &req.stream_id,
                            &mut tool_builders,
                            has_emitted,
                        );
                    }
                }
            }
        }
    }
    // Stream が `[DONE]` で打ち切られた場合 / finish_reason が来なかった
    // ケースに備えて、残っている builder があれば flush する。
    flush_openai_tool_calls(sink, &req.stream_id, &mut tool_builders, has_emitted);
    Ok(())
}

/// OpenAI Chat Completions の tool_calls を index ごとに assembling する
/// 一時状態。最初のチャンクで `id` と `function.name` が来て、その後
/// `function.arguments` が partial で連結される。
struct OpenAiToolCallBuilder {
    id: String,
    name: String,
    args_json_buf: String,
}

fn accumulate_openai_tool_calls(
    value: &serde_json::Value,
    builders: &mut Vec<OpenAiToolCallBuilder>,
) {
    let Some(tool_calls) = value
        .pointer("/choices/0/delta/tool_calls")
        .and_then(|v| v.as_array())
    else {
        return;
    };
    for tc in tool_calls {
        let index = tc.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
        // 必要に応じて Vec を拡張 (穴は空 builder で埋める)
        while builders.len() <= index {
            builders.push(OpenAiToolCallBuilder {
                id: String::new(),
                name: String::new(),
                args_json_buf: String::new(),
            });
        }
        let b = &mut builders[index];
        if let Some(id) = tc.get("id").and_then(|v| v.as_str()) {
            if !id.is_empty() {
                b.id = id.to_string();
            }
        }
        if let Some(name) = tc.pointer("/function/name").and_then(|v| v.as_str()) {
            if !name.is_empty() {
                b.name = name.to_string();
            }
        }
        if let Some(args) = tc.pointer("/function/arguments").and_then(|v| v.as_str()) {
            b.args_json_buf.push_str(args);
        }
    }
}

fn flush_openai_tool_calls(
    sink: &dyn AiChatSink,
    stream_id: &str,
    builders: &mut Vec<OpenAiToolCallBuilder>,
    has_emitted: &mut bool,
) {
    for b in builders.drain(..) {
        if b.id.is_empty() && b.name.is_empty() {
            continue;
        }
        let input = if b.args_json_buf.is_empty() {
            serde_json::json!({})
        } else {
            serde_json::from_str::<serde_json::Value>(&b.args_json_buf)
                .unwrap_or_else(|_| serde_json::json!({}))
        };
        *has_emitted = true;
        emit_tool_use(sink, stream_id, b.id, b.name, input);
    }
}

fn format_http_error(status: u16, body: &str) -> notecore::i18n::Text {
    let snippet: String = crate::redact::text(body).chars().take(300).collect();
    let detail = if snippet.trim().is_empty() {
        String::new()
    } else {
        format!(": {snippet}")
    };
    let params = json!({ "status": status, "detail": detail });
    // 401 はキーそのものが通っていない。403 はキーは通っていて権限・課金
    // 状態が理由 (クレジット不足・キーの ACL・地域制限など) なので、対処が
    // まったく別物になる。プロバイダーが返した理由もそのまま見せる。
    let key = match status {
        401 => "_native.ai.httpUnauthorized",
        403 => "_native.ai.httpForbidden",
        429 => "_native.ai.rateLimited",
        500..=599 => "_native.ai.serverError",
        _ => {
            return notecore::i18n::Text {
                text: format!("HTTP {status}{detail}"),
                i18n: Value::Null,
            }
        }
    };
    notecore::i18n::text(key, params)
}

#[cfg(test)]
fn streaming_client_count() -> usize {
    STREAMING_CLIENTS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .len()
}

#[cfg(test)]
mod tests {
    #[test]
    fn streaming_clients_are_bounded() {
        for ms in 0..(super::STREAMING_CLIENT_CAP as u64 * 3) {
            super::streaming_client(std::time::Duration::from_millis(10_000 + ms));
        }
        assert!(super::streaming_client_count() <= super::STREAMING_CLIENT_CAP);
    }

    use super::*;
    use serde_json::json;

    /// 接続の URL が Vault の fetch と同じ SSRF 検査と許可ホストの照合を通る (#1315)
    #[test]
    fn check_endpoint_accepts_public_host_in_allowed_hosts() {
        assert!(check_endpoint("https://api.example.com/v1", &["api.example.com".into()]).is_ok());
    }

    #[test]
    fn check_endpoint_treats_empty_allowed_hosts_as_base_host_only() {
        assert!(check_endpoint("https://api.example.com", &[]).is_ok());
    }

    #[test]
    fn check_endpoint_rejects_loopback_and_private_hosts_with_reason() {
        for url in [
            "http://localhost:11434",
            "http://127.0.0.1:11434",
            "http://10.0.0.5",
            "http://[::1]",
        ] {
            let err = check_endpoint(url, &[]).expect_err(url);
            assert_eq!(
                err.i18n()
                    .and_then(|v| v.get("key"))
                    .and_then(Value::as_str),
                Some("_native.ai.endpointDenied"),
                "{url}"
            );
        }
    }

    #[test]
    fn check_endpoint_rejects_bad_port_and_non_http_scheme() {
        assert!(check_endpoint("https://api.example.com:25", &[]).is_err());
        assert!(check_endpoint("ftp://api.example.com", &[]).is_err());
    }

    #[test]
    fn check_endpoint_rejects_host_outside_allowed_hosts_and_names_it() {
        let err = check_endpoint("https://api.example.com", &["other.example".into()])
            .expect_err("must fail");
        assert_eq!(
            err.i18n()
                .and_then(|v| v.get("key"))
                .and_then(Value::as_str),
            Some("_native.ai.hostNotAllowed")
        );
        assert!(err.to_string().contains("api.example.com"), "{err}");
    }

    /// ローカル接続 (#880) は正規化済みの loopback だけを通し、公開ホストや自アプリの
    /// ポートは拒む。文言は同じ endpointDenied (host と理由つき)
    #[test]
    fn check_local_endpoint_accepts_only_normalized_loopback_targets() {
        assert!(check_local_endpoint("http://127.0.0.1:11434/v1").is_ok());
        assert!(check_local_endpoint("http://[::1]:11434").is_ok());
        for url in [
            "https://api.example.com/v1",
            "http://127.0.0.1:19820/v1",
            "http://127.0.0.1/v1",
        ] {
            let err = check_local_endpoint(url).expect_err(url);
            assert_eq!(
                err.i18n()
                    .and_then(|v| v.get("key"))
                    .and_then(Value::as_str),
                Some("_native.ai.endpointDenied"),
                "{url}"
            );
        }
    }

    #[test]
    fn check_endpoint_matches_allowed_hosts_case_insensitively() {
        assert!(check_endpoint("https://API.Example.com", &["api.example.com".into()]).is_ok());
    }

    fn text_message(role: AiChatRole, content: &str) -> AiChatMessage {
        AiChatMessage {
            role,
            content: content.into(),
            tool_use_id: None,
            tool_use_name: None,
            tool_use_input: None,
            tool_result_for: None,
        }
    }

    #[test]
    fn anthropic_message_text_only() {
        let m = text_message(AiChatRole::User, "hello");
        assert_eq!(
            anthropic_message(&m),
            json!({"role": "user", "content": "hello"}),
        );
    }

    #[test]
    fn anthropic_message_assistant_with_tool_use_only() {
        let m = AiChatMessage {
            role: AiChatRole::Assistant,
            content: String::new(),
            tool_use_id: Some("toolu_1".into()),
            tool_use_name: Some("time.now".into()),
            tool_use_input: Some(json!({})),
            tool_result_for: None,
        };
        assert_eq!(
            anthropic_message(&m),
            json!({
                "role": "assistant",
                "content": [
                    {"type": "tool_use", "id": "toolu_1", "name": "time.now", "input": {}}
                ]
            }),
        );
    }

    #[test]
    fn anthropic_message_assistant_with_text_and_tool_use() {
        let m = AiChatMessage {
            role: AiChatRole::Assistant,
            content: "Let me check.".into(),
            tool_use_id: Some("toolu_2".into()),
            tool_use_name: Some("time.now".into()),
            tool_use_input: Some(json!({})),
            tool_result_for: None,
        };
        let v = anthropic_message(&m);
        let blocks = v.get("content").and_then(|c| c.as_array()).unwrap();
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0]["type"], "text");
        assert_eq!(blocks[0]["text"], "Let me check.");
        assert_eq!(blocks[1]["type"], "tool_use");
        assert_eq!(blocks[1]["id"], "toolu_2");
    }

    #[test]
    fn anthropic_message_tool_result() {
        let m = AiChatMessage {
            role: AiChatRole::User,
            content: "2026-05-01T00:00:00Z".into(),
            tool_use_id: None,
            tool_use_name: None,
            tool_use_input: None,
            tool_result_for: Some("toolu_1".into()),
        };
        assert_eq!(
            anthropic_message(&m),
            json!({
                "role": "user",
                "content": [{
                    "type": "tool_result",
                    "tool_use_id": "toolu_1",
                    "content": "2026-05-01T00:00:00Z",
                }]
            }),
        );
    }

    #[test]
    fn openai_message_text_only() {
        let m = text_message(AiChatRole::Assistant, "hi");
        assert_eq!(
            openai_message(&m),
            json!({"role": "assistant", "content": "hi"}),
        );
    }

    #[test]
    fn openai_message_assistant_with_tool_use() {
        let m = AiChatMessage {
            role: AiChatRole::Assistant,
            content: String::new(),
            tool_use_id: Some("call_1".into()),
            tool_use_name: Some("notes.post".into()),
            tool_use_input: Some(json!({"text": "hi", "visibility": "public"})),
            tool_result_for: None,
        };
        let v = openai_message(&m);
        assert_eq!(v["role"], "assistant");
        assert!(v["content"].is_null());
        let calls = v.get("tool_calls").and_then(|c| c.as_array()).unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0]["id"], "call_1");
        assert_eq!(calls[0]["type"], "function");
        assert_eq!(calls[0]["function"]["name"], "notes.post");
        // arguments は string として serialized されている
        let args_str = calls[0]["function"]["arguments"].as_str().unwrap();
        let args: serde_json::Value = serde_json::from_str(args_str).unwrap();
        assert_eq!(args, json!({"text": "hi", "visibility": "public"}));
    }

    #[test]
    fn openai_message_assistant_with_text_and_tool_use() {
        let m = AiChatMessage {
            role: AiChatRole::Assistant,
            content: "Calling tool".into(),
            tool_use_id: Some("call_2".into()),
            tool_use_name: Some("time.now".into()),
            tool_use_input: Some(json!({})),
            tool_result_for: None,
        };
        let v = openai_message(&m);
        assert_eq!(v["content"], "Calling tool");
    }

    #[test]
    fn openai_message_tool_result_uses_tool_role() {
        let m = AiChatMessage {
            role: AiChatRole::User, // OpenAI 形式では role を 'tool' に上書きする
            content: "result text".into(),
            tool_use_id: None,
            tool_use_name: None,
            tool_use_input: None,
            tool_result_for: Some("call_1".into()),
        };
        assert_eq!(
            openai_message(&m),
            json!({
                "role": "tool",
                "tool_call_id": "call_1",
                "content": "result text",
            }),
        );
    }

    #[test]
    fn backoff_bounds_are_equal_jitter_with_floor() {
        // attempt 1: base 500ms → [250, 500]、attempt 2: base 1000ms → [500, 1000]。
        // floor (base/2) があるので 0 秒近傍の hot-retry バーストにならない。
        assert_eq!(backoff_bounds_ms(1), (250, 500));
        assert_eq!(backoff_bounds_ms(2), (500, 1000));
    }

    #[test]
    fn format_http_error_separates_401_from_403() {
        // 401 は「キーが違う」、403 は「キーは通っているが権限・課金が問題」。
        // 対処が別物なので同じ文言に丸めない。
        let unauthorized = format_http_error(401, r#"{"error":"Incorrect API key"}"#);
        let forbidden = format_http_error(403, r#"{"error":"Your team has no credits"}"#);
        assert!(unauthorized.text.contains("Invalid API key"));
        assert!(!forbidden.text.contains("Invalid API key"));
        assert_eq!(unauthorized.i18n["key"], "_native.ai.httpUnauthorized");
        assert_eq!(forbidden.i18n["key"], "_native.ai.httpForbidden");
    }

    #[test]
    fn format_http_error_shows_provider_reason_for_auth_errors() {
        // プロバイダーが返した理由を捨てない (クレジット不足を「キーが無効」と
        // 誤読させない)。
        let msg = format_http_error(403, r#"{"error":"Your team has no credits"}"#);
        assert!(msg.text.contains("Your team has no credits"));
    }

    #[test]
    fn format_http_error_redacts_secrets_echoed_in_body() {
        let msg = format_http_error(
            401,
            r#"{"error":"bad key sk-ant-abcdefghijklmnopqrstuvwxyz0123"}"#,
        );
        assert!(msg.text.contains("[redacted:key]"));
        assert!(!msg.text.contains("sk-ant-"));
        assert!(!msg.i18n.to_string().contains("sk-ant-"));
    }

    #[test]
    fn format_http_error_omits_empty_body() {
        // ボディが空のときに ": " だけがぶら下がらない。
        assert_eq!(
            format_http_error(401, "").text,
            "Invalid API key (HTTP 401)"
        );
        let hint = format_http_error(401, "").i18n;
        assert_eq!(
            notecore::i18n::render("ja-JP", "_native.ai.httpUnauthorized", &hint["params"]),
            "API キーが無効です (HTTP 401)"
        );
    }

    fn request_with_tools(tools: Option<serde_json::Value>) -> AiChatRequest {
        AiChatRequest {
            stream_id: "s".into(),
            connection_id: "c".into(),
            model: "m".into(),
            messages: vec![text_message(AiChatRole::User, "hi")],
            system: None,
            max_tokens: None,
            read_timeout_ms: None,
            tools,
            session_id: None,
            affinity: None,
        }
    }

    #[test]
    fn anthropic_body_passes_tools_and_allows_parallel_tool_use() {
        // 並列 tool_use はターン実行器が全部実行するので API 側で止めない (#1133)
        let tools = json!([{"name": "notes.create", "input_schema": {"type": "object"}}]);
        let body = anthropic_body(&request_with_tools(Some(tools.clone())));
        assert_eq!(body["tools"], tools);
        assert!(body.get("tool_choice").is_none());
    }

    #[test]
    fn anthropic_body_omits_tool_choice_without_tools() {
        // tools 無しで tool_choice を送ると API がエラーを返す
        for tools in [None, Some(json!([]))] {
            let body = anthropic_body(&request_with_tools(tools));
            assert!(body.get("tools").is_none());
            assert!(body.get("tool_choice").is_none());
        }
    }

    #[test]
    fn openai_body_passes_tools_and_allows_parallel_tool_calls() {
        let tools = json!([{"type": "function", "function": {"name": "notes.create"}}]);
        let body = openai_body(&request_with_tools(Some(tools.clone())), false);
        assert_eq!(body["tools"], tools);
        assert!(body.get("parallel_tool_calls").is_none());
    }

    #[test]
    fn openai_body_omits_tools_when_empty() {
        for tools in [None, Some(json!([]))] {
            let body = openai_body(&request_with_tools(tools), false);
            assert!(body.get("tools").is_none());
        }
    }

    #[test]
    fn ai_chat_message_deserialize_backward_compat() {
        // 既存 frontend が tool_* フィールドを送らないケースで deserialize できる
        let json = r#"{"role":"user","content":"hi"}"#;
        let m: AiChatMessage = serde_json::from_str(json).unwrap();
        assert!(matches!(m.role, AiChatRole::User));
        assert_eq!(m.content, "hi");
        assert!(m.tool_use_id.is_none());
        assert!(m.tool_use_name.is_none());
        assert!(m.tool_use_input.is_none());
        assert!(m.tool_result_for.is_none());
    }

    // --- 会話アフィニティ ID (#1160) ---

    fn opencode_request(stream_id: &str, affinity: Option<ConversationKey>) -> AiChatRequest {
        let mut req = request_with_tools(None);
        req.stream_id = stream_id.into();
        req.connection_id = "conn-1".into();
        req.affinity = affinity;
        req
    }

    #[test]
    fn opencode_destinations_get_the_session_header_derived_from_the_conversation() {
        let key = ConversationKey::Session("20261001120000".into());
        let (name, value) = affinity_header(
            &opencode_request("t1:0", Some(key.clone())),
            "https://opencode.ai/zen/go/v1",
        )
        .expect("header");
        assert_eq!(name, "x-opencode-session");
        assert_eq!(value, affinity_id("conn-1", &key));
        assert!(!value.contains("20261001120000"));
        assert!(uuid::Uuid::parse_str(&value).is_ok());

        // 同じ session の別ターン / 別 round は同じ値、別 session・別接続は違う値
        let (_, again) = affinity_header(
            &opencode_request("t2:3", Some(key.clone())),
            "https://opencode.ai/zen/v1",
        )
        .unwrap();
        assert_eq!(again, value);
        let (_, other_session) = affinity_header(
            &opencode_request("t1:0", Some(ConversationKey::Session("other".into()))),
            "https://opencode.ai/zen/go/v1",
        )
        .unwrap();
        assert_ne!(other_session, value);
        let mut other_conn = opencode_request("t1:0", Some(key));
        other_conn.connection_id = "conn-2".into();
        let (_, other_conn_value) =
            affinity_header(&other_conn, "https://opencode.ai/zen/go/v1").unwrap();
        assert_ne!(other_conn_value, value);
    }

    #[test]
    fn requests_without_a_conversation_key_fall_back_to_the_stream_id() {
        let (_, a) = affinity_header(
            &opencode_request("stream-a", None),
            "https://opencode.ai/zen/go/v1",
        )
        .unwrap();
        let (_, b) = affinity_header(
            &opencode_request("stream-b", None),
            "https://opencode.ai/zen/go/v1",
        )
        .unwrap();
        assert_ne!(a, b);
        assert_eq!(
            a,
            affinity_id("conn-1", &ConversationKey::Stream("stream-a".into()))
        );
    }

    #[test]
    fn other_hosts_get_no_affinity_header() {
        let key = Some(ConversationKey::Session("s".into()));
        for endpoint in [
            "https://api.openai.com/v1",
            "https://api.anthropic.com",
            "https://notopencode.ai/zen/go/v1",
            "https://opencode.ai.example/zen/go/v1",
            "https://api.opencode.ai/zen/go/v1",
            "not a url",
        ] {
            assert!(
                affinity_header(&opencode_request("t", key.clone()), endpoint).is_none(),
                "{endpoint}"
            );
        }
    }

    #[test]
    fn start_stream_entry_keys_every_call_separately() {
        // 1 往復の経路は呼び出しごとに新しい会話 (OpenClaw の CLI と同じ割り切り)
        let mut req = opencode_request("stream-x", Some(ConversationKey::Heartbeat));
        req.affinity = Some(ConversationKey::Stream(req.stream_id.clone()));
        assert_eq!(
            req.affinity,
            Some(ConversationKey::Stream("stream-x".into()))
        );
    }

    #[test]
    fn stale_single_shot_dirs_are_removed_and_fresh_ones_kept() {
        let dir = tempfile::tempdir().unwrap();
        let left = dir.path().join("left-by-a-crash");
        std::fs::create_dir_all(left.join("sub")).unwrap();
        // 使用中 (新しい) のものは残す
        remove_stale_dirs(dir.path(), Duration::from_secs(3600));
        assert!(left.is_dir());
        remove_stale_dirs(dir.path(), Duration::ZERO);
        assert!(!left.exists());
        // 親が無くても落ちない
        remove_stale_dirs(&dir.path().join("missing"), Duration::ZERO);
    }

    #[tokio::test]
    async fn start_stream_resolves_a_cli_harness_before_looking_at_the_model() {
        // 手元の CLI は model を持たない (空で届く)。「model is empty」にしない (#1463)
        struct Nop;
        impl AiChatSink for Nop {
            fn emit(&self, _event: AiChatEvent) {}
        }
        let dir = tempfile::tempdir().unwrap();
        let mut req = opencode_request("s", None);
        req.connection_id = "harness:no-such-cli".into();
        req.model = String::new();
        let err = start_stream(Arc::new(Nop), dir.path(), reqwest::Client::new(), req)
            .await
            .expect_err("unknown harness");
        assert!(err.to_string().contains("unknown CLI harness"), "{err}");
    }

    #[test]
    fn affinity_is_not_part_of_the_wire_format() {
        // フロント / 外部から指定できない: serialize に出ず、deserialize は無視する
        let req = opencode_request("s", Some(ConversationKey::Heartbeat));
        let json = serde_json::to_value(&req).unwrap();
        assert!(json.get("affinity").is_none());
        let back: AiChatRequest = serde_json::from_value(json!({
            "stream_id": "s", "connection_id": "c", "model": "m", "messages": [],
            "system": null, "max_tokens": null, "read_timeout_ms": null, "tools": null,
            "affinity": {"Heartbeat": null}
        }))
        .unwrap();
        assert_eq!(back.affinity, None);
    }

    /// 1 接続だけ受けて固定の応答を返し、受け取ったリクエスト行とヘッダーを返す
    async fn one_shot_server(response: &'static str) -> (String, tokio::task::JoinHandle<String>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = Vec::new();
            let mut chunk = [0u8; 1024];
            loop {
                let n = sock.read(&mut chunk).await.unwrap();
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
            sock.write_all(response.as_bytes()).await.unwrap();
            sock.shutdown().await.ok();
            String::from_utf8_lossy(&buf).to_string()
        });
        (format!("http://{addr}"), handle)
    }

    /// 認証なしのローカル接続 (#880): 空のキーでは x-api-key を送らない
    #[tokio::test]
    async fn anthropic_requests_without_a_key_carry_no_api_key_header() {
        let (endpoint, server) = one_shot_server(
            "HTTP/1.1 307 Temporary Redirect\r\nLocation: https://other.example/v1/messages\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        )
        .await;
        struct Nop;
        impl AiChatSink for Nop {
            fn emit(&self, _event: AiChatEvent) {}
        }
        let req = opencode_request("s", None);
        let _ = run_anthropic(&req, &endpoint, "", &Nop).await;
        let received = server.await.unwrap().to_ascii_lowercase();
        assert!(received.starts_with("post /v1/messages"), "{received}");
        assert!(!received.contains("x-api-key"), "{received}");
        assert!(received.contains("anthropic-version"), "{received}");
    }

    #[tokio::test]
    async fn redirects_are_not_followed_and_name_the_destination_host() {
        let (endpoint, server) = one_shot_server(
            "HTTP/1.1 307 Temporary Redirect\r\nLocation: https://other.example/v1/chat/completions\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        )
        .await;
        struct Nop;
        impl AiChatSink for Nop {
            fn emit(&self, _event: AiChatEvent) {}
        }
        let req = opencode_request("s", None);
        let err = run_openai_compat(&req, &endpoint, "key", false, &Nop)
            .await
            .expect_err("redirect must fail");
        // 3xx は HTTP の応答が返った失敗なので種別は付かない
        assert_eq!(err.kind, None);
        assert!(err.message.contains("other.example"), "{}", err.message);
        assert!(err.message.contains("307"), "{}", err.message);
        assert_eq!(
            err.i18n
                .as_ref()
                .and_then(|v| v.get("key"))
                .and_then(Value::as_str),
            Some("_native.ai.redirectNotFollowed")
        );
        let received = server.await.unwrap();
        assert!(received.starts_with("POST /chat/completions"), "{received}");
        // 宛先は opencode.ai ではないので会話 ID のヘッダーは付かない
        assert!(!received.to_ascii_lowercase().contains("x-opencode-session"));
    }

    #[test]
    fn openai_body_requests_usage_only_for_local_connections() {
        // ローカル接続 (#880) だけ stream_options.include_usage を送る (#1321)。非ローカルは
        // 厳格な互換サーバーが拒むので送らない
        let local = openai_body(&request_with_tools(None), true);
        assert_eq!(local["stream_options"]["include_usage"], json!(true));
        let remote = openai_body(&request_with_tools(None), false);
        assert!(remote.get("stream_options").is_none(), "{remote}");
    }

    #[tokio::test]
    async fn connection_refused_is_reported_as_transport() {
        // 誰も listen していないポートへ送る → 何も受け取る前の接続の失敗 = transport (#1321)。
        // 再送は従来どおり (数秒で終わる)
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        struct Nop;
        impl AiChatSink for Nop {
            fn emit(&self, _event: AiChatEvent) {}
        }
        let req = opencode_request("s", None);
        let err = run_openai_compat(&req, &format!("http://127.0.0.1:{port}/v1"), "", true, &Nop)
            .await
            .expect_err("nobody listens");
        assert_eq!(err.kind, Some(ErrorKind::Transport), "{}", err.message);
        assert!(err.message.starts_with("network error:"), "{}", err.message);
    }

    #[tokio::test]
    async fn header_wait_timeout_is_reported_as_timeout_not_transport() {
        // 接続は受け付けるが何も返さない相手 (ローカルの CPU 推論がモデル読込中、など)。
        // 接続は確立しているので到達不能ではなく、応答待ちの時間切れ = timeout (#1321)
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hold = tokio::spawn(async move {
            let (sock, _) = listener.accept().await.unwrap();
            tokio::time::sleep(Duration::from_secs(5)).await;
            drop(sock);
        });
        let client = reqwest::Client::builder()
            .timeout(Duration::from_millis(200))
            .build()
            .unwrap();
        let err = client
            .post(format!("http://{addr}/v1/chat/completions"))
            .send()
            .await
            .expect_err("must time out");
        let attempt = AttemptError::send_failed(err);
        assert_eq!(
            attempt.kind,
            Some(ErrorKind::Timeout),
            "{}",
            attempt.message
        );
        assert!(attempt.retryable);
        hold.abort();
    }

    #[tokio::test]
    async fn mid_stream_disconnect_carries_no_kind() {
        // ヘッダーは返したが本文の途中で切れた: 受信途中の切断は種別無し (数える失敗、#1321)
        let (endpoint, server) = one_shot_server(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 1000\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n",
        )
        .await;
        struct Nop;
        impl AiChatSink for Nop {
            fn emit(&self, _event: AiChatEvent) {}
        }
        let req = opencode_request("s", None);
        let err = run_openai_compat(&req, &endpoint, "key", false, &Nop)
            .await
            .expect_err("body is shorter than Content-Length");
        assert_eq!(err.kind, None, "{}", err.message);
        assert!(err.message.starts_with("stream error:"), "{}", err.message);
        server.await.unwrap();
    }
}
