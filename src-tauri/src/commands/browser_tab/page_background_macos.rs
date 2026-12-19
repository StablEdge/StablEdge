//! mac：网页标签的 WKWebView 必须不透明（清单 §54）。
//!
//! wry 在 mac 上（`transparent` 特性由 tauri 的 `macos-private-api` 带入）只要设过底色，就把 WKWebView 的
//! 私有 KVC `drawsBackground` 关掉，颜色只写进 `underPageBackgroundColor`（回弹区）。结果是：html/body
//! 没给背景的网页整块透明，露出宿主窗口（深色下是纯黑），深色文字几乎看不见，回弹区和页面也对不上色。
//! Windows 上同一个 API 设的是 WebView2 的 DefaultBackgroundColor，不透明，没有这个问题。
//!
//! 做法：每次按文档设完底色后，把 `drawsBackground` 同步成「是不是网页」：网页打开（WebKit 默认白底，
//! 与 Windows 的网页白一致）；宿主自己画的 `about:blank` 保持关闭（它的主题底色由页面脚本画，防白闪）。

use objc2_foundation::NSObjectNSKeyValueCoding;
use tauri::{Runtime, Webview};

/// `opaque = true`：网页，WKWebView 自己画默认白底；`false`：宿主空白页，保持透明。
pub(super) fn sync_draws_background<R: Runtime>(
    op: &'static str,
    webview: &Webview<R>,
    opaque: bool,
) {
    let posted = webview.with_webview(move |platform| {
        // SAFETY: 闭包由 tauri 在主线程执行，`platform.inner()` 是这个 WebView 存活的 WKWebView*。
        unsafe { set_draws_background(platform.inner().cast(), opaque) };
    });
    if let Err(e) = posted {
        tracing::warn!(
            target: "stabledge::browser_tab",
            op = op, label = webview.label(), opaque, error = %e,
            "sync macOS drawsBackground failed"
        );
    }
}

#[cfg(test)]
mod tests {
    /// 守护：domode 改 `page_background.rs` 时，两处设底色之后都要保留 mac 的 drawsBackground 同步（清单 §54）。
    #[test]
    fn page_background_keeps_macos_opaque_sync() {
        let source = include_str!("page_background.rs");
        assert_eq!(
            source
                .matches("page_background_macos::sync_draws_background(")
                .count(),
            2,
            "apply_tab_background 与 apply_committed_page_background 都要同步 drawsBackground"
        );
        assert!(source.contains("page_background_macos::sync_draws_background(op, webview, true)"));
        // 宿主空白页的主题色（#171717 / #f5f5f5）都不是网页白，按颜色判断即可区分。
        assert!(source.contains("background == WEBVIEW_PAGE_BACKGROUND"));
    }

    /// 上面按颜色区分网页与空白页的前提：空白页的两个主题色都不等于网页白，网页一律是网页白。
    #[test]
    fn page_white_differs_from_blank_theme_colors() {
        use crate::commands::browser_theme::{tab_background_color, WEBVIEW_PAGE_BACKGROUND};
        let blank = url::Url::parse("about:blank").unwrap();
        let page = url::Url::parse("https://appstoreconnect.apple.com/").unwrap();
        for dark in [true, false] {
            assert_ne!(tab_background_color(dark, &blank), WEBVIEW_PAGE_BACKGROUND);
            assert_eq!(tab_background_color(dark, &page), WEBVIEW_PAGE_BACKGROUND);
        }
    }
}

/// # Safety
/// 只能在主线程调用；`raw` 为空或指向存活的 `WKWebView`。
unsafe fn set_draws_background(raw: *mut objc2_web_kit::WKWebView, opaque: bool) {
    let Some(webview) = (unsafe { raw.as_ref() }) else {
        return;
    };
    let value = objc2_foundation::NSNumber::numberWithBool(opaque);
    // 与 wry 关闭时用的是同一个 KVC 键（macOS 10.14+）。
    unsafe {
        webview.setValue_forKey(
            Some(&value),
            objc2_foundation::ns_string!("drawsBackground"),
        );
    }
}
