//! 浏览器标签子 WebView 的原生底色（WebView2 `DefaultBackgroundColor`）。
//!
//! 网页没给 html/body 背景时露出的就是这层底色，所以网页一律用浏览器默认白，宿主主题色
//! 只给宿主自己画的 `about:blank`。选色规则在 [`crate::commands::browser_theme`]。

use crate::commands::browser_theme::{
    committed_page_background, tab_background_color, WEBVIEW_PAGE_BACKGROUND,
};
use url::Url;

/// 主题同步 / 复用标签时按当前文档设底色；取不到 URL 时按网页处理（默认白）。
pub(super) fn apply_tab_background(
    op: &'static str,
    label: &str,
    webview: &tauri::Webview,
    dark: bool,
) {
    // 不能直接 `webview.url()`：mac 上空白新标签会在主线程 panic 退出（清单 §49）；其它平台等价于 `url().ok()`。
    let background = crate::webview_url::current(webview).map_or(WEBVIEW_PAGE_BACKGROUND, |url| {
        tab_background_color(dark, &url)
    });
    if let Err(e) = webview.set_background_color(Some(background)) {
        tracing::warn!(
            target: "stabledge::browser_tab",
            op = op, label = label, error = %e,
            "apply browser background color failed"
        );
    }
    // mac：wry 设底色会把 WKWebView 置透明，网页要再打开 drawsBackground（清单 §54）。
    #[cfg(target_os = "macos")]
    super::page_background_macos::sync_draws_background(
        op,
        webview,
        background == WEBVIEW_PAGE_BACKGROUND,
    );
}

/// 新文档提交（`PageLoadEvent::Started`，WebView2 `ContentLoading`）时切到网页默认白，
/// 空白页保持原值。
pub(super) fn apply_committed_page_background<R: tauri::Runtime>(
    op: &'static str,
    webview: &tauri::Webview<R>,
    url: &Url,
) {
    let Some(color) = committed_page_background(url) else {
        return;
    };
    if let Err(e) = webview.set_background_color(Some(color)) {
        tracing::warn!(
            target: "stabledge::browser_tab",
            op = op, label = webview.label(), error = %e,
            "apply committed page background failed"
        );
    }
    // mac：同上，网页文档提交时让 WKWebView 不透明（清单 §54）。
    #[cfg(target_os = "macos")]
    super::page_background_macos::sync_draws_background(op, webview, true);
}
