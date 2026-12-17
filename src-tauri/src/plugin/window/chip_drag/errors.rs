//! 插件包裹跨窗口拖拽的错误构造。错误码集中在 `plugin/codes.rs`，这里不写字面量。

use crate::commands::error::SerializableError;
use crate::plugin::codes;

/// 读不到可信光标：取消拖拽，SDK 提示插件改用按钮（契约 §5 降级第 1 条）。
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
