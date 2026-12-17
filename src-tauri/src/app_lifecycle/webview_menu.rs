//! 关掉工作区窗口里 WebView2 自带的右键菜单（返回 / 刷新 / 另存为 / 打印 / 检查）。
//!
//! 为什么：前端只在少数区域自绘了右键菜单，其余位置右键会弹出 WebView 原生菜单，
//! 点「刷新」会整页重载丢掉在途状态，看起来也不像桌面应用。
//!
//! 只对承载应用前端的工作区窗口（`main` / `workspace-*`）生效；内嵌浏览器标签
//! （`browser-tab-*`）加载的是普通网页，保留原生菜单（复制链接、图片另存等）。
//! 关掉默认菜单不影响 DevTools：`AreDevToolsEnabled` 是独立开关，F12 仍可打开。
//! 输入框的剪切 / 复制 / 粘贴由前端的通用编辑菜单补上。

use tauri::{Runtime, Webview};

use crate::ipc::constants::windows::{is_plugin_window, is_workspace_window};

const PLUGIN_NAME: &str = "webview-menu";
#[cfg(windows)]
const LOG_TARGET: &str = "stabledge::webview_menu";

/// 给每个新建的 WebView 按 label 决定是否关掉默认右键菜单。
pub(crate) fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new(PLUGIN_NAME)
        .on_webview_ready(|webview| {
            if should_disable_default_menu(webview.label()) {
                disable_default_menu(&webview);
            }
        })
        .build()
}

/// 工作区窗口与插件窗口关掉原生菜单；浏览器标签与其它 WebView 保持原样。
pub(crate) fn should_disable_default_menu(label: &str) -> bool {
    is_workspace_window(label) || is_plugin_window(label)
}

#[cfg(windows)]
fn disable_default_menu<R: Runtime>(webview: &Webview<R>) {
    let label = webview.label().to_owned();
    let scheduled = webview.with_webview(move |platform| {
        // SAFETY: with_webview 的闭包在 UI 线程执行，controller 在此期间有效。
        if let Err(error) = unsafe { turn_off_default_menu(&platform) } {
            tracing::warn!(target: LOG_TARGET, error = %error, "disable default context menu failed");
        }
    });
    if let Err(error) = scheduled {
        tracing::warn!(target: LOG_TARGET, webview = %label, error = %error, "schedule context menu setting failed");
    }
}

/// # Safety
/// 仅可在 `with_webview` 派发的 UI 线程闭包内调用：COM 已初始化、`platform` 在闭包期内有效。
#[cfg(windows)]
unsafe fn turn_off_default_menu(
    platform: &tauri::webview::PlatformWebview,
) -> windows_core::Result<()> {
    let settings = platform.controller().CoreWebView2()?.Settings()?;
    settings.SetAreDefaultContextMenusEnabled(false)
}

// macOS WKWebView 的默认菜单由前端 contextmenu 兜底 preventDefault 处理。
#[cfg(not(windows))]
fn disable_default_menu<R: Runtime>(_webview: &Webview<R>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disables_menu_for_workspace_windows() {
        assert!(should_disable_default_menu("main"));
        assert!(should_disable_default_menu("workspace-1-2"));
        assert!(should_disable_default_menu("plugin-window-1-2"));
    }

    #[test]
    fn keeps_menu_for_browser_tabs_and_other_webviews() {
        assert!(!should_disable_default_menu("browser-tab-g1-abc"));
        assert!(!should_disable_default_menu("island"));
        assert!(!should_disable_default_menu(""));
    }
}
