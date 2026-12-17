//! 连续听写的断句与退出规则：纯逻辑，不碰设备、线程与事件，便于单测（见 `segmenter_tests.rs`）。
//!
//! 麦克风帧经 [`Segmenter::on_frame`] 喂进来，录音循环每轮调 [`Segmenter::tick`] 问一次
//! 「该切段 / 该退出了吗」。规则（阈值见 `contracts.rs`）：
//! - 连续有声满 `speech_confirm`（中间允许不超过 `VOICED_GAP_TOLERANCE` 的掉音）才算开口，
//!   键盘声、点击、咳嗽不算；
//! - 开口后静音满 `pause` → 切出这一段送去转写，麦克风不关，接着听；
//! - 一段录满 `segment_max` → 强制切段，不退出；
//! - 最后一次开口（或用户在输入框打字）后满 `idle_exit` → 退出；整个会话满 `session_max` → 退出；
//! - 开麦后 `no_audio` 内一帧音频都没收到 → 报麦克风没声音；
//! - 一段里确认的人声不足 `min_speech` → 整段丢掉，不上传。
//!
//! 上传的一段从开口前 `prefix_pad` 起，到最后一帧有声后 `tail_pad` 止。

use super::codes;
use super::pcm::CapturedAudio;
use super::silence::VoiceDetector;
use std::time::{Duration, Instant};

/// 有声串里允许的短暂掉音：说话时电平在音节间会掉下去，不能每次都从头确认开口。
const VOICED_GAP_TOLERANCE: Duration = Duration::from_millis(120);
/// 没开口时缓冲多出这么长才裁一次，避免每帧都挪内存。
const TRIM_CHUNK: Duration = Duration::from_secs(1);
/// 单段上限提前这么多切：模型时长上限常按整秒声明，多出的一帧可能被服务端拒收。
const LIMIT_HEADROOM: Duration = Duration::from_millis(200);
const MS_PER_SECOND: u128 = 1_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DictationPolicy {
    pub pause: Duration,
    pub segment_max: Duration,
    pub idle_exit: Duration,
    pub idle_warn_before: Duration,
    pub session_max: Duration,
    pub session_warn_before: Duration,
    pub no_audio: Duration,
    pub speech_confirm: Duration,
    pub min_speech: Duration,
    pub prefix_pad: Duration,
    pub tail_pad: Duration,
}

/// 一段为什么切出来。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SegmentCut {
    /// 说完后停顿达到阈值。
    Pause,
    /// 这一段达到时长上限（或会话到了总上限）。
    MaxDuration,
    /// 用户点了停止 / 按了发送。
    User,
}

impl SegmentCut {
    /// `final` 事件的 `code`。
    pub fn final_code(self) -> Option<&'static str> {
        match self {
            Self::User => None,
            Self::Pause => Some(codes::FINAL_CODE_AUTO_STOP),
            Self::MaxDuration => Some(codes::FINAL_CODE_MAX_DURATION),
        }
    }
}

/// 会话为什么自己结束（用户停止不在这里）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListenEnd {
    Idle,
    SessionLimit,
}

impl ListenEnd {
    /// `countdown` / `finishing` / `ended` 事件的 `code`。
    pub fn code(self) -> &'static str {
        match self {
            Self::Idle => codes::END_CODE_IDLE,
            Self::SessionLimit => codes::END_CODE_SESSION_LIMIT,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tick {
    Cut(SegmentCut),
    End(ListenEnd),
    NoAudio,
}

/// 快到自动结束时的倒计时。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Countdown {
    pub end: ListenEnd,
    pub remaining: Duration,
}

pub struct Segmenter {
    policy: DictationPolicy,
    sample_rate: u32,
    detector: VoiceDetector,
    started: Instant,
    got_audio: bool,
    heard_speech: bool,
    last_activity: Instant,
    samples: Vec<f32>,
    /// 当前有声串：起点（缓冲内下标）、有声采样数、串尾连续掉音采样数、是否已确认开口。
    run_start: usize,
    run_voiced: usize,
    run_gap: usize,
    run_confirmed: bool,
    /// 本段：第一次确认开口的位置、确认的人声采样数、最后一帧有声的结尾、最后一次确认人声的时间。
    speech_start: Option<usize>,
    speech_samples: usize,
    last_voiced_end: usize,
    last_speech_at: Option<Instant>,
}

impl Segmenter {
    pub fn new(policy: DictationPolicy, sample_rate: u32, started: Instant) -> Self {
        Self {
            policy,
            sample_rate,
            detector: VoiceDetector::default(),
            started,
            got_audio: false,
            heard_speech: false,
            last_activity: started,
            samples: Vec::new(),
            run_start: 0,
            run_voiced: 0,
            run_gap: 0,
            run_confirmed: false,
            speech_start: None,
            speech_samples: 0,
            last_voiced_end: 0,
            last_speech_at: None,
        }
    }

    fn samples_for(&self, duration: Duration) -> usize {
        usize::try_from(duration.as_millis() * u128::from(self.sample_rate) / MS_PER_SECOND)
            .unwrap_or(usize::MAX)
    }

    /// 整个会话里是否开过口。
    pub fn heard_speech(&self) -> bool {
        self.heard_speech
    }

    /// 用户在输入框里打字：算有动静，空闲计时重来。
    pub fn user_activity(&mut self, now: Instant) {
        self.last_activity = self.last_activity.max(now);
    }

    pub fn on_frame(&mut self, frame: &[f32], rms: f32, now: Instant) {
        if frame.is_empty() {
            return;
        }
        self.got_audio = true;
        let voiced = self.detector.observe(rms);
        let frame_start = self.samples.len();
        self.samples.extend_from_slice(frame);
        if voiced {
            if self.run_voiced == 0 {
                self.run_start = frame_start;
            }
            self.run_voiced += frame.len();
            self.run_gap = 0;
            self.on_voiced(frame.len(), now);
        } else if self.run_voiced > 0 {
            self.run_gap += frame.len();
            if self.run_gap > self.samples_for(VOICED_GAP_TOLERANCE) {
                self.run_voiced = 0;
                self.run_gap = 0;
                self.run_confirmed = false;
            }
        }
        if self.speech_start.is_none() {
            self.trim_leading_silence();
        }
    }

    fn on_voiced(&mut self, frame_len: usize, now: Instant) {
        if self.speech_start.is_some() {
            // 已开口的段里，没确认的短音（「嗯」「是」）也要留在上传范围里，只是不算开口。
            self.last_voiced_end = self.samples.len();
        }
        if self.run_confirmed {
            self.speech_samples += frame_len;
        } else if self.run_voiced >= self.samples_for(self.policy.speech_confirm) {
            // 刚确认开口：这一串之前的有声也算进本段人声。
            self.run_confirmed = true;
            self.speech_samples += self.run_voiced;
            self.speech_start.get_or_insert(self.run_start);
        } else {
            return;
        }
        self.last_voiced_end = self.samples.len();
        self.last_speech_at = Some(now);
        self.last_activity = self.last_activity.max(now);
        self.heard_speech = true;
    }

    /// 没开口时只留最近 `prefix_pad`（有声串在确认中就从串首往前留）。
    fn trim_leading_silence(&mut self) {
        let pad = self.samples_for(self.policy.prefix_pad);
        let keep_from = if self.run_voiced > 0 {
            self.run_start.saturating_sub(pad)
        } else {
            self.samples.len().saturating_sub(pad)
        };
        if keep_from < self.samples_for(TRIM_CHUNK) {
            return;
        }
        self.samples.drain(..keep_from);
        self.run_start = self.run_start.saturating_sub(keep_from);
        self.last_voiced_end = self.last_voiced_end.saturating_sub(keep_from);
    }

    /// 本段上传的起点：开口前 `prefix_pad`。
    fn segment_start(&self) -> usize {
        self.speech_start
            .map(|start| start.saturating_sub(self.samples_for(self.policy.prefix_pad)))
            .unwrap_or(0)
    }

    /// 该切段 / 该结束了吗；`None` 表示接着听。
    pub fn tick(&self, now: Instant) -> Option<Tick> {
        let since_start = now.saturating_duration_since(self.started);
        if !self.got_audio && since_start >= self.policy.no_audio {
            return Some(Tick::NoAudio);
        }
        if since_start >= self.policy.session_max {
            return Some(Tick::End(ListenEnd::SessionLimit));
        }
        if let Some(last) = self.last_speech_at {
            if now.saturating_duration_since(last) >= self.policy.pause {
                return Some(Tick::Cut(SegmentCut::Pause));
            }
            let limit = self.policy.segment_max.saturating_sub(LIMIT_HEADROOM);
            let length = self.samples.len().saturating_sub(self.segment_start());
            return (length >= self.samples_for(limit))
                .then_some(Tick::Cut(SegmentCut::MaxDuration));
        }
        (now.saturating_duration_since(self.last_activity) >= self.policy.idle_exit)
            .then_some(Tick::End(ListenEnd::Idle))
    }

    /// 快到自动结束时给出剩余时间（两个都快到时取先到的那个）；正在说的这段不算空闲。
    pub fn countdown(&self, now: Instant) -> Option<Countdown> {
        let session_left = self
            .policy
            .session_max
            .saturating_sub(now.saturating_duration_since(self.started));
        let session = (session_left <= self.policy.session_warn_before).then_some(Countdown {
            end: ListenEnd::SessionLimit,
            remaining: session_left,
        });
        let idle_left = self
            .policy
            .idle_exit
            .saturating_sub(now.saturating_duration_since(self.last_activity));
        let idle = (self.last_speech_at.is_none() && idle_left <= self.policy.idle_warn_before)
            .then_some(Countdown {
                end: ListenEnd::Idle,
                remaining: idle_left,
            });
        match (session, idle) {
            (Some(session), Some(idle)) => Some(if idle.remaining < session.remaining {
                idle
            } else {
                session
            }),
            (session, idle) => session.or(idle),
        }
    }

    /// 切出当前这一段并开始新的一段。人声不够 `min_speech` 的段丢掉，返回 `None`。
    pub fn take_segment(&mut self) -> Option<CapturedAudio> {
        let keep = self.speech_start.is_some()
            && self.speech_samples >= self.samples_for(self.policy.min_speech);
        let start = self.segment_start();
        let end = self
            .last_voiced_end
            .saturating_add(self.samples_for(self.policy.tail_pad))
            .min(self.samples.len());
        let audio = (keep && end > start).then(|| CapturedAudio {
            samples: self.samples[start..end].to_vec(),
            sample_rate: self.sample_rate,
        });
        self.samples.clear();
        self.run_start = 0;
        self.run_voiced = 0;
        self.run_gap = 0;
        self.run_confirmed = false;
        self.speech_start = None;
        self.speech_samples = 0;
        self.last_voiced_end = 0;
        self.last_speech_at = None;
        audio
    }
}
