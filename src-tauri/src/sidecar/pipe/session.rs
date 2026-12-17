//! 握手与会话看护（对齐稿 v0.1 §1.6、§4.2）。
//!
//! 1. 起连接后等 `hello`（[`timing::HELLO_TIMEOUT_MS`]），协议版本不等直接失败、不重试。
//! 2. 等 `ready`（[`timing::READY_TIMEOUT_MS`]），拿到各组件的 start 报告。
//! 3. 装上 [`SidecarRpc`]，发 `Ready` 生命周期事件；起看护任务：每隔心跳间隔发 `ping`，连续
//!    `max_misses` 次没有 `pong` 就关管道（`PIPE_TIMEOUT`）并调 [`SessionConfig::on_hung`]（进程看守
//!    杀掉卡死的 sidecar，走崩溃自动重启）；转发 `component.ready`；管道关了发 `Stopped` 并撤下句柄。
//!
//! 等握手期间提前到的通知先存着，看护任务起来后照序处理。

use std::sync::Arc;
use std::time::Duration;

use serde_json::{Map, Value};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc;

use super::conn::{self, SessionEvent, Shared};
use super::handlers::PipeHandlers;
use super::lifecycle::{self, LifecycleEvent};
use super::rpc::SidecarRpc;
use super::wire::{Msg, PipeErr};
use crate::ipc::sidecar_pipe::{flow, methods};
use crate::ipc::sidecar_pipe_codes as codes;
use crate::ipc::sidecar_pipe_session::{self as spec, timing};

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Hello {
    pub protocol_version: u64,
    pub pid: u32,
    pub sidecar_version: String,
    pub features: Vec<String>,
}

pub(crate) struct Opened {
    pub rpc: SidecarRpc,
    pub hello: Hello,
    pub components: Map<String, Value>,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Heartbeat {
    pub interval: Duration,
    pub max_misses: u64,
}

/// 心跳判定 sidecar 卡死（管道已关）后的回调。
pub(crate) type HungHook = Arc<dyn Fn() + Send + Sync>;

/// 调试 sidecar（下断点、单步）时关掉心跳：只在 debug 构建认，正式包忽略。
const HEARTBEAT_OFF_ENV: &str = "STABLEDGE_SIDECAR_HEARTBEAT_OFF";
const HEARTBEAT_OFF_VALUE: &str = "1";

fn default_heartbeat() -> Option<Heartbeat> {
    let off = cfg!(debug_assertions)
        && std::env::var(HEARTBEAT_OFF_ENV).is_ok_and(|v| v == HEARTBEAT_OFF_VALUE);
    if off {
        tracing::warn!("{HEARTBEAT_OFF_ENV}={HEARTBEAT_OFF_VALUE}: sidecar heartbeat disabled");
        return None;
    }
    Some(Heartbeat {
        interval: Duration::from_millis(flow::HEARTBEAT_INTERVAL_MS),
        max_misses: flow::HEARTBEAT_MAX_MISSES,
    })
}

pub(crate) struct SessionConfig {
    pub generation: u64,
    pub handlers: Arc<PipeHandlers>,
    pub hello_timeout: Duration,
    pub ready_timeout: Duration,
    /// `None`：不发 `ping`、不判卡死（仅调试开关）。
    pub heartbeat: Option<Heartbeat>,
    pub on_hung: Option<HungHook>,
}

impl SessionConfig {
    /// 正式取值都来自协议常量。
    pub(crate) fn new(generation: u64, handlers: Arc<PipeHandlers>) -> Self {
        Self {
            generation,
            handlers,
            hello_timeout: Duration::from_millis(timing::HELLO_TIMEOUT_MS),
            ready_timeout: Duration::from_millis(timing::READY_TIMEOUT_MS),
            heartbeat: default_heartbeat(),
            on_hung: None,
        }
    }
}

enum Waited {
    Got(Msg),
    TimedOut,
    Closed(PipeErr),
}

/// 等到第一条满足 `want` 的消息；别的消息存进 `early`。
async fn wait_for(
    events: &mut mpsc::UnboundedReceiver<SessionEvent>,
    early: &mut Vec<Msg>,
    limit: Duration,
    want: fn(&Msg) -> bool,
) -> Waited {
    let waiting = async {
        loop {
            match events.recv().await {
                Some(SessionEvent::Msg(msg)) if want(&msg) => return Waited::Got(msg),
                Some(SessionEvent::Msg(msg)) => early.push(msg),
                Some(SessionEvent::Closed(err)) => return Waited::Closed(err),
                None => return Waited::Closed(PipeErr::new(codes::PEER_GONE, "pipe closed")),
            }
        }
    };
    tokio::time::timeout(limit, waiting)
        .await
        .unwrap_or(Waited::TimedOut)
}

/// 握手失败：关掉这条管道，回失败原因。
fn fail(shared: &Shared, code: &str, message: String) -> PipeErr {
    let err = PipeErr::new(code, message);
    shared.close(err.clone());
    err
}

/// 在 spawn 出来的 sidecar 的 stdout（读）/ stdin（写）上握手。成功后句柄已装好、`Ready` 已发出。
pub(crate) async fn open<R, W>(
    reader: R,
    writer: W,
    config: SessionConfig,
) -> Result<Opened, PipeErr>
where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let (shared, mut events) = conn::spawn(reader, writer, flow::HOST_ID_PARITY, config.handlers);
    let mut early = Vec::new();
    let hello = match wait_for(&mut events, &mut early, config.hello_timeout, |m| {
        matches!(m, Msg::Hello { .. })
    })
    .await
    {
        Waited::Got(Msg::Hello {
            protocol_version,
            pid,
            sidecar_version,
            features,
        }) => Hello {
            protocol_version,
            pid,
            sidecar_version,
            features,
        },
        Waited::Got(_) | Waited::TimedOut => {
            let limit = config.hello_timeout;
            return Err(fail(
                &shared,
                codes::HELLO_TIMEOUT,
                format!("no hello within {limit:?}"),
            ));
        }
        Waited::Closed(err) => return Err(err),
    };
    if hello.protocol_version != spec::PROTOCOL_VERSION {
        let message = format!(
            "host speaks pipe protocol {}, sidecar speaks {}",
            spec::PROTOCOL_VERSION,
            hello.protocol_version
        );
        return Err(fail(&shared, codes::PROTOCOL_MISMATCH, message));
    }
    let components = match wait_for(&mut events, &mut early, config.ready_timeout, |m| {
        matches!(m, Msg::Ready { .. })
    })
    .await
    {
        Waited::Got(Msg::Ready { components }) => components,
        Waited::Got(_) | Waited::TimedOut => {
            let limit = config.ready_timeout;
            return Err(fail(
                &shared,
                codes::READY_TIMEOUT,
                format!("no ready within {limit:?}"),
            ));
        }
        Waited::Closed(err) => return Err(err),
    };
    let generation = config.generation;
    let rpc = SidecarRpc::new(shared.clone(), generation);
    lifecycle::install(rpc.clone());
    lifecycle::emit(&LifecycleEvent::Ready {
        generation,
        components: components.clone(),
    });
    tokio::spawn(watch(
        shared,
        events,
        early,
        generation,
        config.heartbeat,
        config.on_hung,
    ));
    Ok(Opened {
        rpc,
        hello,
        components,
    })
}

async fn watch(
    shared: Arc<Shared>,
    mut events: mpsc::UnboundedReceiver<SessionEvent>,
    early: Vec<Msg>,
    generation: u64,
    heartbeat: Option<Heartbeat>,
    on_hung: Option<HungHook>,
) {
    let mut misses = 0;
    // 关了心跳就当成已判定：不再计时。
    let mut hung = heartbeat.is_none();
    let max_misses = heartbeat.map_or(0, |beat| beat.max_misses);
    for msg in early {
        on_msg(msg, generation, &mut misses);
    }
    let mut ticker = heartbeat.map(|beat| {
        let mut ticker = tokio::time::interval(beat.interval);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        ticker
    });
    if let Some(ticker) = ticker.as_mut() {
        ticker.tick().await;
    }
    loop {
        tokio::select! {
            () = next_tick(&mut ticker), if !hung => {
                if misses >= max_misses {
                    hung = true;
                    let message = format!("{misses} heartbeats without pong");
                    tracing::warn!(generation, "sidecar pipe: {message}");
                    shared.close(PipeErr::new(codes::TIMEOUT, message));
                    if let Some(hook) = &on_hung {
                        hook();
                    }
                    continue;
                }
                shared.send_ctrl(&Msg::note(methods::PING, Value::Null));
                misses += 1;
            }
            event = events.recv() => match event {
                Some(SessionEvent::Msg(msg)) => on_msg(msg, generation, &mut misses),
                Some(SessionEvent::Closed(err)) => {
                    lifecycle::retire(generation);
                    let PipeErr { code, message, .. } = err;
                    lifecycle::emit(&LifecycleEvent::Stopped { generation, code, message });
                    return;
                }
                None => return,
            }
        }
    }
}

/// 没有心跳时永远不到（`select!` 里另有 `!hung` 守着，这里只是让类型成立）。
async fn next_tick(ticker: &mut Option<tokio::time::Interval>) {
    match ticker {
        Some(ticker) => {
            ticker.tick().await;
        }
        None => std::future::pending().await,
    }
}

fn on_msg(msg: Msg, generation: u64, misses: &mut u64) {
    match msg {
        Msg::Note { method, .. } if method == methods::PONG => *misses = 0,
        Msg::Note { method, params } if method == spec::methods::COMPONENT_READY => {
            let name = params[spec::fields::NAME]
                .as_str()
                .unwrap_or_default()
                .to_owned();
            let report = params
                .get(spec::fields::REPORT)
                .cloned()
                .unwrap_or_default();
            lifecycle::emit(&LifecycleEvent::ComponentReady {
                generation,
                name,
                report,
            });
        }
        other => tracing::debug!(message = ?other, "sidecar pipe: unhandled message"),
    }
}
