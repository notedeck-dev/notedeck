//! messaging のデータ系コマンド本体 (#1106 段階 0b)。各関数は `&Core` と引数を取り、
//! コマンド表 (commands/table.rs) から呼ばれる。

use notecli::db::Database;
use notecli::models::{
    ChatMessage, ChatRoomDetail, ChatRoomInvitation, ChatRoomMembership, NormalizedNotification,
    TimelineOptions,
};

use crate::context::Core;
use crate::error::Result;

/// REST レスポンスで取得した chat メッセージを DB に upsert する。呼び出し側は
/// `Core::spawn_archive_write` で blocking スレッドに乗せ、返事を待たせない。
/// `cache` フラグが false なら何もしない (`chat.cacheEnabled = false` 時の opt-out)。
fn cache_chat_response(
    db: &Database,
    msgs: &[ChatMessage],
    account_id: &str,
    host: &str,
    cache: Option<bool>,
) -> Result<()> {
    if !cache.unwrap_or(true) || msgs.is_empty() {
        return Ok(());
    }
    // user_id が取れない (account 削除直後等) は skip
    let Ok(Some(account)) = db.get_account(account_id) else {
        return Ok(());
    };
    db.cache_chat_messages(msgs, account_id, &account.user_id, host)?;
    Ok(())
}

// --- Notifications ---

// --- Unread chat ---

// --- Chat ---

// --- Cached chat (offline-first hydrate / gap reconcile 用) ---

// --- Chat reactions ---

// --- Chat delete ---

pub async fn api_get_notifications(
    core: &Core,
    account_id: String,
    options: Option<TimelineOptions>,
) -> Result<Vec<NormalizedNotification>> {
    let (client, host, token) = core.authed(&account_id).await?;
    client
        .get_notifications(
            &host,
            &token,
            &account_id,
            options.unwrap_or_default(),
            false,
        )
        .await
}

pub async fn api_get_notifications_grouped(
    core: &Core,
    account_id: String,
    options: Option<TimelineOptions>,
) -> Result<Vec<NormalizedNotification>> {
    let (client, host, token) = core.authed(&account_id).await?;
    client
        .get_notifications_grouped(
            &host,
            &token,
            &account_id,
            options.unwrap_or_default(),
            false,
        )
        .await
}

pub async fn api_get_unread_notification_count(core: &Core, account_id: String) -> Result<i64> {
    let (client, host, token) = core.authed(&account_id).await?;
    client.get_unread_notification_count(&host, &token).await
}

pub async fn api_mark_all_notifications_as_read(core: &Core, account_id: String) -> Result<()> {
    let (client, host, token) = core.authed(&account_id).await?;
    client.mark_all_notifications_as_read(&host, &token).await
}

/// 通知カラムを見たときの既読化。`i/notifications` を `markAsRead: true` で 1 件だけ取る
/// (本家はその取得でその口座の通知を全部既読にする)。`write:notifications` 権限が
/// 要らないので、明示の全既読と違って既存のトークンで通る
pub async fn api_read_notifications_on_view(core: &Core, account_id: String) -> Result<()> {
    let (client, host, token) = core.authed(&account_id).await?;
    client
        .get_notifications(
            &host,
            &token,
            &account_id,
            TimelineOptions::new(1, None, None),
            true,
        )
        .await?;
    Ok(())
}

pub async fn api_get_unread_chat(core: &Core, account_id: String) -> Result<bool> {
    let (client, host, token) = core.authed(&account_id).await?;
    // notecli #9 (#469) で `messaging/unread` 廃止に伴い `chat/history` の
    // isRead 集計に切り替わったため、自分送信メッセージ除外用に user_id を渡す。
    let me_user_id = match core.accounts()?.get(&account_id) {
        Ok(Some(account)) => account.user_id.clone(),
        _ => return Ok(false),
    };
    client.get_unread_chat(&host, &token, &me_user_id).await
}

pub async fn api_get_chat_history(
    core: &Core,
    account_id: String,
    limit: Option<i64>,
    room: Option<bool>,
    cache: Option<bool>,
) -> Result<Vec<ChatMessage>> {
    let (client, host, token) = core.authed(&account_id).await?;
    let mut msgs = client
        .get_chat_history(&host, &token, limit.unwrap_or(100), room.unwrap_or(false))
        .await?;
    ChatMessage::fill_account_id(&mut msgs, &account_id);
    let cached = msgs.clone();
    core.spawn_archive_write(move |db| cache_chat_response(db, &cached, &account_id, &host, cache));
    Ok(msgs)
}

pub async fn api_get_chat_user_messages(
    core: &Core,
    account_id: String,
    user_id: String,
    limit: Option<i64>,
    since_id: Option<String>,
    until_id: Option<String>,
    cache: Option<bool>,
) -> Result<Vec<ChatMessage>> {
    let (client, host, token) = core.authed(&account_id).await?;
    let mut msgs = client
        .get_chat_user_messages(
            &host,
            &token,
            &user_id,
            limit.unwrap_or(30),
            since_id.as_deref(),
            until_id.as_deref(),
        )
        .await?;
    ChatMessage::fill_account_id(&mut msgs, &account_id);
    let cached = msgs.clone();
    core.spawn_archive_write(move |db| cache_chat_response(db, &cached, &account_id, &host, cache));
    Ok(msgs)
}

pub async fn api_get_chat_room_messages(
    core: &Core,
    account_id: String,
    room_id: String,
    limit: Option<i64>,
    since_id: Option<String>,
    until_id: Option<String>,
    cache: Option<bool>,
) -> Result<Vec<ChatMessage>> {
    let (client, host, token) = core.authed(&account_id).await?;
    let mut msgs = client
        .get_chat_room_messages(
            &host,
            &token,
            &room_id,
            limit.unwrap_or(30),
            since_id.as_deref(),
            until_id.as_deref(),
        )
        .await?;
    ChatMessage::fill_account_id(&mut msgs, &account_id);
    let cached = msgs.clone();
    core.spawn_archive_write(move |db| cache_chat_response(db, &cached, &account_id, &host, cache));
    Ok(msgs)
}

/// Misskey 新 Chat API の `chat/messages/create-to-{user,room}` をラップする。
/// `text` / `file_id` は両方 Option で、どちらか一方は必須 (Misskey 側で
/// バリデーション)。`user_id` / `room_id` も両方 Option で、どちらか一方は必須
/// (こちらは本関数で先回り検証)。
pub async fn api_create_chat_message(
    core: &Core,
    account_id: String,
    user_id: Option<String>,
    room_id: Option<String>,
    text: Option<String>,
    file_id: Option<String>,
) -> Result<ChatMessage> {
    let (client, host, token) = core.authed(&account_id).await?;
    let text_ref = text.as_deref();
    let file_id_ref = file_id.as_deref();
    let mut msg = match (user_id, room_id) {
        (Some(uid), _) => {
            client
                .create_chat_message_to_user(&host, &token, &uid, text_ref, file_id_ref)
                .await?
        }
        (_, Some(rid)) => {
            client
                .create_chat_message_to_room(&host, &token, &rid, text_ref, file_id_ref)
                .await?
        }
        _ => {
            return Err(notecli::error::NoteDeckError::InvalidInput(
                "Either userId or roomId is required".to_string(),
            ))
        }
    };
    msg.account_id = account_id.clone();
    // 送信メッセージも DB に書く (WS で同じ msg が往復するが UPSERT で冪等)。索引が無ければ省く
    let cached = msg.clone();
    core.spawn_archive_write(move |db| {
        cache_chat_response(db, std::slice::from_ref(&cached), &account_id, &host, None)
    });
    Ok(msg)
}

pub async fn api_get_cached_chat_history(
    core: &Core,
    account_id: String,
    limit: Option<i64>,
) -> Result<Vec<ChatMessage>> {
    core.blocking(move |db| db.get_cached_chat_history(&account_id, limit.unwrap_or(100)))
        .await
}

pub async fn api_get_cached_chat_thread_messages(
    core: &Core,
    account_id: String,
    thread_id: String,
    until_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<ChatMessage>> {
    core.blocking(move |db| {
        db.get_cached_chat_thread_messages(
            &account_id,
            &thread_id,
            until_id.as_deref(),
            limit.unwrap_or(30),
        )
    })
    .await
}

pub async fn api_get_cached_chat_latest_message_id(
    core: &Core,
    account_id: String,
    thread_id: String,
) -> Result<Option<String>> {
    core.blocking(move |db| db.get_cached_chat_latest_message_id(&account_id, &thread_id))
        .await
}

pub async fn api_react_chat_message(
    core: &Core,
    account_id: String,
    message_id: String,
    reaction: String,
) -> Result<()> {
    let (client, host, token) = core.authed(&account_id).await?;
    client
        .react_chat_message(&host, &token, &message_id, &reaction)
        .await
}

pub async fn api_unreact_chat_message(
    core: &Core,
    account_id: String,
    message_id: String,
    reaction: String,
) -> Result<()> {
    let (client, host, token) = core.authed(&account_id).await?;
    client
        .unreact_chat_message(&host, &token, &message_id, &reaction)
        .await
}

/// Misskey 新 Chat API の `chat/messages/delete` をラップする (#468)。
/// Misskey はハード削除のみで、削除成功後 WS `chat:deleted` event が
/// 配信される。notecli 側の streaming.rs がそれを受けて
/// `chat_messages_cache` から自動削除し、フロントには
/// `stream-chat-message-deleted` event が emit される。フロントの
/// QuerySubscription はその event を受けて UI からも消すため、
/// この command の呼び出し側で楽観更新は不要。
pub async fn api_delete_chat_message(
    core: &Core,
    account_id: String,
    message_id: String,
) -> Result<()> {
    let (client, host, token) = core.authed(&account_id).await?;
    client.delete_chat_message(&host, &token, &message_id).await
}

/// サーバー検索の結果はキャッシュに書かない (履歴の並びに混ざると未読判定が狂う)
pub async fn api_search_chat_messages(
    core: &Core,
    account_id: String,
    query: String,
    limit: Option<i64>,
    user_id: Option<String>,
    room_id: Option<String>,
) -> Result<Vec<ChatMessage>> {
    let (client, host, token) = core.authed(&account_id).await?;
    let mut msgs = client
        .search_chat_messages(
            &host,
            &token,
            &query,
            limit.unwrap_or(30),
            user_id.as_deref(),
            room_id.as_deref(),
        )
        .await?;
    ChatMessage::fill_account_id(&mut msgs, &account_id);
    Ok(msgs)
}

pub async fn api_get_chat_availability(core: &Core, account_id: String) -> Result<Option<String>> {
    let (client, host, token) = core.authed(&account_id).await?;
    client.get_chat_availability(&host, &token).await
}

// --- チャットのルーム (メンバー / 情報 / 招待) ---

pub async fn api_get_chat_room(
    core: &Core,
    account_id: String,
    room_id: String,
) -> Result<ChatRoomDetail> {
    let (client, host, token) = core.authed(&account_id).await?;
    client.get_chat_room(&host, &token, &room_id).await
}

pub async fn api_get_chat_room_members(
    core: &Core,
    account_id: String,
    room_id: String,
    limit: Option<i64>,
) -> Result<Vec<ChatRoomMembership>> {
    let (client, host, token) = core.authed(&account_id).await?;
    client
        .get_chat_room_members(&host, &token, &room_id, limit.unwrap_or(50))
        .await
}

pub async fn api_get_chat_room_invitations_outbox(
    core: &Core,
    account_id: String,
    room_id: String,
    limit: Option<i64>,
) -> Result<Vec<ChatRoomInvitation>> {
    let (client, host, token) = core.authed(&account_id).await?;
    client
        .get_chat_room_invitations_outbox(&host, &token, &room_id, limit.unwrap_or(50))
        .await
}

pub async fn api_get_chat_rooms_joining(
    core: &Core,
    account_id: String,
    limit: Option<i64>,
) -> Result<Vec<ChatRoomMembership>> {
    let (client, host, token) = core.authed(&account_id).await?;
    client
        .get_chat_rooms_joining(&host, &token, limit.unwrap_or(30))
        .await
}

pub async fn api_get_chat_rooms_owned(
    core: &Core,
    account_id: String,
    limit: Option<i64>,
) -> Result<Vec<ChatRoomDetail>> {
    let (client, host, token) = core.authed(&account_id).await?;
    client
        .get_chat_rooms_owned(&host, &token, limit.unwrap_or(30))
        .await
}

pub async fn api_create_chat_room(
    core: &Core,
    account_id: String,
    name: String,
) -> Result<ChatRoomDetail> {
    let (client, host, token) = core.authed(&account_id).await?;
    client.create_chat_room(&host, &token, &name).await
}

pub async fn api_get_chat_room_invitations_inbox(
    core: &Core,
    account_id: String,
    limit: Option<i64>,
) -> Result<Vec<ChatRoomInvitation>> {
    let (client, host, token) = core.authed(&account_id).await?;
    client
        .get_chat_room_invitations_inbox(&host, &token, limit.unwrap_or(30))
        .await
}

pub async fn api_invite_to_chat_room(
    core: &Core,
    account_id: String,
    room_id: String,
    user_id: String,
) -> Result<()> {
    let (client, host, token) = core.authed(&account_id).await?;
    client
        .invite_to_chat_room(&host, &token, &room_id, &user_id)
        .await
}

pub async fn api_ignore_chat_room_invitation(
    core: &Core,
    account_id: String,
    room_id: String,
) -> Result<()> {
    let (client, host, token) = core.authed(&account_id).await?;
    client
        .ignore_chat_room_invitation(&host, &token, &room_id)
        .await
}

pub async fn api_join_chat_room(core: &Core, account_id: String, room_id: String) -> Result<()> {
    let (client, host, token) = core.authed(&account_id).await?;
    client.join_chat_room(&host, &token, &room_id).await
}

pub async fn api_leave_chat_room(core: &Core, account_id: String, room_id: String) -> Result<()> {
    let (client, host, token) = core.authed(&account_id).await?;
    client.leave_chat_room(&host, &token, &room_id).await
}

pub async fn api_update_chat_room(
    core: &Core,
    account_id: String,
    room_id: String,
    name: String,
    description: String,
) -> Result<()> {
    let (client, host, token) = core.authed(&account_id).await?;
    client
        .update_chat_room(&host, &token, &room_id, &name, &description)
        .await
}

pub async fn api_delete_chat_room(core: &Core, account_id: String, room_id: String) -> Result<()> {
    let (client, host, token) = core.authed(&account_id).await?;
    client.delete_chat_room(&host, &token, &room_id).await
}

pub async fn api_mute_chat_room(
    core: &Core,
    account_id: String,
    room_id: String,
    mute: bool,
) -> Result<()> {
    let (client, host, token) = core.authed(&account_id).await?;
    client.mute_chat_room(&host, &token, &room_id, mute).await
}
