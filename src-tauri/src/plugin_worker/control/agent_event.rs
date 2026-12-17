//! Agent 事件推给插件 Worker（插件平台 7c-3，宿主专用方法 `control.agent_event`）。
//!
//! 收件的 Worker：插件已启用、Worker 在 manifest `host_only_methods` 里声明了
//! [`METHOD_AGENT_EVENT`]、并在 Worker 授权页获授 `agent.events`。只发给已经在运行的进程
//! （[`invoke_host`]，不拉起），超时 [`super::CONTROL_TIMEOUT_MS`]，不重试、不持久化；Worker
//! 正忙（槽位锁被占）时直接丢弃。每个 Worker 按 [`super::agent_event_throttle`] 节流，丢弃数随
//! 下一条放行的事件以 `dropped_count` 报出。需要可靠投递的场景用 `events.connect`。
//!
//! 输入 `{ event, thread_id, stream_id, at, data, dropped_count }`，`data` 只有摘要（动作名、
//! request_id、是否生效、错误码等），不含对话正文、动作参数或截图内容。

use std::sync::Arc;
use std::time::Instant;

use serde_json::{json, Value};

use super::notify::{invoke_host, HostTarget};
use super::METHOD_AGENT_EVENT;
use crate::plugin::host_permissions::PERMISSION_AGENT_EVENTS;
use crate::plugin_worker::codes::PLUGIN_WORKER_SLOT_BUSY;
use crate::plugin_worker::types::WorkerExecutionPolicy;
use crate::plugin_worker::HostWorkerBroker;
use crate::storage::db::user_schema::open_user_db;

/// 动作名等插件给的字段写进事件前的长度上限（字符）。
const MAX_EVENT_TEXT_CHARS: usize = 128;
/// `capture_result` 未成功时的 `data.reason`：截图提供方没有在时限内写出图片。
pub const CAPTURE_TIMED_OUT: &str = "timed_out";
/// `turn_started` 的 `data.binding_kind`。只对带了界面绑定的插件发，目前固定为此值；保留字段是为了
/// 以后扩大范围时事件结构不变。
const BINDING_SURFACE: &str = "surface";
/// manifest 里 Worker 条目的字段名与取值（与 `plugin::manifest::types` 的 serde 名一致）。
const WORKERS_FIELD: &str = "workers";
const ID_FIELD: &str = "id";
const HOST_ONLY_METHODS_FIELD: &str = "host_only_methods";
const ISOLATION_FIELD: &str = "isolation";
const ISOLATION_DEV_UNRESTRICTED: &str = "dev_unrestricted";
const EXECUTION_POLICY_FIELD: &str = "execution_policy";
const EXECUTION_POLICY_TRUSTED: &str = "trusted";

/// 推给 Worker 的事件种类（`event` 字段）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentEventKind {
    /// 本轮对话绑定了该插件的界面，Agent 开始处理。
    TurnStarted,
    /// Agent 对该插件调 `invoke_action` 的结果。
    ActionResult,
    /// Agent 对该插件调 `capture_view` 的结果。
    CaptureResult,
}

impl AgentEventKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TurnStarted => "turn_started",
            Self::ActionResult => "action_result",
            Self::CaptureResult => "capture_result",
        }
    }
}

pub struct AgentEvent {
    pub kind: AgentEventKind,
    pub thread_id: Option<String>,
    pub stream_id: Option<String>,
    pub data: Value,
}

/// 收件 Worker（插件当前启用的版本）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentEventTarget {
    pub plugin_version: String,
    pub worker_id: String,
    pub policy: WorkerExecutionPolicy,
}

/// 插件给的文本截到 [`MAX_EVENT_TEXT_CHARS`]。
pub fn clip_event_text(text: &str) -> String {
    text.chars().take(MAX_EVENT_TEXT_CHARS).collect()
}

/// 异步推送，不阻塞调用方。
pub fn spawn_agent_event(broker: Arc<HostWorkerBroker>, plugin_id: String, event: AgentEvent) {
    crate::runtime::spawn_background(async move {
        send_agent_event(&broker, &plugin_id, &event).await;
    });
}

/// 本轮带了界面绑定的插件各推一条 `turn_started`；`plugins` 由调用方筛好并去重。
pub fn spawn_turn_started(
    broker: Arc<HostWorkerBroker>,
    thread_id: &str,
    stream_id: &str,
    plugins: Vec<String>,
) {
    if plugins.is_empty() {
        return;
    }
    let (thread_id, stream_id) = (thread_id.to_owned(), stream_id.to_owned());
    crate::runtime::spawn_background(async move {
        for plugin_id in plugins {
            let event = AgentEvent {
                kind: AgentEventKind::TurnStarted,
                thread_id: Some(thread_id.clone()),
                stream_id: Some(stream_id.clone()),
                data: json!({ "binding_kind": BINDING_SURFACE }),
            };
            send_agent_event(&broker, &plugin_id, &event).await;
        }
    });
}

pub async fn send_agent_event(broker: &HostWorkerBroker, plugin_id: &str, event: &AgentEvent) {
    for target in agent_event_targets(broker, plugin_id) {
        let throttle = &broker.control().agent_events;
        let Some(dropped) = throttle.admit(plugin_id, &target.worker_id, Instant::now()) else {
            continue;
        };
        let input = json!({
            "event": event.kind.as_str(),
            "thread_id": event.thread_id,
            "stream_id": event.stream_id,
            "at": chrono::Utc::now().timestamp(),
            "data": event.data,
            "dropped_count": dropped,
        });
        let host = HostTarget {
            plugin_id,
            plugin_version: &target.plugin_version,
            worker_id: &target.worker_id,
            policy: target.policy,
            thread_id: event.thread_id.as_deref(),
            stream_id: event.stream_id.as_deref(),
        };
        let Err(error) = invoke_host(broker, &host, METHOD_AGENT_EVENT, &input).await else {
            continue;
        };
        if error == PLUGIN_WORKER_SLOT_BUSY {
            throttle.record_drop(plugin_id, &target.worker_id);
        }
        tracing::debug!(
            plugin_id = %plugin_id,
            worker_id = %target.worker_id,
            event = event.kind.as_str(),
            %error,
            "control.agent_event not delivered"
        );
    }
}

/// 插件已启用版本里声明了 `control.agent_event` 且获授 `agent.events` 的 Worker。读不到注册表、
/// 清单解析失败时一律没有收件人（fail closed）。与 [`super::notify::declares_host_only`]
/// 同一口径：按 JSON 读 `workers[]`，不要求整份清单能反序列化。
pub fn agent_event_targets(broker: &HostWorkerBroker, plugin_id: &str) -> Vec<AgentEventTarget> {
    let Ok(conn) = open_user_db(&broker.user_root()) else {
        return Vec::new();
    };
    let row = conn
        .query_row(
            "SELECT version, manifest_json FROM plugin_registry
             WHERE plugin_id=?1 AND status='enabled'",
            [plugin_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .ok();
    let Some((plugin_version, raw)) = row else {
        return Vec::new();
    };
    let Ok(manifest) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let workers = manifest.get(WORKERS_FIELD).and_then(Value::as_array);
    workers
        .into_iter()
        .flatten()
        .filter(|worker| declares_agent_event(worker))
        .filter_map(|worker| {
            worker
                .get(ID_FIELD)
                .and_then(Value::as_str)
                .map(|id| (worker, id))
        })
        .filter(|(_, worker_id)| events_granted(&conn, plugin_id, worker_id))
        .map(|(worker, worker_id)| AgentEventTarget {
            plugin_version: plugin_version.clone(),
            worker_id: worker_id.to_owned(),
            policy: manifest_policy(worker),
        })
        .collect()
}

fn declares_agent_event(worker: &Value) -> bool {
    worker
        .get(HOST_ONLY_METHODS_FIELD)
        .and_then(Value::as_array)
        .is_some_and(|methods| {
            methods
                .iter()
                .any(|entry| entry.as_str() == Some(METHOD_AGENT_EVENT))
        })
}

/// 与 [`crate::plugin_worker::policy::worker_execution_policy`] 同一推导：`dev_unrestricted`
/// 优先，其次 `execution_policy: "trusted"`，其余一律 `sandbox`。
fn manifest_policy(worker: &Value) -> WorkerExecutionPolicy {
    let field = |name: &str| worker.get(name).and_then(Value::as_str);
    if field(ISOLATION_FIELD) == Some(ISOLATION_DEV_UNRESTRICTED) {
        WorkerExecutionPolicy::Unrestricted
    } else if field(EXECUTION_POLICY_FIELD) == Some(EXECUTION_POLICY_TRUSTED) {
        WorkerExecutionPolicy::Trusted
    } else {
        WorkerExecutionPolicy::Sandbox
    }
}

/// 与 Worker 宿主调用判授权同一处（含 Q-169：7c 之前授予的不算）；读库失败按未授权处理。
fn events_granted(conn: &rusqlite::Connection, plugin_id: &str, worker_id: &str) -> bool {
    crate::plugin_worker::agent_grant_epoch::worker_permission_in_effect(
        conn,
        plugin_id,
        worker_id,
        PERMISSION_AGENT_EVENTS,
    )
    .unwrap_or(false)
}

#[cfg(test)]
#[path = "agent_event_tests.rs"]
mod tests;
