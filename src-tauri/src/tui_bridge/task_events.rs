//! 任务中心推给终端的三种事件：`task.run_changed`（运行记录落盘，`core_runs::save_run` 调）、
//! `task.node_progress`（`task.run` 起的运行的节点回调）、`task.notify`（宿主任务引擎的 notify 节点调）。
//!
//! 都是广播、尽力而为：没有终端连着时丢掉。事件名、字段名在 `protocol::task`。

use serde_json::{json, Value};

use super::broadcast;
use super::protocol::task::{events, fields};
use super::text;
use crate::commands::task_storage::types::{TaskNodeRun, TaskRunRecord};
use crate::host::attention::TITLE_TASK_UNTITLED;
use crate::task_engine::executor::NodeHook;

/// 枚举的 serde 值（`TaskRunStatus` / `TaskTrigger` 都是小写串）；序列化不出来时 `null`。
pub(super) fn wire_value<T: serde::Serialize>(value: T) -> Value {
    serde_json::to_value(value).unwrap_or_default()
}

/// 一条运行记录落盘后广播 `task.run_changed`；返回收到的连接数。
pub(crate) fn notify_task_run_changed(record: &TaskRunRecord) -> usize {
    broadcast::publish(
        events::TASK_RUN_CHANGED,
        json!({
            fields::TASK_ID: record.task_id,
            fields::RUN_ID: record.run_id,
            fields::STATUS: wire_value(record.status),
            fields::TRIGGER: wire_value(record.trigger),
        }),
    )
}

fn node_progress(task_id: &str, run_id: &str, step: &TaskNodeRun) -> Value {
    json!({
        fields::TASK_ID: task_id,
        fields::RUN_ID: run_id,
        fields::NODE_ID: step.node_id,
        fields::NODE_TYPE: step.node_type,
        fields::STATUS: wire_value(step.status),
        fields::SEQ: step.seq,
    })
}

/// `task.run` 交给引擎的节点回调：每次节点状态变化广播一条 `task.node_progress`。
pub(super) fn progress_hook(task_id: &str, run_id: &str) -> NodeHook {
    let (task_id, run_id) = (task_id.to_string(), run_id.to_string());
    Box::new(move |step: &TaskNodeRun| {
        broadcast::publish(
            events::TASK_NODE_PROGRESS,
            node_progress(&task_id, &run_id, step),
        );
    })
}

/// notify 节点发通知时广播 `task.notify`（标题为空换成按宿主语言渲染的「任务」）；返回收到的连接数。
pub(crate) fn notify_task_notify(task_id: &str, run_id: &str, title: &str, body: &str) -> usize {
    let title = match title.trim() {
        "" => text::render(TITLE_TASK_UNTITLED, &[]),
        trimmed => trimmed.to_string(),
    };
    broadcast::publish(
        events::TASK_NOTIFY,
        json!({
            fields::TASK_ID: task_id,
            fields::RUN_ID: run_id,
            fields::TITLE: title,
            fields::BODY: body,
        }),
    )
}

#[cfg(test)]
#[path = "task_events_tests.rs"]
mod tests;
