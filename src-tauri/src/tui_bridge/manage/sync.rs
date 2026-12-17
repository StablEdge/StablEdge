//! 任务同步、接单设置、外部来源、密钥分组与对话定时（方案 C t1e）：`issue_sync.*` / `intake.*` /
//! `ext_source.*` / `secret_env.group.*` / `schedules.*`。常量在 `protocol::sync`
//! （`tui_bridge/protocol_sync.rs`）。
//!
//! 只做包装：每个方法调 `commands::*_core` 里从图形版命令拆出的核心函数（图形版命令也改为调它），
//! 两边行为一致。写操作在这里签当前账号的作用域令牌，账号写锁由 core 取；联网的操作 core 只核对
//! 作用域、不持锁。破坏性操作（断开平台、解散密钥分组、删除定时）要带 `confirm: true`。
//! 写操作不另发推送事件：应答里就是最新数据，客户端照它刷新。
//!
//! 签名照 `manage/mod.rs` 的分派骨架：[`METHOD_PREFIXES`] / [`capabilities`] / [`dispatch`]。

// 登记点（me-strip [registry]）：任务双向同步（`issue_sync.*`）与外部任务来源（`ext_source.*`）只属于
// 团队版：Me 档不编，前缀仍归这里，分派回「不支持」；`issue_sync` 也不声明能力。
#[cfg(not(feature = "me"))]
mod binding_options;
mod common;
#[cfg(not(feature = "me"))]
mod ext_source;
mod intake;
#[cfg(not(feature = "me"))]
mod issue_sync;
mod schedules;
mod secret_groups;

use std::sync::Arc;

use serde_json::Value;

use crate::tui_bridge::connection::Connection;
use crate::tui_bridge::protocol::sync::capabilities as caps;
use crate::tui_bridge::protocol::BridgeResult;

/// 各族的方法名前缀。
mod prefix {
    pub const ISSUE_SYNC: &str = "issue_sync.";
    pub const INTAKE: &str = "intake.";
    pub const EXT_SOURCE: &str = "ext_source.";
    pub const SECRET_GROUP: &str = "secret_env.group.";
    pub const SCHEDULES: &str = "schedules.";
}

/// 归这里分派的方法名前缀（`manage/mod.rs` 据此转进来）。
pub(super) const METHOD_PREFIXES: &[&str] = &[
    prefix::ISSUE_SYNC,
    prefix::INTAKE,
    prefix::EXT_SOURCE,
    prefix::SECRET_GROUP,
    prefix::SCHEDULES,
];

/// 本族在 `hello.host.capabilities` 里声明的能力串。
pub(super) fn capabilities() -> Vec<&'static str> {
    let mut list = Vec::with_capacity(4);
    #[cfg(not(feature = "me"))]
    list.push(caps::ISSUE_SYNC);
    list.extend([caps::INTAKE, caps::SECRET_GROUPS, caps::SCHEDULES]);
    list
}

/// 方法归哪一族（按前缀）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Family {
    IssueSync,
    Intake,
    ExtSource,
    SecretGroups,
    Schedules,
}

fn family_of(method: &str) -> Option<Family> {
    if method.starts_with(prefix::ISSUE_SYNC) {
        Some(Family::IssueSync)
    } else if method.starts_with(prefix::INTAKE) {
        Some(Family::Intake)
    } else if method.starts_with(prefix::EXT_SOURCE) {
        Some(Family::ExtSource)
    } else if method.starts_with(prefix::SECRET_GROUP) {
        Some(Family::SecretGroups)
    } else if method.starts_with(prefix::SCHEDULES) {
        Some(Family::Schedules)
    } else {
        None
    }
}

/// 本族的入口：`method` 已确认带 [`METHOD_PREFIXES`] 里的某个前缀。
pub(super) async fn dispatch(
    _conn: &Arc<Connection>,
    method: &str,
    params: &Value,
) -> BridgeResult {
    let Some(family) = family_of(method) else {
        return Err(super::unsupported(method));
    };
    let state = crate::host::app_state();
    match family {
        #[cfg(not(feature = "me"))]
        Family::IssueSync => issue_sync::dispatch(state, method, params).await,
        #[cfg(feature = "me")]
        Family::IssueSync => Err(super::unsupported(method)),
        Family::Intake => intake::dispatch(state, method, params).await,
        #[cfg(not(feature = "me"))]
        Family::ExtSource => ext_source::dispatch(state, method, params).await,
        #[cfg(feature = "me")]
        Family::ExtSource => Err(super::unsupported(method)),
        Family::SecretGroups => secret_groups::dispatch(state, method, params).await,
        Family::Schedules => schedules::dispatch(state, method, params).await,
    }
}

#[cfg(test)]
#[path = "sync/sync_tests.rs"]
mod tests;
