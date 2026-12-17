//! `trigger_ref`：本轮 / 本条待办由谁触发。字段名与 sidecar 的 `TriggerRefItem` 一致
//! （`trigger_type` / `share_uuid` / `request_id`），取值对齐 DAB 的严格校验：
//! - `trigger_type` 只能是 [`TRIGGER_TYPE_COLLEAGUE_SHARE`]；
//! - `share_uuid` 是合法 UUID（带连字符的 36 位形式）；
//! - `request_id` 匹配 `[A-Za-z0-9_-]{1,64}`；
//! - 只有这 3 个 key。
//!
//! 值从 UB 快照原样取，不截断、不改写；不合规就不带（档位上限照常生效）。

use super::path_id::is_path_id;
use crate::issues::intake::types::TriggerRef;

/// 与 sidecar `constants.TRIGGER_TYPE_COLLEAGUE_SHARE` 同值。
pub const TRIGGER_TYPE_COLLEAGUE_SHARE: &str = "colleague_share";
/// 白名单（与 sidecar `ALLOWED_TRIGGER_TYPES` 同值）。
pub const ALLOWED_TRIGGER_TYPES: &[&str] = &[TRIGGER_TYPE_COLLEAGUE_SHARE];
/// 带连字符的 UUID 文本长度。
const HYPHENATED_UUID_CHARS: usize = 36;

fn is_hyphenated_uuid(value: &str) -> bool {
    value.len() == HYPHENATED_UUID_CHARS && uuid::Uuid::try_parse(value).is_ok()
}

/// 规则全部满足才返回 `Some`；任何一项不合规返回 `None`（调用方据此不带 trigger_ref）。
pub fn build(trigger_type: &str, share_uuid: &str, request_id: &str) -> Option<TriggerRef> {
    let valid = ALLOWED_TRIGGER_TYPES.contains(&trigger_type)
        && is_hyphenated_uuid(share_uuid)
        && is_path_id(request_id);
    valid.then(|| TriggerRef {
        trigger_type: trigger_type.to_owned(),
        share_uuid: share_uuid.to_owned(),
        request_id: request_id.to_owned(),
    })
}

/// 前端带来的 trigger_ref 再过一次同样的规则（宿主不信任调用方）。
pub fn sanitize(item: Option<&TriggerRef>) -> Option<TriggerRef> {
    item.and_then(|r| build(&r.trigger_type, &r.share_uuid, &r.request_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHARE: &str = "0f9a6c1e-3a2b-4c5d-8e7f-001122334455";

    #[test]
    fn builds_only_when_every_rule_holds() {
        let r = build(TRIGGER_TYPE_COLLEAGUE_SHARE, SHARE, "0123abcdEF_-").unwrap();
        let wire = serde_json::to_value(&r).unwrap();
        let keys: Vec<&str> = wire
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(keys.len(), 3);
        assert_eq!(wire["trigger_type"], "colleague_share");
        assert_eq!(wire["share_uuid"], SHARE);
        assert!(build("team", SHARE, "r1").is_none());
        assert!(build(TRIGGER_TYPE_COLLEAGUE_SHARE, "not-a-uuid", "r1").is_none());
        assert!(build(TRIGGER_TYPE_COLLEAGUE_SHARE, &SHARE.replace('-', ""), "r1").is_none());
        assert!(build(TRIGGER_TYPE_COLLEAGUE_SHARE, SHARE, "r 1").is_none());
        assert!(build(TRIGGER_TYPE_COLLEAGUE_SHARE, SHARE, "").is_none());
        assert!(build(TRIGGER_TYPE_COLLEAGUE_SHARE, SHARE, &"r".repeat(65)).is_none());
        // 不改写：前后空白直接判不合规，而不是被 trim 掉。
        assert!(build(TRIGGER_TYPE_COLLEAGUE_SHARE, SHARE, " r1").is_none());
    }

    #[test]
    fn sanitize_drops_invalid_frontend_refs() {
        let bad = TriggerRef {
            trigger_type: "colleague_share".into(),
            share_uuid: SHARE.into(),
            request_id: "../x".into(),
        };
        assert!(sanitize(Some(&bad)).is_none());
        let good = TriggerRef {
            request_id: "r1".into(),
            ..bad
        };
        assert_eq!(sanitize(Some(&good)), Some(good.clone()));
        assert!(sanitize(None).is_none());
    }
}
