//! 图形宿主停机时关内嵌浏览器标签 WebView（[`EmbeddedViewCloser`] 的图形版实现，只在 GUI 编译）。
//!
//! 停机的其余步骤在 `storage_reset_core`（两种宿主共用）；这里只剩要 `AppHandle` 的那一步。

use crate::commands::storage_reset_core::EmbeddedViewCloser;
use crate::ipc::constants::windows::BROWSER_TAB_PREFIX;
use futures_util::future::BoxFuture;
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// 等 WebView 句柄释放的上限与轮询间隔。
const RELEASE_TIMEOUT: Duration = Duration::from_secs(5);
const RELEASE_POLL: Duration = Duration::from_millis(50);

/// 关掉 `browser-tab-*` 标签页 WebView 并等句柄释放。
pub(super) struct BrowserTabCloser<'a> {
    pub(super) app: &'a AppHandle,
}

impl EmbeddedViewCloser for BrowserTabCloser<'_> {
    fn close_embedded_views(&self) -> BoxFuture<'_, Result<(), String>> {
        Box::pin(close_embedded_browser_tabs(self.app))
    }
}

async fn close_embedded_browser_tabs(app: &AppHandle) -> Result<(), String> {
    for (label, webview) in app.webviews() {
        if label.starts_with(BROWSER_TAB_PREFIX) {
            webview
                .close()
                .map_err(|error| format!("close {label}: {error}"))?;
        }
    }
    let deadline = tokio::time::Instant::now() + RELEASE_TIMEOUT;
    while app
        .webviews()
        .keys()
        .any(|label| label.starts_with(BROWSER_TAB_PREFIX))
    {
        if tokio::time::Instant::now() >= deadline {
            return Err("等待浏览器 WebView 句柄释放超时".to_owned());
        }
        tokio::time::sleep(RELEASE_POLL).await;
    }
    Ok(())
}
