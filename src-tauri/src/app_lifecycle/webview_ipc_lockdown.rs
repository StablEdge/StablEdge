//! 浏览器子 WebView 的 IPC 通道收口（Q140 纵深防御第二层）。
//!
//! 为什么：Tauri 2.10 会给每个 WebView 无条件注入 `__TAURI_INTERNALS__` 与 invoke key，
//! 没有按 WebView 关闭的开关；wry 又把 `window.ipc.postMessage` 接到
//! `chrome.webview.postMessage`。浏览器标签（含 Agent 浏览器）、读 Cookie / 清理数据的
//! 隐藏 WebView 加载的是不可信网页，本身不依赖 Tauri IPC，所以在 WebView2 层关掉
//! WebMessage 与 HostObjects：页面脚本调用 `chrome.webview.postMessage` 会直接抛错。
//!
//! 边界：
//! - 第一道防线仍是 `plugin::window::guard`（宿主命令全部拒绝），这里不替代它；
//! - `on_webview_ready` 经主线程异步派发，首个文档可能在设置生效前已加载，设置在下一次
//!   导航起生效；`ipc://localhost` 自定义协议通道仍在，由 invoke key 与 guard 兜住；
//! - 只动 WebMessage / HostObjects：宿主的 eval（`ExecuteScript`）、navigate 与
//!   `on_navigation` / 标题 / 下载等原生回调不受影响；
//! - `plugin-web-*` 不在此列：`plugin::window::web::platform_win` 已做同样且更严的加固。

use tauri::{Runtime, Webview};

use crate::ipc::constants::windows::is_untrusted_child_webview;

const PLUGIN_NAME: &str = "webview-ipc-lockdown";
#[cfg(windows)]
const LOG_TARGET: &str = "stabledge::webview_ipc_lockdown";

/// 关掉的 WebView2 设置项（与 `apply_lockdown` 的调用一一对应，收口成功时记入日志，测试据此防回归）。
#[cfg(any(windows, test))]
pub(crate) const LOCKDOWN_SETTINGS: &[&str] = &["IsWebMessageEnabled", "AreHostObjectsAllowed"];

/// 给每个新建的 WebView 按 label 决定是否收口 IPC 通道。
pub(crate) fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new(PLUGIN_NAME)
        .on_webview_ready(|webview| {
            if should_lock_down(webview.label()) {
                lock_down(&webview);
            }
        })
        .build()
}

/// 只收口加载不可信内容的浏览器子 WebView；应用前端、插件窗口与插件网页不在此列。
pub(crate) fn should_lock_down(label: &str) -> bool {
    is_untrusted_child_webview(label)
}

#[cfg(windows)]
fn lock_down<R: Runtime>(webview: &Webview<R>) {
    let label = webview.label().to_owned();
    let task_label = label.clone();
    let scheduled = webview.with_webview(move |platform| {
        // SAFETY: with_webview 的闭包在 UI 线程执行，controller 在此期间有效。
        match unsafe { apply_lockdown(&platform) } {
            Ok(()) => tracing::debug!(
                target: LOG_TARGET,
                webview = %task_label,
                disabled = ?LOCKDOWN_SETTINGS,
                "webview ipc locked down"
            ),
            Err(error) => {
                tracing::warn!(target: LOG_TARGET, error = %error, "lock down webview ipc failed");
            }
        }
    });
    if let Err(error) = scheduled {
        tracing::warn!(target: LOG_TARGET, webview = %label, error = %error, "schedule webview ipc lockdown failed");
    }
}

/// # Safety
/// 仅可在 `with_webview` 派发的 UI 线程闭包内调用：COM 已初始化、`platform` 在闭包期内有效。
#[cfg(windows)]
unsafe fn apply_lockdown(platform: &tauri::webview::PlatformWebview) -> windows_core::Result<()> {
    let settings = platform.controller().CoreWebView2()?.Settings()?;
    settings.SetIsWebMessageEnabled(false)?;
    settings.SetAreHostObjectsAllowed(false)
}

// macOS 的浏览器子 WebView 同样由 guard 拒绝全部宿主命令；WKWebView 无对应开关。
#[cfg(not(windows))]
fn lock_down<R: Runtime>(_webview: &Webview<R>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locks_down_browser_child_webviews() {
        assert!(should_lock_down("browser-tab-g1-abc"));
        assert!(should_lock_down("browser-tab-g3-agent-1"));
        assert!(should_lock_down("browser-cookie-g2-uuid"));
        assert!(should_lock_down("browser-clear-g2-uuid"));
    }

    #[test]
    fn leaves_app_and_plugin_webviews_alone() {
        for label in [
            "main",
            "workspace-1-2",
            "plugin-window-1-2",
            "plugin-web-1-2",
            "browser-tabx",
            "browser-cookie-x",
            "browser-clear-",
            "island",
            "",
        ] {
            assert!(!should_lock_down(label), "{label} must not be locked down");
        }
    }

    #[test]
    fn lockdown_keeps_host_eval_and_navigation_working() {
        assert_eq!(
            LOCKDOWN_SETTINGS,
            &["IsWebMessageEnabled", "AreHostObjectsAllowed"]
        );
        for setting in LOCKDOWN_SETTINGS {
            for forbidden in ["Script", "Navigation", "DevTools", "Navigate"] {
                assert!(
                    !setting.contains(forbidden),
                    "{setting} touches {forbidden}"
                );
            }
        }
    }
}
