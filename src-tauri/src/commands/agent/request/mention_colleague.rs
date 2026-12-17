//! 输入框 @同事 的请求类型（`SendMessageRequest.mention_colleagues`，同事整体方案接口 §4）。
//!
//! 只来自带 uuid 的 @ chip。宿主只做整理、不查同事目录：去掉空 uuid 与超长 uuid、去首尾空白、
//! 按 uuid 去重（保留首次出现）、最多 20 个、显示名截到 64 个字符；sidecar 据此写 foot
//! `mentioned_colleagues`。字段与 sidecar `api/agent/mention_contracts.py`、前端
//! `colleague-share/send/mentionShare.ts` 一致；改动时三端同步。

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use specta::Type;

/// 每条消息最多带几位同事：与 `share_with_colleague` 的收件人上限相同。
pub(crate) const MENTION_COLLEAGUES_MAX: usize = 20;
/// uuid 上限：UB 的 uuid 远短于它，超出的整条丢掉（sidecar 同一上限会拒绝整个请求）。
pub(crate) const MENTION_UUID_MAX_CHARS: usize = 64;
/// 显示名上限，与 `share_with_colleague` 单个收件人的长度上限相同。
pub(crate) const MENTION_NAME_MAX_CHARS: usize = 64;

/// 被 @ 的一位同事：`user_uuid` 定位人，`display_name` 只用于让模型称呼和填收件人。
#[derive(Clone, Debug, Deserialize, Serialize, Type, PartialEq, Eq)]
pub struct MentionColleagueRequest {
    pub user_uuid: String,
    #[serde(default)]
    pub display_name: String,
}

/// 整理前端传来的名单；没有可用条目时返回空表（sidecar 载荷里随之省略）。
pub(super) fn sanitize(items: Option<&[MentionColleagueRequest]>) -> Vec<MentionColleagueRequest> {
    let mut seen = HashSet::new();
    items
        .unwrap_or_default()
        .iter()
        .filter_map(|item| {
            let user_uuid = item.user_uuid.trim();
            let usable =
                !user_uuid.is_empty() && user_uuid.chars().count() <= MENTION_UUID_MAX_CHARS;
            if !usable || !seen.insert(user_uuid.to_owned()) {
                return None;
            }
            let display_name = item
                .display_name
                .trim()
                .chars()
                .take(MENTION_NAME_MAX_CHARS)
                .collect();
            Some(MentionColleagueRequest {
                user_uuid: user_uuid.to_owned(),
                display_name,
            })
        })
        .take(MENTION_COLLEAGUES_MAX)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::SendMessageRequest;
    use super::*;
    use serde_json::{json, Value};

    fn parse(mentions: Option<Value>) -> SendMessageRequest {
        let mut body = json!({
            "message": "hi",
            "thread_id": "t",
            "stream_id": "s",
            "model_key": "gpt-real",
        });
        if let Some(mentions) = mentions {
            body["mention_colleagues"] = mentions;
        }
        serde_json::from_value(body).unwrap()
    }

    fn payload(request: &SendMessageRequest) -> Value {
        serde_json::to_value(request.sidecar_payload("quota".into()).unwrap()).unwrap()
    }

    fn person(user_uuid: &str, display_name: &str) -> MentionColleagueRequest {
        MentionColleagueRequest {
            user_uuid: user_uuid.to_owned(),
            display_name: display_name.to_owned(),
        }
    }

    #[test]
    fn mentions_are_forwarded_after_sanitizing() {
        let value = payload(&parse(Some(json!([
            { "user_uuid": " u-a ", "display_name": " Alice " },
            { "user_uuid": "u-a", "display_name": "Alice again" },
            { "user_uuid": "   ", "display_name": "blank" },
            { "user_uuid": "u-b" },
        ]))));
        assert_eq!(
            value["mention_colleagues"],
            json!([
                { "user_uuid": "u-a", "display_name": "Alice" },
                { "user_uuid": "u-b", "display_name": "" },
            ])
        );
        // 旧字段照旧下发空表，sidecar 不再消费。
        assert_eq!(value["mention_users"], json!([]));
    }

    #[test]
    fn mentions_are_omitted_when_absent_or_unusable() {
        assert!(payload(&parse(None)).get("mention_colleagues").is_none());
        assert!(payload(&parse(Some(json!([]))))
            .get("mention_colleagues")
            .is_none());
        let blank = parse(Some(json!([{ "user_uuid": "" }])));
        assert!(payload(&blank).get("mention_colleagues").is_none());
    }

    #[test]
    fn mentions_are_capped_and_names_clipped() {
        let too_long_uuid = "u".repeat(MENTION_UUID_MAX_CHARS + 1);
        let long_name = "名".repeat(MENTION_NAME_MAX_CHARS + 5);
        let mut items = vec![person(&too_long_uuid, "x"), person("u-long", &long_name)];
        items.extend((0..MENTION_COLLEAGUES_MAX + 3).map(|i| person(&format!("u-{i}"), "")));
        let clean = sanitize(Some(items.as_slice()));
        assert_eq!(clean.len(), MENTION_COLLEAGUES_MAX);
        assert_eq!(clean[0].user_uuid, "u-long");
        assert_eq!(
            clean[0].display_name.chars().count(),
            MENTION_NAME_MAX_CHARS
        );
        assert!(clean.iter().all(|item| item.user_uuid != too_long_uuid));
        assert!(sanitize(None).is_empty());
    }

    #[test]
    fn mentions_without_uuid_field_are_rejected() {
        let mut body = json!({ "message": "x", "thread_id": "t", "stream_id": "s" });
        body["mention_colleagues"] = json!([{ "display_name": "Alice" }]);
        assert!(serde_json::from_value::<SendMessageRequest>(body).is_err());
    }
}
