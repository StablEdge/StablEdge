//! 宿主投递轮：没有发起连接的一轮（`host::delivery` 投递环起的），和 `turn.send` 走同一条
//! [`turn::prepare_turn`] → [`turn::run_turn`]，只是帧推给 `delivery.watch` 了它的连接。
//!
//! 起轮、结束都广播给所有连接（`delivery_turn_started` / `delivery_turn_ended`），对话变更照常走
//! `threads_changed`。审批卡、提问卡 `turn.approve` / `turn.answer` 只认 id、不认连接，watch 了
//! 的终端可以直接答；没人在场时，这一轮的帧照常走 `AGENT_STREAM`，由宿主提醒源 `host::attention`
//! 认出待审批 / 提问（和终端自己的轮同一条路，这里不再另发）。
//! 方法、事件、错误码见 [`super::protocol_delivery`]。

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, Weak};

use serde_json::{json, Value};

use super::broadcast;
use super::connection::Connection;
use super::protocol::delivery::{codes as delivery_codes, events as delivery_events};
use super::protocol::{codes, events, required_str, BridgeError, BridgeResult};
use super::threads::notify_thread;
use super::turn::{self, PreparedTurn};
use super::turn_sink::{SystemInbound, TurnEnd, TurnSink};
use super::turn_slot;
use crate::commands::agent::request::SendMessageRequest;

/// 记住最近结束的多少轮（`delivery.watch` 据此分「已结束」和「不是投递轮」）。
const ENDED_MEMORY: usize = 64;

/// 投递轮的来源（`delivery_turn_*` 的 `source`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DeliverySource {
    Peer,
    Issue,
    Subagent,
    Schedule,
    Question,
}

impl DeliverySource {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Peer => "peer",
            Self::Issue => "issue",
            Self::Subagent => "subagent",
            Self::Schedule => "schedule",
            Self::Question => "question",
        }
    }
}

/// 起一轮投递轮要的东西。
pub(crate) struct DeliverySpec {
    pub thread_id: String,
    pub source: DeliverySource,
    /// 定时轮的 run id。
    pub run_id: Option<String>,
    /// 发给模型的正文。
    pub text: String,
    /// 落库显示的正文（没有 `metadata` 时按普通用户段写）。
    pub display: String,
    /// 用户段 `metadata`（`systemOrigin` 等）。
    pub metadata: Option<Value>,
    /// 改请求：`system_origin`、无人值守、`schedule_run_id` 等。
    pub configure: Box<dyn FnOnce(&mut SendMessageRequest) + Send>,
}

/// 没起成：对话正在跑一轮（`TUI_BRIDGE_TURN_BUSY`），或别的原因（错误码，如没登录、没有模型）；都没写库。
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum StartError {
    Busy,
    Failed(String),
}

/// 起成了：用户段已落库，这一轮在后台跑，跑完从 `end` 收结果。
pub(crate) struct Started {
    pub stream_id: String,
    pub segment_id: Option<String>,
    pub end: tokio::sync::oneshot::Receiver<TurnEnd>,
}

/// 把帧转给 watch 了这一轮的连接（错误帧的码由 `run_turn` 记进 [`TurnEnd`]）。
struct DeliverySink {
    watchers: Mutex<Vec<Weak<Connection>>>,
}

impl TurnSink for DeliverySink {
    fn frame(&self, frame: Value) {
        for conn in self.live_watchers() {
            conn.push_event(events::STREAM, frame.clone());
        }
    }

    // `turn_end` 不转：观看的连接看 `delivery_turn_ended`。
    fn ended(&self, _end: Value) {}

    // 观看的终端能直接答这一轮的密钥卡、确认卡，所以登记和收尾也转给它们。
    fn observe(&self, stream_id: &str, thread_id: &str, frame: &Value) {
        for conn in self.live_watchers() {
            conn.observe(stream_id, thread_id, frame);
        }
    }

    fn released(&self, stream_id: &str) {
        for conn in self.live_watchers() {
            conn.released(stream_id);
        }
    }
}

impl DeliverySink {
    fn live_watchers(&self) -> Vec<Arc<Connection>> {
        let mut watchers = lock(&self.watchers);
        watchers.retain(|watcher| watcher.strong_count() > 0);
        watchers.iter().filter_map(Weak::upgrade).collect()
    }
}

struct Active {
    thread_id: String,
    source: DeliverySource,
    run_id: Option<String>,
    started_at: i64,
    sink: Arc<DeliverySink>,
}

#[derive(Default)]
struct Registry {
    active: HashMap<String, Active>,
    ended: VecDeque<String>,
}

static REGISTRY: LazyLock<Mutex<Registry>> = LazyLock::new(Mutex::default);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn describe(stream_id: &str, active: &Active) -> Value {
    json!({
        "thread_id": active.thread_id,
        "stream_id": stream_id,
        "source": active.source.as_str(),
        "run_id": active.run_id,
        "started_at": active.started_at,
    })
}

/// 这条对话现在能不能起轮（桥占位或宿主流槽里有轮在跑就是忙）。
pub(crate) async fn thread_busy(thread_id: &str) -> bool {
    turn_slot::acquire(thread_id).await.is_err()
}

/// 起一轮投递轮。用户段落库后才返回 `Started`；之前失败什么都没写。
pub(crate) async fn start(spec: DeliverySpec) -> Result<Started, StartError> {
    let (thread_id, display) = (spec.thread_id, spec.display);
    let (inbound, system) = match spec.metadata {
        Some(metadata) => (None, Some(SystemInbound { display, metadata })),
        None => (Some(display), None),
    };
    let prepared: PreparedTurn = turn::prepare_turn(
        &thread_id,
        &spec.text,
        inbound.as_deref(),
        None,
        None,
        system,
    )
    .await
    .map_err(|error| match error.code.as_str() {
        codes::TURN_BUSY => StartError::Busy,
        other => StartError::Failed(other.to_owned()),
    })?;
    let (mut request, before, slot) = (prepared.request, prepared.before, prepared.slot);
    (spec.configure)(&mut request);
    let stream_id = request.stream_id.clone();
    let sink = Arc::new(DeliverySink {
        watchers: Mutex::new(Vec::new()),
    });
    let active = Active {
        thread_id: thread_id.clone(),
        source: spec.source,
        run_id: spec.run_id,
        started_at: chrono::Utc::now().timestamp_millis(),
        sink: sink.clone(),
    };
    let started = describe(&stream_id, &active);
    lock(&REGISTRY).active.insert(stream_id.clone(), active);
    broadcast::publish(delivery_events::TURN_STARTED, started);
    notify_thread(&thread_id, true);
    let (done, end) = tokio::sync::oneshot::channel();
    let id = stream_id.clone();
    crate::runtime::spawn_background(async move {
        let outcome = turn::run_turn(sink, request, before, slot).await;
        finish(&id, &outcome);
        let _ = done.send(outcome);
    });
    Ok(Started {
        stream_id,
        segment_id: prepared.user_segment_id,
        end,
    })
}

fn finish(stream_id: &str, end: &TurnEnd) {
    let active = {
        let mut registry = lock(&REGISTRY);
        registry.ended.push_back(stream_id.to_owned());
        while registry.ended.len() > ENDED_MEMORY {
            registry.ended.pop_front();
        }
        registry.active.remove(stream_id)
    };
    let Some(active) = active else {
        return;
    };
    broadcast::publish(
        delivery_events::TURN_ENDED,
        json!({
            "thread_id": active.thread_id,
            "stream_id": stream_id,
            "source": active.source.as_str(),
            "run_id": active.run_id,
            "error": end.error,
            "outcome": end.outcome(),
        }),
    );
}

/// 没开轮就停下（如轮链超限）：只广播一条 `delivery_turn_ended`（`outcome: refused`，没有
/// `stream_id`；补查触发的不知道来源，`source` 为 null）。
pub(crate) fn refuse(thread_id: &str, source: Option<DeliverySource>, code: &str) {
    broadcast::publish(
        delivery_events::TURN_ENDED,
        json!({
            "thread_id": thread_id,
            "source": source.map(DeliverySource::as_str),
            "error": code,
            "outcome": "refused",
        }),
    );
}

/// 中止一轮投递轮（定时轮超时用）；已结束的没有动作。
pub(crate) async fn abort(stream_id: &str) {
    super::turn_hitl::abort_stream(stream_id).await;
}

/// `delivery.status`。
pub(super) fn status() -> BridgeResult {
    let active: Vec<Value> = lock(&REGISTRY)
        .active
        .iter()
        .map(|(stream_id, active)| describe(stream_id, active))
        .collect();
    Ok(json!({
        "active": active,
        "host_claims": crate::host::delivery::host_claims(),
    }))
}

/// `delivery.watch {stream_id}`。
pub(super) fn watch(conn: &Arc<Connection>, params: &Value) -> BridgeResult {
    let stream_id = required_str(params, "stream_id")?;
    let registry = lock(&REGISTRY);
    if let Some(active) = registry.active.get(stream_id) {
        let mut watchers = lock(&active.sink.watchers);
        if !watchers
            .iter()
            .any(|w| w.upgrade().is_some_and(|c| Arc::ptr_eq(&c, conn)))
        {
            watchers.push(Arc::downgrade(conn));
        }
        return Ok(json!({ "attached": true }));
    }
    if registry.ended.iter().any(|ended| ended == stream_id) {
        return Ok(json!({ "attached": false }));
    }
    Err(BridgeError::new(
        delivery_codes::TURN_NOT_FOUND,
        "stream_id is not a host delivery turn",
    ))
}
