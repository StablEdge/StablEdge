//! 方案模式帧在无窗口轮次里的落段：方案卡（`plan`）、待办清单（`todo_list`）、Complex 总结
//! （`harness_summary`）。
//!
//! 无窗口轮次（TUI 桥、渠道）没有前端流处理器替它把这些帧写成段，不落的话图形版打开同一条
//! 对话只剩一问一答，看不到方案卡、待办和总结。口径逐条对照前端：
//! - `plan_done` → 追加方案段（`streamPlan.ts::handlePlanDone`）；带 `supersedes` 时把旧卡置
//!   `superseded`（本轮内在这里改，别的轮次见 [`cross_turn_marks`]）。
//! - `plan_execute_started` → 追加一份 `executing` 副本，`metadata.planExecutionId` 记方案 id。
//! - `todo_delta` → 按 todo id 并进方案卡的 `todos`，没有就追加（`applyTodoDelta`）。
//! - `todo_update` → 本轮唯一的 `todo_list` 段，`metadata.todos` 整体覆盖（`streamMisc.ts`）。
//! - `harness_summary` → 摘要非空才落，`metadata.planId`（`streamHarness.ts`）。
//! - 收尾 → [`settle`]：本轮执行的非 harness 方案成功写 `handed_off`，中止 / 出错回退待确认
//!   （`streamPlanSettle.ts::settlePlanExecution`）。
//!
//! 段形状（`content` 与 `metadata.plan`）的唯一定义在 `storage::plan_segments`；收尾与跨轮改写
//! 在 `settle` 子模块。

use serde_json::{json, Value};

use super::constants::sse;
use super::headless_transcript::TurnTranscript;
use crate::commands::storage::channel_threads::TurnSegment;
use crate::commands::storage::plan_segments::{
    history_text, plan_id_of, status, supersedes_of, with_status, PlanMark, META_PLAN, SEG_PLAN,
};

mod settle;
pub(crate) use settle::{cross_turn_marks, settle};

/// 方案相关的 SSE 帧类型（sidecar `app/api/agent/sse.py` 同值）。
mod frames {
    pub(super) const PLAN_DONE: &str = "plan_done";
    pub(super) const PLAN_EXECUTE_STARTED: &str = "plan_execute_started";
    pub(super) const TODO_DELTA: &str = "todo_delta";
    pub(super) const TODO_UPDATE: &str = "todo_update";
    pub(super) const HARNESS_SUMMARY: &str = "harness_summary";
}

pub(crate) const SEG_TODO_LIST: &str = "todo_list";
pub(crate) const SEG_HARNESS_SUMMARY: &str = "harness_summary";
/// 执行副本上记的方案 id（前端 `PLAN_EXECUTION_META_KEY`）。
pub(crate) const META_PLAN_EXECUTION: &str = "planExecutionId";
pub(crate) const META_TODOS: &str = "todos";
pub(crate) const META_PLAN_ID: &str = "planId";
/// `harness_summary` 帧没带方案 id 时的占位（同前端）。
const FALLBACK_PLAN_ID: &str = "plan";

const FIELD_PLAN: &str = "plan";
const FIELD_TODO: &str = "todo";
const FIELD_TODOS: &str = "todos";
const FIELD_ID: &str = "id";
const FIELD_PLAN_ID: &str = "plan_id";
const FIELD_SUPERSEDES: &str = "supersedes";
const FIELD_SUMMARY: &str = "summary";

fn str_field<'a>(event: &'a Value, key: &str) -> Option<&'a str> {
    event
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
}

fn object_field<'a>(event: &'a Value, key: &str) -> Option<&'a Value> {
    event.get(key).filter(|value| value.is_object())
}

/// 方案帧落进本轮过程；返回 `true` 表示这一帧归这里管（调用方不必再看）。
pub(crate) fn absorb(transcript: &mut TurnTranscript, event: &Value) -> bool {
    match event.get(sse::TYPE_FIELD).and_then(Value::as_str) {
        Some(frames::PLAN_DONE) => {
            if let Some(plan) = object_field(event, FIELD_PLAN) {
                let old = str_field(event, FIELD_SUPERSEDES)
                    .filter(|old| *old != plan_id_of(plan))
                    .or_else(|| supersedes_of(plan));
                if let Some(old) = old {
                    remark(transcript.edit_segments(), &superseded(old));
                }
                transcript.push_segment(plan_segment(plan.clone(), None));
            }
            true
        }
        Some(frames::PLAN_EXECUTE_STARTED) => {
            if let Some(plan) = object_field(event, FIELD_PLAN) {
                let id = plan_id_of(plan).to_owned();
                let copy = with_status(plan, status::EXECUTING);
                transcript.push_segment(plan_segment(copy, Some(id)));
            }
            true
        }
        Some(frames::TODO_DELTA) => {
            if let Some(todo) = object_field(event, FIELD_TODO) {
                let wanted = str_field(event, FIELD_PLAN_ID);
                merge_todo(transcript.edit_segments(), todo, wanted);
            }
            true
        }
        Some(frames::TODO_UPDATE) => {
            if let Some(todos) = event.get(FIELD_TODOS).filter(|value| value.is_array()) {
                set_todo_list(transcript, todos.clone());
            }
            true
        }
        Some(frames::HARNESS_SUMMARY) => {
            let summary = event
                .get(FIELD_SUMMARY)
                .and_then(Value::as_str)
                .filter(|summary| !summary.trim().is_empty());
            if let Some(summary) = summary {
                let plan_id = event
                    .get(FIELD_PLAN_ID)
                    .and_then(Value::as_str)
                    .unwrap_or(FALLBACK_PLAN_ID);
                upsert_summary(transcript, summary, plan_id);
            }
            true
        }
        _ => false,
    }
}

/// `done` 帧是不是用户中止（`reason = "aborted"`）。
pub(crate) fn aborted_done(event: &Value) -> bool {
    event.get(sse::TYPE_FIELD).and_then(Value::as_str) == Some(sse::DONE_TYPE)
        && event.get(sse::REASON_FIELD).and_then(Value::as_str) == Some(sse::ABORTED_REASON)
}

fn superseded(plan_id: &str) -> PlanMark {
    PlanMark {
        plan_id: plan_id.to_owned(),
        to: status::SUPERSEDED,
        from: &[],
    }
}

fn plan_segment(plan: Value, execution_of: Option<String>) -> TurnSegment {
    let mut segment = TurnSegment::text(SEG_PLAN, history_text(&plan));
    let mut metadata = json!({ META_PLAN: plan });
    if let Some(id) = execution_of {
        metadata[META_PLAN_EXECUTION] = Value::from(id);
    }
    segment.metadata = Some(metadata);
    segment
}

fn segment_plan(segment: &TurnSegment) -> Option<&Value> {
    if segment.seg_type != SEG_PLAN {
        return None;
    }
    segment
        .metadata
        .as_ref()?
        .get(META_PLAN)
        .filter(|plan| plan.is_object())
}

fn plan_segments_mut(segments: &mut [TurnSegment]) -> impl Iterator<Item = &mut TurnSegment> {
    segments
        .iter_mut()
        .filter(|segment| segment.seg_type == SEG_PLAN)
}

/// 换上新方案：正文跟着重写，`metadata` 里别的键保留。
fn set_plan(segment: &mut TurnSegment, plan: Value) {
    segment.content = history_text(&plan);
    let metadata = segment.metadata.get_or_insert_with(|| json!({}));
    if !metadata.is_object() {
        *metadata = json!({});
    }
    metadata[META_PLAN] = plan;
}

fn remark(segments: &mut [TurnSegment], mark: &PlanMark) {
    for segment in plan_segments_mut(segments) {
        let changed = match segment_plan(segment) {
            Some(plan) if mark.applies(plan) => with_status(plan, mark.to),
            _ => continue,
        };
        set_plan(segment, changed);
    }
}

/// 帧带了方案 id 时只并进那张卡（卡自己没 id 的也并，同前端）。
fn same_plan(plan: &Value, wanted: Option<&str>) -> bool {
    match wanted {
        None => true,
        Some(id) => {
            let own = plan_id_of(plan);
            own.is_empty() || own == id
        }
    }
}

fn merge_todo(segments: &mut [TurnSegment], incoming: &Value, wanted: Option<&str>) {
    for segment in plan_segments_mut(segments) {
        let changed = match segment_plan(segment) {
            Some(plan) if same_plan(plan, wanted) => with_todo(plan, incoming),
            _ => continue,
        };
        set_plan(segment, changed);
    }
}

fn with_todo(plan: &Value, incoming: &Value) -> Value {
    let mut todos: Vec<Value> = plan
        .get(FIELD_TODOS)
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let id = incoming.get(FIELD_ID);
    let mut found = false;
    for todo in todos.iter_mut().filter(|todo| todo.get(FIELD_ID) == id) {
        if let (Some(target), Some(source)) = (todo.as_object_mut(), incoming.as_object()) {
            target.extend(
                source
                    .iter()
                    .map(|(key, value)| (key.clone(), value.clone())),
            );
        }
        found = true;
    }
    if !found {
        todos.push(incoming.clone());
    }
    let mut plan = plan.clone();
    plan[FIELD_TODOS] = Value::from(todos);
    plan
}

fn set_todo_list(transcript: &mut TurnTranscript, todos: Value) {
    let segments = transcript.edit_segments();
    if let Some(existing) = segments
        .iter_mut()
        .find(|segment| segment.seg_type == SEG_TODO_LIST)
    {
        let metadata = existing.metadata.get_or_insert_with(|| json!({}));
        if !metadata.is_object() {
            *metadata = json!({});
        }
        metadata[META_TODOS] = todos;
        return;
    }
    let mut segment = TurnSegment::text(SEG_TODO_LIST, String::new());
    segment.metadata = Some(json!({ META_TODOS: todos }));
    segments.push(segment);
}

fn upsert_summary(transcript: &mut TurnTranscript, summary: &str, plan_id: &str) {
    let segments = transcript.edit_segments();
    let existing = segments.iter_mut().find(|segment| {
        segment.seg_type == SEG_HARNESS_SUMMARY
            && segment
                .metadata
                .as_ref()
                .and_then(|meta| meta.get(META_PLAN_ID))
                .and_then(Value::as_str)
                == Some(plan_id)
    });
    match existing {
        Some(segment) => segment.content = summary.to_owned(),
        None => {
            let mut segment = TurnSegment::text(SEG_HARNESS_SUMMARY, summary.to_owned());
            segment.metadata = Some(json!({ META_PLAN_ID: plan_id }));
            segments.push(segment);
        }
    }
}

#[cfg(test)]
#[path = "headless_plan_tests.rs"]
mod tests;
