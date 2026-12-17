//! 专注的文案：全部走语言键（`docs/tui/终端版多语言约定.md`），图形版 `chat:focus.*` 能复用就复用，
//! 新键在 `tui:focus.*`。这里只有「状态 → 文案」的映射，排版在 `bar` 和 `ui::focus`。

use super::panel::{Notice, Panel};
use crate::i18n::{t, tf};
use crate::msg::RemoteError;
use crate::protocol::codes;
use crate::protocol::focus::{
    KIND_DISPLAY, KIND_TERMINAL, LOST_APP, LOST_CAPTURE, LOST_FRAME, LOST_TERMINAL,
    REASON_CAPTURE_FAILED, REASON_HOST_UNSUPPORTED, REASON_NO_DISPLAY, REASON_SYSTEM_DIALOG_ONLY,
    REASON_WEBVIEW_UNAVAILABLE, REQUIREMENT_MAX,
};

/// `focus_stopped.reason`（宿主 `tui_bridge/focus/runner.rs`）：客户端叫停 / 发起专注的连接断了。
/// 目标丢失不会停专注（走 `lost` 状态）；不认识的原因显示通用的「专注已结束」。
pub const STOP_REQUESTED: &str = "requested";
pub const STOP_DISCONNECTED: &str = "disconnected";

/// 丢失原因的短文案（专注条、列表用）。
pub fn lost_text(reason: Option<&str>) -> String {
    match reason {
        Some(LOST_FRAME) => t("chat:focus.bar.frameLost"),
        Some(LOST_APP) => t("chat:focus.bar.appLost"),
        Some(LOST_TERMINAL) => t("chat:focus.terminal.lost"),
        Some(LOST_CAPTURE) => t("chat:focus.watch.stopped.capture_failed"),
        _ => t("tui:focus.lost.generic"),
    }
}

/// 截不到屏幕 / 窗口时浮层底部的灰字。
pub fn visual_reason_text(reason: &str) -> String {
    match reason {
        REASON_NO_DISPLAY => t("tui:focus.visual.noDisplay"),
        REASON_CAPTURE_FAILED => t("tui:focus.visual.captureFailed"),
        REASON_WEBVIEW_UNAVAILABLE => t("tui:focus.visual.webviewUnavailable"),
        REASON_SYSTEM_DIALOG_ONLY => t("tui:focus.visual.systemDialogOnly"),
        REASON_HOST_UNSUPPORTED => t("tui:focus.visual.hostUnsupported"),
        _ => t("tui:focus.visual.unavailable"),
    }
}

/// 目标种类的短名（已选列表、`/focus` 列表里每项前的标签；单数，图形版的是分组名）。
pub fn kind_text(kind: &str) -> String {
    match kind {
        KIND_TERMINAL => t("tui:focus.kind.terminal"),
        KIND_DISPLAY => t("tui:focus.kind.display"),
        _ => t("tui:focus.kind.window"),
    }
}

/// 专注错误码 → 本地文案键（宿主没带 `message_key` 时用）。
pub fn error_key(code: &str) -> Option<&'static str> {
    Some(match code {
        // 与 runner 同键（它带 `message_key` 时走上面那条路）。
        codes::FOCUS_ACTIVE => "tui:focus.error.threadActive",
        codes::FOCUS_LIMIT => "tui:focus.error.limit",
        codes::FOCUS_TARGET_UNAVAILABLE => "tui:focus.error.targetUnavailable",
        // 这两条与选择小窗（picker 分支）的 `PickError::message_key` 同键。
        codes::FOCUS_PICKER_UNAVAILABLE => "tui:focus.pick.unavailable",
        codes::FOCUS_PICK_BUSY => "tui:focus.pick.busy",
        codes::FOCUS_NOT_ACTIVE => "tui:focus.error.notActive",
        _ => return None,
    })
}

/// 宿主错误的说明：`message_key` 本地渲染 > 认得的错误码 > 宿主渲染好的 `message`。
pub fn error_text(error: &RemoteError) -> String {
    if let Some(key) = &error.message_key {
        let params: Vec<(&str, &str)> = error
            .params
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        return tf(key, &params);
    }
    match error_key(&error.code) {
        Some(key) => t(key),
        None => error.message.clone(),
    }
}

pub fn stopped_text(reason: &str) -> String {
    match reason {
        STOP_REQUESTED => t("tui:focus.stopped.requested"),
        STOP_DISCONNECTED => t("tui:focus.stopped.disconnected"),
        _ => t("tui:focus.stopped.other"),
    }
}

/// 对话流里自动轮的小标记：`专注自动轮 · 2 张画面 · 1 个终端`。
pub fn turn_marker(images: usize, terminals: usize) -> String {
    let mut parts = vec![t("tui:focus.turn.marker")];
    if images > 0 {
        parts.push(tf(
            "tui:focus.turn.images",
            &[("count", &images.to_string())],
        ));
    }
    if terminals > 0 {
        let n = terminals.to_string();
        parts.push(tf("tui:focus.turn.terminals", &[("count", &n)]));
    }
    parts.join(" · ")
}

/// 几个名字连成一串（顿号 / 逗号跟语言走）。
pub fn join_names(names: &[String]) -> String {
    names.join(&t("tui:focus.auto.targetSeparator"))
}

pub fn notice_text(notice: Notice, panel: &Panel) -> String {
    match notice {
        Notice::TerminalLimit => {
            let max = panel.max_terminals.to_string();
            tf("tui:focus.notice.terminalLimit", &[("max", &max)])
        }
        Notice::VisualTrimmed(count) => {
            let max = panel.max_targets.to_string();
            let count = count.to_string();
            tf(
                "tui:focus.notice.visualTrimmed",
                &[("max", &max), ("count", &count)],
            )
        }
        Notice::AlreadyWatched => t("tui:focus.notice.alreadyWatched"),
        Notice::NeedTargets => t("tui:focus.notice.needTargets"),
        Notice::TooLong => {
            let max = REQUIREMENT_MAX.to_string();
            let count = panel.requirement_len().to_string();
            tf(
                "chat:focus.composer.tooLong",
                &[("max", &max), ("count", &count)],
            )
        }
    }
}

/// `15:03` 这样的本地时刻（专注开始时间）。
pub fn clock_of(ms: i64) -> String {
    use chrono::TimeZone;
    chrono::Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|at| at.format("%H:%M").to_string())
        .unwrap_or_default()
}

pub fn now_ms() -> i64 {
    chrono::Local::now().timestamp_millis()
}
