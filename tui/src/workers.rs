//! 子代理卡片：流式 `worker_*` 帧的显示名，历史里 `worker_group` 段回放成同样的帧（交给
//! `Transcript::apply`）。两种形态都编；团队版办公室成员也走这里，成员专有的说明行（要负责人定夺、
//! 没做完）在 `team::feed`，经 [`crate::team_gate`] 取。旧库里没有这种段的对话照常显示。

use serde_json::{json, Value};

use crate::app::App;
use crate::protocol::frames;

/// 历史段类型（宿主 `threads.messages` 的 `seg_type`）与段上带的卡片字段：
/// `{workers: [{id, title, task, status, answer?, instanceId, asksLead?}], allDone}`。
pub const SEG_WORKER_GROUP: &str = "worker_group";
pub const FIELD_WORKER_GROUP: &str = "worker_group";

/// 卡片里的状态（宿主 `headless_workers`、前端 `WorkerInfo.status`）。
const STATUS_RUNNING: &str = "running";
const STATUS_DONE: &str = "done";
const STATUS_CANCELLED: &str = "cancelled";

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 帧的显示名：`agent_name`（办公室成员是角色名），老帧回落 `name`。
pub fn worker_name(frame: &Value) -> String {
    match text(frame, "agent_name") {
        "" => text(frame, "name").to_owned(),
        name => name.to_owned(),
    }
}

/// 一段 `worker_group` 回放用的帧，按先后：每个造一帧 `worker_spawned`，结束了的再造一帧 `worker_done`。
pub fn worker_frames(segment: &Value) -> Vec<Value> {
    let empty = Vec::new();
    let workers = segment[FIELD_WORKER_GROUP]["workers"]
        .as_array()
        .unwrap_or(&empty);
    let mut out = Vec::new();
    for worker in workers {
        let id = text(worker, "id");
        if id.is_empty() {
            continue;
        }
        let instance_id = text(worker, "instanceId");
        out.push(json!({
            "type": frames::WORKER_SPAWNED,
            "worker_id": id,
            "agent_name": text(worker, "title"),
            "task": text(worker, "task"),
            "instance_id": instance_id,
        }));
        let status = text(worker, "status");
        if status == STATUS_RUNNING || status.is_empty() {
            continue;
        }
        out.push(json!({
            "type": frames::WORKER_DONE,
            "worker_id": id,
            "agent_name": text(worker, "title"),
            "instance_id": instance_id,
            "success": status == STATUS_DONE,
            "cancelled": status == STATUS_CANCELLED,
            "answer": text(worker, "answer"),
            "asks_lead": worker.get("asksLead").and_then(Value::as_bool) == Some(true),
        }));
    }
    out
}

impl App {
    /// 历史段 `worker_group`（`app::screens::replay_segment` 调）。
    pub(crate) fn replay_workers(&mut self, segment: &Value) {
        for frame in worker_frames(segment) {
            self.transcript.apply(&frame);
        }
    }
}

#[cfg(test)]
#[path = "workers_tests.rs"]
mod tests;
