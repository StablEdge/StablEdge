//! 推送 kind（relay-service.md §2.2 已知枚举）：进 send 请求体、AAD 与明文 `k`，
//! 中转据它选 `loc-key` 与 APNs 优先级。前端经 codegen 拿到同一组取值。
use serde::{Deserialize, Serialize};
use specta::Type;

use super::push_constants::{
    KIND_APPROVAL, KIND_CHANNEL_INBOUND, KIND_CHANNEL_PEER, KIND_DONE, KIND_FAILED, KIND_NOTICE,
    KIND_OTHER, KIND_QUESTION, KIND_TEST, KIND_TODO_NEW,
};

/// 线上名是 snake_case（单词名与原来的 lowercase 同值），每个不超过 `KIND_MAX_LEN`（中转回 `bad_kind`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PushKind {
    Approval,
    Question,
    Done,
    Failed,
    Test,
    /// 收件类（D9）：新待办，明文 `x` 带最新那条的 intake id。
    TodoNew,
    /// 收件类（D9）：渠道名单外的会话等批准，明文 `x` 带待批准条目的 key。
    ChannelPeer,
    /// 收件类（D9）：渠道来信，明文 `c` / `th` 带对话 id。
    ChannelInbound,
    /// 收件类（Q-314）：企业通知待处理，只有件数（不带 `x`、不带对话）。
    Notice,
    /// 收件类发给没声明 `inbox` 能力的旧 App 时的降级（[`PushKind::for_device`]）：不带 `x`。
    Other,
}

/// 调用方没给 kind 时的兜底：优先级 5、不带 need id，最不打扰。
pub const DEFAULT_NOTIFY_KIND: PushKind = PushKind::Done;

impl PushKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Approval => KIND_APPROVAL,
            Self::Question => KIND_QUESTION,
            Self::Done => KIND_DONE,
            Self::Failed => KIND_FAILED,
            Self::Test => KIND_TEST,
            Self::TodoNew => KIND_TODO_NEW,
            Self::ChannelPeer => KIND_CHANNEL_PEER,
            Self::ChannelInbound => KIND_CHANNEL_INBOUND,
            Self::Notice => KIND_NOTICE,
            Self::Other => KIND_OTHER,
        }
    }

    /// 按设备选 kind：收件类只发给声明过 `inbox` 能力的手机，其余降级为 [`PushKind::Other`]。
    pub fn for_device(self, inbox_declared: bool) -> Self {
        if self.is_inbox() && !inbox_declared {
            Self::Other
        } else {
            self
        }
    }

    /// 只有新待办 / 渠道等批准带条目 id（明文 `x`，D9）。
    pub fn carries_item(self) -> bool {
        matches!(self, Self::TodoNew | Self::ChannelPeer)
    }

    /// 收件类：受每分钟上限与 60 秒合并约束，审批 / 提问不在此列。
    pub fn is_inbox(self) -> bool {
        matches!(
            self,
            Self::TodoNew | Self::ChannelPeer | Self::ChannelInbound | Self::Notice
        )
    }

    /// 只有审批 / 提问带 need id（明文 `n`，§3.4）。
    pub fn carries_need(self) -> bool {
        matches!(self, Self::Approval | Self::Question)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serde_names_match_the_wire_strings() {
        for kind in [
            PushKind::Approval,
            PushKind::Question,
            PushKind::Done,
            PushKind::Failed,
            PushKind::Test,
            PushKind::TodoNew,
            PushKind::ChannelPeer,
            PushKind::ChannelInbound,
            PushKind::Notice,
            PushKind::Other,
        ] {
            assert!(
                kind.as_str().len() <= super::super::push_constants::KIND_MAX_LEN,
                "{}",
                kind.as_str()
            );
            let json = serde_json::to_string(&kind).unwrap();
            assert_eq!(json, format!("\"{}\"", kind.as_str()));
            assert_eq!(serde_json::from_str::<PushKind>(&json).unwrap(), kind);
        }
        assert!(serde_json::from_str::<PushKind>("\"Approval\"").is_err());
        assert!(PushKind::Question.carries_need());
        assert!(!DEFAULT_NOTIFY_KIND.carries_need());
        assert!(PushKind::ChannelPeer.is_inbox() && !PushKind::ChannelPeer.carries_need());
        assert!(!PushKind::Approval.is_inbox());
        assert_eq!(PushKind::TodoNew.for_device(false), PushKind::Other);
        assert_eq!(PushKind::TodoNew.for_device(true), PushKind::TodoNew);
        assert_eq!(PushKind::Approval.for_device(false), PushKind::Approval);
        assert!(!PushKind::Other.carries_item() && !PushKind::Other.is_inbox());
        assert!(PushKind::Notice.is_inbox() && !PushKind::Notice.carries_item());
        assert_eq!(PushKind::Notice.for_device(false), PushKind::Other);
    }
}
