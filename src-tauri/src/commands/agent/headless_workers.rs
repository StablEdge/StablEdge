//! 无界面轮次的子代理 / 办公室成员帧落段：`worker_spawned`、`worker_done` 聚成本轮一段 `worker_group`，
//! 形状与图形版 `streamHandlers/streamWorkers.ts` 逐字段一致（`metadata.workerGroup{workers, allDone}`、
//! `metadata.agentName`），这样终端或渠道跑过的一轮在图形版里照样有子代理卡片和成员结论。
//!
//! 只认这两帧：`worker_state` / `worker_todo_update` 是运行中的界面细节，图形版重开对话时也不靠它们；
//! 用户在子代理标签页里续聊（`source: "user"`）的一轮不进主对话，同前端。无界面一轮只有一个回合，
//! 所以「本回合的卡片」就是本轮唯一的 `worker_group` 段。

use serde_json::{json, Map, Value};

use super::headless_transcript::TurnTranscript;
use crate::commands::storage::channel_threads::TurnSegment;

/// 段类型（前端 `segType: "worker_group"`）。
pub(crate) const SEG_WORKER_GROUP: &str = "worker_group";
const FRAME_SPAWNED: &str = "worker_spawned";
const FRAME_DONE: &str = "worker_done";
/// `metadata` 的键。
pub(crate) const META_WORKER_GROUP: &str = "workerGroup";
pub(crate) const META_AGENT_NAME: &str = "agentName";
const KEY_WORKERS: &str = "workers";
const KEY_ALL_DONE: &str = "allDone";
const KEY_ID: &str = "id";
const KEY_STATUS: &str = "status";
const KEY_MODEL_KEY: &str = "modelKey";
/// 续聊轮次的来源（前端 `SUBAGENT_SOURCE_USER`）。
const SOURCE_USER: &str = "user";
/// 子代理档位（前端 `SUBAGENT_TIERS`），认不出的不记。
const TIERS: [&str; 3] = ["fast", "standard", "deep"];
/// 派出时的对话阶段（前端 `WORKER_PHASE_RUNNING`）；结束时改成 `ended`（挂起的 `idle` 不降级）。
const PHASE_RUNNING: &str = "running";
const PHASE_IDLE: &str = "idle";
const PHASE_ENDED: &str = "ended";
/// 成员状态（前端 `WorkerInfo.status`）。
const STATUS_RUNNING: &str = "running";
const STATUS_DONE: &str = "done";
const STATUS_ERROR: &str = "error";
const STATUS_CANCELLED: &str = "cancelled";

fn text<'a>(event: &'a Value, key: &str) -> &'a str {
    event.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn flag(event: &Value, key: &str) -> bool {
    event.get(key).and_then(Value::as_bool) == Some(true)
}

/// `worker_*` 帧落进本轮的 `worker_group` 段；是这两帧返回 `true`（调用方不再往下认）。
pub(crate) fn absorb(transcript: &mut TurnTranscript, event: &Value) -> bool {
    match text(event, "type") {
        FRAME_SPAWNED => {
            if text(event, "source") != SOURCE_USER {
                spawned(transcript, event);
            }
            true
        }
        FRAME_DONE => {
            done(transcript, event);
            true
        }
        _ => false,
    }
}

/// 派出时的一行（字段名同前端 `WorkerInfo`；空串照记，同前端 `|| ""`）。
fn worker_entry(event: &Value) -> Map<String, Value> {
    let mut worker = Map::new();
    for (key, field) in [
        (KEY_ID, "worker_id"),
        ("title", "title"),
        ("task", "task"),
        (KEY_MODEL_KEY, "model_key"),
        ("instanceId", "instance_id"),
        ("instanceThreadId", "instance_thread_id"),
        ("parentThreadId", "parent_thread_id"),
        ("capability", "capability"),
    ] {
        worker.insert(key.to_owned(), Value::from(text(event, field)));
    }
    let tier = text(event, "tier");
    if TIERS.contains(&tier) {
        worker.insert("tier".to_owned(), Value::from(tier));
    }
    worker.insert(
        "contextFork".to_owned(),
        Value::from(flag(event, "context_fork")),
    );
    if !text(event, "branch").is_empty() {
        worker.insert("branch".to_owned(), Value::from(text(event, "branch")));
    }
    worker.insert(KEY_STATUS.to_owned(), Value::from(STATUS_RUNNING));
    worker.insert("phase".to_owned(), Value::from(PHASE_RUNNING));
    for key in ["steerable", "dialog", "interactive"] {
        worker.insert(key.to_owned(), Value::from(flag(event, key)));
    }
    worker
}

fn workers_mut(segment: &mut TurnSegment) -> Option<&mut Vec<Value>> {
    segment
        .metadata
        .as_mut()?
        .get_mut(META_WORKER_GROUP)?
        .get_mut(KEY_WORKERS)?
        .as_array_mut()
}

fn group_index(transcript: &mut TurnTranscript) -> Option<usize> {
    transcript
        .edit_segments()
        .iter()
        .position(|segment| segment.seg_type == SEG_WORKER_GROUP)
}

fn spawned(transcript: &mut TurnTranscript, event: &Value) {
    let entry = worker_entry(event);
    let Some(index) = group_index(transcript) else {
        let mut segment = TurnSegment::text(SEG_WORKER_GROUP, String::new());
        segment.metadata = Some(json!({
            META_WORKER_GROUP: { KEY_WORKERS: [Value::Object(entry)], KEY_ALL_DONE: false },
            META_AGENT_NAME: text(event, "agent_name"),
        }));
        transcript.push_segment(segment);
        return;
    };
    let segment = &mut transcript.edit_segments()[index];
    let Some(workers) = workers_mut(segment) else {
        return;
    };
    let id = text(event, "worker_id");
    match workers.iter_mut().find(|w| w[KEY_ID].as_str() == Some(id)) {
        // 重派：原地改成运行中，空字段不覆盖已有的（同前端 `|| w.x`）。
        Some(Value::Object(existing)) => {
            for (key, value) in entry {
                let keep = value.as_str() == Some("") && existing.contains_key(&key);
                if !keep {
                    existing.insert(key, value);
                }
            }
        }
        _ => workers.push(Value::Object(entry)),
    }
}

fn done(transcript: &mut TurnTranscript, event: &Value) {
    let Some(index) = group_index(transcript) else {
        tracing::warn!(
            "headless worker_done 找不到卡片：worker={}",
            text(event, "worker_id")
        );
        return;
    };
    let segment = &mut transcript.edit_segments()[index];
    let Some(workers) = workers_mut(segment) else {
        return;
    };
    let id = text(event, "worker_id");
    let status = if flag(event, "cancelled") {
        STATUS_CANCELLED
    } else if event.get("success").and_then(Value::as_bool) == Some(false) {
        STATUS_ERROR
    } else {
        STATUS_DONE
    };
    if let Some(Value::Object(worker)) = workers.iter_mut().find(|w| w[KEY_ID].as_str() == Some(id))
    {
        worker.insert(KEY_STATUS.to_owned(), Value::from(status));
        worker.insert("answer".to_owned(), Value::from(text(event, "answer")));
        let model_key = text(event, "model_key");
        if !model_key.is_empty() {
            worker.insert(KEY_MODEL_KEY.to_owned(), Value::from(model_key));
        }
        let phase = worker.get("phase").and_then(Value::as_str);
        if phase.is_some_and(|phase| phase != PHASE_IDLE) {
            worker.insert("phase".to_owned(), Value::from(PHASE_ENDED));
        }
        worker.remove("question");
        if flag(event, "asks_lead") {
            worker.insert("asksLead".to_owned(), Value::from(true));
        }
    }
    let all_done = workers
        .iter()
        .all(|w| w[KEY_STATUS].as_str() != Some(STATUS_RUNNING));
    if let Some(group) = segment
        .metadata
        .as_mut()
        .and_then(|meta| meta.get_mut(META_WORKER_GROUP))
    {
        group[KEY_ALL_DONE] = Value::from(all_done);
    }
}

#[cfg(test)]
#[path = "headless_workers_tests.rs"]
mod tests;
