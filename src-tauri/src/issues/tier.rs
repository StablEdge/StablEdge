//! 授权档位。顺序即强弱：只读分析 < 本机改代码 < 提交 < 推送/开 PR < 合并 < 对外发消息 < 改生产。
//! 改生产永远不能授予。

use serde::{Deserialize, Serialize};

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, specta::Type,
)]
#[serde(rename_all = "snake_case")]
pub enum Tier {
    ReadOnly,
    LocalEdit,
    Commit,
    PushPr,
    Merge,
    ExternalMessage,
    Production,
}

impl Tier {
    pub const ALL: [Tier; 7] = [
        Tier::ReadOnly,
        Tier::LocalEdit,
        Tier::Commit,
        Tier::PushPr,
        Tier::Merge,
        Tier::ExternalMessage,
        Tier::Production,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Tier::ReadOnly => "read_only",
            Tier::LocalEdit => "local_edit",
            Tier::Commit => "commit",
            Tier::PushPr => "push_pr",
            Tier::Merge => "merge",
            Tier::ExternalMessage => "external_message",
            Tier::Production => "production",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|tier| tier.as_str() == raw)
    }

    /// 改生产无论谁、什么路径都不能授予。
    pub fn grantable(self) -> bool {
        self != Tier::Production
    }

    /// 宿主 Gateway 要拦下来重校的档位（推送 / 开 PR 及以上）。
    pub fn gated(self) -> bool {
        self >= Tier::PushPr
    }
}

/// 本人手动派发的默认档位：只做到本地提交（用户 2026-11-01 拍板）。推送 / 开 PR 及以上要本人确认：
/// 要么建任务时显式选择该档，要么被 Gateway 拦下后在「等我审」里批准。
pub const SELF_DISPATCH_DEFAULT_TIER: Tier = Tier::Commit;

/// 库里的档位不认识时按 SQLite 转换错误上抛，不悄悄降档。
pub fn parse_column(raw: &str, column: usize) -> rusqlite::Result<Tier> {
    Tier::parse(raw).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            column,
            rusqlite::types::Type::Text,
            format!("未知授权档位 {raw}").into(),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn order_matches_spec_and_round_trips() {
        for pair in Tier::ALL.windows(2) {
            assert!(pair[0] < pair[1]);
        }
        for tier in Tier::ALL {
            assert_eq!(Tier::parse(tier.as_str()), Some(tier));
        }
        assert!(!Tier::Production.grantable());
        assert!(Tier::ExternalMessage.grantable());
        assert!(!Tier::Commit.gated());
        assert!(Tier::PushPr.gated());
    }

    #[test]
    fn default_dispatch_tier_stops_at_local_commit() {
        assert_eq!(SELF_DISPATCH_DEFAULT_TIER, Tier::Commit);
        assert!(!SELF_DISPATCH_DEFAULT_TIER.gated());
        assert!(SELF_DISPATCH_DEFAULT_TIER < Tier::PushPr);
    }
}
