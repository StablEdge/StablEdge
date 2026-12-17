//! 文档请求的响应诊断（WebView2 / Windows）：给标签开 CDP `Network` 域，订阅
//!
//! - `Network.requestWillBeSent`：只登记 `type=Document` 的请求（含主框架判定）；带
//!   `redirectResponse` 时记一条重定向（状态码、来源、去向）；
//! - `Network.responseReceivedExtraInfo`：文档响应的状态码、`Location`、`Set-Cookie` 的
//!   名字与 domain，以及被拒的 Cookie 和原因；
//! - `Network.requestWillBeSentExtraInfo`：文档请求带上 / 被拦下的 Cookie 名与原因。
//!
//! 只记 Cookie 名、domain 与原因，从不记值；URL 走 `nav_log::redact_for_log`。主框架记 info
//! 并按标签节流（同 `nav_log` 的一串规则），子框架只记 debug。`Network.enable` 只订阅这三种
//! 事件，不读响应体。解析在 [`track`]（纯逻辑），接线在 `win`；非 Windows 下 [`install`] 是空操作。

#[cfg(windows)]
use super::nav_log::{step, Hop};
#[cfg(windows)]
use track::Line;

#[cfg(any(windows, test))]
pub(super) mod track;
#[cfg(windows)]
mod win;

#[cfg(windows)]
const TARGET: &str = "stabledge::browser_tab";
/// 订阅的 CDP 事件。
#[cfg(windows)]
const EVENTS: [&str; 3] = [
    "Network.requestWillBeSent",
    "Network.responseReceivedExtraInfo",
    "Network.requestWillBeSentExtraInfo",
];

#[cfg(windows)]
fn frame_label(main: Option<bool>) -> &'static str {
    match main {
        Some(true) => "main",
        Some(false) => "sub",
        None => "unknown",
    }
}

/// 记一条：主框架（或未知）按标签节流记 info，子框架只记 debug。
#[cfg(windows)]
fn emit(tab_id: &str, line: &Line) {
    let main = match line {
        Line::Redirect { main, .. }
        | Line::Response { main, .. }
        | Line::RequestCookies { main, .. } => *main,
    };
    let frame = frame_label(main);
    let hop = if main == Some(false) {
        Hop::Skip
    } else {
        step(&format!("cdp:{tab_id}"), "")
    };
    if matches!(hop, Hop::Skip) {
        tracing::debug!(target: TARGET, tab_id, frame, line = ?line, "browser document network event");
        return;
    }
    if let Hop::Summary { hop, .. } = hop {
        tracing::info!(target: TARGET, tab_id, hop, "browser document network events still flowing rapidly (merged; possible redirect loop)");
        return;
    }
    match line {
        Line::Redirect {
            status, from, to, ..
        } => {
            tracing::info!(target: TARGET, tab_id, frame, status, from = %from, location = %to, "browser document redirect")
        }
        Line::Response {
            status,
            url,
            location,
            set_cookies,
            blocked,
            ..
        } => {
            tracing::info!(target: TARGET, tab_id, frame, status, url = %url, location = ?location, set_cookies = ?set_cookies, blocked_set_cookies = ?blocked, "browser document response")
        }
        Line::RequestCookies {
            url,
            sent,
            blocked,
            unrelated,
            ..
        } => {
            tracing::info!(target: TARGET, tab_id, frame, url = %url, sent_cookies = ?sent, blocked_cookies = ?blocked, unrelated_skipped = unrelated, "browser document request cookies")
        }
    }
}

/// 给新建的标签装上文档响应诊断；失败只记 warn，不影响标签。
pub(super) fn install(webview: &tauri::Webview, tab_id: String) {
    #[cfg(windows)]
    {
        let log_tab = tab_id.clone();
        let outcome = webview.with_webview(move |platform| {
            // SAFETY: with_webview 闭包在 UI 线程执行，controller 在闭包期内有效。
            if let Err(e) = unsafe { win::subscribe(&platform, tab_id.clone()) } {
                tracing::warn!(target: TARGET, tab_id = tab_id.as_str(), error = %e, "install document network diagnostics failed");
            }
        });
        if let Err(e) = outcome {
            tracing::warn!(target: TARGET, tab_id = log_tab.as_str(), error = %e, "with_webview for document network diagnostics failed");
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (webview, tab_id);
    }
}
