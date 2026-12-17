//! 带本人身份 CLI / MCP 的外部会话闸（0.4.7 P3 §3.2），三处共用一个判定，全部 fail-closed：
//!
//! 1. shell 网关（`routes/shell/issue_profile::guard_shell`、`routes/terminal::write_guarded`）：
//!    [`guard_command`] 按程序名拦，外部会话一律拒；本机会话只拒 `denied` 子命令（写操作的确认卡由
//!    sidecar 弹，宿主不知道用户点没点）；
//! 2. 索引（`/secure/cli/index`、`/secure/mcp/{index,search,describe}`）：外部会话不返回这类条目；
//! 3. 调用 / 审批登记（`/secure/mcp/call`、`/secure/cli/install/approval`）：外部会话直接拒。
//!
//! 「外部会话」= 外部任务会话（[`crate::issues::exec_cap::external_session_blocking`]，查不清按外部）
//! **或**归属链上有 IM 渠道 / 远程控制会话（对话 id 前缀 [`crate::channel::THREAD_ID_PREFIX`]，或本轮由
//! 渠道无人值守登记）**或**请求没带会话。归属链查不清（库打不开、父链断、成环、层数超限）按外部处理。

use super::codes::{LOCAL_CLI_EXTERNAL_SESSION_DENIED, LOCAL_CLI_SUBCOMMAND_DENIED};
use super::identity_rules::{self, Alias, Verdict};
use crate::issues::owner::{Hop, HostParents, ParentLookup, OWNER_CHAIN_MAX};
use crate::security::approval_ticket::turns::{self, TurnSource};
use crate::security::error::SecurityError;
use std::path::{Path, PathBuf};

/// 给模型看的拒绝说明（外部会话）。
pub const EXTERNAL_DENIED_MESSAGE: &str = "带本人身份的平台 CLI / MCP 在外部会话（IM 渠道、远程控制、外部任务）里不可用，请回本机对话使用；不要换写法重试";
/// 给模型看的拒绝说明（禁用子命令）。
pub const SUBCOMMAND_DENIED_MESSAGE: &str = "这个子命令（或加 --yes / -y 跳过 CLI 自己的确认）不允许由 Agent 执行；需要时请用户自己在终端里操作";

pub fn external_denied_text() -> String {
    format!("{LOCAL_CLI_EXTERNAL_SESSION_DENIED}: {EXTERNAL_DENIED_MESSAGE}")
}

pub fn subcommand_denied_text() -> String {
    format!("{LOCAL_CLI_SUBCOMMAND_DENIED}: {SUBCOMMAND_DENIED_MESSAGE}")
}

/// 这个会话本身是不是 IM 渠道 / 远程控制会话。
pub fn is_channel_thread(thread: &str) -> bool {
    thread.starts_with(crate::channel::THREAD_ID_PREFIX)
        || turns::global()
            .get(thread)
            .is_some_and(|record| record.source == TurnSource::ChannelHeadless)
}

/// 归属链（自己 → 工作树作用域的父对话 → 子代理的父对话）上有没有渠道会话；查不清按有。
pub fn chain_touches_channel(
    thread: &str,
    parents: &dyn ParentLookup,
    is_channel: &dyn Fn(&str) -> bool,
) -> bool {
    let mut chain: Vec<String> = Vec::new();
    let mut current = thread.to_owned();
    loop {
        if is_channel(&current) || chain.len() >= OWNER_CHAIN_MAX {
            return true;
        }
        let hop = parents.hop(&current);
        chain.push(current);
        match hop {
            Err(_) => return true,
            Ok(Hop::Root) => return false,
            // 父对话查不到、或作用域会话的登记丢了：认不出来源，按外部处理。
            Ok(Hop::Unknown) => {
                return chain.len() > 1 || chain[0].starts_with(crate::git_worktree::SCOPE_PREFIX)
            }
            Ok(Hop::Parent(parent)) => {
                if chain.contains(&parent) {
                    return true;
                }
                current = parent;
            }
        }
    }
}

/// 带身份 CLI / MCP 意义上的外部会话（同步，查库）。
pub fn external_session_blocking(user_root: &Path, thread: Option<&str>) -> bool {
    let Some(thread) = thread.map(str::trim).filter(|t| !t.is_empty()) else {
        return true;
    };
    if crate::issues::exec_cap::external_session_blocking(user_root, Some(thread)) {
        return true;
    }
    let user_db = crate::storage::db::open_user_db(user_root).ok();
    let parents = HostParents {
        user_db: user_db.as_ref(),
    };
    chain_touches_channel(thread, &parents, &is_channel_thread)
}

/// [`external_session_blocking`] 的异步入口；判定任务中断按外部。
pub async fn external_session(user_root: PathBuf, thread: Option<String>) -> bool {
    tokio::task::spawn_blocking(move || external_session_blocking(&user_root, thread.as_deref()))
        .await
        .unwrap_or(true)
}

/// 登记表里以别的名字登记的带身份 CLI（名字即 shim 名）。登记表读不了时只用内置程序名。
pub fn registry_aliases(user_root: &Path) -> Vec<Alias> {
    let Ok(entries) = super::store::load(user_root) else {
        return Vec::new();
    };
    entries
        .iter()
        .filter_map(|entry| {
            let id = identity_rules::entry_of_registered(
                &entry.name,
                entry.path.as_deref(),
                entry.npx_spec.as_deref(),
            )?;
            Some(Alias {
                name: entry.name.clone(),
                entry_id: id.to_owned(),
            })
        })
        .collect()
}

/// `/secure/cli/index` 的条目是不是带身份的 CLI（名字、路径、调用写法任一命中）。
pub fn index_tool_identity_bearing(tool: &super::gateway_types::IndexTool) -> bool {
    identity_rules::entry_of_registered(&tool.name, tool.path.as_deref(), None).is_some()
        || identity_rules::classify(&tool.invocation).hit()
}

/// 判定主体：外部会话命中即拒；本机会话只拒禁用子命令。
pub fn decide(verdict: Verdict, external: bool) -> Result<(), String> {
    if !verdict.hit() {
        return Ok(());
    }
    if external {
        return Err(external_denied_text());
    }
    if verdict == Verdict::Denied {
        return Err(subcommand_denied_text());
    }
    Ok(())
}

/// shell / terminal 网关入口：命令没碰带身份的 CLI 时不查会话来源。
pub async fn guard_command(
    user_root: PathBuf,
    thread: Option<String>,
    command: &str,
) -> Result<(), SecurityError> {
    let root = user_root.clone();
    let aliases = tokio::task::spawn_blocking(move || registry_aliases(&root))
        .await
        .unwrap_or_default();
    let verdict = identity_rules::classify_with(command, &aliases);
    if !verdict.hit() {
        return Ok(());
    }
    let external = external_session(user_root, thread).await;
    if external || verdict == Verdict::Denied {
        tracing::warn!(
            verdict = verdict.as_str(),
            external,
            "identity-bearing cli command denied"
        );
    }
    decide(verdict, external).map_err(SecurityError::Unauthorized)
}

#[cfg(test)]
#[path = "identity_gate_tests.rs"]
mod tests;
