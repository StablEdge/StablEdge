//! 听写的错误码与终态码。转写服务本身的错误码（`VOICE_ASR_*`）在公共模块
//! `crate::asr_client::codes`，听写与 Agent 转写工具共用。
//!
//! 与前端 `src/platform/voiceErrorCodes.ts`（经 `errorCodes.ts` 展开）的同名常量一一对齐，
//! 登记见 `docs/error-codes.md`「语音输入」一节。

// ── 听写会话 ──
/// 已有听写会话占用麦克风。
pub const VOICE_INPUT_ALREADY_ACTIVE: &str = "VOICE_INPUT_ALREADY_ACTIVE";
/// 会话状态锁中毒（宿主内部错误）。
pub const VOICE_INPUT_STATE_POISONED: &str = "VOICE_INPUT_STATE_POISONED";
/// 会话已结束或已被新的会话替换。
pub const VOICE_INPUT_SESSION_STALE: &str = "VOICE_INPUT_SESSION_STALE";
/// 会话线程已退出，控制指令送不到。
pub const VOICE_INPUT_SESSION_CLOSED: &str = "VOICE_INPUT_SESSION_CLOSED";
/// 会话线程起不来。
pub const VOICE_INPUT_THREAD_START_FAILED: &str = "VOICE_INPUT_THREAD_START_FAILED";
/// 引擎报出的错误没有带错误码时的兜底码。
pub const VOICE_INPUT_FAILED: &str = "VOICE_INPUT_FAILED";
/// 整个听写会话都没有检测到说话声（没有提交任何识别）。
pub const VOICE_INPUT_NO_SPEECH: &str = "VOICE_INPUT_NO_SPEECH";
/// 开麦后一直收不到麦克风的音频帧（设备被占用、驱动没出声等），与「没人说话」不同。
pub const VOICE_INPUT_NO_AUDIO: &str = "VOICE_INPUT_NO_AUDIO";
/// `final` 事件的 `code`：说完停顿达到阈值，自动切出这一段。
pub const FINAL_CODE_AUTO_STOP: &str = "AUTO_STOP";
/// `final` 事件的 `code`：这一段达到单段时长上限，强制切段。
pub const FINAL_CODE_MAX_DURATION: &str = "MAX_DURATION";
/// `countdown` / `finishing` / `ended` 事件的 `code`：太久没说话，自动结束。
pub const END_CODE_IDLE: &str = "IDLE";
/// `countdown` / `finishing` / `ended` 事件的 `code`：到了整个听写会话的时长上限。
pub const END_CODE_SESSION_LIMIT: &str = "SESSION_LIMIT";
/// `transcribing` 事件的 `code`：正在上传录音。
pub const TRANSCRIBING_CODE_UPLOADING: &str = "UPLOADING";
/// `transcribing` 事件的 `code`：已提交，排队中（可以取消）。
pub const TRANSCRIBING_CODE_WAITING: &str = "WAITING";
/// `transcribing` 事件的 `code`：服务端已开始识别（界面不再提供取消）。
pub const TRANSCRIBING_CODE_PROCESSING: &str = "PROCESSING";

// ── 麦克风 ──
/// 系统没有默认麦克风。
pub const VOICE_INPUT_DEVICE_MISSING: &str = "VOICE_INPUT_DEVICE_MISSING";
/// 读取麦克风默认格式失败。
pub const VOICE_INPUT_DEVICE_CONFIG_FAILED: &str = "VOICE_INPUT_DEVICE_CONFIG_FAILED";
/// 打开或启动麦克风流失败（含系统隐私设置禁止应用使用麦克风）。
pub const VOICE_INPUT_DEVICE_START_FAILED: &str = "VOICE_INPUT_DEVICE_START_FAILED";
/// 采集过程中设备流报错（拔出、被独占等）。
pub const VOICE_INPUT_DEVICE_STREAM_FAILED: &str = "VOICE_INPUT_DEVICE_STREAM_FAILED";
/// 麦克风输入通道意外关闭。
pub const VOICE_INPUT_DEVICE_CLOSED: &str = "VOICE_INPUT_DEVICE_CLOSED";
/// 麦克风的采样格式不在支持范围（f32 / i16 / u16）。
pub const VOICE_INPUT_SAMPLE_FORMAT_UNSUPPORTED: &str = "VOICE_INPUT_SAMPLE_FORMAT_UNSUPPORTED";
/// 处理跟不上采集，为免录音缺段已停止。
pub const VOICE_INPUT_BUFFER_OVERFLOW: &str = "VOICE_INPUT_BUFFER_OVERFLOW";
/// 系统没有允许本应用使用麦克风（macOS 隐私与安全性 › 麦克风被拒 / 受限，或没在授权框里允许）。
/// 只在 macOS 报出，见 `voice_input::mic_permission`。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const VOICE_INPUT_PERMISSION_DENIED: &str = "VOICE_INPUT_PERMISSION_DENIED";

// ── 听写转写（宿主 → DAB） ──
/// 录音编码成上传格式失败。
pub const VOICE_ASR_AUDIO_ENCODE_FAILED: &str = "VOICE_ASR_AUDIO_ENCODE_FAILED";

/// 引擎线程内部用 `CODE:说明` 传错误；按此拼接，由 `engine::emit::split_error` 拆开。
pub fn tagged(code: &str, message: impl std::fmt::Display) -> String {
    format!("{code}:{message}")
}
