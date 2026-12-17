//! Windows 以外的平台上，内嵌视图的带返回值求值和页面快照。Linux 上内嵌视图是 WebKitGTK，实现在
//! `linux.rs`；别的平台（macOS 等）没有实现，返回明确的「不支持」。
//!
//! 入口只有 [`evaluate`]、[`capture`] 两个，由 `dom.rs`、`capture.rs` 在不是 Windows 时转过来；Windows 的
//! 实现留在那两个文件里。

use super::AgentBrowserError;

#[cfg(target_os = "linux")]
mod linux;

/// 在目标视图上求值脚本，返回结果的 JSON 文本。会阻塞调用线程。
pub(super) fn evaluate(
    webview: &tauri::Webview,
    script: String,
) -> Result<String, AgentBrowserError> {
    #[cfg(target_os = "linux")]
    {
        linux::evaluate(webview, script)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (webview, script);
        Err(unsupported("原生 JS 求值"))
    }
}

/// 把目标视图当前看得见的内容截成 PNG。`require_visible` 为真而视图没显示在界面上时返回 `None`。
/// 会阻塞调用线程。
pub(super) fn capture(
    webview: &tauri::Webview,
    require_visible: bool,
) -> Result<Option<Vec<u8>>, AgentBrowserError> {
    #[cfg(target_os = "linux")]
    {
        linux::capture(webview, require_visible)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (webview, require_visible);
        Err(unsupported("原生快照"))
    }
}

#[cfg(not(target_os = "linux"))]
fn unsupported(what: &str) -> AgentBrowserError {
    AgentBrowserError::Unsupported(format!("内置浏览器{what}当前仅支持 Windows 和 Linux"))
}
