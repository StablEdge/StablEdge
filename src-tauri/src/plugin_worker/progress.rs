//! `worker.progress`（0.4.5）：Worker 在处理一次 `worker.invoke` 时发的进度通知。
//!
//! 帧格式见 `plugin/protocol/worker-v2/registry.json` 的 notifications；帧本身的校验与上限在
//! 子模块 `progress/frame.rs`（字段名与上限都从生成物 `generated_worker_protocol` 取，不另抄
//! 一份），本文件只管 scope、限频与投递。入站在
//! `global_worker/manager/rpc.rs::exchange_inner` 读到；不合法的帧一律只记 debug 日志后丢弃，
//! 不报错、不影响本次调用、不终止进程、不计崩溃预算，也不延长调用超时。
//!
//! **只发给发起这次调用的那个界面实例**：broker 在 `invoke_inner` 里用 tokio task-local
//! 把本次调用的 [`ProgressTarget`] 挂到调用 future 上（[`scoped`]），读帧处在同一个 task 里
//! `try_with` 取回，于是载荷里的 `request_id` 是 broker 的 request_id（界面的
//! `client_request_id`），而不是 rpc 层每次新生成的 JSON-RPC id。不广播、不补发。
//!
//! 嵌套的服务调用不会误发：服务进程的调用在 `GlobalWorkerManager::invoke` 里以
//! `allow_service = false` 发起，且 `caller.worker_id` 被改写成 `service:<id>`，与 scope 里
//! 的插件 Worker 身份对不上，两道判据都会把它丢掉（见 [`eligible_target`]）。

use std::cell::Cell;
use std::future::Future;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use super::types::{WorkerCaller, WorkerCallerOrigin};

mod frame;
use frame::{limits, parse_params, DropReason};

/// 每次调用最多每 100 ms 投一条；窗口内多出的丢弃并计数，下一条放行时用 debug 日志带上。
/// 不保证最后一条送达。同一进程同一时刻只有一次在途调用，所以这也是每进程的限频。
pub const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

/// 一次调用的进度上下文：broker 的 request_id 与唯一的投递目标。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgressTarget {
    pub request_id: String,
    pub plugin_id: String,
    pub worker_id: String,
    pub instance_id: String,
}

/// 只有界面实例发起的顶层插件 Worker 调用有进度接收方；Agent / Channel / Event / Trigger /
/// Host、顶栏（无 instance）与全局服务调用都没有。
pub fn for_caller(request_id: &str, caller: &WorkerCaller) -> Option<ProgressTarget> {
    if caller.origin != WorkerCallerOrigin::Surface {
        return None;
    }
    let instance_id = caller
        .workspace_instance_id
        .as_ref()
        .filter(|value| !value.is_empty())?
        .clone();
    Some(ProgressTarget {
        request_id: request_id.to_owned(),
        plugin_id: caller.plugin_id.clone(),
        worker_id: caller.worker_id.clone(),
        instance_id,
    })
}

/// 限频状态放在 scope 里：随调用创建、随调用结束丢弃，进程与全局都不留表。
#[derive(Clone, Copy, Default)]
pub struct ProgressGate {
    last_sent: Option<Instant>,
    dropped: u32,
}

impl ProgressGate {
    /// 放行时返回 `(新状态, Some(上一段窗口里丢掉并累计的条数))`；窗口内记一次丢弃、返回 `None`。
    pub fn admit(self, now: Instant) -> (Self, Option<u32>) {
        let throttled = self
            .last_sent
            .is_some_and(|last| now.saturating_duration_since(last) < PROGRESS_INTERVAL);
        if throttled {
            let next = Self {
                dropped: self.dropped.saturating_add(1),
                ..self
            };
            return (next, None);
        }
        let next = Self {
            last_sent: Some(now),
            dropped: 0,
        };
        (next, Some(self.dropped))
    }
}

#[derive(Default)]
struct Scope {
    target: Option<ProgressTarget>,
    gate: Cell<ProgressGate>,
}

tokio::task_local! {
    static SCOPE: Scope;
}

/// 把进度上下文挂到一次调用的 future 上。target 为 `None` 时也建空 scope，
/// 挡住外层（若有）的上下文漏进这次调用。
pub async fn scoped<F: Future>(target: Option<ProgressTarget>, future: F) -> F::Output {
    SCOPE
        .scope(
            Scope {
                target,
                ..Scope::default()
            },
            future,
        )
        .await
}

/// 转给主窗口的载荷（宿主事件 `plugin_worker_progress`），带目标实例 id。
#[derive(Debug, Clone, Serialize)]
pub struct WorkerProgress {
    pub request_id: String,
    pub plugin_id: String,
    pub worker_id: String,
    pub instance_id: String,
    pub progress: f64,
    pub message: Option<String>,
}

/// 给插件界面的载荷：不带插件身份与实例 id（只投本插件本实例），`message` 缺省为 `null`。
#[derive(Serialize)]
struct BridgePayload<'a> {
    request_id: &'a str,
    worker_id: &'a str,
    progress: f64,
    message: Option<&'a str>,
}

impl WorkerProgress {
    pub fn bridge_payload(&self) -> Value {
        serde_json::to_value(BridgePayload {
            request_id: &self.request_id,
            worker_id: &self.worker_id,
            progress: self.progress,
            message: self.message.as_deref(),
        })
        .unwrap_or(Value::Null)
    }
}

type Sink = Box<dyn Fn(WorkerProgress) + Send + Sync>;

static SINK: OnceLock<Sink> = OnceLock::new();

/// 应用启动时装一次出口（`state::emitter_init`）；没装（单测）时进度只被校验、不投递。
pub fn attach_sink(sink: impl Fn(WorkerProgress) + Send + Sync + 'static) {
    let _ = SINK.set(Box::new(sink));
}

/// 路由判定：只有插件 Worker 进程（`allow_service = true`）、scope 里有界面目标、
/// 且 scope 身份与本次调用的 caller 完全一致才转发。
fn eligible_target(
    target: Option<&ProgressTarget>,
    caller: &WorkerCaller,
    allow_service: bool,
) -> Result<ProgressTarget, DropReason> {
    if !allow_service {
        return Err(DropReason::ServiceProcess);
    }
    let target = target.ok_or(DropReason::NoSurfaceTarget)?;
    if target.plugin_id != caller.plugin_id || target.worker_id != caller.worker_id {
        return Err(DropReason::IdentityMismatch);
    }
    Ok(target.clone())
}

fn forward(
    line: &[u8],
    value: &Value,
    request_id: &str,
    context: Option<(&WorkerCaller, bool)>,
) -> Result<Option<(WorkerProgress, u32)>, DropReason> {
    let limits = limits().ok_or(DropReason::LimitsUnavailable)?;
    if line.len() > limits.frame_bytes {
        return Err(DropReason::FrameTooLarge);
    }
    let (caller, allow_service) = context.ok_or(DropReason::NoHostContext)?;
    SCOPE
        .try_with(|scope| {
            let target = eligible_target(scope.target.as_ref(), caller, allow_service)?;
            let parsed = parse_params(value.get("params"), request_id, limits)?;
            let (next, admitted) = scope.gate.get().admit(Instant::now());
            scope.gate.set(next);
            let Some(dropped) = admitted else {
                return Ok(None);
            };
            let progress = WorkerProgress {
                request_id: target.request_id,
                plugin_id: target.plugin_id,
                worker_id: target.worker_id,
                instance_id: target.instance_id,
                progress: parsed.progress,
                message: parsed.message,
            };
            Ok(Some((progress, dropped)))
        })
        .map_err(|_| DropReason::NoScope)?
}

/// 入站 `worker.progress` 通知的唯一入口（`exchange_inner` 在确认帧带 `method` 后调用）。
/// 任何不合法、不可路由或被限频的帧都只记 debug 日志，绝不带 message 正文。
pub fn on_notification(
    line: &[u8],
    value: &Value,
    request_id: &str,
    context: Option<(&WorkerCaller, bool)>,
) {
    match forward(line, value, request_id, context) {
        Ok(Some((progress, dropped))) => {
            if dropped > 0 {
                tracing::debug!(dropped, "worker progress forwarded after throttled frames");
            }
            if let Some(sink) = SINK.get() {
                sink(progress);
            }
        }
        Ok(None) => {}
        Err(reason) => {
            tracing::debug!(
                reason = reason.as_str(),
                "discarding worker progress notification"
            );
        }
    }
}

#[cfg(test)]
#[path = "progress_tests.rs"]
mod tests;
