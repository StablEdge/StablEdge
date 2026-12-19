//! `focus_capabilities` 的返回值与拼装：实测（屏幕, 窗口）+ 选择方式 → 能不能盯、怎么选。
//! 从 `focus.rs` 拆出（只是搬家），命令本身仍在 `focus.rs`；单测见 `focus_tests.rs`。

use crate::focus::capture::{FocusSelection, SelectionMode};
use serde::Serialize;
use specta::Type;

/// 图形会话类型的环境变量（freedesktop 约定；Windows、macOS 上没有）。
pub(super) const SESSION_TYPE_ENV: &str = "XDG_SESSION_TYPE";
/// 系统弹框方式下这一类不让选（portal 的来源类型里没有它）。
pub(super) const REASON_NO_SOURCE_TYPES: &str = "no_source_types";
/// 实测失败、或说不出更具体的原因时。
pub(super) const REASON_CAPTURE_FAILED: &str = "capture_failed";

/// 一项实测：能截到，或截不到的原因。
pub(super) type Probe = Result<(), &'static str>;

/// 一类画面（屏幕或窗口）在这台机器上能不能盯。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct FocusCaptureAvailability {
    pub available: bool,
    /// 不能盯的原因，能盯时为空。实测的：`no_display` / `no_window` / `capture_failed`；
    /// 选不出取帧方式的：`not_x11` / `no_portal` / `no_source_types` / `backend_failed`。
    pub reason: Option<String>,
}

/// 这台机器上能不能盯屏幕、窗口。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct FocusCapabilities {
    pub screens: FocusCaptureAvailability,
    pub windows: FocusCaptureAvailability,
    /// 怎么选目标：`list` 列出来挑，`system_dialog` 由系统弹框选；一类都盯不了时为空。
    pub selection: Option<FocusSelection>,
    /// 截窗口截的是屏幕上那块区域：窗口被挡住时会截到挡在前面的内容。
    pub windows_include_overlap: bool,
    /// 图形会话类型（`XDG_SESSION_TYPE`，小写，如 `wayland`、`x11`），只用来给原因措辞；没有时为空。
    pub session_type: Option<String>,
}

/// 实测（屏幕, 窗口）+ 选择方式 → 命令返回值。
pub(super) fn capabilities_from(
    (screens, windows): (Probe, Probe),
    mode: SelectionMode,
    session_type: Option<String>,
) -> FocusCapabilities {
    let measured = |probe: Probe| FocusCaptureAvailability {
        available: probe.is_ok(),
        reason: probe.err().map(str::to_owned),
    };
    let offered = |yes: bool| FocusCaptureAvailability {
        available: yes,
        reason: (!yes).then(|| REASON_NO_SOURCE_TYPES.to_owned()),
    };
    let unavailable = |reason: &str| FocusCaptureAvailability {
        available: false,
        reason: Some(reason.to_owned()),
    };
    let (screens, windows) = match mode.selection {
        Some(FocusSelection::List) => (measured(screens), measured(windows)),
        Some(FocusSelection::SystemDialog) => {
            (offered(mode.dialog_monitor), offered(mode.dialog_window))
        }
        None => {
            let reason = mode.reason.unwrap_or(REASON_CAPTURE_FAILED);
            (unavailable(reason), unavailable(reason))
        }
    };
    let selection = mode
        .selection
        .filter(|_| screens.available || windows.available);
    FocusCapabilities {
        windows_include_overlap: mode.windows_include_overlap && windows.available,
        screens,
        windows,
        selection,
        session_type: session_type
            .map(|value| value.trim().to_ascii_lowercase())
            .filter(|value| !value.is_empty()),
    }
}
