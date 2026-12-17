//! 最小 Chrome DevTools Protocol 客户端，跑在任意 [`CdpTransport`] 之上（目前是管道）。
//!
//! 只做四件事：递增 id 发命令并配对响应、按 `sessionId` 打平（flatten）多 target、
//! 事件广播、连接断开时让所有挂起命令失败。不做协议类型建模——命令参数与结果
//! 都是 `serde_json::Value`，由 [`super::backend`] 负责语义。

use super::super::AgentBrowserError;
use super::file_guard::{EVENT_ATTACHED, EVENT_DETACHED, EVENT_REQUEST_PAUSED};
use super::transport::{CdpTransport, TransportChannels};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{broadcast, mpsc, oneshot};

/// 单条命令等待响应的上限。
pub const COMMAND_TIMEOUT: Duration = Duration::from_secs(30);
/// 连接断开时交给挂起命令的错误文本。
const CLOSED_MESSAGE: &str = "CDP connection closed";
/// 事件广播缓冲；消费者落后会丢最旧事件（`RecvError::Lagged`），等待方需能容忍。
const EVENT_CHANNEL_CAPACITY: usize = 512;

/// 交给 `file://` 守卫的事件（见 [`super::file_guard`]）。它们带参数、走无界通道：
/// 广播通道落后会丢事件，丢一条 `attachedToTarget` 新标签就永远挂不上拦截。
pub const GUARD_EVENT_METHODS: &[&str] = &[EVENT_ATTACHED, EVENT_DETACHED, EVENT_REQUEST_PAUSED];

/// 收到的 CDP 事件。
#[derive(Debug, Clone)]
pub struct CdpEvent {
    pub method: String,
    pub session_id: Option<String>,
}

/// 带参数的守卫事件。
#[derive(Debug, Clone)]
pub struct GuardEvent {
    pub method: String,
    pub session_id: Option<String>,
    pub params: Value,
}

/// 解码后的入站消息。
#[derive(Debug, PartialEq)]
pub enum Incoming {
    Response {
        id: u64,
        result: Result<Value, String>,
    },
    Event {
        method: String,
        session_id: Option<String>,
        params: Value,
    },
}

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;

/// 一条浏览器级 CDP 连接（对应一个 Edge 进程）。
#[derive(Debug)]
pub struct CdpClient {
    next_id: AtomicU64,
    pending: Pending,
    outgoing: mpsc::UnboundedSender<String>,
    events: broadcast::Sender<CdpEvent>,
    closed: Arc<AtomicBool>,
    /// 守卫事件接收端，只能被取走一次；取走前到达的事件缓存在通道里。
    guard_events: Mutex<Option<mpsc::UnboundedReceiver<GuardEvent>>>,
}

/// 标记断开并让所有挂起命令立即失败（幂等）。
fn close_and_fail_all(closed: &AtomicBool, pending: &Pending) {
    closed.store(true, Ordering::SeqCst);
    let drained: Vec<_> = pending.lock().unwrap().drain().collect();
    for (_, tx) in drained {
        let _ = tx.send(Err(CLOSED_MESSAGE.to_string()));
    }
}

fn closed_error() -> AgentBrowserError {
    AgentBrowserError::Internal(CLOSED_MESSAGE.to_string())
}

impl CdpClient {
    /// 在已打开的传输上建立客户端（需在 tokio 运行时内调用）。
    pub fn new(transport: impl CdpTransport) -> Self {
        let TransportChannels {
            outgoing,
            mut incoming,
        } = transport.open();
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let (events, _) = broadcast::channel(EVENT_CHANNEL_CAPACITY);
        let closed = Arc::new(AtomicBool::new(false));
        let (guard_tx, guard_rx) = mpsc::unbounded_channel();

        // 分发任务：配对响应、广播事件；入站通道关闭（管道 EOF）后让所有挂起命令失败。
        let reader_pending = pending.clone();
        let reader_events = events.clone();
        let reader_closed = closed.clone();
        tokio::spawn(async move {
            while let Some(text) = incoming.recv().await {
                match decode_incoming(&text) {
                    Some(Incoming::Response { id, result }) => {
                        let waiter = reader_pending.lock().unwrap().remove(&id);
                        if let Some(tx) = waiter {
                            let _ = tx.send(result);
                        }
                    }
                    Some(Incoming::Event {
                        method,
                        session_id,
                        params,
                    }) => {
                        if GUARD_EVENT_METHODS.contains(&method.as_str()) {
                            let _ = guard_tx.send(GuardEvent {
                                method: method.clone(),
                                session_id: session_id.clone(),
                                params,
                            });
                        }
                        let _ = reader_events.send(CdpEvent { method, session_id });
                    }
                    None => {}
                }
            }
            close_and_fail_all(&reader_closed, &reader_pending);
        });

        Self {
            next_id: AtomicU64::new(1),
            pending,
            outgoing,
            events,
            closed,
            guard_events: Mutex::new(Some(guard_rx)),
        }
    }

    /// 取走守卫事件接收端（只有第一次返回 `Some`）。
    pub fn take_guard_events(&self) -> Option<mpsc::UnboundedReceiver<GuardEvent>> {
        self.guard_events
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
    }

    /// 连接是否已断开。
    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    /// 外部确认对端已经不在（Edge 进程退出）时调用：不必等管道 EOF，挂起命令立即失败。
    pub fn mark_closed(&self) {
        close_and_fail_all(&self.closed, &self.pending);
    }

    /// 订阅事件流（应在发起会触发事件的命令**之前**订阅）。
    pub fn subscribe(&self) -> broadcast::Receiver<CdpEvent> {
        self.events.subscribe()
    }

    /// 发送命令并等待结果。`session_id` 为 `Some` 时命令路由到该 page session。
    pub async fn send(
        &self,
        method: &str,
        params: Value,
        session_id: Option<&str>,
    ) -> Result<Value, AgentBrowserError> {
        if self.is_closed() {
            return Err(closed_error());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        // 登记与断开之间有竞态：断开若恰好发生在上面的检查之后，这条登记不会被清掉，
        // 只能干等到超时。登记后再看一次。
        if self.is_closed() {
            self.pending.lock().unwrap().remove(&id);
            return Err(closed_error());
        }
        let text = encode_request(id, method, &params, session_id);
        if self.outgoing.send(text).is_err() {
            self.pending.lock().unwrap().remove(&id);
            return Err(closed_error());
        }
        match tokio::time::timeout(COMMAND_TIMEOUT, rx).await {
            Ok(Ok(Ok(value))) => Ok(value),
            Ok(Ok(Err(message))) => Err(AgentBrowserError::Internal(format!(
                "CDP {method} failed: {message}"
            ))),
            Ok(Err(_)) => Err(closed_error()),
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err(AgentBrowserError::Timeout(COMMAND_TIMEOUT.as_secs()))
            }
        }
    }

    /// 在 `rx` 上等待满足 `predicate` 的事件；超时返回 `None`。
    pub async fn wait_for_event(
        rx: &mut broadcast::Receiver<CdpEvent>,
        timeout: Duration,
        mut predicate: impl FnMut(&CdpEvent) -> bool,
    ) -> Option<CdpEvent> {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                return None;
            }
            match tokio::time::timeout(remaining, rx.recv()).await {
                Ok(Ok(event)) => {
                    if predicate(&event) {
                        return Some(event);
                    }
                }
                Ok(Err(broadcast::error::RecvError::Lagged(_))) => continue,
                Ok(Err(broadcast::error::RecvError::Closed)) | Err(_) => return None,
            }
        }
    }
}

/// 编码一条 CDP 请求。
pub fn encode_request(id: u64, method: &str, params: &Value, session_id: Option<&str>) -> String {
    let mut body = json!({ "id": id, "method": method, "params": params });
    if let Some(sid) = session_id {
        body["sessionId"] = Value::String(sid.to_string());
    }
    body.to_string()
}

/// 解码一条入站消息：带 `id` 的是响应，带 `method` 的是事件。
pub fn decode_incoming(text: &str) -> Option<Incoming> {
    let mut value: Value = serde_json::from_str(text).ok()?;
    if let Some(id) = value.get("id").and_then(Value::as_u64) {
        let result = if let Some(err) = value.get("error") {
            let message = err
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("unknown error");
            let data = err.get("data").and_then(Value::as_str);
            Err(match data {
                Some(d) if !d.is_empty() => format!("{message} ({d})"),
                _ => message.to_string(),
            })
        } else {
            Ok(value.get("result").cloned().unwrap_or(Value::Null))
        };
        return Some(Incoming::Response { id, result });
    }
    let method = value.get("method")?.as_str()?.to_string();
    Some(Incoming::Event {
        method,
        session_id: value
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::to_string),
        params: value
            .get_mut("params")
            .map(Value::take)
            .unwrap_or(Value::Null),
    })
}

#[cfg(test)]
#[path = "cdp_tests.rs"]
mod tests;
