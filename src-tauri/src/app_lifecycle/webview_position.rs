//! 窗口移动、换屏、DPI / 尺寸变化或切回后，通知窗口里每个 WebView2「父窗口位置已变」。
//!
//! 为什么需要：启用 tauri `unstable`（多 WebView）后，窗口内容 WebView 与浏览器标签都经
//! `build_as_child` 建成子视图，而 wry 只给非子视图子类化父窗口、在 `WM_MOVE` / `WM_MOVING`
//! 时调 `ICoreWebView2Controller::NotifyParentWindowPositionChanged`（wry 0.54
//! `webview2/mod.rs::parent_subclass_proc`）。没人通知时，WebView2 一直沿用创建时缓存的
//! 父窗口屏幕坐标，输入法组字串和候选框按旧坐标定位，跑到别处（多屏时常落在另一块屏幕的
//! 左上角）。这里补上 wry 对子视图漏掉的那次通知。
//!
//! 补发时机（全部经 [`notify_all`]，窗口里每个 WebView 都通知，含浏览器标签子视图）：
//! - `Moved` / `ScaleFactorChanged` / `Focused(true)`：立即；
//! - `Resized`：按 [`RESIZE_NOTIFY_INTERVAL`] 节流，首帧立即、末帧补发（见 `webview_resize_gate`）；
//! - 焦点交还之后（`webview_focus::restore` 调 [`after_focus_settled`]）：交还了就当拍再发一次，
//!   并在 [`FOCUS_SETTLE_NOTIFY_DELAY`] 后补发一次，覆盖 WebView2 获焦后才重建输入上下文的情形；
//! - 某个 WebView 真正拿到键盘焦点时（WebView2 `GotFocus`，`webview_focus::track` 调
//!   [`notify_controller`]）：只通知它自己。这次按事件而不按时间，一定落在 `MoveFocus` / 点击获焦之后。
//!
//! 通知失败按 warn 落盘（`ime_warn!`），成功只记取证日志（`ime_trace!`）。
//!
//! 已知边界：WebView2Feedback#5675 实测「改尺寸后」靠这条通知修不好（渲染进程侧的 TSF 布局
//! 没重发），前端 `src/features/ime-anchor/` 另有重锚兜底；这里的补发仍保留，它对「位置变了」
//! 这一类是有效的，且成本只是一次 COM 调用。

use std::time::{Duration, Instant};

use tauri::{Manager, Runtime, Webview, Window, WindowEvent};

use super::webview_resize_gate::{self as resize_gate, ResizeStep};

const LOG_TARGET: &str = "stabledge::webview_position";

/// `Resized` 补发通知的最小间隔：拖动边框时每帧都来，合并成每 100ms 至多一次（外加末帧）。
pub(super) const RESIZE_NOTIFY_INTERVAL: Duration = Duration::from_millis(100);

/// 焦点交还后再补发一次通知的延迟：留给 WebView2 处理完 `MoveFocus`、页面恢复聚焦元素。
pub(super) const FOCUS_SETTLE_NOTIFY_DELAY: Duration = Duration::from_millis(120);

/// 一次通知的起因，只用于取证日志。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum NotifyReason {
    Moved,
    ScaleChanged,
    Focused,
    Resized,
    ResizeTrailing,
    FocusRestored,
    FocusSettled,
    /// WebView2 `GotFocus`：键盘焦点已落进该 WebView。
    WebviewGotFocus,
}

/// 窗口事件分类结果。
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Trigger {
    /// 立即通知。
    Immediate(NotifyReason),
    /// 进 `Resized` 节流闸。
    Throttled,
}

/// 窗口事件入口：位置可能变化时通知该窗口里的全部 WebView。
pub(crate) fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    // 只有 Windows 的子视图漏了这次通知；macOS 保持原状，不排节流 / 延迟任务。
    if !cfg!(windows) {
        return;
    }
    if matches!(event, WindowEvent::Destroyed) {
        resize_gate::forget(window.label());
        return;
    }
    match classify(event) {
        Some(Trigger::Immediate(reason)) => notify_all(window, reason),
        Some(Trigger::Throttled) => on_resized(window),
        None => {}
    }
}

/// 焦点交还流程结束后调用（主线程）：`restored` 表示这次确实把焦点交还给了某个 WebView。
pub(super) fn after_focus_settled<R: Runtime>(window: &Window<R>, restored: bool) {
    if !cfg!(windows) {
        return;
    }
    for delay in focus_followups(restored) {
        if delay.is_zero() {
            notify_all(window, NotifyReason::FocusRestored);
        } else {
            notify_later(window, delay, NotifyReason::FocusSettled);
        }
    }
}

/// 哪些事件意味着 WebView 的屏幕坐标或输入锚点可能已变。
///
/// `Moved` 覆盖拖动、最大化 / 还原、岛形态切换、跨屏移动；`ScaleFactorChanged` 覆盖换到
/// 不同 DPI 的屏幕；`Focused(true)` 兜底窗口隐藏期间被挪动、激活时才露出的情形。
/// `Resized` 走节流：只拖右 / 下边框时左上角不变、不会另发 `Moved`，但 WebView2Feedback#5675
/// 显示改尺寸本身就会让组字窗跑到屏幕原点；最小化（尺寸为 0）不通知。
pub(super) fn classify(event: &WindowEvent) -> Option<Trigger> {
    match event {
        WindowEvent::Moved(_) => Some(Trigger::Immediate(NotifyReason::Moved)),
        WindowEvent::ScaleFactorChanged { .. } => {
            Some(Trigger::Immediate(NotifyReason::ScaleChanged))
        }
        WindowEvent::Focused(true) => Some(Trigger::Immediate(NotifyReason::Focused)),
        WindowEvent::Resized(size) if resize_notifiable(size.width, size.height) => {
            Some(Trigger::Throttled)
        }
        _ => None,
    }
}

fn resize_notifiable(width: u32, height: u32) -> bool {
    width > 0 && height > 0
}

/// 焦点交还后的补发计划（延迟列表，`ZERO` 表示当拍）。
///
/// 交还了焦点：当拍发一次（`Focused(true)` 那次通知早于 `MoveFocus`），再延迟补一次。
/// 没交还（激活来自点击，WebView 已自然获焦）：`Focused(true)` 已当拍通知过，只延迟补一次。
pub(super) fn focus_followups(restored: bool) -> Vec<Duration> {
    if restored {
        vec![Duration::ZERO, FOCUS_SETTLE_NOTIFY_DELAY]
    } else {
        vec![FOCUS_SETTLE_NOTIFY_DELAY]
    }
}

fn on_resized<R: Runtime>(window: &Window<R>) {
    match resize_gate::on_resize(window.label(), Instant::now(), RESIZE_NOTIFY_INTERVAL) {
        ResizeStep::NotifyNow => notify_all(window, NotifyReason::Resized),
        ResizeStep::ScheduleTrailing(delay) => {
            notify_later(window, delay, NotifyReason::ResizeTrailing)
        }
        ResizeStep::Skip => {}
    }
}

/// 延迟后回到主线程通知；窗口在此期间销毁时 `webviews()` 为空，自然什么也不做。
fn notify_later<R: Runtime>(window: &Window<R>, delay: Duration, reason: NotifyReason) {
    let window = window.clone();
    crate::runtime::spawn_background(async move {
        tokio::time::sleep(delay).await;
        let app = window.app_handle().clone();
        let scheduled = app.run_on_main_thread(move || {
            if reason == NotifyReason::ResizeTrailing {
                resize_gate::on_trailing(window.label(), Instant::now());
            }
            notify_all(&window, reason);
        });
        if let Err(error) = scheduled {
            ime_warn!(LOG_TARGET, "schedule delayed notify failed"; reason = ?reason, error = %error);
        }
    });
}

fn notify_all<R: Runtime>(window: &Window<R>, reason: NotifyReason) {
    let webviews = window.webviews();
    let labels: Vec<&str> = webviews.iter().map(|webview| webview.label()).collect();
    ime_trace!(
        LOG_TARGET,
        "notify parent position";
        window = %window.label(),
        reason = ?reason,
        webviews = ?labels
    );
    for webview in webviews {
        notify(&webview, reason);
    }
}

#[cfg(windows)]
fn notify<R: Runtime>(webview: &Webview<R>, reason: NotifyReason) {
    let label = webview.label().to_owned();
    let traced = label.clone();
    let scheduled = webview.with_webview(move |platform| {
        notify_controller(&platform.controller(), &traced, reason);
    });
    if let Err(error) = scheduled {
        ime_warn!(
            LOG_TARGET,
            "schedule parent position notify failed";
            webview = %label,
            reason = ?reason,
            error = %error
        );
    }
}

/// 对一个 WebView2 controller 调 `NotifyParentWindowPositionChanged` 并记下结果。
///
/// 只能在 UI 线程调用：`with_webview` 闭包里，或 WebView2 事件回调（如 `GotFocus`）里。
#[cfg(windows)]
pub(super) fn notify_controller(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    webview: &str,
    reason: NotifyReason,
) {
    // SAFETY: 调用方保证在 UI 线程、controller 在此期间有效（见上）。
    let notified = unsafe { controller.NotifyParentWindowPositionChanged() };
    match notified {
        Ok(()) => ime_trace!(LOG_TARGET, "notify ok"; webview = %webview, reason = ?reason),
        Err(error) => ime_warn!(
            LOG_TARGET,
            "notify parent position failed";
            webview = %webview,
            reason = ?reason,
            error = %error
        ),
    }
}

#[cfg(not(windows))]
fn notify<R: Runtime>(_webview: &Webview<R>, _reason: NotifyReason) {}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::{PhysicalPosition, PhysicalSize};

    // `ScaleFactorChanged` 是 non_exhaustive，测试里构造不出来，只测可构造的变体。
    #[test]
    fn position_changes_trigger_notify() {
        assert_eq!(
            classify(&WindowEvent::Moved(PhysicalPosition::new(-1920, 0))),
            Some(Trigger::Immediate(NotifyReason::Moved))
        );
        assert_eq!(
            classify(&WindowEvent::Focused(true)),
            Some(Trigger::Immediate(NotifyReason::Focused))
        );
    }

    #[test]
    fn resize_goes_through_throttle() {
        assert_eq!(
            classify(&WindowEvent::Resized(PhysicalSize::new(800, 600))),
            Some(Trigger::Throttled)
        );
    }

    #[test]
    fn minimized_resize_does_not_notify() {
        assert_eq!(
            classify(&WindowEvent::Resized(PhysicalSize::new(0, 0))),
            None
        );
        assert_eq!(
            classify(&WindowEvent::Resized(PhysicalSize::new(800, 0))),
            None
        );
        // 最小化的无边框窗口：宽 0（vendor/tao 钳过，不再回绕成 ~42 亿）、高只剩标题条。
        assert_eq!(
            classify(&WindowEvent::Resized(PhysicalSize::new(0, 26))),
            None
        );
    }

    #[test]
    fn unrelated_events_do_not_notify() {
        assert_eq!(classify(&WindowEvent::Focused(false)), None);
        assert_eq!(classify(&WindowEvent::Destroyed), None);
    }

    #[test]
    fn focus_restored_notifies_now_and_after_settle() {
        assert_eq!(
            focus_followups(true),
            vec![Duration::ZERO, FOCUS_SETTLE_NOTIFY_DELAY]
        );
    }

    #[test]
    fn focus_not_restored_only_notifies_after_settle() {
        assert_eq!(focus_followups(false), vec![FOCUS_SETTLE_NOTIFY_DELAY]);
    }

    #[test]
    fn delays_are_positive() {
        // 为 0 时「延迟补发」退化成当拍重复，`focus_followups` 的两次会在同一拍里合并。
        assert!(!FOCUS_SETTLE_NOTIFY_DELAY.is_zero());
        assert!(!RESIZE_NOTIFY_INTERVAL.is_zero());
    }
}
