use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use tauri::{AppHandle, Listener, Manager};

use notecore::frontend_bridge::{ArchiveSearchRequest, BridgeFuture, FrontendBridge};

/// Bridges HTTP API requests to the frontend (Pinia stores) via Tauri events.
///
/// Flow:
///   HTTP handler → query_frontend() → emit "nd:query-request"
///   → Frontend handles & emits "nd:query-response-{id}"
///   → query_frontend() receives via oneshot channel → HTTP response
///
/// タイムアウトは呼び出し側が決める (既定 5 秒は `core::frontend_bridge::query`)。
pub async fn query_frontend_with_timeout(
    app: &AppHandle,
    query_type: &str,
    params: Value,
    timeout: Duration,
) -> Result<Value, String> {
    // 答える窓は 1 つ (#1131)。窓ごとに値が違う問いと確認を出し得る問いは見ている窓、
    // 他は代表窓。デッキ窓が無ければ待たずに返す
    let roles = app.state::<crate::commands::WindowRoleState>();
    let Some(to) = roles.query_target(query_type) else {
        return Err("No deck window to answer the query".to_string());
    };

    let id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = tokio::sync::oneshot::channel::<Value>();
    let tx = Mutex::new(Some(tx));

    let response_event = format!("nd:query-response-{id}");
    let listener = app.once(response_event, move |event| {
        if let Some(tx) = tx.lock().unwrap().take() {
            let data = serde_json::from_str(event.payload()).unwrap_or(Value::Null);
            let _ = tx.send(data);
        }
    });

    {
        use tauri_specta::Event;
        crate::commands::QueryRequest {
            to,
            id: id.clone(),
            query_type: query_type.to_string(),
            params,
        }
        .emit(app)
        .map_err(|e| e.to_string())?;
    }

    // 答えを受け取らずに終わる (時間切れ、または待つ側の future が捨てられた = 呼び手の
    // 取り消し) ときは、窓に知らせて once リスナーを外す。確認待ちのダイアログが残って
    // 「失敗と返ったのに、後から承認すると反映される」になるのを防ぐ (#1188)
    let mut abandoned = Abandoned {
        app,
        id,
        listener,
        answered: false,
    };
    match tokio::time::timeout(timeout, rx).await {
        Ok(Ok(v)) => {
            abandoned.answered = true;
            Ok(v)
        }
        Ok(Err(_)) => Err("Channel closed".to_string()),
        Err(_) => Err("Query timed out".to_string()),
    }
}

struct Abandoned<'a> {
    app: &'a AppHandle,
    id: String,
    listener: tauri::EventId,
    answered: bool,
}

impl Drop for Abandoned<'_> {
    fn drop(&mut self) {
        if self.answered {
            return;
        }
        use tauri_specta::Event;
        self.app.unlisten(self.listener);
        let _ = crate::commands::QueryCancelled {
            id: std::mem::take(&mut self.id),
        }
        .emit(self.app);
    }
}

/// 手元の索引の検索を自分の Core で答える。in-process の notemaid は `TauriBridge` から、
/// 別プロセスの notemaid は中継の `archive/search` 問い合わせから、ここに届く
pub async fn answer_archive_search(
    app: &AppHandle,
    req: ArchiveSearchRequest,
) -> Result<Value, String> {
    let core = app.state::<crate::commands::AppState>();
    let notes = notecore::commands::timeline::search_archive(&core, req)
        .await
        .map_err(|e| e.to_string())?;
    serde_json::to_value(notes).map_err(|e| e.to_string())
}

/// 手元の CLI (#1104) に渡す外部アプリ用の永続トークンを発行する。権限ウィンドウで
/// 発行するものと同じ store なので、external principal の権限がそのまま効く
/// 手元の CLI (#1104) に渡す MCP 用トークン。種別 harness = ai.chat principal で解決 (#1188)
pub fn issue_harness_token(app: &AppHandle, name: &str) -> Result<Value, String> {
    let store = app.state::<Arc<notecore::api_tokens::ApiTokenStore>>();
    let (meta, token) = store
        .create(name, notecore::api_tokens::ApiTokenKind::Harness, None)
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "id": meta.id, "token": token }))
}

pub fn revoke_harness_token(app: &AppHandle, id: &str) -> Result<Value, String> {
    let store = app.state::<Arc<notecore::api_tokens::ApiTokenStore>>();
    store.revoke(id).map_err(|e| e.to_string())?;
    Ok(Value::Null)
}

/// [`FrontendBridge`] の Tauri 実装。HTTP サーバー (core) はこれを通して WebView と
/// managed state に届く (#1106)。
pub struct TauriBridge(pub AppHandle);

impl FrontendBridge for TauriBridge {
    fn query<'a>(
        &'a self,
        query_type: &'a str,
        params: Value,
        timeout: Duration,
    ) -> BridgeFuture<'a> {
        Box::pin(query_frontend_with_timeout(
            &self.0, query_type, params, timeout,
        ))
    }

    fn archive_search(&self, req: ArchiveSearchRequest) -> BridgeFuture<'_> {
        Box::pin(answer_archive_search(&self.0, req))
    }

    fn issue_harness_token(&self, name: String) -> BridgeFuture<'_> {
        Box::pin(async move { issue_harness_token(&self.0, &name) })
    }

    fn revoke_harness_token(&self, id: String) -> BridgeFuture<'_> {
        Box::pin(async move { revoke_harness_token(&self.0, &id) })
    }

    fn health_report(&self) -> BridgeFuture<'_> {
        Box::pin(async move {
            let app = &self.0;
            let app_state = app.state::<crate::commands::AppState>();
            let report = crate::commands::build_health_report(app, &app_state)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(&report).map_err(|e| e.to_string())
        })
    }
}
