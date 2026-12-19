//! 浏览器标签的「导航 or 强制刷新」分流（根因 H / N）。
//!
//! 前端的刷新按钮与自动重载都对同一 URL 调 `browser_tab_navigate`；宿主若照旧
//! `navigate(同一 URL)`，带 `#frag` 时只是锚点跳转、子资源还可能命中缓存，等于没刷新。
//! 这里先比对 WebView 当前 URL：完全相同则强制刷新（Windows 走 DevTools
//! `Page.reload {ignoreCache:true}`，其它平台 `Webview::reload()`），否则照常导航。
//!
//! 调用方传入的必须是已升级的 URL（`preview_nav::prepare_tab_url`）：本地页面的 WebView
//! 停在预览 URL 上，拿 `file:` 去比会永远判成「不同」，硬刷新就失效了。

use super::helpers::op_err;
use super::preview_nav::mark_host_navigation;
use crate::commands::error::SerializableError;
use url::Url;

/// 是否应把这次导航请求改为强制刷新：只有 WebView 当前 URL 与请求 URL **完全**相同
/// （含 query 与 fragment）才刷新；取不到当前 URL、仅 `#` 不同或完全不同都走导航。
pub(super) fn should_force_reload(current: Option<&Url>, requested: &Url) -> bool {
    current == Some(requested)
}

/// 请求 URL 与当前页相同则强制刷新，否则导航过去。返回 `true` 表示走了强制刷新。
pub(super) fn navigate_or_reload(
    op: &'static str,
    webview: &tauri::Webview,
    target: &Url,
) -> Result<bool, SerializableError> {
    // 不能直接 `webview.url()`：mac 上空白新标签会在主线程 panic 退出（清单 §49）。
    let current = crate::webview_url::current(webview);
    if should_force_reload(current.as_ref(), target) {
        force_reload(op, webview)?;
        return Ok(true);
    }
    mark_host_navigation(webview.label(), target);
    webview
        .navigate(target.clone())
        .map_err(|e| op_err(op, e.to_string()))?;
    Ok(false)
}

/// 并发创建落败的兜底：WebView 可能停在先到者的旧 URL，与目标不同时导航过去。
/// 返回 `true` 表示发起了导航。
pub(super) fn navigate_if_diverged(
    op: &'static str,
    webview: &tauri::Webview,
    target: &Url,
) -> Result<bool, SerializableError> {
    let current = crate::webview_url::current(webview);
    if current.as_ref() == Some(target) {
        return Ok(false);
    }
    mark_host_navigation(webview.label(), target);
    webview
        .navigate(target.clone())
        .map_err(|e| op_err(op, e.to_string()))?;
    Ok(true)
}

/// 忽略缓存地重载当前页。发起即返回，DevTools 调用失败时在 UI 线程退回普通 `Reload`。
#[cfg(windows)]
fn force_reload(op: &'static str, webview: &tauri::Webview) -> Result<(), SerializableError> {
    webview
        .with_webview(move |platform| {
            if let Err(e) = start_force_reload(op, &platform) {
                tracing::warn!(
                    target: "stabledge::browser_tab",
                    op = op, error = %e,
                    "start force reload failed"
                );
            }
        })
        .map_err(|e| op_err(op, format!("with_webview failed: {e}")))
}

#[cfg(not(windows))]
fn force_reload(op: &'static str, webview: &tauri::Webview) -> Result<(), SerializableError> {
    webview.reload().map_err(|e| op_err(op, e.to_string()))
}

#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// 发起 `Page.reload {ignoreCache:true}`；协议调用同步失败或完成回调报错时退回
/// `ICoreWebView2::Reload`（可能命中缓存，但至少重新加载文档）。
///
/// 只在 `with_webview` 派发的 UI 线程闭包内调用：此时 COM 已初始化、`platform`
/// 在闭包期内有效，下方各 `unsafe` 块的 COM 调用均依赖这一前提。
#[cfg(windows)]
fn start_force_reload(
    op: &'static str,
    platform: &tauri::webview::PlatformWebview,
) -> windows_core::Result<()> {
    use super::constants::{CDP_PAGE_RELOAD, CDP_RELOAD_IGNORE_CACHE_PARAMS};
    #[cfg(feature = "gui")]
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::PCWSTR;

    // SAFETY: UI 线程、controller 有效（见函数文档）。
    let core = unsafe { platform.controller().CoreWebView2() }?;
    let fallback_core = core.clone();
    let method = wide(CDP_PAGE_RELOAD);
    let params = wide(CDP_RELOAD_IGNORE_CACHE_PARAMS);
    let handler =
        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, _json| {
            if let Err(e) = result {
                tracing::warn!(
                    target: "stabledge::browser_tab",
                    op = op, error = %e,
                    "devtools Page.reload failed; falling back to plain reload"
                );
                // SAFETY: 完成回调由 WebView2 在 UI 线程派发，core 由闭包持有引用。
                unsafe { fallback_core.Reload() }?;
            }
            Ok(())
        }));
    // SAFETY: UI 线程；宽字符缓冲在调用返回前一直存活。
    let called = unsafe {
        core.CallDevToolsProtocolMethod(PCWSTR(method.as_ptr()), PCWSTR(params.as_ptr()), &handler)
    };
    if let Err(e) = called {
        tracing::warn!(
            target: "stabledge::browser_tab",
            op = op, error = %e,
            "call devtools Page.reload failed; falling back to plain reload"
        );
        // SAFETY: 同上，仍在 UI 线程闭包内。
        unsafe { core.Reload() }?;
    }
    Ok(())
}
