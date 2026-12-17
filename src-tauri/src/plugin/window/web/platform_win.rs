//! Windows / WebView2 加固：tauri 没有暴露的安全项在这里经 `with_webview` 直接设置。
//!
//! - DevTools、默认右键菜单、WebMessage、HostObjects、状态栏关闭；
//! - 通用自动填充与密码保存关闭（`ICoreWebView2Settings4`）；
//! - SmartScreen 信誉检查显式保持开启（`ICoreWebView2Settings8`；浏览器参数见 `builder`）；
//! - 网页权限请求（摄像头、麦克风、定位、通知、剪贴板等）一律拒绝；
//! - 证书错误一律取消（硬失败，不给「继续访问」）；
//! - 子框架导航按与主框架相同的规则拦截（主框架由 tauri `on_navigation` 处理）。
//!
//! 任一步失败都记 warning 并直接销毁父窗口：加固不完整的网页窗口不应继续显示。
//! 子 WebView 先以 `about:blank` 创建，加固完成后才导航到起始地址（同一 UI 队列，顺序有保证）。

use std::sync::Arc;

#[cfg(feature = "gui")]
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2Settings4, ICoreWebView2Settings8, ICoreWebView2_14,
    COREWEBVIEW2_PERMISSION_STATE_DENY, COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_CANCEL,
};
#[cfg(feature = "gui")]
use webview2_com::{
    take_pwstr, NavigationStartingEventHandler, PermissionRequestedEventHandler,
    ServerCertificateErrorDetectedEventHandler,
};
use windows_core::{Interface, PWSTR};

use super::policy::{self, WebScope};

const LOG_TARGET: &str = "stabledge::plugin_web";

/// 被拦截时的回调：参数是被拦截的原始地址（只在宿主内部使用，不进广播）。
pub(super) type BlockedHook = Arc<dyn Fn(String) + Send + Sync>;

/// 在子 WebView 上安装全部加固项。返回 `Err` 表示调度失败（WebView 已不可用）。
/// `then` 只在全部加固项安装成功后调用（用来导航到起始地址）。
pub(super) fn harden(
    webview: &tauri::Webview,
    scope: WebScope,
    on_blocked: BlockedHook,
    then: impl FnOnce() + Send + 'static,
) -> tauri::Result<()> {
    let parent = webview.window();
    webview.with_webview(move |platform| {
        // SAFETY: with_webview 的闭包在 UI 线程执行，controller 在此期间有效。
        let installed = unsafe { platform.controller().CoreWebView2() }
            .and_then(|core| install(&core, scope, on_blocked));
        match installed {
            Ok(()) => then(),
            Err(error) => {
                tracing::warn!(target: LOG_TARGET, %error, "harden plugin web view failed; closing");
                let _ = parent.destroy();
            }
        }
    })
}

/// 只在 WebView2 UI 线程调用（`with_webview` 闭包内）。
fn install(
    core: &ICoreWebView2,
    scope: WebScope,
    on_blocked: BlockedHook,
) -> windows_core::Result<()> {
    // SAFETY: 调用方在 UI 线程；COM 接口在回调期间有效，事件处理器随 WebView 释放。
    unsafe {
        let settings = core.Settings()?;
        settings.SetAreDevToolsEnabled(false)?;
        settings.SetAreDefaultContextMenusEnabled(false)?;
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetIsStatusBarEnabled(false)?;
        let autofill = settings.cast::<ICoreWebView2Settings4>()?;
        autofill.SetIsGeneralAutofillEnabled(false)?;
        autofill.SetIsPasswordAutosaveEnabled(false)?;
        // 默认就是 true；显式写一次，不让运行时或策略默认值的变化悄悄关掉 SmartScreen。
        let reputation = settings.cast::<ICoreWebView2Settings8>()?;
        reputation.SetIsReputationCheckingRequired(true)?;

        let mut token = 0i64;
        let deny = PermissionRequestedEventHandler::create(Box::new(|_, args| {
            if let Some(args) = args {
                args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
            }
            Ok(())
        }));
        core.add_PermissionRequested(&deny, &mut token)?;

        let cert_hook = on_blocked.clone();
        let cancel =
            ServerCertificateErrorDetectedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    args.SetAction(COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_CANCEL)?;
                    let mut uri = PWSTR::null();
                    if args.RequestUri(&mut uri).is_ok() {
                        cert_hook(take_pwstr(uri));
                    }
                }
                Ok(())
            }));
        core.cast::<ICoreWebView2_14>()?
            .add_ServerCertificateErrorDetected(&cancel, &mut token)?;

        let frames = NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            let target = take_pwstr(uri);
            if !policy::decide_frame_navigation(&target, &scope).allowed() {
                args.SetCancel(true)?;
                on_blocked(target);
            }
            Ok(())
        }));
        core.add_FrameNavigationStarting(&frames, &mut token)?;
    }
    Ok(())
}
