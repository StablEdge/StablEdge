//! 任务、问题表与派发白名单（支 7b）：`issues.*` / `questions.*` / `dispatch_allowlist.*`。常量在
//! `protocol::issues`（`tui_bridge/protocol_issues.rs`）。
//!
//! 只做包装：每个方法调 `commands::*_core` 里从图形版命令拆出的核心函数（图形版命令也改为调它），两边
//! 行为一致。写操作在这里签当前账号的作用域令牌，账号写锁由 core 取。破坏性操作（删除、停止、作废问题、
//! 允许执行、白名单增改与移出）要带 `confirm: true`。应答里就是写后的最新数据；另有三条推送（[`events`]）
//! 让别处的改动也能刷新终端。
//!
//! 接入：`routes.rs` 链尾问 [`handles`]，`host_caps.rs` 的 SECTIONS 末尾列 [`capabilities`]，
//! `tui_bridge/mod.rs` 的 `serve()` 起 [`spawn_forwarders`]。

mod allowlist;
mod events;
mod exec_cap;
mod params;
mod questions;
mod tasks;
mod writeback;

use std::sync::Arc;

use serde_json::Value;

use crate::tui_bridge::connection::Connection;
use crate::tui_bridge::protocol::issues::capabilities as caps;
use crate::tui_bridge::protocol::BridgeResult;

pub(in crate::tui_bridge) use events::spawn_forwarders;

/// 各族的方法名前缀。
mod prefix {
    pub const ISSUES: &str = "issues.";
    pub const WRITEBACK: &str = "issues.writeback.";
    pub const EXEC_CAP: &str = "issues.exec_cap.";
    pub const QUESTIONS: &str = "questions.";
    pub const ALLOWLIST: &str = "dispatch_allowlist.";
}

/// 归这里分派的方法名前缀。
const METHOD_PREFIXES: &[&str] = &[prefix::ISSUES, prefix::QUESTIONS, prefix::ALLOWLIST];

/// 这个方法归不归本族（`routes.rs` 链尾问）。
pub(in crate::tui_bridge) fn handles(method: &str) -> bool {
    METHOD_PREFIXES
        .iter()
        .any(|prefix| method.starts_with(prefix))
}

/// 本族在 `hello.host.capabilities` 里声明的能力串。
pub(in crate::tui_bridge) fn capabilities() -> Vec<&'static str> {
    vec![caps::ISSUES, caps::QUESTIONS, caps::DISPATCH_ALLOWLIST]
}

/// 方法归哪一族（按前缀；回写、执行封顶的前缀比任务长，先认）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Family {
    Tasks,
    Writeback,
    ExecCap,
    Questions,
    Allowlist,
}

fn family_of(method: &str) -> Option<Family> {
    if method.starts_with(prefix::WRITEBACK) {
        Some(Family::Writeback)
    } else if method.starts_with(prefix::EXEC_CAP) {
        Some(Family::ExecCap)
    } else if method.starts_with(prefix::ISSUES) {
        Some(Family::Tasks)
    } else if method.starts_with(prefix::QUESTIONS) {
        Some(Family::Questions)
    } else if method.starts_with(prefix::ALLOWLIST) {
        Some(Family::Allowlist)
    } else {
        None
    }
}

/// 本族的入口：`method` 已确认归本族（[`handles`]）。
pub(in crate::tui_bridge) async fn dispatch(
    _conn: &Arc<Connection>,
    method: &str,
    params: &Value,
) -> BridgeResult {
    let Some(family) = family_of(method) else {
        return Err(super::unsupported(method));
    };
    let state = crate::host::app_state();
    match family {
        Family::Tasks => tasks::dispatch(state, method, params).await,
        Family::Writeback => writeback::dispatch(state, method, params).await,
        Family::ExecCap => exec_cap::dispatch(state, method, params).await,
        Family::Questions => questions::dispatch(state, method, params).await,
        Family::Allowlist => allowlist::dispatch(state, method, params).await,
    }
}

#[cfg(test)]
#[path = "issues/issues_tests.rs"]
mod tests;
