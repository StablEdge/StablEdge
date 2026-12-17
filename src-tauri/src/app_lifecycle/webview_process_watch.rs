//! 工作区窗口 WebView2 进程异常结束时记一条退出原因事件（`crash::record_event`）。
//!
//! 只监听承载应用前端的工作区窗口（`main` / `workspace-*`）：浏览器标签加载第三方网页，
//! 其渲染进程崩溃不代表应用异常。macOS 上 WKWebView 没有对应事件，插件为空实现。
//! Linux 上接 WebKitGTK 的 `web-process-terminated`，薄层在 `webview_process_watch_linux.rs`。
//!
//! 主窗口在时间窗内多次报 `render_process_unresponsive` 时自动重载（判定见
//! `renderer_unresponsive`）；重载后照常走 `on_page_load` 记一条 `webview_reload`。
//!
//! 界面进程退出（`render_process_exited` / `browser_process_exited`）按 `renderer_crash` 判定：
//! 第一次自动重载，时间窗内再崩（或浏览器进程整个没了、重载发不出去）就弹宿主原生提示框
//! （`renderer_crash_notice`），不留一块看不见的透明窗口。

use tauri::{Runtime, Webview};

use crate::ipc::constants::windows::is_workspace_window;

const PLUGIN_NAME: &str = "webview-process-watch";

/// 给工作区窗口的 WebView 挂上进程失败监听。
pub(crate) fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new(PLUGIN_NAME)
        .on_webview_ready(|webview| {
            if is_workspace_window(webview.label()) {
                watch(&webview);
            }
        })
        .build()
}

#[cfg(windows)]
mod imp {
    use std::time::Instant;
    use tauri::{AppHandle, Manager, Runtime, Webview};

    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2ProcessFailedEventArgs, COREWEBVIEW2_PROCESS_FAILED_KIND,
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
    };
    use webview2_com::ProcessFailedEventHandler;

    use crate::app_lifecycle::renderer_crash::{
        reload_detail, CrashDecision, CrashTracker, RendererFailure, CRASH_RELOAD_REASON,
    };
    use crate::app_lifecycle::renderer_crash_notice::give_up;
    use crate::app_lifecycle::renderer_unresponsive::{
        UnresponsiveDecision, UnresponsiveTracker, AUTO_RELOAD_KIND,
    };
    use crate::crash::{record_event, ExitReason};

    const LOG_TARGET: &str = "stabledge::webview_process_watch";
    /// 未列出的失败类型统一记成这个名字，原始数值附在后面。
    const OTHER_KIND: &str = "other";

    /// 一个 WebView 的两套判定状态：无响应自动重载、界面进程退出后的重载 / 放弃。
    #[derive(Debug, Default)]
    struct Trackers {
        unresponsive: UnresponsiveTracker,
        crash: CrashTracker,
    }

    pub(super) fn watch<R: Runtime>(webview: &Webview<R>) {
        let label = webview.label().to_owned();
        let handler_label = label.clone();
        let app = webview.app_handle().clone();
        let mut trackers = Trackers::default();
        let scheduled = webview.with_webview(move |platform| {
            // SAFETY: with_webview 的闭包在 UI 线程执行，controller 在此期间有效；
            // 事件处理器随 WebView 一起释放。
            let installed = unsafe {
                platform.controller().CoreWebView2().and_then(|core| {
                    let mut token = 0i64;
                    let handler =
                        ProcessFailedEventHandler::create(Box::new(move |sender, args| {
                            on_process_failed(&mut trackers, &app, &handler_label, sender, args)
                        }));
                    core.add_ProcessFailed(&handler, &mut token)
                })
            };
            if let Err(error) = installed {
                tracing::warn!(target: LOG_TARGET, %error, "install process-failed handler failed");
            }
        });
        if let Err(error) = scheduled {
            tracing::warn!(target: LOG_TARGET, webview = %label, %error, "schedule process watch failed");
        }
    }

    /// 记一条渲染进程失败事件；无响应交给自动重载判定，其它失败交给崩溃判定。
    fn on_process_failed<R: Runtime>(
        trackers: &mut Trackers,
        app: &AppHandle<R>,
        label: &str,
        sender: Option<ICoreWebView2>,
        args: Option<ICoreWebView2ProcessFailedEventArgs>,
    ) -> windows_core::Result<()> {
        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
        if let Some(args) = args {
            // SAFETY: ProcessFailed 由 WebView2 在 UI 线程派发，args 在回调期间有效。
            unsafe { args.ProcessFailedKind(&mut kind) }?;
        }
        let detail = format!("{} {}", kind_name(kind), label);
        tracing::error!(target: LOG_TARGET, %detail, "webview process failed");
        record_event(ExitReason::RendererCrash, Some(&detail));
        if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE {
            on_unresponsive(&mut trackers.unresponsive, label, sender.as_ref());
        } else {
            on_failure(&mut trackers.crash, app, label, kind, sender.as_ref());
        }
        Ok(())
    }

    /// 界面进程退出：按判定重载或放弃；重载发不出去也算放弃，不留看不见的窗口。
    fn on_failure<R: Runtime>(
        tracker: &mut CrashTracker,
        app: &AppHandle<R>,
        label: &str,
        kind: COREWEBVIEW2_PROCESS_FAILED_KIND,
        sender: Option<&ICoreWebView2>,
    ) {
        match tracker.observe(label, failure_of(kind), Instant::now()) {
            CrashDecision::Ignore => {}
            CrashDecision::Reload => {
                if !reload(label, sender, CRASH_RELOAD_REASON, &reload_detail(label)) {
                    give_up(app, &kind_name(kind), label);
                }
            }
            CrashDecision::GiveUp => give_up(app, &kind_name(kind), label),
        }
    }

    /// WebView2 失败类型映射到平台无关的类别；只有主框架进程退出需要处理。
    fn failure_of(kind: COREWEBVIEW2_PROCESS_FAILED_KIND) -> RendererFailure {
        match kind {
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => {
                RendererFailure::RendererExited
            }
            // 浏览器进程一退，WebView 随之关闭，只能重建，Reload 救不回来。
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => {
                RendererFailure::BrowserExited
            }
            _ => RendererFailure::Other,
        }
    }

    /// 主窗口渲染进程无响应：按判定结果重载或只记日志。`sender` 是报事件的 CoreWebView2。
    fn on_unresponsive(
        tracker: &mut UnresponsiveTracker,
        label: &str,
        sender: Option<&ICoreWebView2>,
    ) {
        match tracker.observe(label, Instant::now()) {
            UnresponsiveDecision::Ignore => {}
            UnresponsiveDecision::Cooldown => {
                tracing::warn!(
                    target: LOG_TARGET,
                    webview = %label,
                    "renderer unresponsive again within auto-reload cooldown; reload skipped"
                );
            }
            UnresponsiveDecision::Reload => auto_reload(label, sender),
        }
    }

    fn auto_reload(label: &str, sender: Option<&ICoreWebView2>) {
        let detail = format!("{AUTO_RELOAD_KIND} {label}");
        reload(label, sender, ExitReason::WebviewReload, &detail);
    }

    /// 记一条重载事件并发起 `Reload`；返回是否发出去了。
    fn reload(
        label: &str,
        sender: Option<&ICoreWebView2>,
        reason: ExitReason,
        detail: &str,
    ) -> bool {
        let Some(core) = sender else {
            tracing::warn!(target: LOG_TARGET, webview = %label, "auto-reload skipped: no sender");
            return false;
        };
        tracing::error!(target: LOG_TARGET, %detail, "auto-reloading webview");
        record_event(reason, Some(detail));
        // SAFETY: ProcessFailed 由 WebView2 在 UI 线程派发，sender 在回调期间有效；
        // Reload 只发起导航，不会同步重入本回调。
        match unsafe { core.Reload() } {
            Ok(()) => true,
            Err(error) => {
                tracing::warn!(target: LOG_TARGET, webview = %label, %error, "auto-reload failed");
                false
            }
        }
    }

    pub(super) fn kind_name(kind: COREWEBVIEW2_PROCESS_FAILED_KIND) -> String {
        let name = match kind {
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => "browser_process_exited",
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => "render_process_exited",
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => {
                "render_process_unresponsive"
            }
            COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED => {
                "frame_render_process_exited"
            }
            COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED => "gpu_process_exited",
            other => return format!("{OTHER_KIND}({})", other.0),
        };
        name.to_string()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn kind_names_are_stable() {
            assert_eq!(
                kind_name(COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED),
                "render_process_exited"
            );
            assert_eq!(
                kind_name(COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED),
                "gpu_process_exited"
            );
            assert!(kind_name(COREWEBVIEW2_PROCESS_FAILED_KIND(-1)).starts_with(OTHER_KIND));
        }
    }
}

#[cfg(windows)]
fn watch<R: Runtime>(webview: &Webview<R>) {
    imp::watch(webview);
}

#[cfg(target_os = "linux")]
#[path = "webview_process_watch_linux.rs"]
mod linux;

#[cfg(target_os = "linux")]
fn watch<R: Runtime>(webview: &Webview<R>) {
    linux::watch(webview);
}

#[cfg(not(any(windows, target_os = "linux")))]
fn watch<R: Runtime>(_webview: &Webview<R>) {}
