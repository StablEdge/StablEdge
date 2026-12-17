//! 方案（`plan`）段的落盘形状，以及无窗口轮次收尾时对**别的轮次**里方案卡的状态改写。
//!
//! 形状与前端同源（改一边要同改另一边，否则图形版打开同一条对话时方案卡渲染不出来）：
//! - 段：`segType = "plan"`，`content` 是 [`history_text`]（前端 `planHelpers.ts::planToHistoryText`，
//!   也是下一轮发给模型的历史文本），`metadata.plan` 是方案对象原样（`StoredPlan`）。
//! - 状态：`metadata.plan.status`，取值见 [`status`]（前端 `entities/chat/planConstants.ts::PLAN_STATUS`，
//!   口径见 `docs/events.md` §2.1.3）。
//!
//! 跨轮改写对照前端两处：卡内修改产出新方案时把旧卡置 `superseded`（`streamPlan.ts::markPlanSuperseded`），
//! 执行轮正常结束时把被执行的方案置 `handed_off`（`streamPlanSettle.ts::settlePlanExecution`）。
//! 本轮的段由整轮重写负责（`channel_turn_write::replace_turn`），这里只碰别的轮次。

use serde_json::Value;

use super::channel_midround::belongs_to_turn;
use super::thread_db::{self, PatchOutcome};
use super::types::thread_err;
use crate::commands::error::SerializableError;
use crate::state::AppState;
use crate::storage::db::thread_content;

/// 方案段的 `segType`，以及方案对象在 `metadata` 里的键。
pub(crate) const SEG_PLAN: &str = "plan";
pub(crate) const META_PLAN: &str = "plan";

/// `StoredPlan.status` 的取值（前端 `PLAN_STATUS` 同值）。
pub(crate) mod status {
    pub(crate) const AWAITING_CONFIRMATION: &str = "awaiting_confirmation";
    pub(crate) const EXECUTING: &str = "executing";
    pub(crate) const HANDED_OFF: &str = "handed_off";
    pub(crate) const SUPERSEDED: &str = "superseded";
}

const FIELD_PLAN_ID: &str = "plan_id";
const FIELD_STATUS: &str = "status";
const FIELD_SUPERSEDES: &str = "supersedes";
/// Complex 方案的续跑投影；有它的方案进度由 checkpoint 推进，收尾不改它（同前端）。
const FIELD_HARNESS_RESUME: &str = "harnessResume";
/// 历史文本的小节标题：发给模型的，与前端 `planToHistoryText` 逐字一致，不走多语言。
const HEADING_TODO: &str = "## Todo";
const HEADING_ASSUMPTIONS: &str = "## \u{5047}\u{8bbe}";
const HEADING_QUESTIONS: &str = "## \u{5f85}\u{786e}\u{8ba4}";

const STEP_OPEN: &str = "plan_segments.open_user_db";
const STEP_READ: &str = "plan_segments.read";
const STEP_ENCODE: &str = "plan_segments.encode";
const STEP_SAVE: &str = "plan_segments.save_messages";
/// 版本冲突后重读重算的次数；用尽退回整段保存（同 `channel_turn_write`）。
const CONFLICT_ATTEMPTS: usize = 3;

fn str_of<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 列表项转文字：字符串原样，别的按 JSON 写（前端模板字符串的近似）。
fn item_text(item: &Value) -> String {
    match item.as_str() {
        Some(text) => text.to_owned(),
        None => item.to_string(),
    }
}

/// 方案段的 `content`（= 前端 `planToHistoryText`）。
pub(crate) fn history_text(plan: &Value) -> String {
    let mut lines = vec![
        format!("# {}", str_of(plan, "title")),
        String::new(),
        str_of(plan, "summary").to_owned(),
    ];
    if let Some(todos) = non_empty(plan, "todos") {
        lines.extend([String::new(), HEADING_TODO.to_owned()]);
        for todo in todos {
            let state = str_of(todo, FIELD_STATUS);
            lines.push(format!("- [{state}] {}", str_of(todo, "content")));
        }
    }
    for (key, heading) in [
        ("assumptions", HEADING_ASSUMPTIONS),
        ("open_questions", HEADING_QUESTIONS),
    ] {
        if let Some(items) = non_empty(plan, key) {
            lines.extend([String::new(), heading.to_owned()]);
            lines.extend(items.iter().map(|item| format!("- {}", item_text(item))));
        }
    }
    lines.join("\n").trim().to_owned()
}

fn non_empty<'a>(plan: &'a Value, key: &str) -> Option<&'a Vec<Value>> {
    plan.get(key)
        .and_then(Value::as_array)
        .filter(|items| !items.is_empty())
}

pub(crate) fn plan_id_of(plan: &Value) -> &str {
    str_of(plan, FIELD_PLAN_ID)
}

/// 方案当前状态；没写过按待确认（同前端 `plan.status || AWAITING_CONFIRMATION`）。
pub(crate) fn status_of(plan: &Value) -> &str {
    match str_of(plan, FIELD_STATUS) {
        "" => status::AWAITING_CONFIRMATION,
        state => state,
    }
}

pub(crate) fn is_harness(plan: &Value) -> bool {
    plan.get(FIELD_HARNESS_RESUME)
        .is_some_and(|value| !value.is_null())
}

/// 新方案替代的旧方案 id（`plan.supersedes`，与 `plan_done.supersedes` 同值）；指向自己时不算。
pub(crate) fn supersedes_of(plan: &Value) -> Option<&str> {
    let old = str_of(plan, FIELD_SUPERSEDES);
    (!old.is_empty() && old != plan_id_of(plan)).then_some(old)
}

/// 换了状态的一份方案。
pub(crate) fn with_status(plan: &Value, next: &str) -> Value {
    let mut plan = plan.clone();
    if let Some(map) = plan.as_object_mut() {
        map.insert(FIELD_STATUS.to_owned(), Value::from(next));
    }
    plan
}

/// 一条跨轮改写：把 `plan_id` 的方案卡改成 `to`；`from` 为空表示除 `to` 以外的任何状态都改。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PlanMark {
    pub(crate) plan_id: String,
    pub(crate) to: &'static str,
    pub(crate) from: &'static [&'static str],
}

impl PlanMark {
    /// 这条改写落不落到 `plan` 上（本轮内的同口径改写也用它，见 `agent::headless_plan`）。
    pub(crate) fn applies(&self, plan: &Value) -> bool {
        let current = status_of(plan);
        plan_id_of(plan) == self.plan_id
            && current != self.to
            && (self.from.is_empty() || self.from.contains(&current))
            && !(self.to == status::HANDED_OFF && is_harness(plan))
    }
}

/// 前端段（`ChatSegment` JSON）里的方案对象；不是方案段为 `None`。
fn segment_plan(segment: &Value) -> Option<&Value> {
    if str_of(segment, "segType") != SEG_PLAN {
        return None;
    }
    segment
        .get("metadata")
        .and_then(|meta| meta.get(META_PLAN))
        .filter(|plan| plan.is_object())
}

/// 别的轮次里要改的方案段：`(下标, 改好的段)`。纯函数，便于对照测试。
pub(crate) fn marked_segments(
    segments: &[Value],
    turn_id: &str,
    marks: &[PlanMark],
) -> Vec<(usize, Value)> {
    let mut changed = Vec::new();
    for (index, segment) in segments.iter().enumerate() {
        if belongs_to_turn(str_of(segment, "turnId"), turn_id) {
            continue;
        }
        let Some(plan) = segment_plan(segment) else {
            continue;
        };
        let Some(mark) = marks.iter().find(|mark| mark.applies(plan)) else {
            continue;
        };
        let next = with_status(plan, mark.to);
        let mut segment = segment.clone();
        segment["content"] = Value::from(history_text(&next));
        segment["metadata"][META_PLAN] = next;
        changed.push((index, segment));
    }
    changed
}

fn load(conn: &rusqlite::Connection, thread_id: &str) -> Result<Vec<Value>, SerializableError> {
    let raw = thread_db::load_messages(conn, thread_id).map_err(|e| thread_err(STEP_READ, e))?;
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

/// 把 `marks` 套到这条对话里 `turn_id` 以外的方案段上（先按段增量写，写不了退回整段保存）。
pub(crate) async fn apply_plan_marks(
    state: &AppState,
    thread_id: &str,
    turn_id: &str,
    marks: &[PlanMark],
) -> Result<(), SerializableError> {
    if marks.is_empty() {
        return Ok(());
    }
    let _guard = state.conversations_index_lock.lock().await;
    let conn = crate::storage::db::open_user_db(&state.user_root())
        .map_err(|e| thread_err(STEP_OPEN, e))?;
    for _ in 0..CONFLICT_ATTEMPTS {
        let revision =
            thread_content::revision(&conn, thread_id).map_err(|e| thread_err(STEP_READ, e))?;
        let changed = marked_segments(&load(&conn, thread_id)?, turn_id, marks);
        if changed.is_empty() {
            return Ok(());
        }
        let upserts: Vec<Value> = changed.into_iter().map(|(_, segment)| segment).collect();
        let outcome = thread_db::patch_messages_retrying(&conn, thread_id, &upserts, &[], revision)
            .map_err(thread_db::patch_error)?;
        match outcome {
            PatchOutcome::Saved(_) => return Ok(()),
            PatchOutcome::Conflict => continue,
            PatchOutcome::Refused(_) => break,
        }
    }
    let mut segments = load(&conn, thread_id)?;
    let changed = marked_segments(&segments, turn_id, marks);
    if changed.is_empty() {
        return Ok(());
    }
    for (index, segment) in changed {
        segments[index] = segment;
    }
    let encoded = serde_json::to_string(&segments).map_err(|e| thread_err(STEP_ENCODE, e))?;
    let count = i64::try_from(segments.len()).unwrap_or(i64::MAX);
    thread_db::save_messages_retrying(&conn, thread_id, &encoded, count, None)
        .map(|_| ())
        .map_err(|e| thread_err(STEP_SAVE, e))
}

#[cfg(test)]
#[path = "plan_segments_tests.rs"]
mod tests;
