//! 截图功能的错误码（`docs/error-codes.md` §96）。
//!
//! 命令层映射为 [`crate::commands::error::SerializableError`] 时 `code` 只取本文件常量；
//! 前端 `src/platform/screenshotErrorCodes.ts` 同值登记。偏好库读写失败沿用 `UI_PREF_*`。
// Windows 与 Linux 实现各用到其中一部分；其他平台只发 `SCREENSHOT_UNSUPPORTED`。
#![cfg_attr(not(target_os = "windows"), allow(dead_code))]

use crate::commands::error::SerializableError;

/// 当前平台不支持截图，或不支持这一项（Linux 没有框选窗口命令、没有全局快捷键）。
pub const SCREENSHOT_UNSUPPORTED: &str = "SCREENSHOT_UNSUPPORTED";
/// 快捷键不合规则：没有 Ctrl / Alt / Win、键不在允许范围、写法不对。
pub const SCREENSHOT_HOTKEY_INVALID: &str = "SCREENSHOT_HOTKEY_INVALID";
/// 快捷键已被其他程序占用。
pub const SCREENSHOT_HOTKEY_CONFLICT: &str = "SCREENSHOT_HOTKEY_CONFLICT";
/// 系统注册快捷键失败（不是被占用）。
pub const SCREENSHOT_HOTKEY_REGISTER_FAILED: &str = "SCREENSHOT_HOTKEY_REGISTER_FAILED";
/// 取屏幕画面失败（锁屏、安全桌面、系统调用失败）。
pub const SCREENSHOT_CAPTURE_FAILED: &str = "SCREENSHOT_CAPTURE_FAILED";
/// 框选窗口建不出来，或没有按时画好首帧。
pub const SCREENSHOT_OVERLAY_FAILED: &str = "SCREENSHOT_OVERLAY_FAILED";
/// 会话已结束（迟到的调用），或调用方不是该会话 / 结果的目标窗口。
pub const SCREENSHOT_SESSION_NOT_FOUND: &str = "SCREENSHOT_SESSION_NOT_FOUND";
/// 提交的结果不是 PNG、尺寸超过所在显示器或超过字节上限。
pub const SCREENSHOT_RESULT_INVALID: &str = "SCREENSHOT_RESULT_INVALID";
/// 结果已被取走或超时丢弃。
pub const SCREENSHOT_RESULT_GONE: &str = "SCREENSHOT_RESULT_GONE";

/// 不可重试的错误。
pub(crate) fn fail(code: &str, message: impl Into<String>) -> SerializableError {
    SerializableError::new(code, message)
}

/// 可重试的错误（取帧、建窗、系统注册失败）。
pub(crate) fn retry(code: &str, message: impl Into<String>) -> SerializableError {
    SerializableError::retryable(code, message)
}

/// 没有实现的平台上所有命令、Linux 上 `overlay_*` 命令的统一返回。
#[cfg_attr(target_os = "windows", allow(dead_code))]
pub(crate) fn unsupported() -> SerializableError {
    fail(
        SCREENSHOT_UNSUPPORTED,
        "screenshot is not available on this platform",
    )
}
