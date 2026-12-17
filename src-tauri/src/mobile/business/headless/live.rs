//! 在跑的这一轮：订阅宿主 `agent_stream`，按 stream 归并成与落库同形的段（`consume_event`，与终端
//! `turn.send` 落库同一套规则），叠在库里读出的尾部上——图形版前端是在 chatStore 里边收边长，
//! 宿主没有 store，就在这里攒。审批 / 提问卡宿主不落库，由 [`super::live_hitl`] 合成。
//!
//! 一轮结束后再留 [`KEEP_ENDED`]：最后一次落库与下一次读库之间不闪回旧内容；失败的一轮记成
//! 可重试的错误提示（图形版 `errorNoticeByThread`），下一轮开始时清掉。
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::Value;

use super::live_hitl::{self, Card};
use crate::commands::agent::constants::sse::{STREAM_ID_FIELD, STREAM_THREAD_ID_FIELD, TYPE_FIELD};
use crate::commands::agent::headless_frames::{consume_event, FrameOutcome};
use crate::commands::agent::headless_transcript::TurnTranscript;
use crate::commands::storage::merge_turn;
use crate::host::events::HostRecvError;
use crate::ipc::constants::events::AGENT_STREAM;

/// 一轮结束后还叠多久。
const KEEP_ENDED: Duration = Duration::from_secs(5);
/// 注册表里已经没有这条流、却没收到收尾帧：再等这么久按结束算。
const VANISH_GRACE: Duration = Duration::from_secs(2);

/// 一轮怎么结束的：失败的记成可重试的错误提示。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EndKind {
    Done,
    Aborted,
    Failed,
}

pub(super) struct Turn {
    pub(super) thread_id: String,
    /// 落库用的回合 id；渠道轮次与它对不上时只叠卡片，不叠过程（见 [`Turn::mirrors_db`]）。
    turn_id: String,
    stream_id: String,
    transcript: TurnTranscript,
    pub(super) cards: Vec<Card>,
    ended: Option<Instant>,
    missing_since: Option<Instant>,
}

impl Turn {
    /// 终端 `turn.send` / 专注轮次落库的回合 id 就是 stream id，过程可以按回合替换。
    fn mirrors_db(&self) -> bool {
        self.turn_id == self.stream_id
    }

    pub(super) fn running(&self) -> bool {
        self.ended.is_none()
    }

    /// 卡片挂在哪个回合下：过程叠在库上时就是这一轮，否则跟着前一段。
    pub(super) fn card_turn_id(&self) -> Option<&str> {
        self.mirrors_db().then_some(self.turn_id.as_str())
    }
}

#[derive(Default)]
pub(super) struct Live {
    pub(super) turns: HashMap<String, Turn>,
    failed: HashSet<String>,
}

static LIVE: LazyLock<Mutex<Live>> = LazyLock::new(|| Mutex::new(Live::default()));

pub(super) fn lock() -> MutexGuard<'static, Live> {
    LIVE.lock().unwrap_or_else(|e| e.into_inner())
}

/// 订阅在调用方线程上同步建好，之后的帧都收得到。
pub(super) fn start() {
    let mut subscription = crate::host::subscribe(AGENT_STREAM);
    crate::runtime::spawn_background(async move {
        loop {
            match subscription.recv().await {
                Ok(frame) => absorb(frame).await,
                Err(HostRecvError::Lagged { skipped }) => {
                    tracing::warn!(
                        skipped,
                        "mobile live stream lagged; falling back to storage"
                    );
                    lock().lagged();
                }
                Err(HostRecvError::Closed) => break,
            }
        }
    });
}

async fn absorb(frame: Value) {
    let Some(stream_id) = frame.get(STREAM_ID_FIELD).and_then(Value::as_str) else {
        return;
    };
    let stream_id = stream_id.to_owned();
    let known = lock().turns.contains_key(&stream_id);
    if !known {
        let Some((thread_id, turn_id)) = resolve(&stream_id, &frame).await else {
            return;
        };
        lock().begin(&stream_id, thread_id, turn_id);
        super::kick();
    }
    if lock().consume(&stream_id, &frame) {
        super::kick();
    }
}

/// 这条流属于哪条对话、落库用哪个回合 id：先看流注册表，没有再看帧上宿主注入的归属。
async fn resolve(stream_id: &str, frame: &Value) -> Option<(String, String)> {
    let state = crate::host::app_state();
    let active = state.stream_abort.read().await.active_streams();
    if let Some(view) = active.into_iter().find(|view| view.stream_id == stream_id) {
        return Some((view.thread_id, view.assistant_turn_id));
    }
    let thread_id = frame.get(STREAM_THREAD_ID_FIELD).and_then(Value::as_str)?;
    Some((thread_id.to_owned(), String::new()))
}

impl Live {
    fn begin(&mut self, stream_id: &str, thread_id: String, turn_id: String) {
        self.failed.remove(&thread_id);
        self.turns
            .retain(|_, turn| turn.thread_id != thread_id || turn.running());
        self.turns.insert(
            stream_id.to_owned(),
            Turn {
                thread_id,
                turn_id,
                stream_id: stream_id.to_owned(),
                transcript: TurnTranscript::default(),
                cards: Vec::new(),
                ended: None,
                missing_since: None,
            },
        );
    }

    /// 收一帧；返回 true 表示结构变了（新卡片、收尾），推送循环应马上跑一拍。
    fn consume(&mut self, stream_id: &str, frame: &Value) -> bool {
        let Some(turn) = self.turns.get_mut(stream_id) else {
            return false;
        };
        if !turn.running() {
            return false;
        }
        let kind = frame.get(TYPE_FIELD).and_then(Value::as_str).unwrap_or("");
        let after = turn.transcript.segments().len();
        let mut changed = false;
        if let Some(card) = live_hitl::card_of(kind, frame, after) {
            turn.cards.push(card);
            changed = true;
        }
        let end = match consume_event(frame, &mut turn.transcript) {
            FrameOutcome::Continue => None,
            FrameOutcome::Done => Some(EndKind::Done),
            FrameOutcome::Aborted => Some(EndKind::Aborted),
            FrameOutcome::Failed(_) => Some(EndKind::Failed),
        };
        if let Some(end) = end {
            self.finish(stream_id, end);
        }
        changed || end.is_some()
    }

    fn finish(&mut self, stream_id: &str, kind: EndKind) {
        let Some(turn) = self.turns.get_mut(stream_id) else {
            return;
        };
        turn.ended = Some(Instant::now());
        live_hitl::drop_pending(&mut turn.cards);
        if kind == EndKind::Failed {
            self.failed.insert(turn.thread_id.clone());
        }
    }

    /// 落后丢了帧：过程不再可信，全部按库里的为准。
    fn lagged(&mut self) {
        for turn in self.turns.values_mut() {
            turn.transcript = TurnTranscript::default();
            turn.turn_id.clear();
        }
    }

    /// 对着流注册表收尾：注册表里没有了的按结束算；结束久了的丢掉。
    pub(super) fn sweep(&mut self, active: &HashSet<String>) {
        let now = Instant::now();
        let vanished: Vec<String> = self
            .turns
            .iter_mut()
            .filter(|(id, turn)| turn.running() && !active.contains(id.as_str()))
            .filter_map(|(id, turn)| {
                let since = *turn.missing_since.get_or_insert(now);
                (now.duration_since(since) >= VANISH_GRACE).then(|| id.clone())
            })
            .collect();
        for id in vanished {
            self.finish(&id, EndKind::Done);
        }
        self.turns.retain(|_, turn| {
            turn.ended
                .is_none_or(|at| now.duration_since(at) < KEEP_ENDED)
        });
    }

    /// 有叠加内容（在跑、刚结束、有卡片）的对话。
    pub(super) fn threads(&self) -> HashSet<String> {
        self.turns
            .values()
            .map(|turn| turn.thread_id.clone())
            .collect()
    }

    pub(super) fn running(&self, thread_id: &str) -> bool {
        self.turns
            .values()
            .any(|turn| turn.thread_id == thread_id && turn.running())
    }

    /// 这条对话在跑的那一轮落库用的回合 id（分叉点不能落在它上面）。
    pub(super) fn streaming_turn(&self, thread_id: &str) -> Option<String> {
        self.turns
            .values()
            .find(|turn| turn.thread_id == thread_id && turn.running())
            .map(|turn| turn.turn_id.clone())
    }

    /// 有一轮还没收尾的对话。
    pub(super) fn running_threads(&self) -> HashSet<String> {
        let running = self.turns.values().filter(|turn| turn.running());
        running.map(|turn| turn.thread_id.clone()).collect()
    }

    pub(super) fn failed(&self, thread_id: &str) -> bool {
        self.failed.contains(thread_id)
    }

    /// 库里读出的段叠上这条对话在跑 / 刚结束的轮次与卡片。
    pub(super) fn overlay(&self, thread_id: &str, mut segments: Vec<Value>) -> Vec<Value> {
        for turn in self
            .turns
            .values()
            .filter(|turn| turn.thread_id == thread_id)
        {
            let base = if turn.mirrors_db() {
                let own = turn.transcript.segments();
                segments = merge_turn(segments, thread_id, &turn.turn_id, own);
                segments.len() - own.len()
            } else {
                segments.len()
            };
            live_hitl::insert_cards(&mut segments, base, turn, thread_id);
        }
        segments
    }

    /// 找一张合成卡（`a:` / `q:` 的原始 id）。
    pub(super) fn card(&self, raw_id: &str) -> Option<&Card> {
        self.turns
            .values()
            .flat_map(|turn| turn.cards.iter())
            .find(|card| card.raw_id == raw_id)
    }

    pub(super) fn card_mut(&mut self, raw_id: &str) -> Option<&mut Card> {
        self.turns
            .values_mut()
            .flat_map(|turn| turn.cards.iter_mut())
            .find(|card| card.raw_id == raw_id)
    }
}

#[cfg(test)]
#[path = "live_tests.rs"]
mod tests;
