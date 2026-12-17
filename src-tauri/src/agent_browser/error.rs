//! agent 浏览器服务的领域错误（从 `agent_browser/mod.rs` 拆出，路径经 `pub use` 不变）。

/// agent 浏览器服务的领域错误。
///
/// 由服务层 / `capture` / `dom` 抛出，在 Security Gateway 路由处映射为
/// [`crate::security::error::SecurityError`]；`message` 全程透传，Python 端据此
/// 给出可执行原因（而非 `400 Bad Request`）。
#[derive(Debug)]
pub enum AgentBrowserError {
    /// 没有可用的浏览器目标（未 `browser_open`，且编辑区也没有 active 浏览器）。
    NoTarget(String),
    /// 入参不合法（URL / scheme / thread_id 等）。
    Validation(String),
    /// 当前平台不支持原生快照 / 原生求值（仅 Windows 落地原生路径，其它平台构造
    /// 本变体；Windows 编译时它不被构造，故按平台允许 dead_code）。
    #[cfg_attr(windows, allow(dead_code))]
    Unsupported(String),
    /// 目标内嵌 WebView 尚未就绪。
    WebviewNotReady(String),
    /// 原生操作超时。
    Timeout(u64),
    /// 其它执行错误。
    Internal(String),
}

impl std::fmt::Display for AgentBrowserError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AgentBrowserError::NoTarget(m) => write!(f, "{m}"),
            AgentBrowserError::Validation(m) => write!(f, "{m}"),
            AgentBrowserError::Unsupported(m) => write!(f, "{m}"),
            AgentBrowserError::WebviewNotReady(m) => write!(f, "{m}"),
            AgentBrowserError::Timeout(s) => write!(f, "Browser operation timed out after {s}s"),
            AgentBrowserError::Internal(m) => write!(f, "{m}"),
        }
    }
}

impl std::error::Error for AgentBrowserError {}
