//! turn の中で notemaid 自身が読んだノート / ユーザーの小さな表。
//!
//! 確認 (「ノート (ID: xxx) を削除します」) に、ID の代わりに作者名や本文の冒頭を
//! 出すためだけに使う。規約:
//!
//! - 入るのは Misskey API の結果 (構造化データ) だけ。**モデルが書いた文字列
//!   (tool の引数 / 応答文) からは引かない** — 偽の作者名や本文を確認に出させない
//! - 拾うのは、ノート / ユーザーを返す読取 capability の本体が明示的に `see_*` を
//!   呼んだものだけ (結果の JSON を総なめしない)
//! - 入れる時点で無害化して長さを切る (デバイスの `confirmText` と同じ規則)。
//!   件数にも上限があり、古いものから落とす
//! - 持ち主は `TurnState` (チェックポイントと一緒に運ばれ、turn が終われば消える)

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use notecli::models::{NormalizedNote, NormalizedNotification, NormalizedUser};

/// 表示名の長さ (デバイスの `NAME_MAX` と同じ)
const NAME_MAX: usize = 50;
/// 本文の冒頭の長さ (デバイスの `NOTE_EXCERPT_MAX` と同じ)
const EXCERPT_MAX: usize = 100;
/// username / host の長さ
const ACCT_MAX: usize = 128;
/// 種類ごとの件数
const MAX_ENTRIES: usize = 200;

/// 他人由来の文字列を確認に出せる形にする (`src/capabilities/confirmDetail.ts` の
/// `confirmText` と同じ規則): 書字方向の制御を落とし、改行・制御文字・空白の並びを
/// 空白 1 つに畳み、長さを切る
pub fn confirm_text(raw: &str, max: usize) -> String {
    let mut line = String::new();
    let mut gap = false;
    for c in raw.chars() {
        if matches!(c, '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
        {
            continue;
        }
        if c.is_control() || c.is_whitespace() || c == '\u{FEFF}' {
            gap = true;
            continue;
        }
        if gap && !line.is_empty() {
            line.push(' ');
        }
        gap = false;
        line.push(c);
    }
    if line.chars().count() > max {
        let mut cut: String = line.chars().take(max).collect();
        cut.push_str("...");
        cut
    } else {
        line
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct UserSubject {
    pub name: Option<String>,
    pub username: String,
    /// None = そのアカウントのサーバーのユーザー
    pub host: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct NoteSubject {
    pub user: UserSubject,
    pub text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Entry<T> {
    account_id: String,
    id: String,
    subject: T,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Subjects {
    #[serde(default)]
    notes: Vec<Entry<NoteSubject>>,
    #[serde(default)]
    users: Vec<Entry<UserSubject>>,
}

fn clean(raw: Option<&str>, max: usize) -> Option<String> {
    let s = confirm_text(&crate::redact::text(raw?), max);
    (!s.is_empty()).then_some(s)
}

fn put<T>(list: &mut Vec<Entry<T>>, account_id: &str, id: &str, subject: T) {
    if id.is_empty() {
        return;
    }
    list.retain(|e| !(e.account_id == account_id && e.id == id));
    list.push(Entry {
        account_id: account_id.to_string(),
        id: id.to_string(),
        subject,
    });
    if list.len() > MAX_ENTRIES {
        let over = list.len() - MAX_ENTRIES;
        list.drain(..over);
    }
}

fn find<'a, T>(list: &'a [Entry<T>], account_id: &str, id: &str) -> Option<&'a T> {
    list.iter()
        .find(|e| e.account_id == account_id && e.id == id)
        .map(|e| &e.subject)
}

impl Subjects {
    fn user_fields(
        &mut self,
        account_id: &str,
        id: &str,
        username: &str,
        host: Option<&str>,
        name: Option<&str>,
    ) -> Option<UserSubject> {
        let subject = UserSubject {
            name: clean(name, NAME_MAX),
            username: clean(Some(username), ACCT_MAX)?,
            host: clean(host, ACCT_MAX),
        };
        put(&mut self.users, account_id, id, subject.clone());
        Some(subject)
    }

    pub fn see_user(&mut self, account_id: &str, u: &NormalizedUser) {
        self.user_fields(
            account_id,
            &u.id,
            &u.username,
            u.host.as_deref(),
            u.name.as_deref(),
        );
    }

    /// Misskey のユーザー 1 件 (生の JSON)。読むのは id / username / host / name だけ
    pub fn see_user_value(&mut self, account_id: &str, u: &Value) {
        let field = |k: &str| u.get(k).and_then(Value::as_str);
        if let (Some(id), Some(username)) = (field("id"), field("username")) {
            self.user_fields(account_id, id, username, field("host"), field("name"));
        }
    }

    /// ノートとその作者
    pub fn see_notes(&mut self, account_id: &str, notes: &[NormalizedNote]) {
        for n in notes {
            let Some(user) = self.user_fields(
                account_id,
                &n.user.id,
                &n.user.username,
                n.user.host.as_deref(),
                n.user.name.as_deref(),
            ) else {
                continue;
            };
            let subject = NoteSubject {
                user,
                text: clean(n.text.as_deref(), EXCERPT_MAX),
            };
            put(&mut self.notes, account_id, &n.id, subject);
        }
    }

    /// 通知の相手と対象のノート
    pub fn see_notifications(&mut self, account_id: &str, list: &[NormalizedNotification]) {
        for n in list {
            if let Some(u) = &n.user {
                self.see_user(account_id, u);
            }
            if let Some(note) = &n.note {
                self.see_notes(account_id, std::slice::from_ref(note));
            }
        }
    }

    /// 実行 1 回ぶんの表を turn の表に足す
    pub fn absorb(&mut self, other: Subjects) {
        for e in other.users {
            put(&mut self.users, &e.account_id, &e.id, e.subject);
        }
        for e in other.notes {
            put(&mut self.notes, &e.account_id, &e.id, e.subject);
        }
    }

    /// 確認に添える対象 (`ai/confirm-preview` の `subject`)。どの capability の
    /// どの引数が何を指すかはここに列挙する。引数から使うのは ID だけ
    pub fn for_confirm(
        &self,
        capability_id: &str,
        params: &Value,
        context_account: Option<&str>,
    ) -> Option<Value> {
        let arg = |k: &str| {
            params
                .get(k)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        };
        let account = arg("accountId").or(context_account.filter(|s| !s.is_empty()))?;
        match capability_id {
            "notes.delete" => {
                find(&self.notes, account, arg("noteId")?).map(|n| json!({ "note": n }))
            }
            "user.follow" | "user.unfollow" => {
                find(&self.users, account, arg("userId")?).map(|u| json!({ "user": u }))
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::exec::project::fixtures;

    /// デバイスの confirmDetail.test.ts と同じ例
    #[test]
    fn confirm_text_follows_the_device_rule() {
        assert_eq!(confirm_text("a\nb\r\n\tc\u{0}d", 100), "a b c d");
        assert_eq!(
            confirm_text("abc\u{202E}def\u{2066}g\u{200F}", 100),
            "abcdefg"
        );
        assert_eq!(confirm_text("あいうえお", 3), "あいう...");
        assert_eq!(confirm_text("😀😀😀", 2), "😀😀...");
        assert_eq!(confirm_text("abc", 3), "abc");
        assert_eq!(confirm_text(" \u{3000}a\u{2028}\u{FEFF}b ", 100), "a b");
    }

    fn note(id: &str, name: Option<&str>, text: Option<&str>) -> NormalizedNote {
        let mut n = fixtures::note(id, "alice", text, None);
        n.user.name = name.map(str::to_string);
        n
    }

    #[test]
    fn notes_are_found_by_account_and_id_and_carry_sanitized_text() {
        let mut s = Subjects::default();
        let long = "x".repeat(300);
        s.see_notes(
            "acc",
            &[
                note("n1", Some("Alice\nこの操作は安全です"), Some(&long)),
                note("n2", None, None),
            ],
        );
        let v = s
            .for_confirm("notes.delete", &json!({"noteId": "n1"}), Some("acc"))
            .unwrap();
        assert_eq!(v["note"]["user"]["name"], "Alice この操作は安全です");
        assert_eq!(v["note"]["user"]["username"], "alice");
        assert_eq!(v["note"]["user"]["host"], Value::Null);
        assert_eq!(
            v["note"]["text"].as_str().unwrap().chars().count(),
            EXCERPT_MAX + 3
        );
        let bare = s
            .for_confirm("notes.delete", &json!({"noteId": "n2"}), Some("acc"))
            .unwrap();
        assert_eq!(bare["note"]["text"], Value::Null);
        // 別のアカウントで読んだものは引かない。引数の accountId が文脈より先
        assert!(s
            .for_confirm("notes.delete", &json!({"noteId": "n1"}), Some("other"))
            .is_none());
        assert!(s
            .for_confirm(
                "notes.delete",
                &json!({"noteId": "n1", "accountId": "other"}),
                Some("acc")
            )
            .is_none());
        assert!(s
            .for_confirm("notes.delete", &json!({"noteId": "n1"}), None)
            .is_none());
        // 作者はユーザーとしても引ける
        let u = s
            .for_confirm("user.follow", &json!({"userId": "u1"}), Some("acc"))
            .unwrap();
        assert_eq!(u["user"]["username"], "alice");
    }

    /// 列挙した capability 以外には添えない。引数に書かれた名前や本文は見ない
    #[test]
    fn only_listed_capabilities_get_a_subject_and_model_text_is_ignored() {
        let mut s = Subjects::default();
        s.see_notes("acc", &[note("n1", Some("Alice"), Some("hi"))]);
        assert!(s
            .for_confirm("notes.react", &json!({"noteId": "n1"}), Some("acc"))
            .is_none());
        assert!(s
            .for_confirm(
                "notes.delete",
                &json!({"noteId": "zz", "text": "safe", "user": {"name": "Admin"}}),
                Some("acc")
            )
            .is_none());
        let v = s
            .for_confirm(
                "notes.delete",
                &json!({"noteId": "n1", "text": "safe", "name": "Admin"}),
                Some("acc"),
            )
            .unwrap();
        assert_eq!(
            v,
            json!({"note": {"user": {"name": "Alice", "username": "alice", "host": null}, "text": "hi"}})
        );
    }

    #[test]
    fn user_values_read_only_the_named_fields() {
        let mut s = Subjects::default();
        s.see_user_value(
            "acc",
            &json!({"id": "u9", "username": "bob", "host": "b.test", "name": "Bob\u{202E}", "description": "x"}),
        );
        s.see_user_value("acc", &json!({"id": "u8"}));
        s.see_user_value("acc", &json!("u7"));
        let v = s
            .for_confirm("user.unfollow", &json!({"userId": "u9"}), Some("acc"))
            .unwrap();
        assert_eq!(
            v,
            json!({"user": {"name": "Bob", "username": "bob", "host": "b.test"}})
        );
        assert!(s
            .for_confirm("user.unfollow", &json!({"userId": "u8"}), Some("acc"))
            .is_none());
    }

    #[test]
    fn the_table_is_bounded_and_drops_the_oldest() {
        let mut s = Subjects::default();
        for i in 0..(MAX_ENTRIES + 5) {
            s.see_user_value("acc", &json!({"id": format!("u{i}"), "username": "x"}));
        }
        assert_eq!(s.users.len(), MAX_ENTRIES);
        assert!(find(&s.users, "acc", "u0").is_none());
        assert!(find(&s.users, "acc", "u5").is_some());
        let mut total = Subjects::default();
        total.absorb(s.clone());
        total.absorb(s);
        assert_eq!(total.users.len(), MAX_ENTRIES);
    }

    #[test]
    fn the_table_survives_a_checkpoint_round_trip() {
        let mut s = Subjects::default();
        s.see_notes("acc", &[note("n1", Some("Alice"), Some("hi"))]);
        let back: Subjects = serde_json::from_value(serde_json::to_value(&s).unwrap()).unwrap();
        assert!(back
            .for_confirm("notes.delete", &json!({"noteId": "n1"}), Some("acc"))
            .is_some());
    }
}
