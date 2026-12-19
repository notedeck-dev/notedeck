use std::collections::{HashMap, HashSet};
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::multipart::{Form, Part};
use reqwest::Client;
use serde_json::{json, Value};

use crate::error::{AuthErrorKind, NoteDeckError};
use crate::models::{
    Antenna, AuthResult, Channel, ChatMessage, ChatRoomDetail, ChatRoomInvitation,
    ChatRoomMembership, ChatUser, Clip, CreateNoteParams, MutedWordsResult, Muting,
    NormalizedDriveFile, NormalizedNote, NormalizedNoteReaction, NormalizedNotification,
    NormalizedUser, NormalizedUserDetail, RawCreateNoteResponse, RawDriveFile, RawEmojisResponse,
    RawMiAuthResponse, RawNote, RawNoteReaction, RawNotification, RawUser, RawUserDetail,
    SearchOptions, ServerEmoji, TimelineKey, TimelineOptions, UserList,
};

/// Maximum response body size (50 MB) to prevent memory exhaustion from malicious servers.
const MAX_RESPONSE_BYTES: usize = 50 * 1024 * 1024;

/// Options for `search_users`.
#[derive(Default)]
pub struct SearchUsersOptions<'a> {
    pub query: Option<&'a str>,
    pub origin: Option<&'a str>,
    pub sort: Option<&'a str>,
    pub state: Option<&'a str>,
    pub limit: i64,
    pub offset: Option<i64>,
}

/// Apply sinceId/untilId pagination to a JSON params object.
fn apply_pagination(params: &mut Value, since_id: Option<&str>, until_id: Option<&str>) {
    if let Some(id) = since_id {
        params["sinceId"] = json!(id);
    }
    if let Some(id) = until_id {
        params["untilId"] = json!(id);
    }
}

/// Misskey ID (aid / aidx) の時刻部の基準時刻 (2000-01-01T00:00:00Z)。
const TIME2000_MS: i64 = 946_684_800_000;

/// epoch ミリ秒を Misskey ID の時刻部 (base36 8 桁) に変換する。
///
/// サーバーは sinceId/untilId を `idService.parse()` で createdAt に戻して
/// 比較するため、時刻部だけの ID でも日付フィルタとして機能する。
fn misskey_id_at(ms: i64) -> String {
    let mut n = (ms - TIME2000_MS).max(0) as u64;
    let mut s = String::new();
    while n > 0 {
        s.insert(0, char::from_digit((n % 36) as u32, 36).unwrap());
        n /= 36;
    }
    format!("{s:0>8}")
}

/// レート制限の再試行までの待ち時間 (ms)。本家は `Retry-After` を秒で付け、本文の
/// `error.info.resetMs` に絶対時刻 (epoch ms) を入れる (#1271)。ヘッダーを優先し、
/// 無ければ resetMs から残りを出す。どちらも無ければ None。
fn retry_after_ms(retry_after_header: Option<&str>, reset_ms: Option<u64>) -> Option<u64> {
    if let Some(secs) = retry_after_header.and_then(|v| v.trim().parse::<u64>().ok()) {
        return Some(secs.saturating_mul(1000));
    }
    let reset_ms = reset_ms?;
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_millis() as u64;
    Some(reset_ms.saturating_sub(now_ms))
}

pub struct MisskeyClient {
    /// 送信には直接使わない。[`MisskeyClient::http`] 経由で取る (門を通すため)
    client: Client,
    /// 送信の直前の検査。要求を出すたびに通す
    gate: std::sync::Arc<dyn crate::egress::EgressGate>,
    /// Override base URL for testing (e.g. "http://127.0.0.1:PORT").
    /// When set, requests use `{base_url}/api/{endpoint}` instead of `https://{host}/api/{endpoint}`.
    #[cfg(test)]
    base_url: Option<String>,
}

impl MisskeyClient {
    /// `gate` は送信の直前の検査。必ず渡す (検査が要らなければ `egress::AllowAll`)
    pub fn new(gate: std::sync::Arc<dyn crate::egress::EgressGate>) -> Result<Self, NoteDeckError> {
        Ok(Self {
            gate,
            client: Client::builder()
                .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
                .timeout(Duration::from_secs(30))
                .connect_timeout(Duration::from_secs(10))
                .pool_max_idle_per_host(4)
                .build()?,
            #[cfg(test)]
            base_url: None,
        })
    }

    /// 要求を出すための HTTP クライアント。取るたびに門を通す。送信はすべてここを経由する
    fn http(&self) -> Result<&Client, NoteDeckError> {
        self.gate.check()?;
        Ok(&self.client)
    }

    /// このクライアントの門 (ストリーミングの接続が同じ検査を通すため)
    pub fn gate(&self) -> &std::sync::Arc<dyn crate::egress::EgressGate> {
        &self.gate
    }

    #[cfg(test)]
    pub(crate) fn with_base_url(base_url: &str) -> Self {
        Self::with_base_url_and_gate(base_url, std::sync::Arc::new(crate::egress::AllowAll))
    }

    #[cfg(test)]
    pub(crate) fn with_base_url_and_gate(
        base_url: &str,
        gate: std::sync::Arc<dyn crate::egress::EgressGate>,
    ) -> Self {
        Self {
            gate,
            client: Client::new(),
            base_url: Some(base_url.to_string()),
        }
    }

    fn api_url(&self, host: &str, endpoint: &str) -> String {
        #[cfg(test)]
        if let Some(ref base) = self.base_url {
            return format!("{base}/api/{endpoint}");
        }
        let scheme = crate::insecure::http_scheme(host);
        format!("{scheme}://{host}/api/{endpoint}")
    }

    /// Read the response body with a streaming size limit to prevent DoS.
    /// Enforces the limit incrementally so chunked responses cannot bypass it.
    async fn read_body_limited(
        res: reqwest::Response,
        endpoint: &str,
    ) -> Result<String, NoteDeckError> {
        let content_len = res.content_length();
        if let Some(len) = content_len {
            if len > MAX_RESPONSE_BYTES as u64 {
                return Err(NoteDeckError::Api {
                    endpoint: endpoint.to_string(),
                    status: 0,
                    api_code: None,
                    message: "Response too large".to_string(),
                });
            }
        }
        let mut buf =
            Vec::with_capacity(content_len.unwrap_or(4096).min(MAX_RESPONSE_BYTES as u64) as usize);
        let mut stream = res.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(NoteDeckError::from)?;
            buf.extend_from_slice(&chunk);
            if buf.len() > MAX_RESPONSE_BYTES {
                return Err(NoteDeckError::Api {
                    endpoint: endpoint.to_string(),
                    status: 0,
                    api_code: None,
                    message: "Response too large".to_string(),
                });
            }
        }
        String::from_utf8(buf).map_err(|_| NoteDeckError::Api {
            endpoint: endpoint.to_string(),
            status: 0,
            api_code: None,
            message: "Invalid UTF-8 in response".to_string(),
        })
    }

    pub async fn request(
        &self,
        host: &str,
        token: &str,
        endpoint: &str,
        mut params: Value,
    ) -> Result<Value, NoteDeckError> {
        if let Some(obj) = params.as_object_mut() {
            if !token.is_empty() {
                obj.insert("i".to_string(), json!(token));
            }
        }

        let res = self
            .http()?
            .post(self.api_url(host, endpoint))
            .json(&params)
            .send()
            .await?;

        if !res.status().is_success() {
            let status = res.status().as_u16();
            // 本体を読む前に取る (読んだ後はヘッダーに触れない)
            let retry_after_header = res
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .map(String::from);
            let body = res.json::<Value>().await.ok();
            let api_code = body
                .as_ref()
                .and_then(|b| b.pointer("/error/code"))
                .and_then(|v| v.as_str())
                .map(String::from);
            // #1271: レート制限は一般の API エラーと分け、待ち時間を添える
            if status == 429 || api_code.as_deref() == Some("RATE_LIMIT_EXCEEDED") {
                let reset_ms = body
                    .as_ref()
                    .and_then(|b| b.pointer("/error/info/resetMs"))
                    .and_then(|v| v.as_u64());
                return Err(NoteDeckError::RateLimited {
                    endpoint: endpoint.to_string(),
                    retry_after_ms: retry_after_ms(retry_after_header.as_deref(), reset_ms),
                });
            }
            let detail = body
                .as_ref()
                .and_then(|b| b.pointer("/error/message"))
                .and_then(|v| v.as_str())
                .map(String::from);
            let message = match (&api_code, &detail) {
                (Some(c), Some(d)) => format!("{endpoint}: {c}: {d}"),
                (Some(c), None) => format!("{endpoint}: {c}"),
                (None, Some(d)) => format!("{endpoint}: {d}"),
                (None, None) => format!("{endpoint} ({status})"),
            };
            return Err(NoteDeckError::Api {
                endpoint: endpoint.to_string(),
                status,
                api_code,
                message,
            });
        }

        let text = Self::read_body_limited(res, endpoint).await?;
        if text.is_empty() {
            Ok(Value::Null)
        } else {
            serde_json::from_str(&text).map_err(NoteDeckError::from)
        }
    }

    /// タイムラインを取得する。endpoint と追加パラメータ (listId 等) は `key` から
    /// 導出する (`TimelineOptions.list_id` は境界アダプタ入力であり本 API は読まない)。
    /// 専用 API を持つ種別 (Favorites / Clip — `api_endpoint() == None`) は Err。
    pub async fn get_timeline(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        key: &TimelineKey,
        options: TimelineOptions,
    ) -> Result<Vec<NormalizedNote>, NoteDeckError> {
        let (endpoint, key_params) = key.api_endpoint().ok_or_else(|| {
            NoteDeckError::InvalidInput(format!(
                "timeline key '{key}' has no generic timeline endpoint"
            ))
        })?;
        let mut params = json!({ "limit": options.limit() });
        if let Value::Object(extra) = key_params {
            for (k, v) in extra {
                params[k] = v;
            }
        }
        apply_pagination(
            &mut params,
            options.since_id.as_deref(),
            options.until_id.as_deref(),
        );
        if let Some(ref f) = options.filters {
            if let Some(v) = f.with_renotes {
                params["withRenotes"] = json!(v);
            }
            if let Some(v) = f.with_replies {
                params["withReplies"] = json!(v);
            }
            if let Some(v) = f.with_files {
                params["withFiles"] = json!(v);
            }
            if let Some(v) = f.with_bots {
                params["withBots"] = json!(v);
                // Some forks use excludeBots (inverse semantics)
                params["excludeBots"] = json!(!v);
            }
            if let Some(v) = f.with_sensitive {
                params["withSensitive"] = json!(v);
                params["excludeNsfw"] = json!(!v);
            }
        }

        let data = self.request(host, token, &endpoint, params).await?;
        let raw: Vec<RawNote> = serde_json::from_value(data)?;
        Ok(raw
            .into_iter()
            .map(|n| n.normalize(account_id, host))
            .collect())
    }

    pub async fn get_user_lists(
        &self,
        host: &str,
        token: &str,
    ) -> Result<Vec<UserList>, NoteDeckError> {
        let data = self
            .request(host, token, "users/lists/list", json!({}))
            .await?;
        let lists: Vec<UserList> = serde_json::from_value(data)?;
        Ok(lists)
    }

    pub async fn get_antennas(
        &self,
        host: &str,
        token: &str,
    ) -> Result<Vec<Antenna>, NoteDeckError> {
        let data = self
            .request(host, token, "antennas/list", json!({}))
            .await?;
        let antennas: Vec<Antenna> = serde_json::from_value(data)?;
        Ok(antennas)
    }

    /// 単一アンテナの設定を取得する (antennas/show)。
    pub async fn get_antenna(
        &self,
        host: &str,
        token: &str,
        antenna_id: &str,
    ) -> Result<Antenna, NoteDeckError> {
        let data = self
            .request(
                host,
                token,
                "antennas/show",
                json!({ "antennaId": antenna_id }),
            )
            .await?;
        let antenna: Antenna = serde_json::from_value(data)?;
        Ok(antenna)
    }

    /// アンテナ設定を更新する (antennas/update)。
    /// 本家 API は全フィールドを要求するため、変更済みの `Antenna` をそのまま往復させる。
    pub async fn update_antenna(
        &self,
        host: &str,
        token: &str,
        antenna: &Antenna,
    ) -> Result<Antenna, NoteDeckError> {
        let body = json!({
            "antennaId": antenna.id,
            "name": antenna.name,
            "src": antenna.src,
            "userListId": antenna.user_list_id,
            "users": antenna.users,
            "keywords": antenna.keywords,
            "excludeKeywords": antenna.exclude_keywords,
            "caseSensitive": antenna.case_sensitive,
            "localOnly": antenna.local_only,
            "excludeBots": antenna.exclude_bots,
            "withReplies": antenna.with_replies,
            "withFile": antenna.with_file,
            "notify": antenna.notify,
        });
        let data = self.request(host, token, "antennas/update", body).await?;
        let updated: Antenna = serde_json::from_value(data)?;
        Ok(updated)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn get_antenna_notes(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        antenna_id: &str,
        limit: i64,
        since_id: Option<&str>,
        until_id: Option<&str>,
    ) -> Result<Vec<NormalizedNote>, NoteDeckError> {
        let mut params = json!({
            "antennaId": antenna_id,
            "limit": limit,
        });
        apply_pagination(&mut params, since_id, until_id);
        let data = self.request(host, token, "antennas/notes", params).await?;
        let raw: Vec<RawNote> = serde_json::from_value(data)?;
        Ok(raw
            .into_iter()
            .map(|n| n.normalize(account_id, host))
            .collect())
    }

    pub async fn get_favorites(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        limit: i64,
        since_id: Option<&str>,
        until_id: Option<&str>,
    ) -> Result<Vec<NormalizedNote>, NoteDeckError> {
        let mut params = json!({ "limit": limit });
        apply_pagination(&mut params, since_id, until_id);
        let data = self.request(host, token, "i/favorites", params).await?;
        // i/favorites returns [{ id, note: {...}, ... }]
        let items: Vec<Value> = serde_json::from_value(data)?;
        let mut notes = Vec::with_capacity(items.len());
        for mut item in items {
            let favorite_id = item.get("id").and_then(Value::as_str).map(str::to_string);
            if let Some(note_val) = item.get_mut("note").map(Value::take) {
                let raw: RawNote = serde_json::from_value(note_val)?;
                let mut note = raw.normalize(account_id, host);
                note.favorite_id = favorite_id;
                notes.push(note);
            }
        }
        Ok(notes)
    }

    pub async fn get_featured_notes(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        limit: i64,
    ) -> Result<Vec<NormalizedNote>, NoteDeckError> {
        let params = json!({ "limit": limit });
        let data = self.request(host, token, "notes/featured", params).await?;
        let raw: Vec<RawNote> = serde_json::from_value(data)?;
        Ok(raw
            .into_iter()
            .map(|n| n.normalize(account_id, host))
            .collect())
    }

    pub async fn get_clips(&self, host: &str, token: &str) -> Result<Vec<Clip>, NoteDeckError> {
        let data = self.request(host, token, "clips/list", json!({})).await?;
        let clips: Vec<Clip> = serde_json::from_value(data)?;
        Ok(clips)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn get_clip_notes(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        clip_id: &str,
        limit: i64,
        since_id: Option<&str>,
        until_id: Option<&str>,
    ) -> Result<Vec<NormalizedNote>, NoteDeckError> {
        let mut params = json!({
            "clipId": clip_id,
            "limit": limit,
        });
        apply_pagination(&mut params, since_id, until_id);
        let data = self.request(host, token, "clips/notes", params).await?;
        let raw: Vec<RawNote> = serde_json::from_value(data)?;
        Ok(raw
            .into_iter()
            .map(|n| n.normalize(account_id, host))
            .collect())
    }

    pub async fn get_channels(
        &self,
        host: &str,
        token: &str,
    ) -> Result<Vec<Channel>, NoteDeckError> {
        let search_fut = self.request(
            host,
            token,
            "channels/search",
            json!({"query": "", "limit": 100}),
        );
        let featured_fut = self.request(host, token, "channels/featured", json!({}));

        let (followed, favorites, owned, featured, search) = if token.is_empty() {
            let (fe, s) = tokio::join!(featured_fut, search_fut);
            (None, None, None, Some(fe), Some(s))
        } else {
            let (fo, fa, o, fe, s) = tokio::join!(
                self.request(host, token, "channels/followed", json!({"limit": 100})),
                self.request(host, token, "channels/my-favorites", json!({"limit": 100})),
                self.request(host, token, "channels/owned", json!({"limit": 100})),
                featured_fut,
                search_fut,
            );
            (Some(fo), Some(fa), Some(o), Some(fe), Some(s))
        };

        let mut seen = std::collections::HashSet::with_capacity(128);
        let mut channels = Vec::with_capacity(128);

        // User's own channels first, then public channels
        for data in [followed, favorites, owned, featured, search]
            .into_iter()
            .flatten()
            .flatten()
        {
            if let Ok(list) = serde_json::from_value::<Vec<Channel>>(data) {
                for ch in list {
                    if seen.insert(ch.id.clone()) {
                        channels.push(ch);
                    }
                }
            }
        }

        Ok(channels)
    }

    pub async fn search_channels(
        &self,
        host: &str,
        token: &str,
        query: &str,
    ) -> Result<Vec<Channel>, NoteDeckError> {
        let data = self
            .request(
                host,
                token,
                "channels/search",
                json!({"query": query, "limit": 100}),
            )
            .await?;
        let channels: Vec<Channel> = serde_json::from_value(data)?;
        Ok(channels)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn get_channel_notes(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        channel_id: &str,
        limit: i64,
        since_id: Option<&str>,
        until_id: Option<&str>,
    ) -> Result<Vec<NormalizedNote>, NoteDeckError> {
        let mut params = json!({
            "channelId": channel_id,
            "limit": limit,
        });
        apply_pagination(&mut params, since_id, until_id);
        let data = self
            .request(host, token, "channels/timeline", params)
            .await?;
        let raw: Vec<RawNote> = serde_json::from_value(data)?;
        Ok(raw
            .into_iter()
            .map(|n| n.normalize(account_id, host))
            .collect())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn get_mentions(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        limit: i64,
        since_id: Option<&str>,
        until_id: Option<&str>,
        visibility: Option<&str>,
    ) -> Result<Vec<NormalizedNote>, NoteDeckError> {
        let mut params = json!({ "limit": limit });
        apply_pagination(&mut params, since_id, until_id);
        if let Some(v) = visibility {
            params["visibility"] = json!(v);
        }
        let data = self.request(host, token, "notes/mentions", params).await?;
        let raw: Vec<RawNote> = serde_json::from_value(data)?;
        Ok(raw
            .into_iter()
            .map(|n| n.normalize(account_id, host))
            .collect())
    }

    pub async fn get_note(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        note_id: &str,
    ) -> Result<NormalizedNote, NoteDeckError> {
        let data = self
            .request(host, token, "notes/show", json!({ "noteId": note_id }))
            .await?;
        let raw: RawNote = serde_json::from_value(data)?;
        Ok(raw.normalize(account_id, host))
    }

    pub async fn create_note(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        params: CreateNoteParams,
    ) -> Result<NormalizedNote, NoteDeckError> {
        let mut body = json!({});
        if let Some(ref text) = params.text {
            body["text"] = json!(text);
        }
        if let Some(ref cw) = params.cw {
            body["cw"] = json!(cw);
        }
        if let Some(ref vis) = params.visibility {
            body["visibility"] = json!(vis);
        }
        if let Some(local_only) = params.local_only {
            body["localOnly"] = json!(local_only);
        }
        if let Some(ref flags) = params.mode_flags {
            for (key, value) in flags {
                // Only allow isNoteIn*Mode flags (e.g., isNoteInYamiMode)
                if key.starts_with("isNoteIn") && key.ends_with("Mode") && key.len() <= 30 {
                    body[key] = json!(value);
                }
            }
        }
        if let Some(ref id) = params.reply_id {
            body["replyId"] = json!(id);
        }
        if let Some(ref id) = params.renote_id {
            body["renoteId"] = json!(id);
        }
        if let Some(ref ids) = params.file_ids {
            body["fileIds"] = json!(ids);
        }
        if let Some(ref poll) = params.poll {
            body["poll"] = json!(poll);
        }
        if let Some(ref scheduled_at) = params.scheduled_at {
            body["scheduledAt"] = json!(scheduled_at);
        }

        let data = self.request(host, token, "notes/create", body).await?;
        let raw: RawCreateNoteResponse = serde_json::from_value(data)?;
        Ok(raw.created_note.normalize(account_id, host))
    }

    pub async fn create_reaction(
        &self,
        host: &str,
        token: &str,
        note_id: &str,
        reaction: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "notes/reactions/create",
            json!({ "noteId": note_id, "reaction": reaction }),
        )
        .await?;
        Ok(())
    }

    pub async fn delete_reaction(
        &self,
        host: &str,
        token: &str,
        note_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "notes/reactions/delete",
            json!({ "noteId": note_id }),
        )
        .await?;
        Ok(())
    }

    pub async fn vote_poll(
        &self,
        host: &str,
        token: &str,
        note_id: &str,
        choice: u32,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "notes/polls/vote",
            json!({ "noteId": note_id, "choice": choice }),
        )
        .await?;
        Ok(())
    }

    pub async fn get_note_reactions(
        &self,
        host: &str,
        token: &str,
        note_id: &str,
        reaction_type: Option<&str>,
        limit: u32,
        until_id: Option<&str>,
    ) -> Result<Vec<NormalizedNoteReaction>, NoteDeckError> {
        let mut params = json!({ "noteId": note_id, "limit": limit });
        if let Some(rt) = reaction_type {
            params["type"] = json!(rt);
        }
        if let Some(uid) = until_id {
            params["untilId"] = json!(uid);
        }
        let data = self.request(host, token, "notes/reactions", params).await?;
        let raw: Vec<RawNoteReaction> = serde_json::from_value(data)?;
        Ok(raw.into_iter().map(Into::into).collect())
    }

    pub async fn update_note(
        &self,
        host: &str,
        token: &str,
        note_id: &str,
        params: CreateNoteParams,
    ) -> Result<(), NoteDeckError> {
        let mut body = json!({ "noteId": note_id });
        if let Some(ref text) = params.text {
            body["text"] = json!(text);
        }
        if let Some(ref cw) = params.cw {
            body["cw"] = json!(cw);
        }
        if let Some(ref ids) = params.file_ids {
            body["fileIds"] = json!(ids);
        }
        self.request(host, token, "notes/update", body).await?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn upload_file(
        &self,
        host: &str,
        token: &str,
        file_name: &str,
        file_data: Vec<u8>,
        content_type: &str,
        is_sensitive: bool,
        folder_id: Option<&str>,
    ) -> Result<NormalizedDriveFile, NoteDeckError> {
        let file_part = Part::bytes(file_data)
            .file_name(file_name.to_string())
            .mime_str(content_type)
            .map_err(|e| NoteDeckError::Api {
                endpoint: "drive/files/create".to_string(),
                status: 0,
                api_code: None,
                message: e.to_string(),
            })?;

        let mut form = Form::new()
            .text("i", token.to_string())
            .text("isSensitive", is_sensitive.to_string())
            .part("file", file_part);
        if let Some(id) = folder_id {
            form = form.text("folderId", id.to_string());
        }

        let url = self.api_url(host, "drive/files/create");
        let resp = self.http()?.post(&url).multipart(form).send().await?;

        if !resp.status().is_success() {
            let status = resp.status().as_u16();
            let message = Self::read_body_limited(resp, "drive/files/create")
                .await
                .unwrap_or_default();
            return Err(NoteDeckError::Api {
                endpoint: "drive/files/create".to_string(),
                status,
                api_code: None,
                message,
            });
        }

        let text = Self::read_body_limited(resp, "drive/files/create").await?;
        let raw: RawDriveFile = serde_json::from_str(&text)?;
        Ok(NormalizedDriveFile::from(raw))
    }

    pub async fn create_favorite(
        &self,
        host: &str,
        token: &str,
        note_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "notes/favorites/create",
            json!({ "noteId": note_id }),
        )
        .await?;
        Ok(())
    }

    pub async fn delete_favorite(
        &self,
        host: &str,
        token: &str,
        note_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "notes/favorites/delete",
            json!({ "noteId": note_id }),
        )
        .await?;
        Ok(())
    }

    pub async fn delete_note(
        &self,
        host: &str,
        token: &str,
        note_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(host, token, "notes/delete", json!({ "noteId": note_id }))
            .await?;
        Ok(())
    }

    pub async fn get_user(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
    ) -> Result<NormalizedUser, NoteDeckError> {
        let data = self
            .request(host, token, "users/show", json!({ "userId": user_id }))
            .await?;
        let raw: RawUser = serde_json::from_value(data)?;
        Ok(raw.into())
    }

    pub async fn get_user_detail(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        user_id: &str,
    ) -> Result<NormalizedUserDetail, NoteDeckError> {
        let data = self
            .request(host, token, "users/show", json!({ "userId": user_id }))
            .await?;
        let raw: RawUserDetail = serde_json::from_value(data)?;
        Ok(raw.normalize(account_id, host))
    }

    pub async fn get_server_emojis(
        &self,
        host: &str,
        token: &str,
    ) -> Result<Vec<ServerEmoji>, NoteDeckError> {
        let data = self.request(host, token, "emojis", json!({})).await?;
        let raw: RawEmojisResponse = serde_json::from_value(data)?;
        Ok(raw.emojis.into_iter().map(ServerEmoji::from).collect())
    }

    pub async fn get_pinned_reactions(
        &self,
        host: &str,
        token: &str,
    ) -> Result<Vec<String>, NoteDeckError> {
        // New Misskey preferences: scope ['client', 'preferences', 'sync'], key 'default:emojiPalettes'
        // Format: [[scope, palettes], ...] where palettes is [{id, name, emojis}, ...]
        if let Ok(data) = self.request(
            host, token, "i/registry/get",
            json!({ "scope": ["client", "preferences", "sync"], "key": "default:emojiPalettes" }),
        ).await {
            if let Some(emojis) = Self::extract_reaction_palette(&data) {
                if !emojis.is_empty() {
                    return Ok(emojis);
                }
            }
        }

        Ok(vec![])
    }

    fn extract_reaction_palette(data: &Value) -> Option<Vec<String>> {
        let entries = data.as_array()?;
        let (_, palettes_val) = entries.first().and_then(|e| {
            let arr = e.as_array()?;
            Some((arr.first()?, arr.get(1)?))
        })?;
        let palettes = palettes_val.as_array()?;
        let first = palettes.first()?;
        let emojis = first.get("emojis")?.as_array()?;
        Some(
            emojis
                .iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect(),
        )
    }

    pub async fn get_user_notes(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        user_id: &str,
        options: TimelineOptions,
    ) -> Result<Vec<NormalizedNote>, NoteDeckError> {
        let mut params = json!({ "userId": user_id, "limit": options.limit() });
        apply_pagination(
            &mut params,
            options.since_id.as_deref(),
            options.until_id.as_deref(),
        );
        let data = self.request(host, token, "users/notes", params).await?;
        let raw: Vec<RawNote> = serde_json::from_value(data)?;
        Ok(raw
            .into_iter()
            .map(|n| n.normalize(account_id, host))
            .collect())
    }

    pub async fn search_notes(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        query: &str,
        options: SearchOptions,
    ) -> Result<Vec<NormalizedNote>, NoteDeckError> {
        let mut params = json!({ "query": query, "limit": options.limit() });
        apply_pagination(
            &mut params,
            options.since_id.as_deref(),
            options.until_id.as_deref(),
        );
        if let Some(d) = options.since_date {
            params["sinceDate"] = json!(d);
        }
        if let Some(d) = options.until_date {
            params["untilDate"] = json!(d);
        }
        if let Some(ref uid) = options.user_id {
            params["userId"] = json!(uid);
        }
        if let Some(h) = options.host.as_deref().filter(|h| !h.is_empty()) {
            params["host"] = json!(h);
        }
        let data = self.request(host, token, "notes/search", params).await?;
        let raw: Vec<RawNote> = serde_json::from_value(data)?;
        Ok(raw
            .into_iter()
            .map(|n| n.normalize(account_id, host))
            .collect())
    }

    /// はなみすきー (hanamisskey/misskey) 独自のノート検索。
    ///
    /// 本家 `notes/search` はロールポリシー `canSearchNotes` で無効化されており、
    /// 代わりに `notes/hanamisearch-v1` が開放されている。このエンドポイントは
    /// sinceDate/untilDate を受け付けないため、日付は ID の時刻部に変換して渡す。
    /// ページング用の sinceId/untilId が明示されていればそちらを優先する
    /// (untilId で遡る 2 ページ目以降は日付の上限より必ず古いため)。
    pub async fn search_notes_hanami(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        query: &str,
        options: SearchOptions,
    ) -> Result<Vec<NormalizedNote>, NoteDeckError> {
        let mut params = json!({ "query": query, "limit": options.limit() });
        let since_id = options
            .since_id
            .clone()
            .or_else(|| options.since_date.map(misskey_id_at));
        let until_id = options
            .until_id
            .clone()
            .or_else(|| options.until_date.map(misskey_id_at));
        apply_pagination(&mut params, since_id.as_deref(), until_id.as_deref());
        if let Some(ref uid) = options.user_id {
            params["userId"] = json!(uid);
        }
        // options.host は渡さない (hanamisearch-v1 が host を受けるかは未確認)
        let data = self
            .request(host, token, "notes/hanamisearch-v1", params)
            .await?;
        let raw: Vec<RawNote> = serde_json::from_value(data)?;
        Ok(raw
            .into_iter()
            .map(|n| n.normalize(account_id, host))
            .collect())
    }

    /// 通知を取得する。`mark_as_read` は本家の `markAsRead` (既定 true = 取得しただけで
    /// 全部既読) を明示で送る。アプリは「通知カラムを見たとき」の取得だけ true にする
    pub async fn get_notifications(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        options: TimelineOptions,
        mark_as_read: bool,
    ) -> Result<Vec<NormalizedNotification>, NoteDeckError> {
        let mut params = json!({ "limit": options.limit(), "markAsRead": mark_as_read });
        apply_pagination(
            &mut params,
            options.since_id.as_deref(),
            options.until_id.as_deref(),
        );
        let data = self.request(host, token, "i/notifications", params).await?;
        let raw: Vec<RawNotification> = serde_json::from_value(data)?;
        Ok(raw
            .into_iter()
            .map(|n| n.normalize(account_id, host))
            .collect())
    }

    pub async fn get_notifications_grouped(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        options: TimelineOptions,
        mark_as_read: bool,
    ) -> Result<Vec<NormalizedNotification>, NoteDeckError> {
        let mut params = json!({ "limit": options.limit(), "markAsRead": mark_as_read });
        apply_pagination(
            &mut params,
            options.since_id.as_deref(),
            options.until_id.as_deref(),
        );
        let data = self
            .request(host, token, "i/notifications-grouped", params)
            .await?;
        let raw: Vec<RawNotification> = serde_json::from_value(data)?;
        Ok(raw
            .into_iter()
            .map(|n| n.normalize(account_id, host))
            .collect())
    }

    // --- Auth ---

    pub async fn complete_auth(
        &self,
        host: &str,
        session_id: &str,
    ) -> Result<AuthResult, NoteDeckError> {
        let res = self
            .http()?
            .post(self.api_url(host, &format!("miauth/{session_id}/check")))
            .json(&json!({}))
            .send()
            .await?;

        if !res.status().is_success() {
            return Err(NoteDeckError::Auth(AuthErrorKind::MiAuthFailed(
                res.status().as_u16(),
            )));
        }

        let text = Self::read_body_limited(res, "miauth/check").await?;
        let data: RawMiAuthResponse = serde_json::from_str(&text)?;
        if !data.ok {
            return Err(NoteDeckError::Auth(AuthErrorKind::MiAuthPending));
        }

        let token = data
            .token
            .ok_or(NoteDeckError::Auth(AuthErrorKind::MiAuthMalformed("token")))?;
        let user = data
            .user
            .ok_or(NoteDeckError::Auth(AuthErrorKind::MiAuthMalformed("user")))?;

        Ok(AuthResult {
            token,
            user: user.into(),
        })
    }

    /// Fetch all keys in a registry scope. Returns None if empty or not found (API error).
    /// Propagates network and other non-API errors.
    pub async fn get_registry_all(
        &self,
        host: &str,
        token: &str,
        scope: &[String],
    ) -> Result<Option<Value>, NoteDeckError> {
        let data = self
            .request(host, token, "i/registry/get-all", json!({ "scope": scope }))
            .await;
        match data {
            Ok(v) => {
                if let Some(obj) = v.as_object() {
                    if obj.is_empty() {
                        return Ok(None);
                    }
                }
                Ok(Some(v))
            }
            Err(NoteDeckError::Api { .. }) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Fetch a single registry value at the given scope/key.
    /// Returns None when the key does not exist (NO_SUCH_KEY) or the API errors.
    /// Propagates network and other non-API errors.
    pub async fn get_registry_value(
        &self,
        host: &str,
        token: &str,
        scope: &[String],
        key: &str,
    ) -> Result<Option<Value>, NoteDeckError> {
        let data = self
            .request(
                host,
                token,
                "i/registry/get",
                json!({ "scope": scope, "key": key }),
            )
            .await;
        match data {
            Ok(v) => Ok(Some(v)),
            Err(NoteDeckError::Api { .. }) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Set a registry value at the given scope/key.
    pub async fn set_registry_value(
        &self,
        host: &str,
        token: &str,
        scope: &[String],
        key: &str,
        value: Value,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "i/registry/set",
            json!({ "scope": scope, "key": key, "value": value }),
        )
        .await?;
        Ok(())
    }

    /// Remove a registry value at the given scope/key.
    /// Returns Ok even if the key did not exist (NO_SUCH_KEY).
    pub async fn remove_registry_value(
        &self,
        host: &str,
        token: &str,
        scope: &[String],
        key: &str,
    ) -> Result<(), NoteDeckError> {
        let res = self
            .request(
                host,
                token,
                "i/registry/remove",
                json!({ "scope": scope, "key": key }),
            )
            .await;
        match res {
            Ok(_) => Ok(()),
            Err(NoteDeckError::Api { .. }) => Ok(()),
            Err(e) => Err(e),
        }
    }

    /// List keys in a registry scope as `{ key: type }`.
    /// Returns an empty map when the scope is empty or the API errors.
    pub async fn list_registry_keys(
        &self,
        host: &str,
        token: &str,
        scope: &[String],
    ) -> Result<HashMap<String, String>, NoteDeckError> {
        let data = self
            .request(
                host,
                token,
                "i/registry/keys-with-type",
                json!({ "scope": scope }),
            )
            .await;
        match data {
            Ok(v) => Ok(serde_json::from_value(v).unwrap_or_default()),
            Err(NoteDeckError::Api { .. }) => Ok(HashMap::new()),
            Err(e) => Err(e),
        }
    }

    pub async fn get_note_children(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        note_id: &str,
        limit: u32,
    ) -> Result<Vec<NormalizedNote>, NoteDeckError> {
        let data = self
            .request(
                host,
                token,
                "notes/children",
                json!({ "noteId": note_id, "limit": limit }),
            )
            .await?;
        let raw: Vec<RawNote> = serde_json::from_value(data)?;
        Ok(raw
            .into_iter()
            .map(|n| n.normalize(account_id, host))
            .collect())
    }

    pub async fn get_note_conversation(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        note_id: &str,
        limit: u32,
    ) -> Result<Vec<NormalizedNote>, NoteDeckError> {
        let data = self
            .request(
                host,
                token,
                "notes/conversation",
                json!({ "noteId": note_id, "limit": limit }),
            )
            .await?;
        let raw: Vec<RawNote> = serde_json::from_value(data)?;
        Ok(raw
            .into_iter()
            .map(|n| n.normalize(account_id, host))
            .collect())
    }

    pub async fn lookup_user(
        &self,
        host: &str,
        token: &str,
        username: &str,
        user_host: Option<&str>,
    ) -> Result<NormalizedUser, NoteDeckError> {
        let mut params = json!({ "username": username });
        if let Some(h) = user_host {
            params["host"] = json!(h);
        }
        let data = self.request(host, token, "users/show", params).await?;
        let raw: RawUser = serde_json::from_value(data)?;
        Ok(raw.into())
    }

    pub async fn follow_user(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "following/create",
            json!({ "userId": user_id }),
        )
        .await?;
        Ok(())
    }

    pub async fn unfollow_user(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "following/delete",
            json!({ "userId": user_id }),
        )
        .await?;
        Ok(())
    }

    pub async fn invalidate_follower(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "following/invalidate",
            json!({ "userId": user_id }),
        )
        .await?;
        Ok(())
    }

    /// フォロー設定を更新する (following/update)。
    /// `notify` は 'normal' | 'none'、`with_replies` は TL に他者宛て返信を含めるか。
    /// いずれも指定されたものだけを送信する。
    pub async fn update_following(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
        notify: Option<&str>,
        with_replies: Option<bool>,
    ) -> Result<(), NoteDeckError> {
        let mut body = json!({ "userId": user_id });
        if let Some(n) = notify {
            body["notify"] = json!(n);
        }
        if let Some(w) = with_replies {
            body["withReplies"] = json!(w);
        }
        self.request(host, token, "following/update", body).await?;
        Ok(())
    }

    /// このユーザーに対する自分用メモを更新する (users/update-memo)。
    /// 空文字を渡すとメモが削除される (本家挙動準拠)。
    pub async fn update_user_memo(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
        memo: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "users/update-memo",
            json!({ "userId": user_id, "memo": memo }),
        )
        .await?;
        Ok(())
    }

    pub async fn accept_follow_request(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "following/requests/accept",
            json!({ "userId": user_id }),
        )
        .await?;
        Ok(())
    }

    pub async fn reject_follow_request(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "following/requests/reject",
            json!({ "userId": user_id }),
        )
        .await?;
        Ok(())
    }

    /// 自分が送ったフォローリクエストを取り消す (following/requests/cancel)。
    /// 鍵アカウント宛ての未承認リクエストに使う (following/delete は notFollowing エラーになる)。
    pub async fn cancel_follow_request(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "following/requests/cancel",
            json!({ "userId": user_id }),
        )
        .await?;
        Ok(())
    }

    /// Fetch server meta information.
    pub async fn get_meta(&self, host: &str, token: &str) -> Result<Value, NoteDeckError> {
        self.request(host, token, "meta", json!({})).await
    }

    /// Fetch boolean policy flags and mode flags from /api/i.
    /// Returns policies (e.g. ltlAvailable, yamiTlAvailable) and
    /// top-level mode flags matching isIn*Mode (e.g. isInYamiMode).
    pub async fn get_user_policies(
        &self,
        host: &str,
        token: &str,
    ) -> Result<HashMap<String, bool>, NoteDeckError> {
        let data = self.request(host, token, "i", json!({})).await?;
        let mut result = HashMap::new();
        if let Some(policies) = data.get("policies").and_then(|v| v.as_object()) {
            for (key, value) in policies {
                if let Some(b) = value.as_bool() {
                    result.insert(key.clone(), b);
                }
            }
        }
        // Extract top-level mode flags (fork features like yami/hanami mode)
        if let Some(obj) = data.as_object() {
            for (key, value) in obj {
                if key.starts_with("isIn") && key.ends_with("Mode") {
                    if let Some(b) = value.as_bool() {
                        result.insert(key.clone(), b);
                    }
                }
            }
        }
        Ok(result)
    }

    /// Update a user setting via /api/i/update.
    pub async fn update_user_setting(
        &self,
        host: &str,
        token: &str,
        key: &str,
        value: bool,
    ) -> Result<(), NoteDeckError> {
        let mut params = json!({});
        params[key] = json!(value);
        self.request(host, token, "i/update", params).await?;
        Ok(())
    }

    /// Fetch parameter names for a specific API endpoint (public, no auth required).
    pub async fn get_endpoint_params(
        &self,
        host: &str,
        endpoint: &str,
    ) -> Result<Vec<String>, NoteDeckError> {
        let res = self
            .http()?
            .post(self.api_url(host, "endpoint"))
            .json(&json!({ "endpoint": endpoint }))
            .send()
            .await?;

        if !res.status().is_success() {
            return Err(NoteDeckError::Api {
                endpoint: "endpoint".to_string(),
                status: res.status().as_u16(),
                api_code: None,
                message: "Failed to fetch endpoint info".to_string(),
            });
        }

        let text = Self::read_body_limited(res, "endpoint").await?;
        let data: Value = serde_json::from_str(&text)?;
        let mut params = Vec::new();

        // Misskey 2024+: params.properties is an object keyed by param name
        if let Some(props) = data
            .pointer("/params/properties")
            .and_then(|v| v.as_object())
        {
            for key in props.keys() {
                params.push(key.clone());
            }
        }
        // Older Misskey: params is a flat array with { name, ... } items
        if params.is_empty() {
            if let Some(arr) = data.get("params").and_then(|v| v.as_array()) {
                for item in arr {
                    if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                        params.push(name.to_string());
                    }
                }
            }
        }

        Ok(params)
    }

    /// Fetch enum values for a specific parameter of an endpoint.
    /// Fetch available API endpoints (public, no auth required).
    pub async fn get_endpoints(&self, host: &str) -> Result<Vec<String>, NoteDeckError> {
        let res = self
            .http()?
            .post(self.api_url(host, "endpoints"))
            .json(&json!({}))
            .send()
            .await?;

        if !res.status().is_success() {
            return Err(NoteDeckError::Api {
                endpoint: "endpoints".to_string(),
                status: res.status().as_u16(),
                api_code: None,
                message: "Failed to fetch endpoints".to_string(),
            });
        }

        let text = Self::read_body_limited(res, "endpoints").await?;
        let endpoints: Vec<String> = serde_json::from_str(&text)?;
        Ok(endpoints)
    }

    // --- Notifications ---

    /// 未読の通知数。本家に専用のエンドポイントは無く、`i` の
    /// `unreadNotificationsCount` (既読位置より後の件数) で取る
    pub async fn get_unread_notification_count(
        &self,
        host: &str,
        token: &str,
    ) -> Result<i64, NoteDeckError> {
        let data = self.request(host, token, "i", json!({})).await?;
        Ok(data
            .get("unreadNotificationsCount")
            .and_then(|v| v.as_i64())
            .unwrap_or(0))
    }

    pub async fn mark_all_notifications_as_read(
        &self,
        host: &str,
        token: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(host, token, "notifications/mark-all-as-read", json!({}))
            .await?;
        Ok(())
    }

    // --- Unread chat ---

    /// 未読チャットがあるかを返す。
    ///
    /// Misskey 新 Chat API ([#15686](https://github.com/misskey-dev/misskey/pull/15686), v2025) では
    /// legacy `messaging/unread` エンドポイントが廃止されたため、`chat/history` を
    /// `room=false` (DM) と `room=true` (room) で叩いて各 thread 最新メッセージの
    /// `isRead` フラグを集計する。`me_user_id` は自分送信メッセージを除外するために必要
    /// (自分送信メッセージで `isRead=false` でも自分の未読扱いにしないため)。
    pub async fn get_unread_chat(
        &self,
        host: &str,
        token: &str,
        me_user_id: &str,
    ) -> Result<bool, NoteDeckError> {
        for room in [false, true] {
            let mut params = json!({ "limit": 100 });
            if room {
                params["room"] = json!(true);
            }
            // 片方失敗しても他方を確認できるよう、エラーは握りつぶして次に進む
            let data = match self.request(host, token, "chat/history", params).await {
                Ok(d) => d,
                Err(_) => continue,
            };
            let Some(arr) = data.as_array() else { continue };
            for msg in arr {
                let from = msg.get("fromUserId").and_then(|v| v.as_str()).unwrap_or("");
                let is_read = msg.get("isRead").and_then(|v| v.as_bool()).unwrap_or(true);
                if from != me_user_id && !is_read {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    // --- Web Push (sw) ---

    /// push の購読を解除する (`sw/unregister`)。本家は認証任意で、購読の三つ組
    /// (endpoint / auth / publickey) で所有を確かめる。`token` が空なら未認証で呼ぶ
    /// (トークンを失った後の解除、notedeck#330 §5.3)。登録 (`sw/register`) は
    /// ネイティブトークン限定でアプリからは呼べない
    pub async fn sw_unregister(
        &self,
        host: &str,
        token: &str,
        endpoint: &str,
        auth: &str,
        publickey: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "sw/unregister",
            json!({ "endpoint": endpoint, "auth": auth, "publickey": publickey }),
        )
        .await?;
        Ok(())
    }

    // --- Registry ---

    /// レジストリの項目を読む (`i/registry/get`)。無ければ None。アプリのトークンで
    /// 呼ぶと、そのトークン専用の領域 (domain) だけを読む
    pub async fn registry_get(
        &self,
        host: &str,
        token: &str,
        scope: &[&str],
        key: &str,
    ) -> Result<Option<Value>, NoteDeckError> {
        match self
            .request(
                host,
                token,
                "i/registry/get",
                json!({ "scope": scope, "key": key }),
            )
            .await
        {
            Ok(value) => Ok(Some(value)),
            Err(NoteDeckError::Api { api_code, .. })
                if api_code.as_deref() == Some("NO_SUCH_KEY") =>
            {
                Ok(None)
            }
            Err(e) => Err(e),
        }
    }

    /// レジストリの項目を書く (`i/registry/set`)。アプリのトークンで呼ぶと、そのトークン
    /// 専用の領域に入る (他のアプリからは読めない)
    pub async fn registry_set(
        &self,
        host: &str,
        token: &str,
        scope: &[&str],
        key: &str,
        value: Value,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "i/registry/set",
            json!({ "scope": scope, "key": key, "value": value }),
        )
        .await?;
        Ok(())
    }

    /// テスト通知を自分に送る (`notifications/test-notification`、要 write:notifications)
    pub async fn test_notification(&self, host: &str, token: &str) -> Result<(), NoteDeckError> {
        self.request(host, token, "notifications/test-notification", json!({}))
            .await?;
        Ok(())
    }

    // --- Self (current user) ---

    pub async fn get_self(&self, host: &str, token: &str) -> Result<Value, NoteDeckError> {
        self.request(host, token, "i", json!({})).await
    }

    // --- Drive ---

    pub async fn get_drive_folders(
        &self,
        host: &str,
        token: &str,
        folder_id: Option<&str>,
        limit: i64,
    ) -> Result<Value, NoteDeckError> {
        let mut params = json!({ "limit": limit });
        if let Some(id) = folder_id {
            params["folderId"] = json!(id);
        }
        self.request(host, token, "drive/folders", params).await
    }

    pub async fn get_drive_files(
        &self,
        host: &str,
        token: &str,
        folder_id: Option<&str>,
        limit: i64,
        file_type: Option<&str>,
    ) -> Result<Value, NoteDeckError> {
        let mut params = json!({ "limit": limit });
        if let Some(id) = folder_id {
            params["folderId"] = json!(id);
        }
        if let Some(t) = file_type {
            params["type"] = json!(t);
        }
        self.request(host, token, "drive/files", params).await
    }

    pub async fn delete_drive_file(
        &self,
        host: &str,
        token: &str,
        file_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "drive/files/delete",
            json!({ "fileId": file_id }),
        )
        .await?;
        Ok(())
    }

    // --- Follow requests ---

    pub async fn get_follow_requests(
        &self,
        host: &str,
        token: &str,
        limit: i64,
    ) -> Result<Value, NoteDeckError> {
        self.request(
            host,
            token,
            "following/requests/list",
            json!({ "limit": limit }),
        )
        .await
    }

    pub async fn get_sent_follow_requests(
        &self,
        host: &str,
        token: &str,
        limit: i64,
    ) -> Result<Value, NoteDeckError> {
        self.request(
            host,
            token,
            "following/requests/sent",
            json!({ "limit": limit }),
        )
        .await
    }

    // --- Explore (users/roles) ---

    pub async fn search_users(
        &self,
        host: &str,
        token: &str,
        opts: SearchUsersOptions<'_>,
    ) -> Result<Value, NoteDeckError> {
        let mut params = json!({ "limit": opts.limit });
        if let Some(q) = opts.query {
            params["query"] = json!(q);
        }
        if let Some(o) = opts.origin {
            params["origin"] = json!(o);
        }
        if let Some(s) = opts.sort {
            params["sort"] = json!(s);
        }
        if let Some(s) = opts.state {
            params["state"] = json!(s);
        }
        if let Some(o) = opts.offset {
            params["offset"] = json!(o);
        }
        self.request(host, token, "users", params).await
    }

    pub async fn get_roles(&self, host: &str, token: &str) -> Result<Value, NoteDeckError> {
        self.request(host, token, "roles/list", json!({})).await
    }

    pub async fn get_role_users(
        &self,
        host: &str,
        token: &str,
        role_id: &str,
        limit: i64,
        offset: Option<i64>,
    ) -> Result<Value, NoteDeckError> {
        let mut params = json!({ "roleId": role_id, "limit": limit });
        if let Some(o) = offset {
            params["offset"] = json!(o);
        }
        self.request(host, token, "roles/users", params).await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn get_role_notes(
        &self,
        host: &str,
        token: &str,
        account_id: &str,
        role_id: &str,
        limit: i64,
        since_id: Option<&str>,
        until_id: Option<&str>,
    ) -> Result<Vec<NormalizedNote>, NoteDeckError> {
        let mut params = json!({
            "roleId": role_id,
            "limit": limit,
        });
        apply_pagination(&mut params, since_id, until_id);
        let data = self.request(host, token, "roles/notes", params).await?;
        let raw: Vec<RawNote> = serde_json::from_value(data)?;
        Ok(raw
            .into_iter()
            .map(|n| n.normalize(account_id, host))
            .collect())
    }

    // --- Announcements ---

    pub async fn get_announcements(
        &self,
        host: &str,
        token: &str,
        limit: i64,
        is_active: bool,
    ) -> Result<Value, NoteDeckError> {
        self.request(
            host,
            token,
            "announcements",
            json!({ "limit": limit, "isActive": is_active }),
        )
        .await
    }

    pub async fn read_announcement(
        &self,
        host: &str,
        token: &str,
        announcement_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "i/read-announcement",
            json!({ "announcementId": announcement_id }),
        )
        .await?;
        Ok(())
    }

    // --- Chat reactions ---

    pub async fn react_chat_message(
        &self,
        host: &str,
        token: &str,
        message_id: &str,
        reaction: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "chat/messages/react",
            json!({ "messageId": message_id, "reaction": reaction }),
        )
        .await?;
        Ok(())
    }

    pub async fn unreact_chat_message(
        &self,
        host: &str,
        token: &str,
        message_id: &str,
        reaction: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "chat/messages/unreact",
            json!({ "messageId": message_id, "reaction": reaction }),
        )
        .await?;
        Ok(())
    }

    // --- Chat rooms ---

    /// ルームの詳細 (`chat/rooms/show`)。自分がミュートしているか・招待が来ているかも返る
    pub async fn get_chat_room(
        &self,
        host: &str,
        token: &str,
        room_id: &str,
    ) -> Result<ChatRoomDetail, NoteDeckError> {
        let data = self
            .request(host, token, "chat/rooms/show", json!({ "roomId": room_id }))
            .await?;
        Ok(serde_json::from_value(data)?)
    }

    /// 自分が参加しているルーム (`chat/rooms/joining`)。自分がオーナーのものは含まれない
    pub async fn get_chat_rooms_joining(
        &self,
        host: &str,
        token: &str,
        limit: i64,
    ) -> Result<Vec<ChatRoomMembership>, NoteDeckError> {
        let data = self
            .request(host, token, "chat/rooms/joining", json!({ "limit": limit }))
            .await?;
        Ok(serde_json::from_value(data)?)
    }

    /// 自分がオーナーのルーム (`chat/rooms/owned`)
    pub async fn get_chat_rooms_owned(
        &self,
        host: &str,
        token: &str,
        limit: i64,
    ) -> Result<Vec<ChatRoomDetail>, NoteDeckError> {
        let data = self
            .request(host, token, "chat/rooms/owned", json!({ "limit": limit }))
            .await?;
        Ok(serde_json::from_value(data)?)
    }

    /// ルームを作る (`chat/rooms/create`)。作った本人がオーナーになる
    pub async fn create_chat_room(
        &self,
        host: &str,
        token: &str,
        name: &str,
    ) -> Result<ChatRoomDetail, NoteDeckError> {
        let data = self
            .request(host, token, "chat/rooms/create", json!({ "name": name }))
            .await?;
        Ok(serde_json::from_value(data)?)
    }

    /// ルームの参加者 (`chat/rooms/members`)。オーナーは含まれない
    pub async fn get_chat_room_members(
        &self,
        host: &str,
        token: &str,
        room_id: &str,
        limit: i64,
    ) -> Result<Vec<ChatRoomMembership>, NoteDeckError> {
        let data = self
            .request(
                host,
                token,
                "chat/rooms/members",
                json!({ "roomId": room_id, "limit": limit }),
            )
            .await?;
        Ok(serde_json::from_value(data)?)
    }

    /// ルームから送った招待 (`chat/rooms/invitations/outbox`)。オーナーだけが取れる
    pub async fn get_chat_room_invitations_outbox(
        &self,
        host: &str,
        token: &str,
        room_id: &str,
        limit: i64,
    ) -> Result<Vec<ChatRoomInvitation>, NoteDeckError> {
        let data = self
            .request(
                host,
                token,
                "chat/rooms/invitations/outbox",
                json!({ "roomId": room_id, "limit": limit }),
            )
            .await?;
        Ok(serde_json::from_value(data)?)
    }

    /// 自分に届いている招待 (`chat/rooms/invitations/inbox`)
    pub async fn get_chat_room_invitations_inbox(
        &self,
        host: &str,
        token: &str,
        limit: i64,
    ) -> Result<Vec<ChatRoomInvitation>, NoteDeckError> {
        let data = self
            .request(
                host,
                token,
                "chat/rooms/invitations/inbox",
                json!({ "limit": limit }),
            )
            .await?;
        Ok(serde_json::from_value(data)?)
    }

    /// ルームへ招待する (`chat/rooms/invitations/create`)。オーナーだけができる
    pub async fn invite_to_chat_room(
        &self,
        host: &str,
        token: &str,
        room_id: &str,
        user_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "chat/rooms/invitations/create",
            json!({ "roomId": room_id, "userId": user_id }),
        )
        .await?;
        Ok(())
    }

    /// 届いた招待を無視する (`chat/rooms/invitations/ignore`)
    pub async fn ignore_chat_room_invitation(
        &self,
        host: &str,
        token: &str,
        room_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "chat/rooms/invitations/ignore",
            json!({ "roomId": room_id }),
        )
        .await?;
        Ok(())
    }

    /// 招待されたルームに参加する (`chat/rooms/join`)
    pub async fn join_chat_room(
        &self,
        host: &str,
        token: &str,
        room_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(host, token, "chat/rooms/join", json!({ "roomId": room_id }))
            .await?;
        Ok(())
    }

    /// ルームから退出する (`chat/rooms/leave`)
    pub async fn leave_chat_room(
        &self,
        host: &str,
        token: &str,
        room_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "chat/rooms/leave",
            json!({ "roomId": room_id }),
        )
        .await?;
        Ok(())
    }

    /// ルームの名前と説明を変える (`chat/rooms/update`)。オーナーだけができる
    pub async fn update_chat_room(
        &self,
        host: &str,
        token: &str,
        room_id: &str,
        name: &str,
        description: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "chat/rooms/update",
            json!({ "roomId": room_id, "name": name, "description": description }),
        )
        .await?;
        Ok(())
    }

    /// ルームを削除する (`chat/rooms/delete`)。オーナーだけができる
    pub async fn delete_chat_room(
        &self,
        host: &str,
        token: &str,
        room_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "chat/rooms/delete",
            json!({ "roomId": room_id }),
        )
        .await?;
        Ok(())
    }

    /// ルームをミュートする / 解除する (`chat/rooms/mute`)
    pub async fn mute_chat_room(
        &self,
        host: &str,
        token: &str,
        room_id: &str,
        mute: bool,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "chat/rooms/mute",
            json!({ "roomId": room_id, "mute": mute }),
        )
        .await?;
        Ok(())
    }

    /// Misskey 新 Chat API (#15686) の `chat/messages/delete`。
    /// ハード削除されるので `deletedAt` 等は無く、サーバー側からは
    /// WS `chat:deleted` event がブロードキャストされる。それを受けて
    /// `streaming.rs` 側でローカル `chat_messages_cache` も自動的に
    /// 消える経路があるため、呼び出し側でキャッシュ削除を別途行う必要はない。
    pub async fn delete_chat_message(
        &self,
        host: &str,
        token: &str,
        message_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "chat/messages/delete",
            json!({ "messageId": message_id }),
        )
        .await?;
        Ok(())
    }

    // --- Search ---

    pub async fn search_users_by_query(
        &self,
        host: &str,
        token: &str,
        query: &str,
        limit: i64,
    ) -> Result<Value, NoteDeckError> {
        self.request(
            host,
            token,
            "users/search",
            json!({ "query": query, "limit": limit }),
        )
        .await
    }

    pub async fn search_hashtags(
        &self,
        host: &str,
        token: &str,
        query: &str,
        limit: i64,
    ) -> Result<Vec<String>, NoteDeckError> {
        let data = self
            .request(
                host,
                token,
                "hashtags/search",
                json!({ "query": query, "limit": limit }),
            )
            .await?;
        let tags: Vec<String> = serde_json::from_value(data)?;
        Ok(tags)
    }

    // --- ActivityPub resolve ---

    pub async fn ap_show(
        &self,
        host: &str,
        token: &str,
        uri: &str,
    ) -> Result<Value, NoteDeckError> {
        self.request(host, token, "ap/show", json!({ "uri": uri }))
            .await
    }

    // --- Server stats ---

    pub async fn get_server_stats(&self, host: &str, token: &str) -> Result<Value, NoteDeckError> {
        self.request(host, token, "stats", json!({})).await
    }

    pub async fn get_meta_detail(&self, host: &str, token: &str) -> Result<Value, NoteDeckError> {
        self.request(host, token, "meta", json!({ "detail": true }))
            .await
    }

    // --- User achievements ---

    pub async fn get_user_achievements(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
    ) -> Result<Value, NoteDeckError> {
        self.request(
            host,
            token,
            "users/achievements",
            json!({ "userId": user_id }),
        )
        .await
    }

    // --- User notes (with filters) ---

    pub async fn get_user_notes_filtered(
        &self,
        host: &str,
        token: &str,
        params: Value,
    ) -> Result<Value, NoteDeckError> {
        self.request(host, token, "users/notes", params).await
    }

    pub async fn get_user_featured_notes(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
        limit: i64,
        until_id: Option<&str>,
    ) -> Result<Value, NoteDeckError> {
        let mut params = json!({ "userId": user_id, "limit": limit });
        apply_pagination(&mut params, None, until_id);
        self.request(host, token, "users/featured-notes", params)
            .await
    }

    // --- Pages ---

    pub async fn get_pages(
        &self,
        host: &str,
        token: &str,
        endpoint: &str,
        limit: i64,
    ) -> Result<Value, NoteDeckError> {
        self.request(host, token, endpoint, json!({ "limit": limit }))
            .await
    }

    pub async fn get_page(
        &self,
        host: &str,
        token: &str,
        page_id: &str,
    ) -> Result<Value, NoteDeckError> {
        self.request(host, token, "pages/show", json!({ "pageId": page_id }))
            .await
    }

    pub async fn like_page(
        &self,
        host: &str,
        token: &str,
        page_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(host, token, "pages/like", json!({ "pageId": page_id }))
            .await?;
        Ok(())
    }

    pub async fn unlike_page(
        &self,
        host: &str,
        token: &str,
        page_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(host, token, "pages/unlike", json!({ "pageId": page_id }))
            .await?;
        Ok(())
    }

    // --- Gallery ---

    pub async fn get_gallery_posts(
        &self,
        host: &str,
        token: &str,
        limit: i64,
        until_id: Option<&str>,
    ) -> Result<Value, NoteDeckError> {
        let mut params = json!({ "limit": limit });
        apply_pagination(&mut params, None, until_id);
        self.request(host, token, "gallery/posts", params).await
    }

    pub async fn like_gallery_post(
        &self,
        host: &str,
        token: &str,
        post_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "gallery/posts/like",
            json!({ "postId": post_id }),
        )
        .await?;
        Ok(())
    }

    pub async fn unlike_gallery_post(
        &self,
        host: &str,
        token: &str,
        post_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "gallery/posts/unlike",
            json!({ "postId": post_id }),
        )
        .await?;
        Ok(())
    }

    // --- Flash (Play) ---

    pub async fn get_flashes(
        &self,
        host: &str,
        token: &str,
        endpoint: &str,
        limit: i64,
    ) -> Result<Value, NoteDeckError> {
        self.request(host, token, endpoint, json!({ "limit": limit }))
            .await
    }

    pub async fn get_flash(
        &self,
        host: &str,
        token: &str,
        flash_id: &str,
    ) -> Result<Value, NoteDeckError> {
        self.request(host, token, "flash/show", json!({ "flashId": flash_id }))
            .await
    }

    pub async fn like_flash(
        &self,
        host: &str,
        token: &str,
        flash_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(host, token, "flash/like", json!({ "flashId": flash_id }))
            .await?;
        Ok(())
    }

    pub async fn unlike_flash(
        &self,
        host: &str,
        token: &str,
        flash_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(host, token, "flash/unlike", json!({ "flashId": flash_id }))
            .await?;
        Ok(())
    }

    // --- Chat API ---

    pub async fn get_chat_history(
        &self,
        host: &str,
        token: &str,
        limit: i64,
        room: bool,
    ) -> Result<Vec<ChatMessage>, NoteDeckError> {
        let mut params = json!({ "limit": limit });
        if room {
            params["room"] = json!(true);
        }
        let data = self.request(host, token, "chat/history", params).await?;
        let messages: Vec<ChatMessage> = serde_json::from_value(data)?;
        Ok(messages)
    }

    pub async fn get_chat_user_messages(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
        limit: i64,
        since_id: Option<&str>,
        until_id: Option<&str>,
    ) -> Result<Vec<ChatMessage>, NoteDeckError> {
        let mut params = json!({
            "userId": user_id,
            "limit": limit,
        });
        apply_pagination(&mut params, since_id, until_id);
        let data = self
            .request(host, token, "chat/messages/user-timeline", params)
            .await?;
        let mut messages: Vec<ChatMessage> = serde_json::from_value(data)?;
        self.hydrate_chat_message_users(host, token, &mut messages)
            .await;
        Ok(messages)
    }

    /// メッセージをサーバーで検索する (`chat/messages/search`)。
    /// `user_id` / `room_id` を渡すとその会話の中だけ、どちらも無ければ全体を探す
    pub async fn search_chat_messages(
        &self,
        host: &str,
        token: &str,
        query: &str,
        limit: i64,
        user_id: Option<&str>,
        room_id: Option<&str>,
    ) -> Result<Vec<ChatMessage>, NoteDeckError> {
        let mut params = json!({ "query": query, "limit": limit });
        if let Some(id) = user_id {
            params["userId"] = json!(id);
        }
        if let Some(id) = room_id {
            params["roomId"] = json!(id);
        }
        let data = self
            .request(host, token, "chat/messages/search", params)
            .await?;
        let mut messages: Vec<ChatMessage> = serde_json::from_value(data)?;
        self.hydrate_chat_message_users(host, token, &mut messages)
            .await;
        Ok(messages)
    }

    /// このアカウントでチャットが使えるか (`i` の `policies.chatAvailability`:
    /// available / readonly / unavailable)。チャット非対応のサーバーでは None
    pub async fn get_chat_availability(
        &self,
        host: &str,
        token: &str,
    ) -> Result<Option<String>, NoteDeckError> {
        let data = self.request(host, token, "i", json!({})).await?;
        Ok(data
            .pointer("/policies/chatAvailability")
            .and_then(|v| v.as_str())
            .map(str::to_owned))
    }

    pub async fn get_chat_room_messages(
        &self,
        host: &str,
        token: &str,
        room_id: &str,
        limit: i64,
        since_id: Option<&str>,
        until_id: Option<&str>,
    ) -> Result<Vec<ChatMessage>, NoteDeckError> {
        let mut params = json!({
            "roomId": room_id,
            "limit": limit,
        });
        apply_pagination(&mut params, since_id, until_id);
        let data = self
            .request(host, token, "chat/messages/room-timeline", params)
            .await?;
        let mut messages: Vec<ChatMessage> = serde_json::from_value(data)?;
        self.hydrate_chat_message_users(host, token, &mut messages)
            .await;
        Ok(messages)
    }

    /// `users/show?userIds=[...]` の bulk 取得。
    /// Misskey は `userIds` 配列で 1 回の API 呼び出しで複数ユーザーを返す。
    /// 空配列なら API を叩かず即 `Ok(vec![])` で return。
    pub async fn get_users_bulk(
        &self,
        host: &str,
        token: &str,
        user_ids: &[String],
    ) -> Result<Vec<ChatUser>, NoteDeckError> {
        if user_ids.is_empty() {
            return Ok(vec![]);
        }
        let data = self
            .request(host, token, "users/show", json!({ "userIds": user_ids }))
            .await?;
        let users: Vec<ChatUser> = serde_json::from_value(data)?;
        Ok(users)
    }

    /// `chat/messages/{user|room}-timeline` と WS chat:message の
    /// `fromUser` / `toUser` を `users/show?userIds=[...]` で 1 リクエストに
    /// まとめて hydrate する。失敗しても元のまま継続する best-effort 動作。
    ///
    /// 補完対象は「user が null」のときだけでなく「user は埋め込まれているが
    /// `avatarDecorations` が空」のときも含む。1on1 (`packMessageLiteFor1on1`)
    /// は `fromUser` を一切含まないため null 補完で足りるが、room
    /// (`packMessageLiteForRoom`) は `fromUser` を埋め込むため hydrate を
    /// 一切経由せず、サーバーがデコを埋め込まないとアバターデコが永遠に
    /// 出ない。デコ欠落を hydrate のトリガーにすることで room も 1on1 と
    /// 同じ経路に乗せる。
    pub(crate) async fn hydrate_chat_message_users(
        &self,
        host: &str,
        token: &str,
        messages: &mut [ChatMessage],
    ) {
        fn needs_hydration(u: Option<&ChatUser>) -> bool {
            u.is_none_or(|u| u.avatar_decorations.is_empty())
        }
        let mut needed: HashSet<String> = HashSet::new();
        for m in messages.iter() {
            if needs_hydration(m.from_user.as_ref()) {
                needed.insert(m.from_user_id.clone());
            }
            if let Some(uid) = &m.to_user_id {
                if needs_hydration(m.to_user.as_ref()) {
                    needed.insert(uid.clone());
                }
            }
        }
        if needed.is_empty() {
            return;
        }
        let user_ids: Vec<String> = needed.into_iter().collect();
        let users = match self.get_users_bulk(host, token, &user_ids).await {
            Ok(u) => u,
            Err(e) => {
                tracing::warn!(error = %e, "failed to hydrate chat users");
                return;
            }
        };
        let user_map: HashMap<String, ChatUser> =
            users.into_iter().map(|u| (u.id.clone(), u)).collect();
        for m in messages.iter_mut() {
            if needs_hydration(m.from_user.as_ref()) {
                if let Some(u) = user_map.get(&m.from_user_id) {
                    m.from_user = Some(u.clone());
                }
            }
            let to_uid = m.to_user_id.clone();
            if let Some(uid) = to_uid {
                if needs_hydration(m.to_user.as_ref()) {
                    if let Some(u) = user_map.get(&uid) {
                        m.to_user = Some(u.clone());
                    }
                }
            }
        }
    }

    /// Misskey 新 Chat API (#15686) `chat/messages/create-to-user`。
    ///
    /// `text` と `file_id` の両方を `Option<&str>` で受け取り、None の場合は
    /// JSON body から省く。Misskey 側のスキーマも nullable で、サーバ側で
    /// 「どちらか一方は必須」のバリデーションが走る。
    pub async fn create_chat_message_to_user(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
        text: Option<&str>,
        file_id: Option<&str>,
    ) -> Result<ChatMessage, NoteDeckError> {
        let mut body = json!({ "toUserId": user_id });
        if let Some(t) = text {
            body["text"] = json!(t);
        }
        if let Some(fid) = file_id {
            body["fileId"] = json!(fid);
        }
        let data = self
            .request(host, token, "chat/messages/create-to-user", body)
            .await?;
        let mut message: ChatMessage = serde_json::from_value(data)?;
        self.hydrate_chat_message_users(host, token, std::slice::from_mut(&mut message))
            .await;
        Ok(message)
    }

    /// Misskey 新 Chat API (#15686) `chat/messages/create-to-room`。
    /// `create_chat_message_to_user` と同じ optional ルール。
    pub async fn create_chat_message_to_room(
        &self,
        host: &str,
        token: &str,
        room_id: &str,
        text: Option<&str>,
        file_id: Option<&str>,
    ) -> Result<ChatMessage, NoteDeckError> {
        let mut body = json!({ "toRoomId": room_id });
        if let Some(t) = text {
            body["text"] = json!(t);
        }
        if let Some(fid) = file_id {
            body["fileId"] = json!(fid);
        }
        let data = self
            .request(host, token, "chat/messages/create-to-room", body)
            .await?;
        let mut message: ChatMessage = serde_json::from_value(data)?;
        self.hydrate_chat_message_users(host, token, std::slice::from_mut(&mut message))
            .await;
        Ok(message)
    }

    // --- Server Discovery (unauthenticated) ---

    /// Fetch nodeinfo via .well-known/nodeinfo.
    /// Returns the parsed nodeinfo JSON.
    pub async fn fetch_nodeinfo(&self, host: &str) -> Result<Value, NoteDeckError> {
        let scheme = crate::insecure::http_scheme(host);
        let well_known_url = format!("{scheme}://{host}/.well-known/nodeinfo");
        let res = self
            .http()?
            .get(&well_known_url)
            .timeout(Duration::from_secs(10))
            .send()
            .await?;
        if !res.status().is_success() {
            return Err(NoteDeckError::Api {
                endpoint: ".well-known/nodeinfo".to_string(),
                status: res.status().as_u16(),
                api_code: None,
                message: "Failed to fetch well-known nodeinfo".to_string(),
            });
        }
        let text = Self::read_body_limited(res, ".well-known/nodeinfo").await?;
        let well_known: Value = serde_json::from_str(&text)?;

        let nodeinfo_url = well_known["links"]
            .as_array()
            .and_then(|links| {
                links.iter().find_map(|link| {
                    let rel = link["rel"].as_str().unwrap_or("");
                    if rel.contains("nodeinfo") {
                        link["href"].as_str().map(|s| s.to_string())
                    } else {
                        None
                    }
                })
            })
            .ok_or_else(|| NoteDeckError::Api {
                endpoint: ".well-known/nodeinfo".to_string(),
                status: 0,
                api_code: None,
                message: format!("No nodeinfo URL found for {host}"),
            })?;

        // Validate URL to prevent SSRF: must be https://{host}/...
        let expected_prefix = format!("{scheme}://{host}/");
        if !nodeinfo_url.starts_with(&expected_prefix) {
            return Err(NoteDeckError::Api {
                endpoint: ".well-known/nodeinfo".to_string(),
                status: 0,
                api_code: None,
                message: format!("Nodeinfo URL host/scheme mismatch for {host}"),
            });
        }

        let res = self
            .http()?
            .get(&nodeinfo_url)
            .timeout(Duration::from_secs(10))
            .send()
            .await?;
        if !res.status().is_success() {
            return Err(NoteDeckError::Api {
                endpoint: "nodeinfo".to_string(),
                status: res.status().as_u16(),
                api_code: None,
                message: "Failed to fetch nodeinfo".to_string(),
            });
        }
        let text = Self::read_body_limited(res, "nodeinfo").await?;
        let nodeinfo: Value = serde_json::from_str(&text)?;
        Ok(nodeinfo)
    }

    // --- Pin/Unpin ---

    pub async fn pin_note(
        &self,
        host: &str,
        token: &str,
        note_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(host, token, "i/pin", json!({ "noteId": note_id }))
            .await?;
        Ok(())
    }

    pub async fn unpin_note(
        &self,
        host: &str,
        token: &str,
        note_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(host, token, "i/unpin", json!({ "noteId": note_id }))
            .await?;
        Ok(())
    }

    pub async fn get_user_pinned_note_ids(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
    ) -> Result<Vec<String>, NoteDeckError> {
        let data = self
            .request(host, token, "users/show", json!({ "userId": user_id }))
            .await?;
        let ids = data
            .get("pinnedNoteIds")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        Ok(ids)
    }

    // --- Mute/Block ---

    /// `expires_at` は解除する時刻 (UNIX ms)。None は無期限。
    pub async fn mute_user(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
        expires_at: Option<i64>,
    ) -> Result<(), NoteDeckError> {
        let mut params = json!({ "userId": user_id });
        if let Some(t) = expires_at {
            params["expiresAt"] = json!(t);
        }
        self.request(host, token, "mute/create", params).await?;
        Ok(())
    }

    pub async fn unmute_user(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(host, token, "mute/delete", json!({ "userId": user_id }))
            .await?;
        Ok(())
    }

    /// 自分のミュート一覧を取得する（`mute/list` を全ページ走査）。
    /// #574: 起動時にフロントの mute store を hydrate し、過去ノートを即時非表示にする。
    /// #1260: 期限 (`expiresAt`) も返し、同期で取り込んだ期限つきミュートを手元で戻せるようにする。
    pub async fn mutings(&self, host: &str, token: &str) -> Result<Vec<Muting>, NoteDeckError> {
        const PAGE: usize = 100;
        let mut mutings = Vec::new();
        let mut until_id: Option<String> = None;
        loop {
            let mut params = json!({ "limit": PAGE });
            apply_pagination(&mut params, None, until_id.as_deref());
            let data = self.request(host, token, "mute/list", params).await?;
            let Some(arr) = data.as_array() else { break };
            if arr.is_empty() {
                break;
            }
            for item in arr {
                if let Some(mutee_id) = item.get("muteeId").and_then(|v| v.as_str()) {
                    mutings.push(Muting {
                        mutee_id: mutee_id.to_string(),
                        expires_at: item
                            .get("expiresAt")
                            .and_then(|v| v.as_str())
                            .map(String::from),
                    });
                }
            }
            // 次ページの起点は Muting レコードの id（mutee の id ではない）。
            until_id = arr
                .last()
                .and_then(|v| v.get("id"))
                .and_then(|v| v.as_str())
                .map(String::from);
            if arr.len() < PAGE || until_id.is_none() {
                break;
            }
        }
        Ok(mutings)
    }

    /// `i`(meDetailed) から `mutedWords` / `hardMutedWords` を取得する（read のみ、#610）。
    /// 想定外の要素形は serde untagged で取り切れない場合があるため、欠損時は空配列にフォールバック。
    pub async fn muted_words(
        &self,
        host: &str,
        token: &str,
    ) -> Result<MutedWordsResult, NoteDeckError> {
        let data = self.request(host, token, "i", json!({})).await?;
        let muted_words = data
            .get("mutedWords")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        let hard_muted_words = data
            .get("hardMutedWords")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        let muted_instances = data
            .get("mutedInstances")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        Ok(MutedWordsResult {
            muted_words,
            hard_muted_words,
            muted_instances,
        })
    }

    /// renote mute 中のユーザー ID 一覧を取得する（#614: 起動時の renote mute store hydrate）。
    /// `renote-mute/list` は RenoteMuting レコード配列を返すため muteeId を抽出する。
    pub async fn renote_muted_user_ids(
        &self,
        host: &str,
        token: &str,
    ) -> Result<Vec<String>, NoteDeckError> {
        const PAGE: usize = 100;
        let mut ids = Vec::new();
        let mut until_id: Option<String> = None;
        loop {
            let mut params = json!({ "limit": PAGE });
            apply_pagination(&mut params, None, until_id.as_deref());
            let data = self
                .request(host, token, "renote-mute/list", params)
                .await?;
            let Some(arr) = data.as_array() else { break };
            if arr.is_empty() {
                break;
            }
            for item in arr {
                if let Some(mutee_id) = item.get("muteeId").and_then(|v| v.as_str()) {
                    ids.push(mutee_id.to_string());
                }
            }
            // 次ページの起点は RenoteMuting レコードの id。
            until_id = arr
                .last()
                .and_then(|v| v.get("id"))
                .and_then(|v| v.as_str())
                .map(String::from);
            if arr.len() < PAGE || until_id.is_none() {
                break;
            }
        }
        Ok(ids)
    }

    pub async fn renote_mute_user(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "renote-mute/create",
            json!({ "userId": user_id }),
        )
        .await?;
        Ok(())
    }

    pub async fn unrenote_mute_user(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "renote-mute/delete",
            json!({ "userId": user_id }),
        )
        .await?;
        Ok(())
    }

    pub async fn block_user(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(host, token, "blocking/create", json!({ "userId": user_id }))
            .await?;
        Ok(())
    }

    pub async fn unblock_user(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(host, token, "blocking/delete", json!({ "userId": user_id }))
            .await?;
        Ok(())
    }

    // --- Report ---

    pub async fn report_user(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
        comment: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "users/report-abuse",
            json!({ "userId": user_id, "comment": comment }),
        )
        .await?;
        Ok(())
    }

    // --- Clip operations ---

    pub async fn add_note_to_clip(
        &self,
        host: &str,
        token: &str,
        clip_id: &str,
        note_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "clips/add-note",
            json!({ "clipId": clip_id, "noteId": note_id }),
        )
        .await?;
        Ok(())
    }

    pub async fn remove_note_from_clip(
        &self,
        host: &str,
        token: &str,
        clip_id: &str,
        note_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "clips/remove-note",
            json!({ "clipId": clip_id, "noteId": note_id }),
        )
        .await?;
        Ok(())
    }

    // --- User list operations ---

    pub async fn add_user_to_list(
        &self,
        host: &str,
        token: &str,
        list_id: &str,
        user_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "users/lists/push",
            json!({ "listId": list_id, "userId": user_id }),
        )
        .await?;
        Ok(())
    }

    pub async fn remove_user_from_list(
        &self,
        host: &str,
        token: &str,
        list_id: &str,
        user_id: &str,
    ) -> Result<(), NoteDeckError> {
        self.request(
            host,
            token,
            "users/lists/pull",
            json!({ "listId": list_id, "userId": user_id }),
        )
        .await?;
        Ok(())
    }

    // --- Follow list & relations ---

    pub async fn get_following(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
        limit: i64,
        until_id: Option<&str>,
    ) -> Result<Value, NoteDeckError> {
        let mut params = json!({ "userId": user_id, "limit": limit });
        apply_pagination(&mut params, None, until_id);
        self.request(host, token, "users/following", params).await
    }

    pub async fn get_followers(
        &self,
        host: &str,
        token: &str,
        user_id: &str,
        limit: i64,
        until_id: Option<&str>,
    ) -> Result<Value, NoteDeckError> {
        let mut params = json!({ "userId": user_id, "limit": limit });
        apply_pagination(&mut params, None, until_id);
        self.request(host, token, "users/followers", params).await
    }

    pub async fn get_user_relations(
        &self,
        host: &str,
        token: &str,
        user_ids: &[String],
    ) -> Result<Value, NoteDeckError> {
        self.request(host, token, "users/relation", json!({ "userId": user_ids }))
            .await
    }

    // --- Server Discovery (unauthenticated) ---

    /// Fetch server meta via /api/meta (unauthenticated).
    /// `detail: true` を渡すことで infoImageUrl, notFoundImageUrl, serverErrorImageUrl 等も取得。
    pub async fn fetch_server_meta(&self, host: &str) -> Result<Value, NoteDeckError> {
        let url = self.api_url(host, "meta");
        let res = self
            .http()?
            .post(&url)
            .json(&json!({ "detail": true }))
            .timeout(Duration::from_secs(10))
            .send()
            .await?;
        if !res.status().is_success() {
            return Err(NoteDeckError::Api {
                endpoint: "meta".to_string(),
                status: res.status().as_u16(),
                api_code: None,
                message: "Failed to fetch server meta".to_string(),
            });
        }
        let text = Self::read_body_limited(res, "meta").await?;
        let meta: Value = serde_json::from_str(&text)?;
        Ok(meta)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::matchers::{body_partial_json, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    /// 常に断る門
    struct DenyAll;
    impl crate::egress::EgressGate for DenyAll {
        fn check(&self) -> Result<(), NoteDeckError> {
            Err(NoteDeckError::InvalidInput("gate closed".into()))
        }
    }

    /// 門が断ったら、どの種類の要求もサーバーへ出ない (#1350)。
    /// API の要求 / 独自の POST / GET (nodeinfo) の 3 つの形で確かめる
    #[tokio::test]
    async fn a_closed_gate_stops_every_kind_of_request_before_it_is_sent() {
        let server = MockServer::start().await;
        let client =
            MisskeyClient::with_base_url_and_gate(&server.uri(), std::sync::Arc::new(DenyAll));
        let closed = |e: NoteDeckError| e.to_string().contains("gate closed");

        assert!(closed(
            client
                .request("example.test", "token", "i", json!({}))
                .await
                .unwrap_err()
        ));
        assert!(closed(
            client.get_endpoints("example.test").await.unwrap_err()
        ));
        assert!(closed(
            client.fetch_nodeinfo("example.test").await.unwrap_err()
        ));
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    /// 送信は `http()` を通る 1 か所だけ。HTTP クライアントを直に使う送信を足すと、
    /// 門を通らない要求ができる
    #[test]
    fn the_http_client_is_only_reached_through_the_gate() {
        let source = include_str!("api.rs");
        let main = source.split("#[cfg(test)]\nmod tests").next().unwrap();
        let direct: Vec<&str> = main
            .lines()
            .filter(|l| l.contains("self.client") || l.trim() == ".client")
            .collect();
        assert_eq!(direct, vec!["        Ok(&self.client)"]);
    }

    /// ルームの詳細は自分との関係 (ミュート / 招待) ごと読み、招待の一覧は
    /// 向き (inbox は room、outbox は user) で持つ項目が違っても読める
    #[tokio::test]
    async fn chat_room_reads_parse_detail_members_and_invitations() {
        let server = MockServer::start().await;
        let owner = json!({ "id": "u1", "name": null, "username": "owner", "host": null, "avatarUrl": null });
        let room = json!({
            "id": "r1", "createdAt": "2026-01-01T00:00:00.000Z", "name": "猫", "description": "",
            "ownerId": "u1", "owner": owner, "isMuted": true, "invitationExists": false
        });
        Mock::given(method("POST"))
            .and(path("/api/chat/rooms/show"))
            .and(body_partial_json(json!({ "roomId": "r1" })))
            .respond_with(ResponseTemplate::new(200).set_body_json(room.clone()))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/chat/rooms/members"))
            .and(body_partial_json(json!({ "roomId": "r1", "limit": 50 })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                { "id": "m1", "createdAt": "2026-01-02T00:00:00.000Z", "userId": "u2", "roomId": "r1",
                  "user": { "id": "u2", "name": "B", "username": "b", "host": null, "avatarUrl": null } }
            ])))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/chat/rooms/invitations/inbox"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                { "id": "i1", "createdAt": "2026-01-03T00:00:00.000Z", "userId": "me", "roomId": "r1", "room": room }
            ])))
            .mount(&server)
            .await;
        let client = MisskeyClient::with_base_url(&server.uri());

        let detail = client.get_chat_room("h", "t", "r1").await.unwrap();
        assert_eq!(detail.owner_id, "u1");
        assert!(detail.is_muted);
        assert!(!detail.invitation_exists);

        let members = client
            .get_chat_room_members("h", "t", "r1", 50)
            .await
            .unwrap();
        assert_eq!(members[0].user.as_ref().unwrap().username, "b");

        let inbox = client
            .get_chat_room_invitations_inbox("h", "t", 30)
            .await
            .unwrap();
        assert_eq!(inbox[0].room.as_ref().unwrap().name.as_deref(), Some("猫"));
        assert!(inbox[0].user.is_none());
    }

    /// 検索は会話の絞り込み (userId / roomId) を渡したときだけ本文に載せる
    #[tokio::test]
    async fn search_chat_messages_scopes_to_the_conversation_when_given() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/chat/messages/search"))
            .and(body_partial_json(json!({ "query": "猫", "limit": 30, "roomId": "r1" })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                { "id": "m1", "createdAt": "2026-01-01T00:00:00.000Z", "fromUserId": "u1", "toRoomId": "r1", "text": "猫です" }
            ])))
            .mount(&server)
            .await;
        let client = MisskeyClient::with_base_url(&server.uri());

        let hits = client
            .search_chat_messages("h", "t", "猫", 30, None, Some("r1"))
            .await
            .unwrap();
        assert_eq!(hits[0].text.as_deref(), Some("猫です"));
        let sent: serde_json::Value =
            serde_json::from_slice(&server.received_requests().await.unwrap()[0].body).unwrap();
        assert!(sent.get("userId").is_none());
    }

    /// チャットの利用可否は policies から読み、無いサーバーでは None
    #[tokio::test]
    async fn chat_availability_reads_the_policy_or_none() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/i"))
            .respond_with(ResponseTemplate::new(200).set_body_json(
                json!({ "id": "me", "policies": { "chatAvailability": "readonly" } }),
            ))
            .up_to_n_times(1)
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/i"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({ "id": "me", "policies": {} })),
            )
            .mount(&server)
            .await;
        let client = MisskeyClient::with_base_url(&server.uri());

        assert_eq!(
            client
                .get_chat_availability("h", "t")
                .await
                .unwrap()
                .as_deref(),
            Some("readonly")
        );
        assert_eq!(client.get_chat_availability("h", "t").await.unwrap(), None);
    }

    /// 参加中は membership に room が載り、自分のルームと作成は room そのものが返る
    #[tokio::test]
    async fn chat_room_lists_and_create_parse_rooms() {
        let server = MockServer::start().await;
        let room = json!({
            "id": "r1", "createdAt": "2026-01-01T00:00:00.000Z", "name": "猫", "description": "",
            "ownerId": "u1", "isMuted": false, "invitationExists": false
        });
        Mock::given(method("POST"))
            .and(path("/api/chat/rooms/joining"))
            .and(body_partial_json(json!({ "limit": 30 })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                { "id": "m1", "createdAt": "2026-01-02T00:00:00.000Z", "userId": "me", "roomId": "r1", "room": room }
            ])))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/chat/rooms/owned"))
            .and(body_partial_json(json!({ "limit": 30 })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([room])))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/chat/rooms/create"))
            .and(body_partial_json(json!({ "name": "猫" })))
            .respond_with(ResponseTemplate::new(200).set_body_json(room.clone()))
            .mount(&server)
            .await;
        let client = MisskeyClient::with_base_url(&server.uri());

        let joining = client.get_chat_rooms_joining("h", "t", 30).await.unwrap();
        assert_eq!(joining[0].room.as_ref().unwrap().id, "r1");
        let owned = client.get_chat_rooms_owned("h", "t", 30).await.unwrap();
        assert_eq!(owned[0].name.as_deref(), Some("猫"));
        let created = client.create_chat_room("h", "t", "猫").await.unwrap();
        assert_eq!(created.owner_id, "u1");
    }

    /// ルームへの書き込みは、それぞれの endpoint に必要な項目を載せて送る
    #[tokio::test]
    async fn chat_room_writes_send_the_expected_bodies() {
        let server = MockServer::start().await;
        for (endpoint, body) in [
            (
                "chat/rooms/invitations/create",
                json!({ "roomId": "r1", "userId": "u2" }),
            ),
            ("chat/rooms/invitations/ignore", json!({ "roomId": "r1" })),
            ("chat/rooms/join", json!({ "roomId": "r1" })),
            ("chat/rooms/leave", json!({ "roomId": "r1" })),
            (
                "chat/rooms/update",
                json!({ "roomId": "r1", "name": "n", "description": "d" }),
            ),
            ("chat/rooms/delete", json!({ "roomId": "r1" })),
            ("chat/rooms/mute", json!({ "roomId": "r1", "mute": true })),
        ] {
            Mock::given(method("POST"))
                .and(path(format!("/api/{endpoint}")))
                .and(body_partial_json(body))
                .respond_with(ResponseTemplate::new(204))
                .expect(1)
                .mount(&server)
                .await;
        }
        let client = MisskeyClient::with_base_url(&server.uri());

        client
            .invite_to_chat_room("h", "t", "r1", "u2")
            .await
            .unwrap();
        client
            .ignore_chat_room_invitation("h", "t", "r1")
            .await
            .unwrap();
        client.join_chat_room("h", "t", "r1").await.unwrap();
        client.leave_chat_room("h", "t", "r1").await.unwrap();
        client
            .update_chat_room("h", "t", "r1", "n", "d")
            .await
            .unwrap();
        client.delete_chat_room("h", "t", "r1").await.unwrap();
        client.mute_chat_room("h", "t", "r1", true).await.unwrap();
    }

    fn raw_note_json(id: &str, text: &str) -> Value {
        json!({
            "id": id,
            "createdAt": "2025-01-01T00:00:00.000Z",
            "text": text,
            "cw": null,
            "user": {"id": "u1", "username": "testuser"},
            "visibility": "public",
            "poll": null,
            "replyId": null,
            "renoteId": null,
            "channelId": null,
            "reactionAcceptance": null,
            "uri": null,
            "url": null,
            "updatedAt": null,
            "reply": null,
            "renote": null,
            "myReaction": null
        })
    }

    #[tokio::test]
    async fn request_success() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/test/endpoint"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"ok": true})))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let result = client
            .request("unused", "token", "test/endpoint", json!({}))
            .await
            .unwrap();
        assert_eq!(result["ok"], true);
    }

    #[tokio::test]
    async fn mutings_collects_mutee_ids_and_expiry() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/mute/list"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                { "id": "muting1", "muteeId": "userA", "expiresAt": "2026-10-25T06:30:00.000Z", "mutee": { "id": "userA" } },
                { "id": "muting2", "muteeId": "userB", "expiresAt": null, "mutee": { "id": "userB" } }
            ])))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let mutings = client.mutings("h", "token").await.unwrap();
        assert_eq!(
            mutings,
            vec![
                Muting {
                    mutee_id: "userA".to_string(),
                    expires_at: Some("2026-10-25T06:30:00.000Z".to_string()),
                },
                Muting {
                    mutee_id: "userB".to_string(),
                    expires_at: None,
                },
            ]
        );
    }

    /// レジストリの読み書き (notedeck#330 の push の登録)。アプリのトークンで書いた項目は
    /// そのトークン専用の領域に入る。無い項目は None
    #[tokio::test]
    async fn registry_get_returns_none_for_missing_key_and_set_sends_scope() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/i/registry/get"))
            .and(wiremock::matchers::body_partial_json(
                json!({ "key": "missing" }),
            ))
            .respond_with(ResponseTemplate::new(400).set_body_json(json!({
                "error": { "code": "NO_SUCH_KEY", "message": "No such key.", "id": "x" }
            })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/i/registry/get"))
            .and(wiremock::matchers::body_partial_json(
                json!({ "key": "k1" }),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "state": "done" })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/i/registry/set"))
            .and(wiremock::matchers::body_json(json!({
                "i": "t",
                "scope": ["notedeck", "push"],
                "key": "k1",
                "value": { "state": "pending" },
            })))
            .respond_with(ResponseTemplate::new(204))
            .expect(1)
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let scope = ["notedeck", "push"];
        assert_eq!(
            client
                .registry_get("h", "t", &scope, "missing")
                .await
                .unwrap(),
            None
        );
        assert_eq!(
            client.registry_get("h", "t", &scope, "k1").await.unwrap(),
            Some(json!({ "state": "done" }))
        );
        client
            .registry_set("h", "t", &scope, "k1", json!({ "state": "pending" }))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn test_notification_posts_to_the_endpoint() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notifications/test-notification"))
            .respond_with(ResponseTemplate::new(204))
            .expect(1)
            .mount(&server)
            .await;
        let client = MisskeyClient::with_base_url(&server.uri());
        client.test_notification("h", "t").await.unwrap();
    }

    /// push の購読の解除は三つ組で所有を示す。トークンが空なら未認証で呼ぶ
    /// (トークンを失った後の解除、notedeck#330 §5.3)
    #[tokio::test]
    async fn sw_unregister_sends_the_triple_without_token() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/sw/unregister"))
            .and(wiremock::matchers::body_json(json!({
                "endpoint": "https://push.example/e",
                "auth": "a",
                "publickey": "p",
            })))
            .respond_with(ResponseTemplate::new(204))
            .expect(1)
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        client
            .sw_unregister("h", "", "https://push.example/e", "a", "p")
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn request_includes_token() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/i"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({})))
            .expect(1)
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let _ = client.request("h", "my-secret-token", "i", json!({})).await;

        // Verify the mock was hit (if token wasn't injected into body, request would still succeed)
    }

    #[tokio::test]
    async fn request_api_error() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/show"))
            .respond_with(ResponseTemplate::new(404).set_body_json(
                json!({"error": {"message": "No such note", "code": "NO_SUCH_NOTE"}}),
            ))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let err = client
            .request("h", "token", "notes/show", json!({"noteId": "n1"}))
            .await
            .unwrap_err();
        assert_eq!(err.code(), "API");
        assert!(err.to_string().contains("No such note"));
    }

    #[tokio::test]
    async fn request_rate_limited_reads_retry_after_header() {
        // #1271: 429 は一般の API エラーと分け、Retry-After (秒) を ms にして返す
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/timeline"))
            .respond_with(
                ResponseTemplate::new(429)
                    .insert_header("Retry-After", "7")
                    .set_body_json(json!({"error": {
                        "message": "Rate limit exceeded. Please try again later.",
                        "code": "RATE_LIMIT_EXCEEDED",
                        "id": "d5826d14-3982-4d2e-8011-b9e9f02499ef",
                        "info": {"total": 10, "remaining": 0, "reset": 1, "resetMs": 1000}
                    }})),
            )
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let err = client
            .request("h", "token", "notes/timeline", json!({}))
            .await
            .unwrap_err();
        assert_eq!(err.code(), "RATE_LIMITED");
        assert!(matches!(
            err,
            NoteDeckError::RateLimited {
                retry_after_ms: Some(7000),
                ..
            }
        ));
    }

    #[tokio::test]
    async fn request_rate_limited_falls_back_to_reset_ms() {
        // ヘッダーが無ければ本文 info.resetMs (絶対時刻 epoch ms) から残り時間を出す
        let server = MockServer::start().await;
        let reset_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64
            + 30_000;
        Mock::given(method("POST"))
            .and(path("/api/notes/timeline"))
            .respond_with(ResponseTemplate::new(429).set_body_json(json!({"error": {
                "code": "RATE_LIMIT_EXCEEDED",
                "info": {"resetMs": reset_ms}
            }})))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let err = client
            .request("h", "token", "notes/timeline", json!({}))
            .await
            .unwrap_err();
        let NoteDeckError::RateLimited {
            retry_after_ms: Some(ms),
            ..
        } = err
        else {
            panic!("expected RateLimited with retry_after_ms, got {err:?}");
        };
        assert!((20_000..=30_000).contains(&ms), "retry_after_ms = {ms}");
    }

    #[tokio::test]
    async fn request_rate_limited_without_hint() {
        // 429 だけで待ち時間の手がかりが無い (古いサーバー / プロキシ) ときは None
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/test"))
            .respond_with(ResponseTemplate::new(429).set_body_string(""))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let err = client
            .request("h", "token", "test", json!({}))
            .await
            .unwrap_err();
        assert!(matches!(
            err,
            NoteDeckError::RateLimited {
                retry_after_ms: None,
                ..
            }
        ));
    }

    #[tokio::test]
    async fn request_api_error_without_message() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/test"))
            .respond_with(ResponseTemplate::new(500).set_body_string(""))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let err = client
            .request("h", "token", "test", json!({}))
            .await
            .unwrap_err();
        assert_eq!(err.code(), "API");
        // Falls back to endpoint (status)
        assert!(err.to_string().contains("test"));
    }

    #[tokio::test]
    async fn request_empty_response() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/delete"))
            .respond_with(ResponseTemplate::new(200).set_body_string(""))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let result = client
            .request("h", "token", "notes/delete", json!({}))
            .await
            .unwrap();
        assert_eq!(result, Value::Null);
    }

    #[tokio::test]
    async fn get_timeline_parses_notes() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/timeline"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                raw_note_json("n1", "Hello"),
                raw_note_json("n2", "World"),
            ])))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let notes = client
            .get_timeline(
                "h",
                "token",
                "acc1",
                &TimelineKey::parse("home").unwrap(),
                TimelineOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(notes.len(), 2);
        assert_eq!(notes[0].id, "n1");
        assert_eq!(notes[0].text.as_deref(), Some("Hello"));
        assert_eq!(notes[0].account_id, "acc1");
        assert_eq!(notes[1].id, "n2");
    }

    #[tokio::test]
    async fn get_note_returns_normalized() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/show"))
            .respond_with(ResponseTemplate::new(200).set_body_json(raw_note_json("n1", "test")))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let note = client.get_note("h", "token", "acc1", "n1").await.unwrap();
        assert_eq!(note.id, "n1");
        assert_eq!(note.server_host, "h");
    }

    #[tokio::test]
    async fn create_note_parses_response() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/create"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"createdNote": raw_note_json("n1", "posted")})),
            )
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let params = CreateNoteParams {
            text: Some("posted".into()),
            cw: None,
            visibility: Some("public".into()),
            local_only: None,
            mode_flags: None,
            reply_id: None,
            renote_id: None,
            file_ids: None,
            poll: None,
            scheduled_at: None,
        };
        let note = client
            .create_note("h", "token", "acc1", params)
            .await
            .unwrap();
        assert_eq!(note.id, "n1");
        assert_eq!(note.text.as_deref(), Some("posted"));
    }

    #[tokio::test]
    async fn delete_note_succeeds() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/delete"))
            .respond_with(ResponseTemplate::new(200).set_body_string(""))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        client.delete_note("h", "token", "n1").await.unwrap();
    }

    #[tokio::test]
    async fn create_reaction_succeeds() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/reactions/create"))
            .respond_with(ResponseTemplate::new(200).set_body_string(""))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        client
            .create_reaction("h", "token", "n1", ":star:")
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn vote_poll_succeeds() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/polls/vote"))
            .respond_with(ResponseTemplate::new(200).set_body_string(""))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        client.vote_poll("h", "token", "n1", 2).await.unwrap();
    }

    #[tokio::test]
    async fn get_notifications_parses() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/i/notifications"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
                "id": "notif1",
                "createdAt": "2025-01-01T00:00:00.000Z",
                "type": "reaction",
                "user": {"id": "u1", "username": "taka"},
                "note": raw_note_json("n1", "test"),
                "reaction": ":star:"
            }])))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let notifs = client
            .get_notifications("h", "token", "acc1", TimelineOptions::default(), false)
            .await
            .unwrap();
        assert_eq!(notifs.len(), 1);
        assert_eq!(notifs[0].notification_type, "reaction");
        assert_eq!(notifs[0].reaction.as_deref(), Some(":star:"));
    }

    /// 通知の取得は既読にするかを明示で送る。本家の既定は true (取得しただけで
    /// 全部既読) なので、アプリは false を明示し、見たときの取得だけ true にする
    #[tokio::test]
    async fn get_notifications_sends_mark_as_read_explicitly() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/i/notifications"))
            .and(body_partial_json(json!({ "markAsRead": false })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([])))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/i/notifications-grouped"))
            .and(body_partial_json(json!({ "markAsRead": true })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([])))
            .expect(1)
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        client
            .get_notifications("h", "token", "acc1", TimelineOptions::default(), false)
            .await
            .unwrap();
        client
            .get_notifications_grouped("h", "token", "acc1", TimelineOptions::default(), true)
            .await
            .unwrap();
    }

    /// 未読数は `i` の unreadNotificationsCount から取る (専用エンドポイントは本家に無い)
    #[tokio::test]
    async fn get_unread_notification_count_reads_i() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/i"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "id": "u1",
                "unreadNotificationsCount": 3,
                "hasUnreadNotification": true
            })))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let count = client
            .get_unread_notification_count("h", "token")
            .await
            .unwrap();
        assert_eq!(count, 3);
    }

    #[tokio::test]
    async fn get_notifications_parses_role_assigned() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/i/notifications"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
                "id": "notif1",
                "createdAt": "2025-01-01T00:00:00.000Z",
                "type": "roleAssigned",
                "role": {
                    "id": "role1",
                    "name": "Active",
                    "color": "#ff0000",
                    "iconUrl": "https://example.com/role.png",
                    "description": "active users",
                    "displayOrder": 0,
                    "isModerator": false
                }
            }])))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let notifs = client
            .get_notifications("h", "token", "acc1", TimelineOptions::default(), false)
            .await
            .unwrap();
        assert_eq!(notifs.len(), 1);
        assert_eq!(notifs[0].notification_type, "roleAssigned");
        let role = notifs[0].role.as_ref().expect("role present");
        assert_eq!(role.name, "Active");
        assert_eq!(role.color.as_deref(), Some("#ff0000"));
        assert_eq!(
            role.icon_url.as_deref(),
            Some("https://example.com/role.png")
        );
    }

    #[tokio::test]
    async fn search_notes_parses() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/search"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!([raw_note_json("n1", "Rust is great")])),
            )
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let notes = client
            .search_notes("h", "token", "acc1", "Rust", SearchOptions::default())
            .await
            .unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].text.as_deref(), Some("Rust is great"));
    }

    #[test]
    fn misskey_id_at_encodes_time_part() {
        // misskey.flowers の実 ID apfldnaym0v100e3 (createdAt 2026-08-02T16:41:40.666Z)
        assert_eq!(misskey_id_at(1_785_688_900_666), "apfldnay");
        assert_eq!(misskey_id_at(TIME2000_MS), "00000000");
        // 2000 年より前は下限に丸める
        assert_eq!(misskey_id_at(0), "00000000");
    }

    #[tokio::test]
    async fn search_notes_hanami_uses_hanamisearch_endpoint() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/hanamisearch-v1"))
            .and(body_partial_json(
                json!({ "query": "rust", "sinceId": "apfldnay", "untilId": "apfldnay" }),
            ))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!([raw_note_json("n1", "rust note")])),
            )
            .mount(&server)
            .await;

        let mut options = SearchOptions::default();
        options.since_date = Some(1_785_688_900_666);
        options.until_date = Some(1_785_688_900_666);
        let client = MisskeyClient::with_base_url(&server.uri());
        let notes = client
            .search_notes_hanami("h", "token", "acc1", "rust", options)
            .await
            .unwrap();
        assert_eq!(notes.len(), 1);
    }

    #[tokio::test]
    async fn search_notes_hanami_prefers_explicit_pagination_ids() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/hanamisearch-v1"))
            .and(body_partial_json(json!({ "untilId": "n42" })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([])))
            .mount(&server)
            .await;

        let mut options = SearchOptions::default();
        options.until_id = Some("n42".to_string());
        options.until_date = Some(1_785_688_900_666);
        let client = MisskeyClient::with_base_url(&server.uri());
        client
            .search_notes_hanami("h", "token", "acc1", "rust", options)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn get_user_detail_parses() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/users/show"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "id": "u1",
                "username": "taka",
                "host": null,
                "name": "Taka",
                "avatarUrl": null,
                "bannerUrl": null,
                "description": "hello",
                "followersCount": 10,
                "followingCount": 5,
                "notesCount": 100,
                "createdAt": "2024-01-01T00:00:00.000Z"
            })))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let user = client
            .get_user_detail("h", "token", "acc1", "u1")
            .await
            .unwrap();
        assert_eq!(user.username, "taka");
        assert_eq!(user.followers_count, 10);
        assert_eq!(user.notes_count, 100);
    }

    #[tokio::test]
    async fn get_server_emojis_parses() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/emojis"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "emojis": [
                    {"name": "blobcat", "url": "https://example.com/blobcat.png", "category": "blob", "aliases": ["neko"]}
                ]
            })))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let emojis = client.get_server_emojis("h", "token").await.unwrap();
        assert_eq!(emojis.len(), 1);
        assert_eq!(emojis[0].name, "blobcat");
        assert_eq!(emojis[0].aliases, vec!["neko"]);
    }

    #[tokio::test]
    async fn get_user_lists_parses() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/users/lists/list"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                {"id": "l1", "name": "Friends", "isPublic": false},
                {"id": "l2", "name": "Tech", "isPublic": true}
            ])))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let lists = client.get_user_lists("h", "token").await.unwrap();
        assert_eq!(lists.len(), 2);
        assert_eq!(lists[0].name, "Friends");
    }

    #[tokio::test]
    async fn get_favorites_unwraps_note_field() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/i/favorites"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                {"id": "fav1", "note": raw_note_json("n1", "fav note")}
            ])))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let notes = client
            .get_favorites("h", "token", "acc1", 20, None, None)
            .await
            .unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].id, "n1");
        assert_eq!(notes[0].text.as_deref(), Some("fav note"));
        // お気に入りのページングはこの ID で進む (ノート ID ではない)
        assert_eq!(notes[0].favorite_id.as_deref(), Some("fav1"));
    }

    #[tokio::test]
    async fn follow_user_succeeds() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/following/create"))
            .respond_with(ResponseTemplate::new(200).set_body_string(""))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        client.follow_user("h", "token", "u1").await.unwrap();
    }

    #[tokio::test]
    async fn cancel_follow_request_succeeds() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/following/requests/cancel"))
            .and(body_partial_json(json!({ "userId": "u1" })))
            .respond_with(ResponseTemplate::new(200).set_body_string(""))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        client
            .cancel_follow_request("h", "token", "u1")
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn extract_reaction_palette_valid() {
        let data = json!([
            [["client", "preferences", "sync"], [{"id": "default", "name": "Default", "emojis": [":star:", ":heart:", ":thumbsup:"]}]]
        ]);
        let result = MisskeyClient::extract_reaction_palette(&data).unwrap();
        assert_eq!(result, vec![":star:", ":heart:", ":thumbsup:"]);
    }

    #[tokio::test]
    async fn extract_reaction_palette_empty() {
        let data = json!([]);
        assert!(MisskeyClient::extract_reaction_palette(&data).is_none());
    }

    #[tokio::test]
    async fn get_note_children_parses() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/children"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!([raw_note_json("r1", "reply")])),
            )
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let notes = client
            .get_note_children("h", "token", "acc1", "n1", 20)
            .await
            .unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].id, "r1");
    }

    #[tokio::test]
    async fn get_registry_value_returns_some_on_hit() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/i/registry/get"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!("dark-theme-id")))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let scope = vec![
            "client".to_string(),
            "preferences".to_string(),
            "sync".to_string(),
        ];
        let result = client
            .get_registry_value("h", "token", &scope, "theme:dark")
            .await
            .unwrap();
        assert_eq!(result, Some(json!("dark-theme-id")));
    }

    #[tokio::test]
    async fn get_registry_value_returns_none_on_no_such_key() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/i/registry/get"))
            .respond_with(
                ResponseTemplate::new(404).set_body_json(
                    json!({"error": {"message": "No such key", "code": "NO_SUCH_KEY"}}),
                ),
            )
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let scope = vec!["client".to_string(), "base".to_string()];
        let result = client
            .get_registry_value("h", "token", &scope, "missing")
            .await
            .unwrap();
        assert_eq!(result, None);
    }

    #[tokio::test]
    async fn set_registry_value_round_trip() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/i/registry/set"))
            .respond_with(ResponseTemplate::new(204).set_body_string(""))
            .expect(1)
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let scope = vec![
            "client".to_string(),
            "preferences".to_string(),
            "sync".to_string(),
        ];
        client
            .set_registry_value("h", "token", &scope, "theme:dark", json!("my-theme"))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn remove_registry_value_swallows_no_such_key() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/i/registry/remove"))
            .respond_with(
                ResponseTemplate::new(404).set_body_json(
                    json!({"error": {"message": "No such key", "code": "NO_SUCH_KEY"}}),
                ),
            )
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let scope = vec!["client".to_string(), "base".to_string()];
        client
            .remove_registry_value("h", "token", &scope, "missing")
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn list_registry_keys_parses_type_map() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/i/registry/keys-with-type"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"theme:dark": "string", "plugins": "array"})),
            )
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let scope = vec![
            "client".to_string(),
            "preferences".to_string(),
            "sync".to_string(),
        ];
        let result = client
            .list_registry_keys("h", "token", &scope)
            .await
            .unwrap();
        assert_eq!(result.get("theme:dark").map(String::as_str), Some("string"));
        assert_eq!(result.get("plugins").map(String::as_str), Some("array"));
    }

    // --- Chat user hydration (#460) ---

    fn null_user_chat_message_json(id: &str, from: &str, to: &str) -> Value {
        json!({
            "id": id,
            "createdAt": "2025-01-01T00:00:00.000Z",
            "fromUserId": from,
            "fromUser": null,
            "toUserId": to,
            "toUser": null,
            "toRoomId": null,
            "toRoom": null,
            "text": "hi",
            "fileId": null,
            "file": null,
            "isRead": false,
            "reactions": []
        })
    }

    fn user_show_response_for(ids: &[(&str, &str)]) -> Value {
        let arr: Vec<Value> = ids
            .iter()
            .map(|(id, name)| {
                json!({
                    "id": id,
                    "username": name,
                    "name": name,
                    "host": null,
                    "avatarUrl": format!("https://example.com/{name}.png"),
                    "emojis": {}
                })
            })
            .collect();
        Value::Array(arr)
    }

    #[tokio::test]
    async fn get_users_bulk_returns_users() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/users/show"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(user_show_response_for(&[("u1", "alice"), ("u2", "bob")])),
            )
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let users = client
            .get_users_bulk("h", "token", &["u1".to_string(), "u2".to_string()])
            .await
            .unwrap();
        assert_eq!(users.len(), 2);
        assert_eq!(users[0].username, "alice");
        assert_eq!(users[1].username, "bob");
    }

    #[tokio::test]
    async fn get_users_bulk_empty_input_returns_empty_without_request() {
        let client = MisskeyClient::with_base_url("http://127.0.0.1:1");
        let users = client.get_users_bulk("h", "token", &[]).await.unwrap();
        assert!(users.is_empty());
    }

    #[tokio::test]
    async fn get_chat_user_messages_hydrates_null_users() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/chat/messages/user-timeline"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                null_user_chat_message_json("m1", "u_other", "u_self"),
                null_user_chat_message_json("m2", "u_self", "u_other"),
            ])))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/users/show"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(user_show_response_for(&[
                    ("u_self", "me"),
                    ("u_other", "they"),
                ])),
            )
            .expect(1)
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let msgs = client
            .get_chat_user_messages("h", "token", "u_other", 30, None, None)
            .await
            .unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].from_user.as_ref().unwrap().username, "they");
        assert_eq!(msgs[0].to_user.as_ref().unwrap().username, "me");
        assert_eq!(msgs[1].from_user.as_ref().unwrap().username, "me");
        assert_eq!(msgs[1].to_user.as_ref().unwrap().username, "they");
    }

    #[tokio::test]
    async fn hydrate_keeps_user_with_decorations_and_skips_show() {
        let server = MockServer::start().await;
        // 埋め込み fromUser が既にデコを持つなら users/show は呼ばれない
        Mock::given(method("POST"))
            .and(path("/api/users/show"))
            .respond_with(ResponseTemplate::new(500))
            .expect(0)
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/chat/messages/room-timeline"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
                "id": "m1",
                "createdAt": "2025-01-01T00:00:00.000Z",
                "fromUserId": "u1",
                "fromUser": {
                    "id": "u1", "username": "alice", "name": "Alice",
                    "host": null, "avatarUrl": null, "emojis": {},
                    "avatarDecorations": [{"id": "d1", "url": "https://example.com/d1.png"}]
                },
                "toUserId": null,
                "toUser": null,
                "toRoomId": "r1",
                "toRoom": {"id": "r1", "name": "Room", "description": null},
                "text": "hi",
                "fileId": null,
                "file": null,
                "isRead": null,
                "reactions": []
            }])))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let msgs = client
            .get_chat_room_messages("h", "token", "r1", 30, None, None)
            .await
            .unwrap();
        assert_eq!(msgs.len(), 1);
        let from = msgs[0].from_user.as_ref().unwrap();
        assert_eq!(from.username, "alice");
        assert_eq!(from.avatar_decorations.len(), 1);
    }

    #[tokio::test]
    async fn hydrate_refetches_room_user_missing_decorations() {
        // room-timeline は fromUser を埋め込むが Misskey が avatarDecorations を
        // 含めない場合がある。デコ欠落を hydrate トリガーにして users/show で
        // 補完することで、グループチャットでもアバターデコが出るようにする。
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/chat/messages/room-timeline"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
                "id": "m1",
                "createdAt": "2025-01-01T00:00:00.000Z",
                "fromUserId": "u1",
                "fromUser": {
                    "id": "u1", "username": "alice", "name": "Alice",
                    "host": null, "avatarUrl": null, "emojis": {}
                },
                "toUserId": null,
                "toUser": null,
                "toRoomId": "r1",
                "toRoom": {"id": "r1", "name": "Room", "description": null},
                "text": "hi",
                "fileId": null,
                "file": null,
                "isRead": null,
                "reactions": []
            }])))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/users/show"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
                "id": "u1", "username": "alice", "name": "Alice",
                "host": null, "avatarUrl": null, "emojis": {},
                "avatarDecorations": [{"id": "d1", "url": "https://example.com/d1.png"}]
            }])))
            .expect(1)
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let msgs = client
            .get_chat_room_messages("h", "token", "r1", 30, None, None)
            .await
            .unwrap();
        assert_eq!(msgs.len(), 1);
        let from = msgs[0].from_user.as_ref().unwrap();
        assert_eq!(from.username, "alice");
        assert_eq!(from.avatar_decorations.len(), 1);
        assert_eq!(from.avatar_decorations[0].id, "d1");
    }

    #[tokio::test]
    async fn hydrate_swallows_users_show_error() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/chat/messages/user-timeline"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                null_user_chat_message_json("m1", "u_other", "u_self"),
            ])))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/users/show"))
            .respond_with(ResponseTemplate::new(500))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let msgs = client
            .get_chat_user_messages("h", "token", "u_other", 30, None, None)
            .await
            .unwrap();
        // 失敗時は null のまま。panic せず messages は返る。
        assert_eq!(msgs.len(), 1);
        assert!(msgs[0].from_user.is_none());
        assert!(msgs[0].to_user.is_none());
    }

    #[tokio::test]
    async fn create_chat_message_to_user_hydrates_sender() {
        // 送信レスポンス (create-to-user) は fromUser を含まないため、自分の
        // メッセージにアバターが出ない。hydrate で送信者を補完する。
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/chat/messages/create-to-user"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "id": "m1",
                "createdAt": "2025-01-01T00:00:00.000Z",
                "fromUserId": "u_self",
                "toUserId": "u_other",
                "toRoomId": null,
                "text": "hi",
                "fileId": null,
                "file": null,
                "isRead": null,
                "reactions": []
            })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/users/show"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                {"id": "u_self", "username": "me", "name": "Me",
                 "host": null, "avatarUrl": "https://example.com/me.png", "emojis": {},
                 "avatarDecorations": [{"id": "d1", "url": "https://example.com/d1.png"}]},
                {"id": "u_other", "username": "they", "name": "They",
                 "host": null, "avatarUrl": null, "emojis": {}}
            ])))
            .expect(1)
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let msg = client
            .create_chat_message_to_user("h", "token", "u_other", Some("hi"), None)
            .await
            .unwrap();
        let from = msg.from_user.as_ref().unwrap();
        assert_eq!(from.username, "me");
        assert_eq!(from.avatar_decorations.len(), 1);
        assert_eq!(msg.to_user.as_ref().unwrap().username, "they");
    }

    // --- Unread chat (#469: messaging/unread → chat/history isRead 集計) ---

    fn unread_chat_history_msg(
        id: &str,
        from_user_id: &str,
        is_read: bool,
        is_room: bool,
    ) -> Value {
        let mut m = json!({
            "id": id,
            "createdAt": "2025-01-01T00:00:00.000Z",
            "fromUserId": from_user_id,
            "fromUser": null,
            "toUserId": null,
            "toUser": null,
            "toRoomId": null,
            "toRoom": null,
            "text": "hi",
            "fileId": null,
            "file": null,
            "isRead": is_read,
            "reactions": []
        });
        if is_room {
            m["toRoomId"] = json!("r1");
            m["toRoom"] = json!({"id": "r1", "name": "R", "description": null});
        } else {
            m["toUserId"] = json!("u_self");
        }
        m
    }

    #[tokio::test]
    async fn get_unread_chat_returns_true_when_other_user_message_is_unread() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/chat/history"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                unread_chat_history_msg("m1", "u_other", false, false),
            ])))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let unread = client
            .get_unread_chat("h", "token", "u_self")
            .await
            .unwrap();
        assert!(unread);
    }

    #[tokio::test]
    async fn get_unread_chat_excludes_self_messages() {
        let server = MockServer::start().await;
        // 自分送信の DM が isRead=false (= 相手未読) でも自分の未読扱いにしない
        Mock::given(method("POST"))
            .and(path("/api/chat/history"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                unread_chat_history_msg("m1", "u_self", false, false),
            ])))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let unread = client
            .get_unread_chat("h", "token", "u_self")
            .await
            .unwrap();
        assert!(!unread);
    }

    #[tokio::test]
    async fn get_unread_chat_returns_false_when_all_read() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/chat/history"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                unread_chat_history_msg("m1", "u_other", true, false),
                unread_chat_history_msg("m2", "u_other", true, true),
            ])))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let unread = client
            .get_unread_chat("h", "token", "u_self")
            .await
            .unwrap();
        assert!(!unread);
    }

    #[tokio::test]
    async fn get_unread_chat_swallows_errors_and_returns_false() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/chat/history"))
            .respond_with(ResponseTemplate::new(500))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let unread = client
            .get_unread_chat("h", "token", "u_self")
            .await
            .unwrap();
        // 両方失敗 → false (panic せず正常 return)
        assert!(!unread);
    }

    #[tokio::test]
    async fn update_following_sends_notify_and_with_replies() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/following/update"))
            .and(body_partial_json(
                json!({ "userId": "u1", "notify": "none", "withReplies": true }),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({})))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        client
            .update_following("h", "token", "u1", Some("none"), Some(true))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn update_following_omits_unset_fields() {
        let server = MockServer::start().await;
        // withReplies のみ指定 → notify は body に含まれないこと
        Mock::given(method("POST"))
            .and(path("/api/following/update"))
            .and(body_partial_json(
                json!({ "userId": "u1", "withReplies": false }),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({})))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        client
            .update_following("h", "token", "u1", None, Some(false))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn update_user_memo_sends_memo() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/users/update-memo"))
            .and(body_partial_json(
                json!({ "userId": "u1", "memo": "friend" }),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({})))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        client
            .update_user_memo("h", "token", "u1", "friend")
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn get_antenna_parses_full_entity() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/antennas/show"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "id": "a1",
                "name": "friends",
                "src": "users",
                "users": ["@alice@example.com"],
                "keywords": [],
                "excludeKeywords": [],
                "caseSensitive": false,
                "localOnly": false,
                "excludeBots": false,
                "withReplies": false,
                "withFile": false,
                "notify": false
            })))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let antenna = client.get_antenna("h", "token", "a1").await.unwrap();
        assert_eq!(antenna.src, "users");
        assert_eq!(antenna.users, vec!["@alice@example.com".to_string()]);
    }

    #[tokio::test]
    async fn update_antenna_round_trips_users() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/antennas/update"))
            .and(body_partial_json(json!({
                "antennaId": "a1",
                "src": "users",
                "users": ["@alice@example.com", "@bob@example.com"]
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "id": "a1",
                "name": "friends",
                "src": "users",
                "users": ["@alice@example.com", "@bob@example.com"]
            })))
            .mount(&server)
            .await;

        let antenna = Antenna {
            id: "a1".to_string(),
            name: "friends".to_string(),
            src: "users".to_string(),
            user_list_id: None,
            users: vec![
                "@alice@example.com".to_string(),
                "@bob@example.com".to_string(),
            ],
            keywords: vec![],
            exclude_keywords: vec![],
            case_sensitive: false,
            local_only: false,
            exclude_bots: false,
            with_replies: false,
            with_file: false,
            notify: false,
        };
        let client = MisskeyClient::with_base_url(&server.uri());
        let updated = client.update_antenna("h", "token", &antenna).await.unwrap();
        assert_eq!(updated.users.len(), 2);
    }

    #[tokio::test]
    async fn search_notes_sends_user_id_filter() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/search"))
            .and(body_partial_json(
                json!({ "query": "rust", "userId": "u1" }),
            ))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!([raw_note_json("n1", "rust note")])),
            )
            .mount(&server)
            .await;

        let mut options = SearchOptions::default();
        options.user_id = Some("u1".to_string());
        let client = MisskeyClient::with_base_url(&server.uri());
        let notes = client
            .search_notes("h", "token", "acc1", "rust", options)
            .await
            .unwrap();
        assert_eq!(notes.len(), 1);
    }

    #[tokio::test]
    async fn search_notes_sends_host_filter() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/search"))
            .and(body_partial_json(json!({ "query": "rust", "host": "." })))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!([raw_note_json("n1", "rust note")])),
            )
            .mount(&server)
            .await;

        let mut options = SearchOptions::default();
        options.host = Some(".".to_string());
        let client = MisskeyClient::with_base_url(&server.uri());
        let notes = client
            .search_notes("h", "token", "acc1", "rust", options)
            .await
            .unwrap();
        assert_eq!(notes.len(), 1);
    }

    #[tokio::test]
    async fn search_notes_omits_host_when_unset_or_empty() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/notes/search"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([])))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        client
            .search_notes("h", "token", "acc1", "rust", SearchOptions::default())
            .await
            .unwrap();
        let mut empty = SearchOptions::default();
        empty.host = Some(String::new());
        client
            .search_notes("h", "token", "acc1", "rust", empty)
            .await
            .unwrap();

        let requests = server.received_requests().await.unwrap();
        assert_eq!(requests.len(), 2);
        for req in &requests {
            let body: serde_json::Value = serde_json::from_slice(&req.body).unwrap();
            assert!(body.get("host").is_none(), "host must be absent: {body}");
        }
    }

    #[tokio::test]
    async fn get_user_detail_parses_memo_notify_with_replies() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/users/show"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "id": "u1",
                "username": "taka",
                "host": null,
                "name": "Taka",
                "createdAt": "2024-01-01T00:00:00.000Z",
                "memo": "my note",
                "notify": "normal",
                "withReplies": true
            })))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let user = client
            .get_user_detail("h", "token", "acc1", "u1")
            .await
            .unwrap();
        assert_eq!(user.memo.as_deref(), Some("my note"));
        assert_eq!(user.notify.as_deref(), Some("normal"));
        assert_eq!(user.with_replies, Some(true));
    }

    /// users/show 応答に同梱される pinnedNoteIds / pinnedNotes を normalize する
    /// (notedeck#632: プロフィール表示を追加往復なしの 1 リクエストで完結させる)。
    #[tokio::test]
    async fn get_user_detail_normalizes_pinned_notes() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/users/show"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "id": "u1",
                "username": "taka",
                "createdAt": "2024-01-01T00:00:00.000Z",
                "pinnedNoteIds": ["n1", "n2"],
                "pinnedNotes": [
                    raw_note_json("n1", "pinned one"),
                    raw_note_json("n2", "pinned two"),
                ]
            })))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let user = client
            .get_user_detail("h", "token", "acc1", "u1")
            .await
            .unwrap();
        assert_eq!(user.pinned_note_ids, vec!["n1", "n2"]);
        assert_eq!(user.pinned_notes.len(), 2);
        assert_eq!(user.pinned_notes[0].text.as_deref(), Some("pinned one"));
        // ピン留めノートも他経路の note と同じく account/server が刻印される
        assert_eq!(user.pinned_notes[0].account_id, "acc1");
        assert_eq!(user.pinned_notes[0].server_host, "h");
    }

    /// pinnedNotes を返さない (古い/フォーク) サーバーでも空配列に落ちる
    #[tokio::test]
    async fn get_user_detail_defaults_pinned_notes_to_empty() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/users/show"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "id": "u1",
                "username": "taka",
                "createdAt": "2024-01-01T00:00:00.000Z"
            })))
            .mount(&server)
            .await;

        let client = MisskeyClient::with_base_url(&server.uri());
        let user = client
            .get_user_detail("h", "token", "acc1", "u1")
            .await
            .unwrap();
        assert!(user.pinned_note_ids.is_empty());
        assert!(user.pinned_notes.is_empty());
    }
}
