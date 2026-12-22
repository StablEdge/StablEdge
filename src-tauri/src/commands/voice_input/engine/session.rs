//! 一次连续听写会话：
//!
//! ```text
//! ready ─ 边录边切段（每段 transcribing → final / segment_failed，按段号顺序）─┬─ finishing ─ ended
//!                                                                         ├─ 取消 ─ cancelled
//!                                                                         └─ 出错 ─ error
//! ```
//!
//! - 用户停止：正在说的这段也切出来，等所有段转完再 `ended`（`code` 为空）；
//! - 太久没说话 / 会话到上限：同上，`code` 为 `IDLE` / `SESSION_LIMIT`；
//! - 取消（×、Esc、切换会话、关窗口）：没转完的段丢掉，已经发出的结果前端保留；
//! - 麦克风出错：先把已经切出的段转完，再报错；
//! - 整个会话没开过口：报 `VOICE_INPUT_NO_SPEECH`；
//! - mac 麦克风授权被拒 / 受限 / 没允许：开麦前报 `VOICE_INPUT_PERMISSION_DENIED`（见 `mic_permission`）。
//!
//! 收尾期间麦克风已经关了，等转写期间仍响应取消。

use super::audio::{self, Microphone};
use super::dictation::{self, Listened};
use super::emit::{EventSink, SessionEmitter};
use super::segment_queue::SegmentQueue;
use crate::commands::voice_input::codes;
use crate::commands::voice_input::contracts::{idle_exit_secs, MAX_INFLIGHT_SEGMENTS};
use crate::commands::voice_input::runtime::{SessionConfig, VoiceControl};
use crate::commands::voice_input::segmenter::{ListenEnd, Segmenter};
use crate::commands::voice_input::VoiceInputEventKind as Kind;
use std::sync::mpsc;
use std::time::{Duration, Instant};

/// 收尾时每轮等转写结果的时长，期间之外检查一次取消。
const DRAIN_POLL: Duration = Duration::from_millis(40);

pub fn run(
    sink: EventSink,
    session_id: &str,
    control_rx: mpsc::Receiver<VoiceControl>,
    config: SessionConfig,
) -> Result<(), String> {
    // mac：开麦前先过 TCC 麦克风授权（被拒时 CoreAudio 不报错只送全零帧），见 mic_permission。
    #[cfg(target_os = "macos")]
    if !crate::commands::voice_input::mic_permission::ensure_access(&control_rx)? {
        SessionEmitter::new(sink, session_id, Instant::now()).kind(Kind::Cancelled);
        return Ok(());
    }
    let mic = open_microphone()?;
    let started = Instant::now();
    let emitter = SessionEmitter::new(sink, session_id, started);
    let sample_rate = u32::try_from(mic.sample_rate).unwrap_or_default();
    let mut segmenter = Segmenter::new(config.policy, sample_rate, started);
    let queue = SegmentQueue::start(config.transcriber, emitter.clone(), MAX_INFLIGHT_SEGMENTS)?;

    emitter.kind(Kind::Ready);
    let listened = dictation::listen(&emitter, &mic, &control_rx, &mut segmenter, &queue);
    // 不再收音就关麦，等转写期间不占着麦克风。
    drop(mic);
    let end = match listened {
        Ok(Listened::Finished(end)) => end,
        Ok(Listened::Cancelled) => {
            queue.cancel();
            emitter.kind(Kind::Cancelled);
            return Ok(());
        }
        Err(error) => {
            // 已经录下的段先转完，字不丢；用户这时取消就不等了。
            if drain(queue, &control_rx) {
                return Err(error);
            }
            emitter.kind(Kind::Cancelled);
            return Ok(());
        }
    };
    let code = end.map(ListenEnd::code);
    emitter.with_code(Kind::Finishing, code);
    let heard = segmenter.heard_speech();
    if !drain(queue, &control_rx) {
        emitter.kind(Kind::Cancelled);
        return Ok(());
    }
    if !heard {
        return Err(no_speech_error(end));
    }
    emitter.with_code(Kind::Ended, code);
    Ok(())
}

/// 等所有段转完并发出结果。期间用户取消返回 false（没转完的段丢弃）。
pub(super) fn drain(queue: SegmentQueue, control_rx: &mpsc::Receiver<VoiceControl>) -> bool {
    loop {
        if queue.wait_idle(DRAIN_POLL) {
            queue.shutdown();
            return true;
        }
        if cancel_requested(control_rx) {
            queue.cancel();
            return false;
        }
    }
}

fn no_speech_error(end: Option<ListenEnd>) -> String {
    let message = match end {
        Some(ListenEnd::Idle) => format!("{} 秒内没有检测到语音，已结束听写", idle_exit_secs()),
        _ => "没有检测到说话声，未提交识别".to_string(),
    };
    codes::tagged(codes::VOICE_INPUT_NO_SPEECH, message)
}

/// 收尾期间只认取消；再点停止、打字都没有意义了。
pub(super) fn cancel_requested(control_rx: &mpsc::Receiver<VoiceControl>) -> bool {
    loop {
        match control_rx.try_recv() {
            Ok(VoiceControl::Stop { emit_final: false }) => return true,
            Err(mpsc::TryRecvError::Disconnected) => return true,
            Ok(_) => continue,
            Err(mpsc::TryRecvError::Empty) => return false,
        }
    }
}

fn open_microphone() -> Result<Microphone, String> {
    audio::open(|error| tracing::warn!(target: "voice_input", %error, "microphone stream failed"))
}
