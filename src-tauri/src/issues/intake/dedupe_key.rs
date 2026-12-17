//! 回复来源的出站去重键（飞书 `uuid`）。
//!
//! 不能用每次投递随机生成的 delivery_id 或本机生成的副作用 id：长连接是集群模式，同一条消息
//! 可能被两台设备各认领一次（补拉也会撞上），重试时 id 也会变。键只由触发 id 与副作用种类派生，
//! 任何设备、任何一次重试都算出同一个值，飞书在一小时内据此只让其中一次成功。
//!
//! 种类按字面量（[`EffectKind::as_str`]）进哈希，所以以后新增一种副作用（比如接入通知）只要加一个
//! 变体和一个新字面量，算出的键与已有种类天然不同，也不改变已有种类的键。
use super::channel_constants::{
    DEDUPE_KEY_MAX_CHARS, DEDUPE_KEY_SEPARATOR, EFFECT_KIND_COMPLETION_WRITEBACK,
    EFFECT_KIND_INTAKE_RECEIPT, EFFECT_KIND_RECEIPT, EFFECT_KIND_REJECT_NOTICE,
};
use sha2::{Digest, Sha256};

/// 回复来源的副作用种类。队列里的种类记在 `issue_side_effect.kind`（旧行是拒绝通知）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EffectKind {
    /// 飞书认领入列后的回执（不经队列，由渠道钩子直接发）。
    Receipt,
    /// 本人拒绝后的通知（经回复队列发出）。
    RejectNotice,
    /// 验收通过后、本人确认的完成回写（Q175-D4）。
    CompletionWriteback,
    /// 本人接入后的接入回执（飞书之外的来源，经回复队列发出）。
    IntakeReceipt,
}

impl EffectKind {
    pub const QUEUED: &'static [EffectKind] = &[
        Self::RejectNotice,
        Self::CompletionWriteback,
        Self::IntakeReceipt,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Receipt => EFFECT_KIND_RECEIPT,
            Self::RejectNotice => EFFECT_KIND_REJECT_NOTICE,
            Self::CompletionWriteback => EFFECT_KIND_COMPLETION_WRITEBACK,
            Self::IntakeReceipt => EFFECT_KIND_INTAKE_RECEIPT,
        }
    }

    /// 队列里的种类列；不认识的返回 `None`。
    pub fn parse(raw: &str) -> Option<Self> {
        Self::QUEUED
            .iter()
            .copied()
            .find(|kind| kind.as_str() == raw)
    }
}

/// `sha256(trigger_id + ":" + effect_kind)`，十六进制截到 [`DEDUPE_KEY_MAX_CHARS`]。
pub fn dedupe_key(trigger_id: &str, kind: EffectKind) -> String {
    let canonical = [trigger_id.trim(), kind.as_str()].join(DEDUPE_KEY_SEPARATOR);
    let digest = format!("{:x}", Sha256::digest(canonical.as_bytes()));
    digest.chars().take(DEDUPE_KEY_MAX_CHARS).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TRIGGER: &str = "trg_0123456789abcdef0123456789abcdef01234567";

    /// 模拟一台设备：只拿到触发 id，自己算键。
    fn device(trigger_id: String, kind: EffectKind) -> String {
        dedupe_key(&trigger_id, kind)
    }

    #[test]
    fn two_devices_derive_the_same_key_for_the_same_trigger() {
        for kind in [
            EffectKind::Receipt,
            EffectKind::RejectNotice,
            EffectKind::CompletionWriteback,
            EffectKind::IntakeReceipt,
        ] {
            let a = device(TRIGGER.to_owned(), kind);
            let b = device(format!("{TRIGGER} "), kind);
            assert_eq!(a, b, "{kind:?}");
            assert_eq!(a.chars().count(), DEDUPE_KEY_MAX_CHARS);
        }
    }

    #[test]
    fn the_key_is_sha256_of_trigger_colon_kind_truncated() {
        for (kind, literal) in [
            (EffectKind::Receipt, "receipt"),
            (EffectKind::RejectNotice, "reject_notice"),
            (EffectKind::CompletionWriteback, "completion_writeback"),
            (EffectKind::IntakeReceipt, "intake_receipt"),
        ] {
            let expected = format!("{:x}", Sha256::digest(format!("{TRIGGER}:{literal}")));
            assert_eq!(dedupe_key(TRIGGER, kind), expected[..DEDUPE_KEY_MAX_CHARS]);
        }
    }

    #[test]
    fn effect_kinds_and_triggers_never_share_a_key() {
        let receipt = dedupe_key(TRIGGER, EffectKind::Receipt);
        assert_ne!(receipt, dedupe_key(TRIGGER, EffectKind::RejectNotice));
        assert_ne!(receipt, dedupe_key("trg_other", EffectKind::Receipt));
        let writeback = dedupe_key(TRIGGER, EffectKind::CompletionWriteback);
        assert_ne!(writeback, receipt);
        assert_ne!(writeback, dedupe_key(TRIGGER, EffectKind::RejectNotice));
        assert_ne!(writeback, dedupe_key(TRIGGER, EffectKind::IntakeReceipt));
    }

    #[test]
    fn queued_kinds_round_trip_and_channel_receipt_is_not_queued() {
        for kind in EffectKind::QUEUED {
            assert_eq!(EffectKind::parse(kind.as_str()), Some(*kind));
        }
        assert_eq!(EffectKind::parse(EffectKind::Receipt.as_str()), None);
    }
}
