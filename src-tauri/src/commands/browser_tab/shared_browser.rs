//! 「在专用 Chrome 里打开」。
//!
//! Linux 上除了应用内嵌的浏览器标签，还有一个用户看得见的专用 Chrome 窗口：全应用一个，没开着就
//! 启动，开着就在里面加一个标签（规则见 `agent_browser/edge/shared_chrome.rs`）。网页照旧开在内嵌
//! 标签里；这条命令是附加的动作，由浏览器标签工具条上的「在专用 Chrome 窗口打开」调
//! （`src/platform/sharedChrome.ts`）。别的平台没有这个窗口，命令直接报错。
//!
//! 失败时 code 仍是本域统一的 `BROWSER_TAB_OP_FAILED`。没装 Chrome、版本太旧、资料目录被占这三种
//! 情况，message 里带着后台浏览器那套 `[CODE]` 标记（`AGENT_BROWSER_CHROME_*`，见
//! `docs/error-codes.md` 第 56 节），界面按标记换成自己的文案。

use super::helpers::{op_err, parse_allowed_url, redact_url};
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::AppState;
use tauri::State;
use url::Url;

const NOT_AVAILABLE: &str = "the shared browser window is only available on Linux";
/// 能开到专用 Chrome 里的地址：只有网页。本地文件、`data:`、`about:` 都不收。
const WEB_SCHEMES: [&str; 2] = ["http", "https"];

/// 在专用 Chrome 窗口里新开一个标签并打开 `url`（只收 `http` / `https`）。
///
/// 专用 Chrome 没开着时先启动它；被用户关掉过的话重新启动，登录还在，之前的标签不恢复。
/// 只在 Linux 上可用。
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_open_shared_browser(
    state: State<'_, AppState>,
    url: String,
) -> CommandResult<()> {
    const OP: &str = "browser_tab_open_shared_browser";
    let parsed = web_url(OP, &url)?;
    // 切换账号期间不开：专用 Chrome 的资料目录跟着账号走，切换时会先把它关掉。
    let _scope_guard = state.account_scope_write_lock.read().await;
    let chrome = state.agent_browser.read().await.shared_chrome();
    let chrome = chrome.ok_or_else(|| op_err(OP, NOT_AVAILABLE))?;
    chrome
        .open_tab(parsed.as_str())
        .await
        .map_err(|e| op_err(OP, e.to_string()))?;
    tracing::info!(
        target: "stabledge::browser_tab",
        op = OP, url = %redact_url(&parsed),
        "opened url in the shared browser window"
    );
    Ok(())
}

/// 解析地址并确认它是网页地址。
fn web_url(op: &'static str, raw: &str) -> Result<Url, SerializableError> {
    let parsed = parse_allowed_url(op, raw)?;
    if !WEB_SCHEMES.contains(&parsed.scheme()) {
        return Err(op_err(
            op,
            format!("scheme `{}` not openable", parsed.scheme()),
        ));
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::super::codes;
    use super::*;

    const OP: &str = "test_op";

    #[test]
    fn web_addresses_are_accepted() {
        for raw in ["https://example.com/a?b=1", "http://localhost:8080/"] {
            assert_eq!(web_url(OP, raw).expect(raw).as_str(), raw);
        }
    }

    /// 内嵌标签收的 `file:` / `data:` / `about:` 这里都不收，别的 scheme 和不成形的地址更不收。
    #[test]
    fn everything_else_is_refused_with_the_domain_code() {
        let refused = [
            "file:///etc/passwd",
            "data:text/html,<b>x</b>",
            "about:blank",
            "chrome://settings/",
            "javascript:alert(1)",
            "not a url",
        ];
        for raw in refused {
            let error = web_url(OP, raw).expect_err(raw);
            assert_eq!(error.code, codes::OP_FAILED);
            assert!(error.message.starts_with(OP), "{}", error.message);
        }
    }
}
