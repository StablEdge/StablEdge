//! 连续听写的后台转写队列：录音循环切出一段就 [`SegmentQueue::submit`]，立刻回去接着录，
//! 不会因为等转写而丢音。
//!
//! - 每段按切出顺序编号（从 0 起），切出时先发一次 `transcribing`（没有阶段码）；
//! - 最多 `max_inflight` 段同时在转写，多的排队；
//! - 结果可能乱序回来，但 `final` / `segment_failed` 严格按段号顺序发出，前端只管依次追加；
//! - [`SegmentQueue::cancel`] 之后不再发任何段的事件，正在转写的段尽快放弃。

use super::emit::SessionEmitter;
use crate::asr_client::AsrPhase;
use crate::commands::voice_input::codes;
use crate::commands::voice_input::pcm::{encode_upload_wav, CapturedAudio};
use crate::commands::voice_input::runtime::Transcriber;
use crate::commands::voice_input::segmenter::SegmentCut;
use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;
use std::time::Duration;

const WORKER_THREAD_NAME: &str = "voice-input-transcribe";

struct Job {
    segment: u32,
    audio: CapturedAudio,
    cut: SegmentCut,
}

enum Outcome {
    Text(String, SegmentCut),
    Failed(String),
    /// 转写被取消，不发事件。
    Dropped,
}

#[derive(Default)]
struct QueueState {
    next_segment: u32,
    next_emit: u32,
    pending: VecDeque<Job>,
    inflight: usize,
    done: BTreeMap<u32, Outcome>,
    closed: bool,
}

struct Shared {
    state: Mutex<QueueState>,
    changed: Condvar,
    cancelled: AtomicBool,
    transcriber: Arc<dyn Transcriber>,
    emitter: SessionEmitter,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, QueueState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// 取下一段来转写；队列关了且没有活就返回 `None`，线程退出。
    fn next_job(&self) -> Option<Job> {
        let mut state = self.lock();
        loop {
            if let Some(job) = state.pending.pop_front() {
                state.inflight += 1;
                return Some(job);
            }
            if state.closed {
                return None;
            }
            state = self
                .changed
                .wait(state)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }

    fn run_job(&self, job: Job) -> Outcome {
        if self.is_cancelled() {
            return Outcome::Dropped;
        }
        let wav = match encode_upload_wav(&job.audio) {
            Ok(wav) => wav,
            Err(error) => return Outcome::Failed(error),
        };
        drop(job.audio);
        let on_phase = |phase: AsrPhase| {
            if !self.is_cancelled() {
                self.emitter.transcribing(job.segment, Some(phase));
            }
        };
        let cancelled = || self.is_cancelled();
        match self.transcriber.transcribe(wav, &on_phase, &cancelled) {
            Ok(Some(text)) => Outcome::Text(text, job.cut),
            Ok(None) => Outcome::Dropped,
            Err(error) => Outcome::Failed(error),
        }
    }

    /// 记下一段的结果，并按段号把能发的都发掉。在锁里发，保证顺序。
    fn finish_job(&self, segment: u32, outcome: Outcome) {
        let mut state = self.lock();
        state.inflight = state.inflight.saturating_sub(1);
        state.done.insert(segment, outcome);
        loop {
            let next = state.next_emit;
            let Some(outcome) = state.done.remove(&next) else {
                break;
            };
            state.next_emit = next.saturating_add(1);
            if self.is_cancelled() {
                continue;
            }
            match outcome {
                Outcome::Text(text, cut) => self.emitter.final_text(next, text, cut.final_code()),
                Outcome::Failed(error) => self.emitter.segment_failed(next, error),
                Outcome::Dropped => {}
            }
        }
        self.changed.notify_all();
    }

    fn work(&self) {
        while let Some(job) = self.next_job() {
            let segment = job.segment;
            let outcome = self.run_job(job);
            self.finish_job(segment, outcome);
        }
    }
}

pub struct SegmentQueue {
    shared: Arc<Shared>,
    workers: Vec<JoinHandle<()>>,
}

impl SegmentQueue {
    pub fn start(
        transcriber: Arc<dyn Transcriber>,
        emitter: SessionEmitter,
        max_inflight: usize,
    ) -> Result<Self, String> {
        let shared = Arc::new(Shared {
            state: Mutex::new(QueueState::default()),
            changed: Condvar::new(),
            cancelled: AtomicBool::new(false),
            transcriber,
            emitter,
        });
        let mut queue = Self {
            shared,
            workers: Vec::new(),
        };
        for _ in 0..max_inflight.max(1) {
            let shared = queue.shared.clone();
            let worker = std::thread::Builder::new()
                .name(WORKER_THREAD_NAME.to_string())
                .spawn(move || shared.work())
                .map_err(|error| codes::tagged(codes::VOICE_INPUT_THREAD_START_FAILED, error))?;
            queue.workers.push(worker);
        }
        Ok(queue)
    }

    /// 交出一段去转写，返回段号。不阻塞。
    pub fn submit(&self, audio: CapturedAudio, cut: SegmentCut) -> u32 {
        let mut state = self.shared.lock();
        let segment = state.next_segment;
        state.next_segment = segment.saturating_add(1);
        self.shared.emitter.transcribing(segment, None);
        state.pending.push_back(Job {
            segment,
            audio,
            cut,
        });
        self.shared.changed.notify_all();
        segment
    }

    /// 最多等 `timeout`：所有段的结果都发完了返回 true。
    pub fn wait_idle(&self, timeout: Duration) -> bool {
        let state = self.shared.lock();
        let (state, _) = self
            .shared
            .changed
            .wait_timeout_while(state, timeout, |state| {
                !state.pending.is_empty() || state.inflight > 0
            })
            .unwrap_or_else(PoisonError::into_inner);
        state.pending.is_empty() && state.inflight == 0
    }

    fn close(&self) {
        self.shared.lock().closed = true;
        self.shared.changed.notify_all();
    }

    /// 所有段都已发完后收尾：转写线程退出。
    pub fn shutdown(mut self) {
        self.close();
        for worker in self.workers.drain(..) {
            let _ = worker.join();
        }
    }

    /// 丢掉没转完的段：不再发任何段的事件。不等正在转写的线程（它们看到取消后自己退出）。
    pub fn cancel(self) {
        self.shared.cancelled.store(true, Ordering::SeqCst);
        self.shared.lock().pending.clear();
        self.close();
    }
}

impl Drop for SegmentQueue {
    fn drop(&mut self) {
        self.close();
    }
}
