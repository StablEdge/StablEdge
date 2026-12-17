//! 标签解析 [`resolve_target`]（规则见 `service` 模块文档）。从 `mod.rs` 拆出（行数基线）。
//!
//! 解析出标签即算这一轮用过 agent 浏览器：顺手标记待回写 Cookie，轮末据此回写
//! （[`super::external::sync_cookies_back_at_turn_end`]）。

use super::{ensure_background_allowed, external, no_target, SharedState};
use crate::agent_browser::{validate_thread_id, AgentBrowserError, AgentBrowserSession};

/// 解析本次操作应作用的标签 id（规则见模块文档）。
pub(crate) async fn resolve_target(
    state: &SharedState,
    thread_id: &str,
    tab_id: Option<&str>,
) -> Result<String, AgentBrowserError> {
    validate_thread_id(thread_id).map_err(AgentBrowserError::Validation)?;
    ensure_background_allowed(state).await?;
    external::ensure_isolated(state, thread_id).await?;
    let Some(session) = state.read().await.session_for_thread(thread_id) else {
        return Err(no_target());
    };
    let tab = pick_tab(&session, tab_id)?;
    state.write().await.mark_cookies_dirty(thread_id);
    Ok(tab)
}

fn pick_tab(
    session: &AgentBrowserSession,
    tab_id: Option<&str>,
) -> Result<String, AgentBrowserError> {
    match tab_id.map(str::trim).filter(|t| !t.is_empty()) {
        Some(explicit) => {
            if session.tabs.iter().any(|t| t.tab_id == explicit) {
                Ok(explicit.to_string())
            } else {
                Err(AgentBrowserError::Validation(format!(
                    "标签 `{explicit}` 不属于当前对话，请先用 browser_tabs 查看可用标签"
                )))
            }
        }
        None => Ok(session.active_tab.clone()),
    }
}
