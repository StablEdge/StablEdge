//! 插件包裹跨窗口拖拽的错误构造。错误码集中在 `plugin/codes.rs`，这里不写字面量。

use crate::commands::error::SerializableError;
use crate::plugin::codes;

/// 读不到可信光标：取消拖拽，SDK 提示插件改用按钮（契约 §5 降级第 1 条）。
// 只有 Windows 版读光标会失败到这里；非 Windows 读光标一律走 `unsupported`（条件与使用方对齐）。
#[cfg(target_os = "windows")]
pub(crate) fn pointer_unavailable(detail: &str) -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_CHIP_DRAG_POINTER_UNAVAILABLE,
        format!("读不到系统光标位置，请改用插件里的引用按钮（{detail}）"),
    )
}

pub(crate) fn session_expired() -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_CHIP_DRAG_SESSION_EXPIRED,
        "拖拽已超时或已取消",
    )
}

pub(crate) fn session_mismatch(detail: &str) -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_CHIP_DRAG_SESSION_MISMATCH,
        format!("拖拽会话不匹配：{detail}"),
    )
}

/// 结束时主键仍按着：插件伪造的结束。
pub(crate) fn end_rejected() -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_CHIP_DRAG_END_REJECTED,
        "拖拽结束无效：鼠标仍按着",
    )
}

/// 非 Windows 读不了系统光标与窗口层叠：start 在开会话前就以本码失败，插件据此改显示引用按钮
/// （与读不到光标同一条降级）。message 会原样到插件手里，所以带上改用按钮的说法。
#[cfg(not(target_os = "windows"))]
pub(crate) fn unsupported() -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_CHIP_DRAG_UNSUPPORTED,
        "当前系统不支持从插件窗口拖入对话，请改用插件里的引用按钮",
    )
}
