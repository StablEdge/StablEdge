//! 目标丢失的判定：宿主盯梢停了（`focus_watch_stopped`）之后，这个目标标成哪种丢失。
//!
//! 规则照图形版 `src/features/focus/focusTargets.ts` 的 `resolveTarget`：
//! - 显示器找不到 → `frame_lost`；
//! - 窗口：同进程里先按句柄、再按标题找回；找回了就换到新窗口接着盯；同一个应用一个窗口都不剩
//!   → `app_lost`，应用还开着但找不到原来那扇 → `frame_lost`。
//!
//! 以及宿主盯梢的停止原因：`capture_failed`（连续取帧失败）原样标出；终端关了 → `terminal_closed`。

use serde::Serialize;

use crate::focus::capture::WindowInfo;

/// 丢失原因（线上是 snake_case）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum LostReason {
    FrameLost,
    AppLost,
    TerminalClosed,
    CaptureFailed,
}

/// 宿主盯梢的停止原因（`FocusStopReason` 的线上名）。
pub(super) const STOP_REQUESTED: &str = "requested";
pub(super) const STOP_TARGET_GONE: &str = "target_gone";
pub(super) const STOP_CAPTURE_FAILED: &str = "capture_failed";

/// 停下来的是哪种目标。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum StoppedKind {
    Terminal,
    Display,
    Window,
}

/// 停止原因 → 下一步怎么处理。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum StopOutcome {
    /// runner 自己叫停的（移除、改屏蔽、结束），不算丢失。
    Ignore,
    Lost(LostReason),
    /// 窗口关了：要按 [`resolve_window`] 去当前窗口里找。
    ResolveWindow,
}

pub(super) fn classify_stop(kind: StoppedKind, reason: &str) -> StopOutcome {
    match (kind, reason) {
        (_, STOP_REQUESTED) => StopOutcome::Ignore,
        (StoppedKind::Terminal, _) => StopOutcome::Lost(LostReason::TerminalClosed),
        (_, STOP_CAPTURE_FAILED) => StopOutcome::Lost(LostReason::CaptureFailed),
        (StoppedKind::Window, STOP_TARGET_GONE) => StopOutcome::ResolveWindow,
        // 显示器拔了，或者认不出的原因：都按画面丢失处理。
        _ => StopOutcome::Lost(LostReason::FrameLost),
    }
}

/// 原来盯的那扇窗口（开始盯时记下的进程名与标题）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct SavedWindow {
    pub hwnd: i64,
    pub process_name: String,
    pub title: String,
}

/// 在当前窗口里找回原来那扇：`Ok` 找回（可能是新句柄），`Err` 丢失原因。
pub(super) fn resolve_window<'a>(
    saved: &SavedWindow,
    candidates: &'a [WindowInfo],
) -> Result<&'a WindowInfo, LostReason> {
    let same_app: Vec<&WindowInfo> = candidates
        .iter()
        .filter(|c| c.process_name == saved.process_name)
        .collect();
    let found = same_app
        .iter()
        .find(|c| c.hwnd == saved.hwnd)
        .or_else(|| same_app.iter().find(|c| c.title == saved.title));
    match found {
        Some(window) => Ok(window),
        None if same_app.is_empty() => Err(LostReason::AppLost),
        None => Err(LostReason::FrameLost),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window(hwnd: i64, process: &str, title: &str) -> WindowInfo {
        WindowInfo {
            hwnd,
            title: title.into(),
            process_name: process.into(),
            pid: 1,
            width: 100,
            height: 100,
            minimized: false,
        }
    }

    fn saved() -> SavedWindow {
        SavedWindow {
            hwnd: 7,
            process_name: "Feishu.exe".into(),
            title: "客服群".into(),
        }
    }

    #[test]
    fn stop_reasons_map_to_lost_states() {
        use StoppedKind::*;
        assert_eq!(classify_stop(Window, STOP_REQUESTED), StopOutcome::Ignore);
        assert_eq!(
            classify_stop(Terminal, STOP_TARGET_GONE),
            StopOutcome::Lost(LostReason::TerminalClosed)
        );
        assert_eq!(
            classify_stop(Display, STOP_CAPTURE_FAILED),
            StopOutcome::Lost(LostReason::CaptureFailed)
        );
        assert_eq!(
            classify_stop(Display, STOP_TARGET_GONE),
            StopOutcome::Lost(LostReason::FrameLost)
        );
        assert_eq!(
            classify_stop(Window, STOP_TARGET_GONE),
            StopOutcome::ResolveWindow
        );
    }

    #[test]
    fn a_window_is_found_again_by_handle_then_by_title_in_the_same_app() {
        let same = [window(7, "Feishu.exe", "改名了")];
        assert_eq!(resolve_window(&saved(), &same).unwrap().hwnd, 7);
        let reopened = [window(9, "Feishu.exe", "客服群")];
        assert_eq!(resolve_window(&saved(), &reopened).unwrap().hwnd, 9);
        // 别的应用里同名的窗口不算。
        let other_app = [window(9, "WeChat.exe", "客服群")];
        assert_eq!(
            resolve_window(&saved(), &other_app),
            Err(LostReason::AppLost)
        );
    }

    #[test]
    fn app_lost_when_no_window_of_the_app_is_left_otherwise_frame_lost() {
        assert_eq!(resolve_window(&saved(), &[]), Err(LostReason::AppLost));
        let other_window = [window(3, "Feishu.exe", "设置")];
        assert_eq!(
            resolve_window(&saved(), &other_window),
            Err(LostReason::FrameLost)
        );
    }

    #[test]
    fn lost_reasons_use_wire_names() {
        let json = serde_json::to_value([
            LostReason::FrameLost,
            LostReason::AppLost,
            LostReason::TerminalClosed,
            LostReason::CaptureFailed,
        ])
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!([
                "frame_lost",
                "app_lost",
                "terminal_closed",
                "capture_failed"
            ])
        );
    }
}
