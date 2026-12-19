//! 连续听写的录音循环：麦克风一直开着，攒帧、广播电平，按 [`Segmenter`] 的规则切段交给
//! [`SegmentQueue`] 后台转写，自己马上接着录——转写进行中下一段照常录，不丢音。
//!
//! 循环在用户停止 / 取消、空闲或会话到上限、麦克风出错时返回；收尾（等剩下的段转完）在会话里做。

use super::audio::{rms, Microphone};
use super::emit::{SessionEmitter, LEVEL_EMIT_INTERVAL};
use super::segment_queue::SegmentQueue;
use crate::commands::voice_input::codes;
use crate::commands::voice_input::contracts::no_audio_secs;
use crate::commands::voice_input::runtime::VoiceControl;
use crate::commands::voice_input::segmenter::{Countdown, ListenEnd, SegmentCut, Segmenter, Tick};
use std::sync::mpsc;
use std::time::{Duration, Instant};

const AUDIO_WAIT: Duration = Duration::from_millis(40);
const MS_PER_SECOND: u64 = 1_000;

/// 录音循环怎么结束的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Listened {
    /// 不再收音，等剩下的段转完；`None` 表示用户停止。
    Finished(Option<ListenEnd>),
    /// 用户取消（或控制通道断开）。
    Cancelled,
}

/// 倒计时只在显示的整秒数变化时发，避免每 40ms 发一次。
#[derive(Default)]
struct CountdownEmitter {
    shown: Option<(ListenEnd, u64)>,
}

impl CountdownEmitter {
    fn update(&mut self, emitter: &SessionEmitter, countdown: Option<Countdown>) {
        let next = countdown.map(|item| {
            let millis = u64::try_from(item.remaining.as_millis()).unwrap_or(u64::MAX);
            (item.end, millis.div_ceil(MS_PER_SECOND))
        });
        if next != self.shown {
            self.shown = next;
            emitter.countdown(countdown);
        }
    }
}

fn submit(queue: &SegmentQueue, segmenter: &mut Segmenter, cut: SegmentCut) {
    if let Some(audio) = segmenter.take_segment() {
        queue.submit(audio, cut);
    }
}

pub fn listen(
    emitter: &SessionEmitter,
    mic: &Microphone,
    control_rx: &mpsc::Receiver<VoiceControl>,
    segmenter: &mut Segmenter,
    queue: &SegmentQueue,
) -> Result<Listened, String> {
    let mut last_level_at: Option<Instant> = None;
    let mut countdown = CountdownEmitter::default();
    // mac：开头连续几秒全是精确 0.0 的帧（TCC 拒绝时的表现）提前结束，不等满 60 秒空闲。
    #[cfg(target_os = "macos")]
    let mut zero_audio = crate::commands::voice_input::mic_permission::ZeroAudioGuard::default();
    loop {
        loop {
            match control_rx.try_recv() {
                Ok(VoiceControl::Stop { emit_final: true }) => {
                    submit(queue, segmenter, SegmentCut::User);
                    return Ok(Listened::Finished(None));
                }
                Ok(VoiceControl::Stop { emit_final: false })
                | Err(mpsc::TryRecvError::Disconnected) => return Ok(Listened::Cancelled),
                Ok(VoiceControl::Activity) => segmenter.user_activity(Instant::now()),
                Err(mpsc::TryRecvError::Empty) => break,
            }
        }
        let now = Instant::now();
        // 断句与退出不依赖新音频帧到达：设备偶发停顿时也要能按时切段。
        match segmenter.tick(now) {
            Some(Tick::Cut(cut)) => submit(queue, segmenter, cut),
            Some(Tick::End(end)) => {
                // 只有会话到上限时这一段可能还在说，按单段上限切出来。
                submit(queue, segmenter, SegmentCut::MaxDuration);
                return Ok(Listened::Finished(Some(end)));
            }
            Some(Tick::NoAudio) => {
                return Err(codes::tagged(
                    codes::VOICE_INPUT_NO_AUDIO,
                    format!(
                        "开麦 {} 秒没有收到麦克风的声音，请检查麦克风是否被占用或已静音",
                        no_audio_secs()
                    ),
                ));
            }
            None => {}
        }
        countdown.update(emitter, segmenter.countdown(now));
        if let Some(error) = mic.take_error() {
            submit(queue, segmenter, SegmentCut::User);
            return Err(error);
        }

        let frame = match mic.frames.recv_timeout(AUDIO_WAIT) {
            Ok(frame) => frame,
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => continue,
            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => {
                submit(queue, segmenter, SegmentCut::User);
                return Err(codes::tagged(
                    codes::VOICE_INPUT_DEVICE_CLOSED,
                    "麦克风输入已中断",
                ));
            }
        };
        let now = Instant::now();
        #[cfg(target_os = "macos")]
        if zero_audio.observe(&frame, now) {
            return Err(crate::commands::voice_input::mic_permission::zero_audio_error_now());
        }
        let level = rms(&frame);
        if !matches!(last_level_at, Some(at) if now.duration_since(at) < LEVEL_EMIT_INTERVAL) {
            emitter.level(level);
            last_level_at = Some(now);
        }
        segmenter.on_frame(&frame, level, now);
    }
}
