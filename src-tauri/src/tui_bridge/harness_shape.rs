//! `harness.active` / `harness.abandon` 的整形（纯函数，不碰网络和库）。
//!
//! 权威状态在 sidecar：`GET /api/v1/agent/harness/active/{thread_id}`、`POST /api/v1/agent/harness/abandon`
//! 回的都是 `public_snapshot`（`python/app/agent/context/harness_store.py`）——只有 id、修订号、生命周期和
//! 当前步骤的下标 / id / 状态，没有方案标题和步骤表。标题和步骤从对话里落盘的方案段取
//! （`segType == "plan"`、`metadata.plan.plan_id` 对得上，同图形版 `patchHarnessProjection` 认段的口径）。
//! 「暂停 / 中断」的合并照图形版 `streamHandlers/harnessStop.ts::mergeStopKind`。

use serde_json::{json, Value};

/// sidecar 路由（同图形版 `sendControlActions.ts`、`threadActionSupport.ts`）。
pub(super) mod sidecar_paths {
    /// 后面直接拼对话 id（宿主已校验只含字母数字、`-`、`_`）。
    pub const ACTIVE_PREFIX: &str = "/api/v1/agent/harness/active/";
    pub const ABANDON: &str = "/api/v1/agent/harness/abandon";
}

/// HTTP 状态：放弃时修订号过期（sidecar `HarnessRevisionConflict`）、找不到这份方案。
const STATUS_CONFLICT: u16 = 409;
const STATUS_NOT_FOUND: u16 = 404;
/// 前端段类型：方案卡。
const SEG_PLAN: &str = "plan";
/// sidecar 生命周期：只有 `active` 能续跑 / 放弃。
const LIFECYCLE_ACTIVE: &str = "active";
/// 图形版 `HARNESS_STOP_KIND.INTERRUPTED`。
const STOP_INTERRUPTED: &str = "interrupted";

/// 一次 sidecar 调用的结果。
#[derive(Debug, Clone, PartialEq)]
pub(super) enum SidecarReply {
    /// 2xx 且信封 `success == true`：`data`（可能是 `null`）。
    Data(Value),
    /// 409：修订号过期（另一端先改了这份方案）。
    Stale,
    /// 404：sidecar 里没有这份方案。
    NotFound,
    /// 其他失败：HTTP 状态码。
    Failed(u16),
}

/// 按状态码和信封 `{success, data}` 归类。
pub(super) fn classify(status: u16, body: &str) -> SidecarReply {
    match status {
        STATUS_CONFLICT => return SidecarReply::Stale,
        STATUS_NOT_FOUND => return SidecarReply::NotFound,
        200..=299 => {}
        other => return SidecarReply::Failed(other),
    }
    let Ok(envelope) = serde_json::from_str::<Value>(body) else {
        return SidecarReply::Failed(status);
    };
    if envelope.get("success").and_then(Value::as_bool) != Some(true) {
        return SidecarReply::Failed(status);
    }
    SidecarReply::Data(envelope.get("data").cloned().unwrap_or(Value::Null))
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 对话里最后一个属于 `plan_id` 的方案（`metadata.plan`）。
pub(super) fn stored_plan<'a>(segments: &'a [Value], plan_id: &str) -> Option<&'a Value> {
    if plan_id.is_empty() {
        return None;
    }
    segments.iter().rev().find_map(|segment| {
        if text(segment, "segType") != SEG_PLAN {
            return None;
        }
        let plan = segment.get("metadata")?.get("plan")?;
        (text(plan, "plan_id") == plan_id).then_some(plan)
    })
}

/// 落盘的中断信号（同 `mergeStopKind`）：上一轮记成了「中断」，或 `interrupted` 还是 false
/// （发送时清掉、流收尾才置回，没置回说明那一轮没走到收尾）。拿不到信号按暂停。
fn stored_interrupted(stored: Option<&Value>) -> bool {
    let Some(resume) = stored.and_then(|plan| plan.get("harnessResume")) else {
        return false;
    };
    resume.get("interrupted").and_then(Value::as_bool) == Some(false)
        || text(resume, "stopKind") == STOP_INTERRUPTED
}

/// 方案步骤：`[{id, content, status}]`。
fn steps(stored: Option<&Value>) -> Value {
    let todos = stored
        .and_then(|plan| plan.get("todos"))
        .and_then(Value::as_array);
    let items: Vec<Value> = todos
        .into_iter()
        .flatten()
        .map(|todo| {
            json!({
                "id": text(todo, "id"),
                "content": text(todo, "content"),
                "status": text(todo, "status"),
            })
        })
        .collect();
    Value::from(items)
}

/// 当前步骤的执行子任务：`[{id, content, active_form, status}]`。
fn sub_steps(snapshot: &Value) -> Value {
    let items: Vec<Value> = snapshot
        .get("current_execution_todos")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|todo| {
            json!({
                "id": text(todo, "id"),
                "content": text(todo, "content"),
                "active_form": text(todo, "activeForm"),
                "status": text(todo, "status"),
            })
        })
        .collect();
    Value::from(items)
}

/// sidecar 快照（`null` 或缺 id / 修订号时为 `None`）+ 落盘方案 → 终端看的形状（字段见 docs/桥协议.md）。
pub(super) fn project(snapshot: &Value, stored: Option<&Value>) -> Option<Value> {
    let id = snapshot
        .get("plan_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?;
    let revision = snapshot.get("revision").and_then(Value::as_u64)?;
    let lifecycle = match text(snapshot, "lifecycle") {
        "" => LIFECYCLE_ACTIVE,
        other => other,
    };
    let resumable = lifecycle == LIFECYCLE_ACTIVE
        && snapshot.get("resumable").and_then(Value::as_bool) != Some(false);
    Some(json!({
        "harness_id": id,
        "revision": revision,
        "lifecycle": lifecycle,
        "resumable": resumable,
        "interrupted": stored_interrupted(stored),
        "title": stored.map(|plan| text(plan, "title")).unwrap_or_default(),
        "current_step_index": snapshot.get("current_todo_index").and_then(Value::as_u64).unwrap_or(0),
        "current_step_id": text(snapshot, "current_todo_id"),
        "current_step_status": text(snapshot, "current_todo_status"),
        "steps": steps(stored),
        "sub_steps": sub_steps(snapshot),
        "updated_at": snapshot.get("updated_at").cloned().unwrap_or(Value::Null),
    }))
}

/// `harness.abandon` 发给 sidecar 的请求体（同图形版 `postHarnessAbandon`）。
pub(super) fn abandon_body(thread_id: &str, harness_id: &str, revision: u64) -> String {
    json!({ "thread_id": thread_id, "plan_id": harness_id, "revision": revision }).to_string()
}

#[cfg(test)]
#[path = "harness_tests.rs"]
mod tests;
