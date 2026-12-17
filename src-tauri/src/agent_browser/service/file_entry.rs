//! `browser_open` / `browser_navigate` 的 URL 入口规则。
//!
//! - scheme 白名单：`http` `https` `data` `about` `file`，其余（`javascript:`、`view-source:`、
//!   `filesystem:`、`blob:`、`chrome:` / `edge:` / `devtools:` 等）一律拒绝；
//! - `about:` 只放行 `about:blank`：Chromium 会把 `about:version`、`about:settings` 这类地址
//!   改写成 `edge://` 内部页，而浏览器发起的导航（`Page.navigate`）不受页面限制；
//! - `file:` 要求后端能拦页面内请求（[`BrowserBackend::intercepts_file_requests`]），否则拒绝；
//!   路径本身的判定在网关路由层用 fs_guard 做（与 text_file 同一入口），页面内的后续
//!   请求由 Edge 后端的 `file_guard` 逐个判定。

use super::super::backend::BrowserBackend;
use super::super::file_access::codes::{ABOUT_BLANK, ERROR_FILE_GUARD_UNAVAILABLE, FILE_SCHEME};
use super::super::{AgentBrowserError, DEFAULT_OPEN_URL};
use url::Url;

const ALLOWED_URL_SCHEMES: &[&str] = &["http", "https", "data", "about", FILE_SCHEME];
/// 不带 scheme 的输入按网址处理时补的前缀。
const DEFAULT_SCHEME_PREFIX: &str = "https://";
const ABOUT_SCHEME: &str = "about";

/// 归一化并校验 sidecar 传入的 URL（scheme 白名单内）。
pub(crate) fn normalize_url(raw: &str) -> Result<String, AgentBrowserError> {
    let trimmed = raw.trim();
    let candidate = if trimmed.is_empty() {
        DEFAULT_OPEN_URL.to_string()
    } else if trimmed.contains("://")
        || trimmed.starts_with("about:")
        || trimmed.starts_with("data:")
    {
        trimmed.to_string()
    } else {
        format!("{DEFAULT_SCHEME_PREFIX}{trimmed}")
    };
    let parsed = Url::parse(&candidate)
        .map_err(|e| AgentBrowserError::Validation(format!("Invalid browser URL: {e}")))?;
    if !ALLOWED_URL_SCHEMES.contains(&parsed.scheme()) {
        return Err(AgentBrowserError::Validation(format!(
            "Browser URL scheme `{}` not allowed",
            parsed.scheme()
        )));
    }
    if parsed.scheme() == ABOUT_SCHEME && parsed.as_str() != ABOUT_BLANK {
        return Err(AgentBrowserError::Validation(format!(
            "Browser URL `{}` not allowed: only {ABOUT_BLANK} is supported",
            parsed.as_str()
        )));
    }
    Ok(parsed.to_string())
}

/// 后端拦不住页面内 `file://` 请求时，入口拒绝 `file:` URL。
pub(super) fn ensure_file_guard(
    backend: &dyn BrowserBackend,
    normalized: &str,
) -> Result<(), AgentBrowserError> {
    if !super::super::file_access::is_file_url(normalized) || backend.intercepts_file_requests() {
        return Ok(());
    }
    Err(AgentBrowserError::Unsupported(format!(
        "{ERROR_FILE_GUARD_UNAVAILABLE}: 当前浏览器后端无法逐个判定页面内的本地文件请求，\
         不能打开 file:// 地址；请改用 text_file 读取本地文件"
    )))
}
