//! 后台转写队列的单测：结果按段号顺序发出、并发上限、失败不打断、取消后不再发事件。

use super::emit::{EventSink, SessionEmitter};
use super::segment_queue::SegmentQueue;
use super::session::{cancel_requested, drain};
use crate::asr_client::AsrPhase;
use crate::commands::voice_input::codes;
use crate::commands::voice_input::contracts::MAX_INFLIGHT_SEGMENTS;
use crate::commands::voice_input::pcm::{CapturedAudio, UPLOAD_SAMPLE_RATE};
use crate::commands::voice_input::runtime::{Transcriber, VoiceControl};
use crate::commands::voice_input::segmenter::SegmentCut;
use crate::commands::voice_input::{VoiceInputEvent, VoiceInputEventKind as Kind};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

const WAV_HEADER_BYTES: usize = 44;
const BYTES_PER_SAMPLE: usize = 2;
/// 段长（采样数）用来区分各段：长段转得慢、短段转得快，故意让结果乱序回来。
const LONG: usize = 800;
const SHORT: usize = 160;
const FAILING: usize = 320;
const SLOW: Duration = Duration::from_millis(150);
const WORK: Duration = Duration::from_millis(30);
const WAIT: Duration = Duration::from_secs(5);
const POLL: Duration = Duration::from_millis(5);

fn samples_of(wav_len: usize) -> usize {
    (wav_len - WAV_HEADER_BYTES) / BYTES_PER_SAMPLE
}

/// 按段长决定快慢与成败，记录同时在转的段数峰值。
#[derive(Default)]
struct ScriptedTranscriber {
    running: AtomicUsize,
    peak: AtomicUsize,
}

impl Transcriber for ScriptedTranscriber {
    fn transcribe(
        &self,
        wav: Vec<u8>,
        on_phase: &dyn Fn(AsrPhase),
        _cancelled: &dyn Fn() -> bool,
    ) -> Result<Option<String>, String> {
        let running = self.running.fetch_add(1, Ordering::SeqCst) + 1;
        self.peak.fetch_max(running, Ordering::SeqCst);
        on_phase(AsrPhase::Uploading);
        let samples = samples_of(wav.len());
        std::thread::sleep(if samples == LONG { SLOW } else { WORK });
        self.running.fetch_sub(1, Ordering::SeqCst);
        if samples == FAILING {
            return Err(codes::tagged(
                crate::asr_client::codes::VOICE_ASR_DISABLED,
                "关",
            ));
        }
        Ok(Some(samples.to_string()))
    }
}

/// 一直等到被取消。
struct BlockingTranscriber;

impl Transcriber for BlockingTranscriber {
    fn transcribe(
        &self,
        _wav: Vec<u8>,
        _on_phase: &dyn Fn(AsrPhase),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Option<String>, String> {
        while !cancelled() {
            std::thread::sleep(POLL);
        }
        Ok(None)
    }
}

fn collector() -> (EventSink, Arc<Mutex<Vec<VoiceInputEvent>>>) {
    let events = Arc::new(Mutex::new(Vec::new()));
    let seen = events.clone();
    let sink: EventSink = Arc::new(move |event| seen.lock().unwrap().push(event));
    (sink, events)
}

fn queue(transcriber: Arc<dyn Transcriber>) -> (SegmentQueue, Arc<Mutex<Vec<VoiceInputEvent>>>) {
    let (sink, events) = collector();
    let emitter = SessionEmitter::new(sink, "session", Instant::now());
    let queue = SegmentQueue::start(transcriber, emitter, MAX_INFLIGHT_SEGMENTS).unwrap();
    (queue, events)
}

fn audio(samples: usize) -> CapturedAudio {
    CapturedAudio {
        samples: vec![0.0; samples],
        sample_rate: UPLOAD_SAMPLE_RATE,
    }
}

fn of_kind(events: &Mutex<Vec<VoiceInputEvent>>, kinds: &[Kind]) -> Vec<VoiceInputEvent> {
    events
        .lock()
        .unwrap()
        .iter()
        .filter(|event| kinds.contains(&event.kind))
        .cloned()
        .collect()
}

#[test]
fn results_are_emitted_in_segment_order() {
    let (queue, events) = queue(Arc::new(ScriptedTranscriber::default()));
    assert_eq!(queue.submit(audio(LONG), SegmentCut::Pause), 0);
    assert_eq!(queue.submit(audio(SHORT), SegmentCut::MaxDuration), 1);
    assert_eq!(queue.submit(audio(SHORT), SegmentCut::User), 2);
    assert!(queue.wait_idle(WAIT));
    queue.shutdown();

    let finals = of_kind(&events, &[Kind::Final]);
    let order: Vec<_> = finals.iter().map(|event| event.segment).collect();
    assert_eq!(order, vec![Some(0), Some(1), Some(2)]);
    assert_eq!(finals[0].text, LONG.to_string());
    assert_eq!(finals[0].code.as_deref(), Some(codes::FINAL_CODE_AUTO_STOP));
    assert_eq!(
        finals[1].code.as_deref(),
        Some(codes::FINAL_CODE_MAX_DURATION)
    );
    assert_eq!(finals[2].code, None);
    // 每段切出时先报一次没有阶段码的 transcribing。
    let queued: Vec<_> = of_kind(&events, &[Kind::Transcribing])
        .into_iter()
        .filter(|event| event.code.is_none())
        .map(|event| event.segment)
        .collect();
    assert_eq!(queued, vec![Some(0), Some(1), Some(2)]);
}

#[test]
fn no_more_than_the_inflight_limit_run_at_once() {
    let transcriber = Arc::new(ScriptedTranscriber::default());
    let (queue, events) = queue(transcriber.clone());
    for _ in 0..5 {
        queue.submit(audio(SHORT), SegmentCut::Pause);
    }
    assert!(queue.wait_idle(WAIT));
    queue.shutdown();
    assert!(transcriber.peak.load(Ordering::SeqCst) <= MAX_INFLIGHT_SEGMENTS);
    assert_eq!(of_kind(&events, &[Kind::Final]).len(), 5);
}

#[test]
fn a_failed_segment_is_reported_in_order_and_dictation_goes_on() {
    let (queue, events) = queue(Arc::new(ScriptedTranscriber::default()));
    queue.submit(audio(LONG), SegmentCut::Pause);
    queue.submit(audio(FAILING), SegmentCut::Pause);
    queue.submit(audio(SHORT), SegmentCut::Pause);
    assert!(queue.wait_idle(WAIT));
    queue.shutdown();
    let results = of_kind(&events, &[Kind::Final, Kind::SegmentFailed]);
    let kinds: Vec<_> = results.iter().map(|event| event.kind).collect();
    assert_eq!(kinds, vec![Kind::Final, Kind::SegmentFailed, Kind::Final]);
    assert_eq!(
        results[1].code.as_deref(),
        Some(crate::asr_client::codes::VOICE_ASR_DISABLED)
    );
    assert_eq!(results[1].segment, Some(1));
}

#[test]
fn cancel_drops_pending_segments_without_events() {
    let (queue, events) = queue(Arc::new(BlockingTranscriber));
    for _ in 0..3 {
        queue.submit(audio(SHORT), SegmentCut::Pause);
    }
    assert!(!queue.wait_idle(POLL));
    queue.cancel();
    std::thread::sleep(WORK);
    assert!(of_kind(&events, &[Kind::Final, Kind::SegmentFailed]).is_empty());
}

#[test]
fn drain_waits_for_results_but_honours_cancel() {
    let (finished, events) = queue(Arc::new(ScriptedTranscriber::default()));
    finished.submit(audio(SHORT), SegmentCut::User);
    let (tx, rx) = mpsc::channel();
    tx.send(VoiceControl::Activity).unwrap();
    tx.send(VoiceControl::Stop { emit_final: true }).unwrap();
    assert!(drain(finished, &rx));
    assert_eq!(of_kind(&events, &[Kind::Final]).len(), 1);

    let (blocked, _) = queue(Arc::new(BlockingTranscriber));
    blocked.submit(audio(SHORT), SegmentCut::User);
    tx.send(VoiceControl::Stop { emit_final: false }).unwrap();
    assert!(!drain(blocked, &rx));
}

#[test]
fn cancel_probe_ignores_stop_and_activity_but_honours_cancel() {
    let (tx, rx) = mpsc::channel();
    tx.send(VoiceControl::Stop { emit_final: true }).unwrap();
    tx.send(VoiceControl::Activity).unwrap();
    assert!(!cancel_requested(&rx));
    tx.send(VoiceControl::Stop { emit_final: false }).unwrap();
    assert!(cancel_requested(&rx));
    drop(tx);
    assert!(cancel_requested(&rx));
}
