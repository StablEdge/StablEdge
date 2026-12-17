//! 以 `origin = host` 调插件 Worker 的 `control.*` 方法。
//!
//! 只发给仍在运行的 Worker（[`HostWorkerBroker::invoke_if_running`]），超时
//! [`CONTROL_TIMEOUT_MS`]，失败不重试。`control.turn_end` 只发给在 manifest
//! `host_only_methods` 里声明了它的插件；等 Worker 槽位锁最多
//! [`super::TURN_END_LOCK_TIMEOUT`]，超时放弃本次通知并打 warn，不重试。

use std::sync::Arc;

use serde_json::{json, Value};

use super::turns::{TurnEndReason, TurnWorker};
use super::{CONTROL_TIMEOUT_MS, METHOD_TURN_END};
use crate::plugin_worker::codes::PLUGIN_WORKER_SLOT_BUSY;
use crate::plugin_worker::types::{
    WorkerCaller, WorkerCallerOrigin, WorkerExecutionPolicy, WorkerInvokeRequest,
};
use crate::plugin_worker::HostWorkerBroker;
use crate::storage::db::user_schema::open_user_db;

/// 宿主调用的审计标签前缀（`worker_instance_id`）。
const HOST_INSTANCE_PREFIX: &str = "host-control";
/// manifest 里 Worker 的宿主专用方法字段。
const HOST_ONLY_METHODS_FIELD: &str = "host_only_methods";

/// 宿主身份的调用目标。
pub struct HostTarget<'a> {
    pub plugin_id: &'a str,
    pub plugin_version: &'a str,
    pub worker_id: &'a str,
    pub policy: WorkerExecutionPolicy,
    pub thread_id: Option<&'a str>,
    pub stream_id: Option<&'a str>,
}

pub fn host_request(target: &HostTarget<'_>, method: &str, input: &Value) -> WorkerInvokeRequest {
    WorkerInvokeRequest {
        client_request_id: None,
        caller: WorkerCaller {
            plugin_id: target.plugin_id.to_owned(),
            plugin_version: target.plugin_version.to_owned(),
            worker_id: target.worker_id.to_owned(),
            worker_instance_id: format!("{HOST_INSTANCE_PREFIX}:{}", target.worker_id),
            workspace_id: None,
            workspace_instance_id: None,
            snapshot_version: None,
            skill_name: None,
            thread_id: target.thread_id.map(str::to_owned),
            stream_id: target.stream_id.map(str::to_owned),
            user_id: None,
            origin: WorkerCallerOrigin::Host,
        },
        service_id: None,
        method: method.to_owned(),
        params_json: input.to_string(),
        policy: target.policy,
        timeout_ms: Some(CONTROL_TIMEOUT_MS),
    }
}

/// 以宿主身份调一次，只在 Worker 已运行时发；返回插件的 `output`。
pub async fn invoke_host(
    broker: &HostWorkerBroker,
    target: &HostTarget<'_>,
    method: &str,
    input: &Value,
) -> Result<Value, String> {
    let result = broker
        .invoke_if_running(host_request(target, method, input))
        .await?;
    serde_json::from_str(&result.result_json).map_err(|_| "PLUGIN_WORKER_INVALID_RESPONSE".into())
}

/// 该插件的这个 Worker 是否在 manifest 里声明了宿主专用方法 `method`。
pub fn declares_host_only(broker: &HostWorkerBroker, worker: &TurnWorker, method: &str) -> bool {
    let Ok(conn) = open_user_db(&broker.user_root()) else {
        return false;
    };
    let raw: Option<String> = conn
        .query_row(
            "SELECT manifest_json FROM plugin_registry
             WHERE plugin_id=?1 AND version=?2 AND status='enabled'",
            rusqlite::params![worker.plugin_id, worker.plugin_version],
            |row| row.get(0),
        )
        .ok();
    // 与 broker 声明校验同一口径：按 JSON 读 `workers[].host_only_methods`。
    raw.and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|manifest| {
            manifest
                .get("workers")?
                .as_array()?
                .iter()
                .find(|item| {
                    item.get("id").and_then(Value::as_str) == Some(worker.worker_id.as_str())
                })
                .cloned()
        })
        .is_some_and(|item| {
            item.get(HOST_ONLY_METHODS_FIELD)
                .and_then(Value::as_array)
                .is_some_and(|methods| methods.iter().any(|entry| entry.as_str() == Some(method)))
        })
}

/// 轮次结束：取出本轮调用过的 Worker，异步逐个发 `control.turn_end`，不阻塞调用方。
/// 同一轮的登记只能取一次，所以正常收尾与 Drop 兜底不会重复发。
pub fn spawn_turn_end(
    broker: Arc<HostWorkerBroker>,
    thread_id: String,
    stream_id: String,
    reason: TurnEndReason,
) {
    let workers = broker.control().turns.take(&thread_id, &stream_id);
    if workers.is_empty() {
        return;
    }
    crate::runtime::spawn_background(async move {
        send_turn_end(&broker, &thread_id, &stream_id, reason, workers).await;
    });
}

pub(super) async fn send_turn_end(
    broker: &HostWorkerBroker,
    thread_id: &str,
    stream_id: &str,
    reason: TurnEndReason,
    workers: Vec<TurnWorker>,
) {
    let input = json!({ "reason": reason.as_str() });
    for worker in workers
        .iter()
        .filter(|worker| declares_host_only(broker, worker, METHOD_TURN_END))
    {
        let target = HostTarget {
            plugin_id: &worker.plugin_id,
            plugin_version: &worker.plugin_version,
            worker_id: &worker.worker_id,
            policy: worker.policy,
            thread_id: Some(thread_id),
            stream_id: Some(stream_id),
        };
        let Err(error) = invoke_host(broker, &target, METHOD_TURN_END, &input).await else {
            continue;
        };
        if error == PLUGIN_WORKER_SLOT_BUSY {
            // 另一个调用（如挂起等「继续」）占着槽位：放弃本次通知，只记标识不记正文。
            tracing::warn!(
                plugin_id = %worker.plugin_id,
                thread_id = %thread_id,
                "control.turn_end dropped: worker slot busy"
            );
        } else {
            tracing::debug!(
                plugin_id = %worker.plugin_id,
                worker_id = %worker.worker_id,
                %error,
                "control.turn_end not delivered"
            );
        }
    }
}
