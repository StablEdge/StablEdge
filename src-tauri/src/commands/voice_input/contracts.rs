use super::segmenter::DictationPolicy;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::time::Duration;

/// 断句停顿（说完后静音多久切出这一段）的可调范围与默认值，前端设置项镜像这三个值。
pub const AUTO_STOP_SILENCE_MIN_MS: u64 = 1_000;
pub const AUTO_STOP_SILENCE_MAX_MS: u64 = 5_000;
pub const AUTO_STOP_SILENCE_DEFAULT_MS: u64 = 3_000;
/// 最后一次开口（或在输入框打字）后多久没动静就结束听写；开麦后一直没开口也按它算。
pub const IDLE_EXIT_MS: u64 = 60_000;
/// 空闲结束前多久开始倒计时。
pub const IDLE_WARN_BEFORE_MS: u64 = 10_000;
/// 单段时长上限：一段连续说满就强制切段送去转写，不结束听写。
/// 所选模型的 `max_duration_seconds` 更严时以它为准，见 [`segment_max`]。
pub const SEGMENT_MAX_MS: u64 = 60_000;
/// 整个听写会话的兜底上限；更长的内容应交给 Agent 转写文件。
pub const SESSION_MAX_MS: u64 = 600_000;
/// 会话到上限前多久开始倒计时。
pub const SESSION_WARN_BEFORE_MS: u64 = 60_000;
/// 开麦后这么久一帧音频都没收到，报麦克风没声音（与「没人说话」分开）。
pub const NO_AUDIO_ALERT_MS: u64 = 5_000;
/// 连续有声这么久才算开口，过滤键盘声、点击、咳嗽。
pub const SPEECH_START_CONFIRM_MS: u64 = 200;
/// 一段里有效人声不足这么久就整段丢掉，不上传（转写模型对噪音常会编出字）。
pub const SEGMENT_MIN_SPEECH_MS: u64 = 300;
/// 切段时在开口前多带这么长，免得吞掉第一个字。
pub const SEGMENT_PREFIX_PAD_MS: u64 = 300;
/// 切段时在最后一次有声后多带这么长，其余的尾部静音不上传。
pub const SEGMENT_TAIL_PAD_MS: u64 = 300;
/// 同时在转写的段数上限，多的排队。
pub const MAX_INFLIGHT_SEGMENTS: usize = 2;
/// 每段提交成功后等排队加识别的上限（不含上传）。听写是人在等，比 Agent 转写短得多。
pub const DICTATION_TRANSCRIBE_TIMEOUT: Duration = Duration::from_secs(90);
const MS_PER_SECOND: u64 = 1_000;

/// 本次听写的单段上限：听写上限与模型声明的时长上限取较小者。
pub fn segment_max(model_max_duration_seconds: Option<f64>) -> Duration {
    let dictation = Duration::from_millis(SEGMENT_MAX_MS);
    model_max_duration_seconds
        .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
        .map(|seconds| Duration::from_secs_f64(seconds).min(dictation))
        .unwrap_or(dictation)
}

/// 空闲结束的秒数，用于错误说明。
pub fn idle_exit_secs() -> u64 {
    IDLE_EXIT_MS / MS_PER_SECOND
}

/// 开麦没收到音频的秒数，用于错误说明。
pub fn no_audio_secs() -> u64 {
    NO_AUDIO_ALERT_MS / MS_PER_SECOND
}

/// `voice_input_event.kind`。一次会话：`ready` →（`level` / `transcribing` / `final` /
/// `segment_failed` / `countdown` 穿插）→ `finishing` → `ended`；或 `cancelled` / `error`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum VoiceInputEventKind {
    /// 麦克风就绪，开始听。整个会话只发一次。
    Ready,
    /// 电平（`level` 归一到 0~1），约 50ms 一帧。
    Level,
    /// 第 `segment` 段在转写：切段时先发一次（`code` 为空），之后按阶段再发
    /// `UPLOADING` / `WAITING` / `PROCESSING`。录音不停。
    Transcribing,
    /// 第 `segment` 段的转写结果（`text`，可能为空），严格按段号顺序发出；只填进输入框，
    /// 由用户确认后再发送。`code` 说明这一段为什么切出来。
    Final,
    /// 第 `segment` 段转写失败（`code` / `text`），听写继续。
    SegmentFailed,
    /// 快到自动结束：`code` 为 `IDLE` / `SESSION_LIMIT`，`remainingMs` 为剩余毫秒；
    /// `remainingMs` 为空表示倒计时取消（又开口了）。
    Countdown,
    /// 不再收音，等剩下的段转写完；`code` 为结束原因（空 = 用户停止）。
    Finishing,
    /// 会话正常结束，所有段的 `final` / `segment_failed` 都已发出；`code` 同 `finishing`。
    Ended,
    /// 会话被取消，没转完的段丢弃。
    Cancelled,
    /// 会话出错结束（`code` / `text`）。
    Error,
}

#[derive(Debug, Clone, Default, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceInputStartRequest {
    /// 断句停顿（毫秒），按 1–5 秒截断；不给时用默认 3 秒。
    #[serde(default)]
    pub auto_stop_silence_ms: Option<u64>,
}

impl VoiceInputStartRequest {
    pub fn policy(&self, segment_max: Duration) -> DictationPolicy {
        let pause = self
            .auto_stop_silence_ms
            .filter(|ms| *ms > 0)
            .unwrap_or(AUTO_STOP_SILENCE_DEFAULT_MS)
            .clamp(AUTO_STOP_SILENCE_MIN_MS, AUTO_STOP_SILENCE_MAX_MS);
        DictationPolicy {
            pause: Duration::from_millis(pause),
            segment_max,
            idle_exit: Duration::from_millis(IDLE_EXIT_MS),
            idle_warn_before: Duration::from_millis(IDLE_WARN_BEFORE_MS),
            session_max: Duration::from_millis(SESSION_MAX_MS),
            session_warn_before: Duration::from_millis(SESSION_WARN_BEFORE_MS),
            no_audio: Duration::from_millis(NO_AUDIO_ALERT_MS),
            speech_confirm: Duration::from_millis(SPEECH_START_CONFIRM_MS),
            min_speech: Duration::from_millis(SEGMENT_MIN_SPEECH_MS),
            prefix_pad: Duration::from_millis(SEGMENT_PREFIX_PAD_MS),
            tail_pad: Duration::from_millis(SEGMENT_TAIL_PAD_MS),
        }
    }
}

/// `voice_input_event` 的 payload。录音内容从不进入事件，`text` 只有转写结果或错误说明。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceInputEvent {
    pub session_id: String,
    pub kind: VoiceInputEventKind,
    pub text: String,
    pub level: f32,
    pub elapsed_ms: u64,
    pub code: Option<String>,
    /// 段号（从 0 起），只有 `transcribing` / `final` / `segment_failed` 带。
    pub segment: Option<u32>,
    /// 倒计时剩余毫秒，只有 `countdown` 带。
    pub remaining_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceInputStartResponse {
    pub session_id: String,
}
