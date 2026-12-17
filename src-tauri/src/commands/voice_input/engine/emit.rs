//! 向前端广播 `voice_input_event` 的小工具：统一填 sessionId / elapsedMs，避免每处手写。
//! 事件经 [`EventSink`] 发出：正式运行接 `AppHandle::emit`，单测接内存收集器。
//! [`SessionEmitter`] 可在会话线程与转写线程之间共享。

use crate::asr_client::AsrPhase;
use crate::commands::voice_input::codes;
use crate::commands::voice_input::segmenter::Countdown;
use crate::commands::voice_input::{VoiceInputEvent, VoiceInputEventKind as Kind};
use crate::ipc::constants::events::VOICE_INPUT_EVENT;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// 电平事件的最小间隔（波形 50ms 一帧）。
pub const LEVEL_EMIT_INTERVAL: Duration = Duration::from_millis(50);
/// RMS 到波形高度的放大倍数：正常说话的 RMS 约 0.02~0.12，放大后落在 0~1。
const LEVEL_DISPLAY_GAIN: f32 = 8.0;
const LEVEL_MIN: f32 = 0.0;
const LEVEL_MAX: f32 = 1.0;
/// `CODE:说明` 错误串的分隔符，见 [`codes::tagged`]。
const ERROR_TAG_SEPARATOR: char = ':';

/// 事件出口。
pub type EventSink = Arc<dyn Fn(VoiceInputEvent) + Send + Sync>;

/// 正式运行的出口：广播给前端。
pub fn app_sink(app: AppHandle) -> EventSink {
    Arc::new(move |event| {
        let _ = app.emit(VOICE_INPUT_EVENT, event);
    })
}

/// 一条事件里除 kind 以外的可选字段。
#[derive(Default)]
struct Extra {
    text: String,
    level: f32,
    code: Option<String>,
    segment: Option<u32>,
    remaining_ms: Option<u64>,
}

#[derive(Clone)]
pub struct SessionEmitter {
    sink: EventSink,
    session_id: Arc<str>,
    started: Instant,
}

impl SessionEmitter {
    pub fn new(sink: EventSink, session_id: &str, started: Instant) -> Self {
        Self {
            sink,
            session_id: Arc::from(session_id),
            started,
        }
    }

    fn elapsed_ms(&self) -> u64 {
        u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    /// 只有 kind 的事件（ready / cancelled）。
    pub fn kind(&self, kind: Kind) {
        self.emit(kind, Extra::default());
    }

    /// 带结束原因的事件（finishing / ended）；`code` 为空表示用户停止。
    pub fn with_code(&self, kind: Kind, code: Option<&str>) {
        self.emit(
            kind,
            Extra {
                code: code.map(str::to_string),
                ..Extra::default()
            },
        );
    }

    pub fn level(&self, rms: f32) {
        self.emit(
            Kind::Level,
            Extra {
                level: display_level(rms),
                ..Extra::default()
            },
        );
    }

    /// 第 `segment` 段在转写：`phase` 为空表示刚切出来、排着队，之后按阶段再发。
    pub fn transcribing(&self, segment: u32, phase: Option<AsrPhase>) {
        self.emit(
            Kind::Transcribing,
            Extra {
                code: phase.map(|phase| transcribing_code(phase).to_string()),
                segment: Some(segment),
                ..Extra::default()
            },
        );
    }

    /// 第 `segment` 段的转写结果。`code` 说明这一段为什么切出来，用户停止时为空。
    pub fn final_text(&self, segment: u32, text: String, code: Option<&str>) {
        self.emit(
            Kind::Final,
            Extra {
                text,
                code: code.map(str::to_string),
                segment: Some(segment),
                ..Extra::default()
            },
        );
    }

    /// 第 `segment` 段转写失败（`CODE:说明`），听写继续。
    pub fn segment_failed(&self, segment: u32, error: String) {
        let (code, text) = split_error(error);
        self.emit(
            Kind::SegmentFailed,
            Extra {
                text,
                code: Some(code),
                segment: Some(segment),
                ..Extra::default()
            },
        );
    }

    /// 倒计时；`None` 表示取消倒计时。
    pub fn countdown(&self, countdown: Option<Countdown>) {
        self.emit(
            Kind::Countdown,
            Extra {
                code: countdown.map(|item| item.end.code().to_string()),
                remaining_ms: countdown
                    .map(|item| u64::try_from(item.remaining.as_millis()).unwrap_or(u64::MAX)),
                ..Extra::default()
            },
        );
    }

    /// 会话出错结束（`CODE:说明`）。
    pub fn error(&self, error: String) {
        let (code, text) = split_error(error);
        self.emit(
            Kind::Error,
            Extra {
                text,
                code: Some(code),
                ..Extra::default()
            },
        );
    }

    fn emit(&self, kind: Kind, extra: Extra) {
        (self.sink)(VoiceInputEvent {
            session_id: self.session_id.to_string(),
            kind,
            text: extra.text,
            level: extra.level,
            elapsed_ms: self.elapsed_ms(),
            code: extra.code,
            segment: extra.segment,
            remaining_ms: extra.remaining_ms,
        });
    }
}

fn transcribing_code(phase: AsrPhase) -> &'static str {
    match phase {
        AsrPhase::Uploading => codes::TRANSCRIBING_CODE_UPLOADING,
        AsrPhase::Waiting => codes::TRANSCRIBING_CODE_WAITING,
        AsrPhase::Processing => codes::TRANSCRIBING_CODE_PROCESSING,
    }
}

/// RMS 换算成 0~1 的波形高度。
fn display_level(rms: f32) -> f32 {
    (rms * LEVEL_DISPLAY_GAIN).clamp(LEVEL_MIN, LEVEL_MAX)
}

fn split_error(error: String) -> (String, String) {
    error
        .split_once(ERROR_TAG_SEPARATOR)
        .map(|(code, message)| (code.to_string(), message.to_string()))
        .unwrap_or_else(|| (codes::VOICE_INPUT_FAILED.to_string(), error))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_error_falls_back_to_generic_code() {
        assert_eq!(
            split_error(codes::tagged(
                codes::VOICE_INPUT_DEVICE_MISSING,
                "没有麦克风"
            )),
            (
                codes::VOICE_INPUT_DEVICE_MISSING.to_string(),
                "没有麦克风".to_string()
            )
        );
        assert_eq!(
            split_error("plain".into()),
            (codes::VOICE_INPUT_FAILED.to_string(), "plain".into())
        );
    }

    #[test]
    fn transcribing_phases_map_to_distinct_codes() {
        assert_eq!(transcribing_code(AsrPhase::Uploading), "UPLOADING");
        assert_eq!(transcribing_code(AsrPhase::Waiting), "WAITING");
        assert_eq!(transcribing_code(AsrPhase::Processing), "PROCESSING");
    }

    #[test]
    fn display_level_is_clamped_to_unit_range() {
        assert_eq!(display_level(0.0), LEVEL_MIN);
        assert_eq!(display_level(1.0), LEVEL_MAX);
        assert!((display_level(0.05) - 0.4).abs() < 1e-6);
    }

    #[test]
    fn event_kinds_serialize_as_snake_case() {
        let encoded = serde_json::to_string(&[
            Kind::Ready,
            Kind::Transcribing,
            Kind::SegmentFailed,
            Kind::Countdown,
            Kind::Finishing,
        ])
        .unwrap();
        assert_eq!(
            encoded,
            r#"["ready","transcribing","segment_failed","countdown","finishing"]"#
        );
    }
}
