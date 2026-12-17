//! 断句与退出规则的单测：按 10ms 一帧合成电平，时间用假的 `Instant` 推进。

use super::contracts::{
    AUTO_STOP_SILENCE_DEFAULT_MS, IDLE_EXIT_MS, IDLE_WARN_BEFORE_MS, NO_AUDIO_ALERT_MS,
    SEGMENT_MAX_MS, SEGMENT_PREFIX_PAD_MS, SEGMENT_TAIL_PAD_MS,
};
use super::segmenter::{Countdown, DictationPolicy, ListenEnd, SegmentCut, Segmenter, Tick};
use super::VoiceInputStartRequest;
use std::time::{Duration, Instant};

const RATE: u32 = 16_000;
const FRAME: Duration = Duration::from_millis(10);
const FRAME_SAMPLES: usize = 160;
const SAMPLES_PER_MS: usize = 16;
const QUIET: f32 = 0.002;
const SPEECH: f32 = 0.2;

fn ms(value: u64) -> Duration {
    Duration::from_millis(value)
}

fn default_policy() -> DictationPolicy {
    VoiceInputStartRequest::default().policy(ms(SEGMENT_MAX_MS))
}

struct Rig {
    segmenter: Segmenter,
    start: Instant,
    now: Instant,
}

impl Rig {
    fn new(policy: DictationPolicy) -> Self {
        let start = Instant::now();
        Self {
            segmenter: Segmenter::new(policy, RATE, start),
            start,
            now: start,
        }
    }

    /// 按 10ms 一帧喂 `duration` 的电平，每帧后问一次；返回第一次要切段 / 结束的结果。
    fn feed(&mut self, rms: f32, duration: Duration) -> Option<Tick> {
        let frame = vec![rms; FRAME_SAMPLES];
        for _ in 0..(duration.as_millis() / FRAME.as_millis()) {
            self.now += FRAME;
            self.segmenter.on_frame(&frame, rms, self.now);
            if let Some(tick) = self.segmenter.tick(self.now) {
                return Some(tick);
            }
        }
        None
    }

    fn elapsed(&self) -> Duration {
        self.now - self.start
    }

    fn take_ms(&mut self) -> Option<usize> {
        self.segmenter
            .take_segment()
            .map(|audio| audio.samples.len() / SAMPLES_PER_MS)
    }
}

#[test]
fn pause_after_speech_cuts_a_padded_segment() {
    let mut rig = Rig::new(default_policy());
    assert_eq!(rig.feed(QUIET, ms(2_000)), None);
    assert_eq!(rig.feed(SPEECH, ms(1_000)), None);
    assert_eq!(
        rig.feed(QUIET, ms(10_000)),
        Some(Tick::Cut(SegmentCut::Pause))
    );
    assert_eq!(rig.elapsed(), ms(3_000 + AUTO_STOP_SILENCE_DEFAULT_MS));
    let expected = SEGMENT_PREFIX_PAD_MS + 1_000 + SEGMENT_TAIL_PAD_MS;
    assert_eq!(rig.take_ms(), Some(usize::try_from(expected).unwrap()));
    assert!(rig.segmenter.heard_speech());
}

#[test]
fn short_noise_is_not_speech_and_idle_still_ends() {
    let mut rig = Rig::new(default_policy());
    rig.feed(QUIET, ms(1_000));
    assert_eq!(rig.feed(SPEECH, ms(150)), None);
    assert_eq!(
        rig.feed(QUIET, ms(IDLE_EXIT_MS)),
        Some(Tick::End(ListenEnd::Idle))
    );
    assert_eq!(rig.elapsed(), ms(IDLE_EXIT_MS));
    assert!(!rig.segmenter.heard_speech());
    assert_eq!(rig.take_ms(), None);
}

#[test]
fn speech_below_the_minimum_is_dropped() {
    let mut rig = Rig::new(default_policy());
    rig.feed(QUIET, ms(500));
    rig.feed(SPEECH, ms(250));
    assert_eq!(
        rig.feed(QUIET, ms(10_000)),
        Some(Tick::Cut(SegmentCut::Pause))
    );
    assert_eq!(rig.take_ms(), None);
}

#[test]
fn long_speech_is_cut_at_the_segment_limit_and_keeps_listening() {
    let mut rig = Rig::new(default_policy());
    assert_eq!(
        rig.feed(SPEECH, ms(SEGMENT_MAX_MS + 10_000)),
        Some(Tick::Cut(SegmentCut::MaxDuration))
    );
    let cut_at = rig.elapsed();
    assert!(cut_at < ms(SEGMENT_MAX_MS) && cut_at > ms(SEGMENT_MAX_MS - 1_000));
    let length = rig.take_ms().unwrap();
    assert_eq!(length, usize::try_from(cut_at.as_millis()).unwrap());
    // 接着说，下一段从切点之后接着录。
    assert_eq!(rig.feed(SPEECH, ms(2_000)), None);
    assert_eq!(
        rig.feed(QUIET, ms(10_000)),
        Some(Tick::Cut(SegmentCut::Pause))
    );
    assert!(rig.take_ms().unwrap() >= 2_000);
}

#[test]
fn a_short_word_after_speech_stays_in_the_upload() {
    let mut rig = Rig::new(default_policy());
    rig.feed(SPEECH, ms(1_000));
    rig.feed(QUIET, ms(1_000));
    rig.feed(SPEECH, ms(100));
    assert_eq!(
        rig.feed(QUIET, ms(10_000)),
        Some(Tick::Cut(SegmentCut::Pause))
    );
    // 短词不算开口，停顿仍从第一句结束算起。
    assert_eq!(rig.elapsed(), ms(1_000 + AUTO_STOP_SILENCE_DEFAULT_MS));
    let expected = 2_100 + SEGMENT_TAIL_PAD_MS;
    assert_eq!(rig.take_ms(), Some(usize::try_from(expected).unwrap()));
}

#[test]
fn typing_resets_the_idle_timer() {
    let mut rig = Rig::new(default_policy());
    let typed_at = ms(IDLE_EXIT_MS - 10_000);
    assert_eq!(rig.feed(QUIET, typed_at), None);
    rig.segmenter.user_activity(rig.now);
    assert_eq!(
        rig.feed(QUIET, ms(IDLE_EXIT_MS * 2)),
        Some(Tick::End(ListenEnd::Idle))
    );
    assert_eq!(rig.elapsed(), typed_at + ms(IDLE_EXIT_MS));
}

#[test]
fn idle_countdown_starts_before_exit_and_not_while_speaking() {
    let mut rig = Rig::new(default_policy());
    let before_warning = ms(IDLE_EXIT_MS - IDLE_WARN_BEFORE_MS - 1_000);
    rig.feed(QUIET, before_warning);
    assert_eq!(rig.segmenter.countdown(rig.now), None);
    rig.feed(QUIET, ms(2_000));
    assert_eq!(
        rig.segmenter.countdown(rig.now),
        Some(Countdown {
            end: ListenEnd::Idle,
            remaining: ms(IDLE_WARN_BEFORE_MS - 1_000),
        })
    );
    rig.feed(SPEECH, ms(500));
    assert_eq!(rig.segmenter.countdown(rig.now), None);
}

#[test]
fn session_limit_ends_even_while_speaking() {
    let policy = DictationPolicy {
        session_max: ms(5_000),
        session_warn_before: ms(1_000),
        ..default_policy()
    };
    let mut rig = Rig::new(policy);
    rig.feed(SPEECH, ms(4_500));
    assert_eq!(
        rig.segmenter.countdown(rig.now),
        Some(Countdown {
            end: ListenEnd::SessionLimit,
            remaining: ms(500),
        })
    );
    assert_eq!(
        rig.feed(SPEECH, ms(1_000)),
        Some(Tick::End(ListenEnd::SessionLimit))
    );
    assert_eq!(rig.elapsed(), ms(5_000));
    assert!(rig.take_ms().is_some());
}

#[test]
fn no_audio_frames_raise_an_alert() {
    let rig = Rig::new(default_policy());
    let alert = rig.start + ms(NO_AUDIO_ALERT_MS);
    assert_eq!(rig.segmenter.tick(alert - FRAME), None);
    assert_eq!(rig.segmenter.tick(alert), Some(Tick::NoAudio));

    let mut fed = Rig::new(default_policy());
    fed.feed(QUIET, FRAME);
    assert_eq!(fed.segmenter.tick(fed.start + ms(NO_AUDIO_ALERT_MS)), None);
}

#[test]
fn final_and_end_codes_are_stable() {
    use super::codes;
    assert_eq!(SegmentCut::User.final_code(), None);
    assert_eq!(
        SegmentCut::Pause.final_code(),
        Some(codes::FINAL_CODE_AUTO_STOP)
    );
    assert_eq!(
        SegmentCut::MaxDuration.final_code(),
        Some(codes::FINAL_CODE_MAX_DURATION)
    );
    assert_eq!(ListenEnd::Idle.code(), codes::END_CODE_IDLE);
    assert_eq!(
        ListenEnd::SessionLimit.code(),
        codes::END_CODE_SESSION_LIMIT
    );
}
