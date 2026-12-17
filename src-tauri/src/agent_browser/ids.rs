//! agent 浏览器的 thread / 标签 id：校验 `thread_id`（拼会话目录用）与生成 agent 标签 id。
//! 从 `mod.rs` 拆出（行数基线），经 `agent_browser::{validate_thread_id, agent_browser_tab_id}` 导出。

use super::AGENT_BROWSER_TAB_PREFIX;

/// 校验 `thread_id` 不含路径分隔符 / 相对段（用于拼会话目录）。
pub fn validate_thread_id(thread_id: &str) -> Result<(), String> {
    if thread_id.trim().is_empty()
        || thread_id == "."
        || thread_id == ".."
        || thread_id.contains('/')
        || thread_id.contains('\\')
    {
        return Err("Invalid thread_id".to_string());
    }
    Ok(())
}

/// 由 `thread_id` 生成稳定、label-safe 的 agent 浏览器标签 id（`agent-<thread>`）。
/// 只有内嵌 WebView2 后端用它（纯终端宿主没有这个后端）。
#[cfg(any(feature = "gui", test))]
pub fn agent_browser_tab_id(thread_id: &str) -> String {
    let safe = thread_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect::<String>();
    format!("{AGENT_BROWSER_TAB_PREFIX}{safe}")
}
