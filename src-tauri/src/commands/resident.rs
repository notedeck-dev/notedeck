//! 「コア」の状態面と常駐トグル (#1106 案 B)。OS 統合 (ログイン時のタスク登録 / 子プロセス) なので
//! 手元側のコマンド。モバイルでは常駐の仕組みが無いので「使えない」を返す。

#[cfg(desktop)]
use tauri::Manager;

#[cfg(desktop)]
pub use crate::maid_launcher::ResidentStatus;

/// 常駐できない理由の種別。文は端末が辞書で引く (`_aiHeartbeatSection._keepRunningUnavailable`)
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
// デスクトップは Unsupported を作らず、モバイルは Unsupported しか作らない
#[allow(dead_code)]
pub enum ResidentUnavailable {
    /// Microsoft Store 版 (自分で自分を登録できない)
    StoreVersion,
    /// 同梱の sidecar が無い (開発時 / 未同梱のビルド)
    NoSidecar,
    /// sidecar の場所が起動のたびに変わる (AppImage のマウント先など)
    TemporaryPath,
    /// sidecar が Nix store にある (更新で場所が変わる)
    NixStore,
    /// この OS には常駐の仕組みが無い (モバイル)
    Unsupported,
    /// 分類できない失敗 (OS のエラーなど)。`reason` に詳細
    Other,
}

/// 常駐の切り替えに失敗した理由の種別。文は端末が辞書で引く (`_aiHeartbeatSection._keepRunningFailed`)
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
// モバイルは Unavailable しか作らない
#[cfg_attr(not(desktop), allow(dead_code))]
pub enum ResidentFailure {
    /// 常駐できない環境。`unavailable` に種別
    Unavailable,
    /// ログイン時タスクの登録 / 起動に失敗した (AI は子プロセスのまま動いている)
    RegisterFailed,
    /// 登録はできたが常駐が応答しなかった (登録を外して子プロセスに戻した)
    NoAnswer,
    /// ログイン時タスクの登録を外せなかった
    UnregisterFailed,
    /// 子プロセスを起動し直せなかった (AI のプロセスが居ない)
    ChildFailed,
    /// 分類できない失敗。`detail` を画面に添える
    Other,
}

/// `core_set_resident` の失敗。`detail` は英語のまま (開発者向け。画面に出すのは種別が
/// `other` のときだけ)
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ResidentError {
    pub kind: ResidentFailure,
    pub unavailable: Option<ResidentUnavailable>,
    pub detail: String,
}

impl ResidentError {
    #[cfg_attr(not(desktop), allow(dead_code))]
    pub fn new(kind: ResidentFailure, detail: impl Into<String>) -> Self {
        Self {
            kind,
            unavailable: None,
            detail: detail.into(),
        }
    }

    pub fn unavailable(unavailable: ResidentUnavailable, detail: impl Into<String>) -> Self {
        Self {
            kind: ResidentFailure::Unavailable,
            unavailable: Some(unavailable),
            detail: detail.into(),
        }
    }
}

#[cfg(not(desktop))]
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ResidentStatus {
    pub available: bool,
    pub unavailable: Option<ResidentUnavailable>,
    pub reason: Option<String>,
    pub sidecar: Option<String>,
    pub installed: bool,
    pub active: bool,
    pub detail: Option<String>,
}

// nd-command: local
#[tauri::command]
#[specta::specta]
pub async fn core_resident_status() -> ResidentStatus {
    #[cfg(desktop)]
    {
        tokio::task::spawn_blocking(crate::maid_launcher::resident_status)
            .await
            .unwrap_or_default()
    }
    #[cfg(not(desktop))]
    {
        ResidentStatus {
            available: false,
            unavailable: Some(ResidentUnavailable::Unsupported),
            reason: Some("resident notemaid is not available on this platform".into()),
            ..Default::default()
        }
    }
}

/// 「アプリを閉じても AI を動かす」を切り替え、新しい中継の状態を返す
// nd-command: local
#[tauri::command]
#[specta::specta]
pub async fn core_set_resident(
    app: tauri::AppHandle,
    enabled: bool,
) -> Result<crate::client_layer::ClientLayerState, ResidentError> {
    #[cfg(desktop)]
    {
        let state = app.state::<crate::commands::AppState>();
        let app_dir = state
            .app_dir()
            .map_err(|e| ResidentError::new(ResidentFailure::Other, e.to_string()))?;
        crate::maid_launcher::set_resident(app_dir, enabled).await?;
        Ok(crate::client_layer::state())
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, enabled);
        Err(ResidentError::unavailable(
            ResidentUnavailable::Unsupported,
            "resident notemaid is not available on this platform",
        ))
    }
}

/// 口座が変わったとき、別プロセスの notemaid に一覧を写し直す。このプロセスでも
/// トークンを秘匿化の既知の値に覚える (in-process で AI を回す経路、#1164)
// nd-command: local
#[tauri::command]
#[specta::specta]
pub async fn core_sync_accounts(
    app_state: tauri::State<'_, super::AppState>,
) -> Result<(), String> {
    if let Ok(list) = app_state.blocking(|db| db.load_accounts()).await {
        notemaid::redact::register_misskey_tokens(&list);
    }
    if let Some(relay) = crate::client_layer::relay() {
        relay.resync();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_toggle_failure_reaches_the_frontend_as_a_kind() {
        let e = ResidentError::new(ResidentFailure::NoAnswer, "nothing answered at /run/x.sock");
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({
                "kind": "noAnswer",
                "unavailable": null,
                "detail": "nothing answered at /run/x.sock",
            })
        );
    }

    #[test]
    fn an_unavailable_environment_keeps_its_own_kind() {
        let e = ResidentError::unavailable(ResidentUnavailable::NixStore, "in the Nix store");
        assert_eq!(e.kind, ResidentFailure::Unavailable);
        assert_eq!(serde_json::to_value(&e).unwrap()["unavailable"], "nixStore");
    }
}
