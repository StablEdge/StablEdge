//! 专注能力探测（`hello.focus`、`capabilities.list.focus`、`focus.capabilities`）。
//!
//! 按实测填，不按平台猜：真截到一帧屏幕才算 `screens` 可用，真截到一个窗口才算 `windows` 可用，
//! 小窗能不能建由 picker 模块自己判断。实测结果缓存 [`PROBE_CACHE_TTL`]：`hello` 每次连接都要，
//! 而截一帧 4K 屏要上百毫秒。
//!
//! 同一份实测也给图形版选择弹窗用（[`capture_probe`]）。只有「列出来挑」的取帧方式才实测；
//! 系统弹框方式（Wayland）弹框前截不到画面，终端版的选择小窗也还没有接系统弹框，
//! 报 [`REASON_SYSTEM_DIALOG_ONLY`]。
//!
//! 没开 `focus-screen` 特性（纯终端宿主）时不探测：屏幕、窗口、小窗一律不可用，原因都是
//! [`REASON_HOST_UNSUPPORTED`]（客户端已认得这个值）。

#[cfg(feature = "focus-screen")]
use std::sync::Mutex;
#[cfg(feature = "focus-screen")]
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::limits::{MAX_TERMINALS, MAX_VISUAL_TARGETS};
#[cfg(feature = "focus-screen")]
use crate::focus::capture::{self, FocusSelection, FocusTarget};
#[cfg(feature = "focus-screen")]
use crate::focus::pick_window;

#[cfg(feature = "focus-screen")]
pub(super) const PROBE_CACHE_TTL: Duration = Duration::from_secs(30);
/// 试截几个窗口：头一个可能是个画不出来的特殊窗口，多试两个；再多就拖慢 `hello` 了。
#[cfg(feature = "focus-screen")]
const MAX_WINDOW_PROBES: usize = 3;
/// 不可用原因的线上值。
#[cfg(feature = "focus-screen")]
pub(super) const REASON_NO_DISPLAY: &str = "no_display";
#[cfg(feature = "focus-screen")]
pub(super) const REASON_NO_WINDOW: &str = "no_window";
pub(super) const REASON_CAPTURE_FAILED: &str = "capture_failed";
pub(super) const REASON_WEBVIEW_UNAVAILABLE: &str = "webview_unavailable";
/// 这个会话只能由系统弹框选屏幕和窗口（Wayland），终端版的选择小窗还不支持这种选法。
#[cfg(feature = "focus-screen")]
pub(super) const REASON_SYSTEM_DIALOG_ONLY: &str = "system_dialog_only";
/// 本宿主没有屏幕 / 窗口专注（没开 `focus-screen`）。
#[cfg(not(feature = "focus-screen"))]
pub(super) const REASON_HOST_UNSUPPORTED: &str = "host_unsupported";

/// 一次探测的结果。
#[cfg(feature = "focus-screen")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Measured {
    screens: Probe,
    windows: Probe,
    selection: Option<FocusSelection>,
}

#[cfg(feature = "focus-screen")]
static CACHE: Mutex<Option<(Instant, Measured)>> = Mutex::new(None);

/// 一项能力：可用，或不可用的原因。
pub(crate) type Probe = Result<(), &'static str>;

#[cfg(feature = "focus-screen")]
fn probe_screens() -> Probe {
    let displays = capture::list_displays().map_err(|_| REASON_NO_DISPLAY)?;
    let first = displays.first().ok_or(REASON_NO_DISPLAY)?;
    capture::capture(&FocusTarget::Display { index: first.index })
        .map(|_| ())
        .map_err(|_| REASON_CAPTURE_FAILED)
}

#[cfg(feature = "focus-screen")]
fn probe_windows() -> Probe {
    let candidates: Vec<i64> = capture::list_windows()
        .into_iter()
        .filter(|w| !w.minimized)
        .take(MAX_WINDOW_PROBES)
        .map(|w| w.hwnd)
        .collect();
    if candidates.is_empty() {
        return Err(REASON_NO_WINDOW);
    }
    candidates
        .into_iter()
        .any(|hwnd| capture::capture(&FocusTarget::Window { hwnd }).is_ok())
        .then_some(())
        .ok_or(REASON_CAPTURE_FAILED)
}

fn availability(probe: Probe) -> Value {
    match probe {
        Ok(()) => json!({ "available": true }),
        Err(reason) => json!({ "available": false, "reason": reason }),
    }
}

/// 成形（纯函数）。`visual = picker_window && (screens || windows)`；不可用时 `visual_reason`
/// 说明卡在哪：小窗建不出来是 `webview_unavailable`，否则取屏幕那一项的原因。
pub(super) fn shape(terminals: bool, screens: Probe, windows: Probe, picker_window: bool) -> Value {
    let visual = picker_window && (screens.is_ok() || windows.is_ok());
    let mut value = json!({
        "terminals": terminals,
        "screens": availability(screens),
        "windows": availability(windows),
        "picker_window": picker_window,
        "visual": visual,
        "max_terminals": MAX_TERMINALS,
        "max_targets": MAX_VISUAL_TARGETS,
    });
    if !visual {
        let reason = if picker_window {
            screens.err().unwrap_or(REASON_CAPTURE_FAILED)
        } else {
            REASON_WEBVIEW_UNAVAILABLE
        };
        value["visual_reason"] = Value::from(reason);
    }
    value
}

/// 终端版看到的两项：系统弹框方式下都报 [`REASON_SYSTEM_DIALOG_ONLY`]，其余照实测。
#[cfg(feature = "focus-screen")]
fn for_terminal(measured: Measured) -> (Probe, Probe) {
    if measured.selection == Some(FocusSelection::SystemDialog) {
        (
            Err(REASON_SYSTEM_DIALOG_ONLY),
            Err(REASON_SYSTEM_DIALOG_ONLY),
        )
    } else {
        (measured.screens, measured.windows)
    }
}

/// 只有列表方式才实测；其它方式列不出目标，照列不出来报。阻塞。
#[cfg(feature = "focus-screen")]
fn measure() -> Measured {
    let selection = capture::selection_mode().selection;
    let (screens, windows) = if selection == Some(FocusSelection::List) {
        (probe_screens(), probe_windows())
    } else {
        (Err(REASON_NO_DISPLAY), Err(REASON_NO_WINDOW))
    };
    Measured {
        screens,
        windows,
        selection,
    }
}

/// 重新实测并刷新缓存。
#[cfg(feature = "focus-screen")]
async fn probe_fresh() -> Measured {
    let measured = tokio::task::spawn_blocking(measure)
        .await
        .unwrap_or(Measured {
            screens: Err(REASON_CAPTURE_FAILED),
            windows: Err(REASON_CAPTURE_FAILED),
            selection: None,
        });
    *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), measured));
    measured
}

/// 缓存还新鲜就用缓存，否则重新实测。
#[cfg(feature = "focus-screen")]
async fn probe_cached() -> Measured {
    let cached = CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .filter(|(at, _)| at.elapsed() < PROBE_CACHE_TTL)
        .map(|(_, measured)| *measured);
    match cached {
        Some(measured) => measured,
        None => probe_fresh().await,
    }
}

#[cfg(feature = "focus-screen")]
fn capabilities(measured: Measured) -> Value {
    let (screens, windows) = for_terminal(measured);
    shape(
        crate::host::try_app_state().is_some(),
        screens,
        windows,
        pick_window::picker_window_available(),
    )
}

/// 重新探测。
#[cfg(feature = "focus-screen")]
pub(super) async fn capabilities_fresh() -> Value {
    capabilities(probe_fresh().await)
}

/// 缓存还新鲜就用缓存，否则重新探测。
#[cfg(feature = "focus-screen")]
pub(super) async fn capabilities_cached() -> Value {
    capabilities(probe_cached().await)
}

/// 图形版选择弹窗用的实测（屏幕, 窗口），与 `hello.focus` 同一份缓存。
#[cfg(feature = "focus-screen")]
pub(crate) async fn capture_probe() -> (Probe, Probe) {
    let measured = probe_cached().await;
    (measured.screens, measured.windows)
}

/// 没开 `focus-screen`：只有终端专注，屏幕、窗口、小窗都回 [`REASON_HOST_UNSUPPORTED`]。
/// 不用探测，也就不用缓存。
#[cfg(not(feature = "focus-screen"))]
pub(super) async fn capabilities_fresh() -> Value {
    unsupported_shape(crate::host::try_app_state().is_some())
}

#[cfg(not(feature = "focus-screen"))]
pub(super) async fn capabilities_cached() -> Value {
    capabilities_fresh().await
}

#[cfg(not(feature = "focus-screen"))]
fn unsupported_shape(terminals: bool) -> Value {
    let unsupported = Err(REASON_HOST_UNSUPPORTED);
    let mut value = shape(terminals, unsupported, unsupported, false);
    value["visual_reason"] = Value::from(REASON_HOST_UNSUPPORTED);
    value
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(feature = "focus-screen"))]
    #[test]
    fn hosts_without_focus_screen_report_everything_visual_unsupported() {
        let value = unsupported_shape(true);
        assert_eq!(value["terminals"], true);
        assert_eq!(value["visual"], false);
        assert_eq!(value["picker_window"], false);
        assert_eq!(value["visual_reason"], REASON_HOST_UNSUPPORTED);
        assert_eq!(value["screens"]["reason"], REASON_HOST_UNSUPPORTED);
        assert_eq!(value["windows"]["reason"], REASON_HOST_UNSUPPORTED);
    }

    #[cfg(feature = "focus-screen")]
    #[test]
    fn visual_needs_the_picker_and_at_least_one_capture_path() {
        let all = shape(true, Ok(()), Ok(()), true);
        assert_eq!(all["visual"], true);
        assert!(all.get("visual_reason").is_none());
        assert_eq!(all["screens"], json!({ "available": true }));
        assert_eq!(all["max_terminals"], MAX_TERMINALS);
        assert_eq!(all["max_targets"], MAX_VISUAL_TARGETS);

        let windows_only = shape(true, Err(REASON_NO_DISPLAY), Ok(()), true);
        assert_eq!(windows_only["visual"], true);
        assert_eq!(windows_only["screens"]["reason"], REASON_NO_DISPLAY);

        let no_picker = shape(true, Ok(()), Ok(()), false);
        assert_eq!(no_picker["visual"], false);
        assert_eq!(no_picker["visual_reason"], REASON_WEBVIEW_UNAVAILABLE);

        let nothing = shape(false, Err(REASON_NO_DISPLAY), Err(REASON_NO_WINDOW), true);
        assert_eq!(nothing["visual"], false);
        assert_eq!(nothing["visual_reason"], REASON_NO_DISPLAY);
        assert_eq!(nothing["windows"]["reason"], REASON_NO_WINDOW);
        assert_eq!(nothing["terminals"], false);
    }

    #[cfg(feature = "focus-screen")]
    #[test]
    fn system_dialog_sessions_tell_the_terminal_why_visual_is_missing() {
        let dialog = Measured {
            screens: Err(REASON_NO_DISPLAY),
            windows: Err(REASON_NO_WINDOW),
            selection: Some(FocusSelection::SystemDialog),
        };
        let (screens, windows) = for_terminal(dialog);
        let value = shape(true, screens, windows, true);
        assert_eq!(value["visual"], false);
        assert_eq!(value["visual_reason"], REASON_SYSTEM_DIALOG_ONLY);
        assert_eq!(value["windows"]["reason"], REASON_SYSTEM_DIALOG_ONLY);

        // 列表方式（Windows、X11）和取不了帧的会话照实测。
        let list = Measured {
            screens: Ok(()),
            windows: Err(REASON_NO_WINDOW),
            selection: Some(FocusSelection::List),
        };
        assert_eq!(for_terminal(list), (Ok(()), Err(REASON_NO_WINDOW)));
        let headless = Measured {
            selection: None,
            ..dialog
        };
        assert_eq!(
            for_terminal(headless),
            (Err(REASON_NO_DISPLAY), Err(REASON_NO_WINDOW))
        );
    }
}
