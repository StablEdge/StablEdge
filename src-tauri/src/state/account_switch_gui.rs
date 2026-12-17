//! 账号切换（与退出登录）里只有图形版才有的步骤：窗口登记、主题窗口图标、内嵌浏览器标签、
//! 次级工作区窗口。从 `account_switch` 拆出，好让切换事务本身不带 tauri 类型。
//!
//! 原生句柄经 [`gui_app`]（`host::gui` 的原生句柄入口）现取，拿不到时相应步骤跳过并记一条 debug。整个模块只在
//! `gui` 特性下编译（方案 C 第 2 步）：纯终端宿主没有这些窗口，调用点同样带 `cfg(feature = "gui")`。
use tauri::{AppHandle, Manager};

/// 现取原生句柄；拿不到（纯终端）时记一条 debug，返回 `None`，由调用方跳过该步。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) fn gui_app(step: &'static str) -> Option<AppHandle> {
    match crate::host::gui::app_handle() {
        Ok(app) => Some(app),
        Err(error) => {
            tracing::debug!(step, %error, "no gui app handle; gui-only step skipped");
            None
        }
    }
}

/// 各窗口登记的旧账号项目与对话作废并广播；主题窗口图标还原默认（任务栏、托盘一起）。
/// 插件窗口持有旧账号的会话与授权：再关登录闸门并全部关闭，新作用域就绪后由
/// `auth_apply_active_identity` 核对已登录再开闸。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(super) fn reset_window_state() {
    if let Some(app) = gui_app("account_switch.windows") {
        crate::commands::window_threads::clear_window_registries(&app);
        crate::commands::ui_theme::window_icon::restore_default(&app);
    }
    crate::plugin::window::auth_gate::close(crate::plugin::window::PluginWindowCloseReason::Logout);
}

/// 关掉旧账号的内嵌浏览器标签，并等它们的 WebView 句柄释放（最多 5 s）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(super) async fn close_embedded_browser_tabs() -> Result<(), String> {
    let Some(app) = gui_app("account_switch.browser_tabs") else {
        return Ok(());
    };
    for (label, webview) in app.webviews() {
        if label.starts_with(crate::ipc::constants::windows::BROWSER_TAB_PREFIX) {
            webview
                .close()
                .map_err(|error| format!("close {label}: {error}"))?;
        }
    }
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
    while app
        .webviews()
        .keys()
        .any(|label| label.starts_with(crate::ipc::constants::windows::BROWSER_TAB_PREFIX))
    {
        if tokio::time::Instant::now() >= deadline {
            return Err("等待旧账号浏览器 WebView 句柄释放超时".to_owned());
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    Ok(())
}

/// 退出登录：关掉主窗口以外的工作区窗口，再关插件窗口的登录闸门。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) fn close_secondary_workspace_windows() {
    if let Some(app) = gui_app("sign_out.workspace_windows") {
        crate::commands::window_workspace::close_secondary_workspace_windows(&app);
    }
    crate::plugin::window::auth_gate::close(crate::plugin::window::PluginWindowCloseReason::Logout);
}

/// 退出登录：注销旧账号的输入框截图快捷键（截图只有图形版有）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) async fn clear_screenshot_hotkey() {
    if let Some(app) = gui_app("sign_out.screenshot_hotkey") {
        crate::screenshot::on_signed_out(&app).await;
    }
}
