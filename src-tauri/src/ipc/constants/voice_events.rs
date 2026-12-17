//! 输入框听写的宿主事件，从 `constants.rs` 拆出；由 `events` 模块重导出，
//! 引用路径仍是 `crate::ipc::constants::events::*`。

/// 听写会话的状态事件（`VoiceInputEvent`，按 `kind` 区分）。
/// 不含录音；`text` 只有转写结果或错误说明。详见 `docs/events.md`。
pub const VOICE_INPUT_EVENT: &str = "voice_input_event";
