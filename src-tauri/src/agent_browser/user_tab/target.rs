//! 用户标签目标解析：`target="user"` 的读写动作都经 `resolve_user_tab` 定位标签，
//! 保证读到的和写到的是同一个页面。
//!
//! 编辑区内嵌标签的定位（最近使用 → 当前可见 → `BROWSER_USER_TAB_MISSING`）在
//! `target/webview_tab.rs`，只进图形版：两者都由 `agent_browser::tab_memory::EmbeddedTabMemory`
//! 维护，这里不另记 active；找不到时同一个码按 `MissingCase`（没有网页标签 / 已休眠 / 岛形态）
//! 给不同的出路。外部任务会话的拒绝判定（[`deny_external_user_tab`] /
//! [`user_read_target`]）两种构建共用：纯终端宿主照样先判外部会话，再报需要图形界面。

use super::codes::{self, BROWSER_USER_TAB_EXTERNAL_DENIED};
use crate::agent_browser::AgentBrowserError;
use crate::issues::exec_cap::external_session;
use std::path::PathBuf;

#[cfg(feature = "gui")]
mod webview_tab;
#[cfg(feature = "gui")]
pub use webview_tab::{resolve_user_tab, resolve_user_tab_id, user_tab_webview, UserTab};

/// 外部任务会话读用户标签被拒的说明。
const EXTERNAL_HINT: &str =
    "用户自己的浏览器标签可能带着登录态，外部任务会话不能读取；外部任务会话只能用 target=agent 的独立浏览器";

/// 外部任务会话不能碰用户标签（Q396）。判定同 [`external_session`]（含本人已放开、查不清、
/// 判定任务中断）；没有 user_root 或没有 thread 也按外部（fail closed）。不降级成 agent 标签。
pub async fn deny_external_user_tab(
    user_root: PathBuf,
    thread: Option<String>,
) -> Result<(), AgentBrowserError> {
    let external = match thread {
        Some(thread) if !user_root.as_os_str().is_empty() => {
            external_session(user_root, Some(&thread)).await
        }
        _ => true,
    };
    if external {
        return Err(AgentBrowserError::Unsupported(codes::coded(
            BROWSER_USER_TAB_EXTERNAL_DENIED,
            EXTERNAL_HINT,
        )));
    }
    Ok(())
}

/// 只读动作是否作用在用户页面：显式 `target="user"`，或后台浏览器停用时被改指。
/// 落到用户页面就先过 [`deny_external_user_tab`]。
pub async fn user_read_target(
    user_root: PathBuf,
    thread: Option<String>,
    requested_user: bool,
    background_disabled: bool,
) -> Result<bool, AgentBrowserError> {
    let user = requested_user || background_disabled;
    if user {
        deny_external_user_tab(user_root, thread).await?;
    }
    Ok(user)
}
