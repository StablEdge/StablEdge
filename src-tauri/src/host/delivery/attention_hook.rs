//! 投递环和宿主提醒事件源之间的薄封装：全仓只有这里引用 `host::attention::publish`
//! （对齐稿 §1.8；`publish` 与 `AttentionKind::ScheduleDone` 由手机随行那支提供，合并时接上）。
//!
//! - 定时轮到终态：收到 `thread_schedule_run_changed`，`unread` 为真、`status` ∈
//!   {succeeded, failed, needs_attention, skipped}，并且宿主是认领者（[`host_claims`]）或图形版窗口
//!   走宿主投影（`mobile::window_host_mode`，齐5）时发一条 `ScheduleDone`（口径同前端
//!   `scheduleNotifications.ts`；窗口走窗口投影 `ts` 时由前端通知，这里不发）。
//!   tick 记的 skipped 也提醒；去重键 `thread-schedule-run:<run_id>`（同前端 `RUN_NOTIFY_DEDUPE_PREFIX`）。
//!   定时任务名称没记下时（窗口发起的定时轮、tick 记的 skipped）从运行记录补。
//! - 窗口发起的定时轮开跑（`agent_send_message` 带 `schedule_run_id`）：[`scheduled_turn_started`]
//!   标记这条流，结束时不再发轮次完成 / 失败（超时被自动中止的也一样），只发结算时的 `ScheduleDone`。
//! - 审批、提问不经这里：投递轮的帧照常走 `AGENT_STREAM`，`host::attention` 自己就认得出来，
//!   再发一遍只会重复。

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::{LazyLock, Mutex, MutexGuard};

use serde_json::Value;

use super::claimer::host_claims;
use super::sources::{described, on_user_db};
use crate::host::attention::{
    AttentionEvent, AttentionKind, PARAM_SCHEDULE_NAME, PARAM_SCHEDULE_STATUS,
};
use crate::task_sched::thread::settle;
use crate::task_sched::thread::types::ThreadScheduleRunChangedPayload;

/// 去重键前缀（同前端 `RUN_NOTIFY_DEDUPE_PREFIX`）。
const DEDUPE_PREFIX: &str = "thread-schedule-run:";
/// 到这些终态才提醒。
const NOTIFY_STATUSES: [&str; 4] = ["succeeded", "failed", "needs_attention", "skipped"];
/// 最多记住多少条运行的附带信息（超出丢最早的）。
const NOTES_MAX: usize = 128;
/// `body_params` 的键（状态与任务名用 `host::attention` 的同一份，消费方按它取）。
const PARAM_SUMMARY: &str = "summary";
const PARAM_REASON: &str = "attention_reason";

/// 宿主自己投的那条运行的附带信息（[`super::schedule`] 写入）；tick 记的 skipped 没有。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(super) struct RunNote {
    pub title: Option<String>,
    pub stream_id: Option<String>,
    pub summary: Option<String>,
    pub reasons: Vec<String>,
}

#[derive(Default)]
struct Notes {
    by_run: HashMap<String, RunNote>,
    order: VecDeque<String>,
}

static NOTES: LazyLock<Mutex<Notes>> = LazyLock::new(Mutex::default);

fn notes() -> MutexGuard<'static, Notes> {
    NOTES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 改这条运行的附带信息（没有就新建一条）。
pub(super) fn note_run(run_id: &str, update: impl FnOnce(&mut RunNote)) {
    let mut notes = notes();
    if !notes.by_run.contains_key(run_id) {
        if notes.order.len() >= NOTES_MAX {
            if let Some(oldest) = notes.order.pop_front() {
                notes.by_run.remove(&oldest);
            }
        }
        notes.order.push_back(run_id.to_owned());
    }
    update(notes.by_run.entry(run_id.to_owned()).or_default());
}

fn take_note(run_id: &str) -> RunNote {
    let mut notes = notes();
    notes.order.retain(|id| id != run_id);
    notes.by_run.remove(run_id).unwrap_or_default()
}

/// 一条定时轮开跑（窗口经 `agent_send_message` 发起的，`commands::agent::schedule_turn` 调）：
/// 这条流结束时不发轮次完成 / 失败，记下流 id 给结算时的 `ScheduleDone`。
pub(crate) fn scheduled_turn_started(run_id: &str, stream_id: &str) {
    crate::host::attention::mark_scheduled(stream_id);
    note_run(run_id, |note| note.stream_id = Some(stream_id.to_owned()));
}

/// 宿主发不发定时轮提醒：宿主是认领者，或图形版窗口把投影交给了宿主（这时前端不推）。
fn host_notifies(host_claims: bool, window_host_mode: bool) -> bool {
    host_claims || window_host_mode
}

/// 这次运行变化要不要提醒（纯判断，不看谁来发）。
fn should_notify(run: &ThreadScheduleRunChangedPayload) -> bool {
    run.unread && NOTIFY_STATUSES.contains(&run.status.as_str())
}

/// 拼一条 `ScheduleDone` 提醒。
fn schedule_done(run: &ThreadScheduleRunChangedPayload, note: RunNote) -> AttentionEvent {
    let mut params = BTreeMap::new();
    params.insert(PARAM_SCHEDULE_STATUS.to_owned(), run.status.clone());
    let optional = [
        (PARAM_SCHEDULE_NAME, note.title),
        (PARAM_SUMMARY, note.summary),
    ];
    for (key, value) in optional {
        if let Some(value) = value.filter(|value| !value.is_empty()) {
            params.insert(key.to_owned(), value);
        }
    }
    if !note.reasons.is_empty() {
        params.insert(PARAM_REASON.to_owned(), note.reasons.join(","));
    }
    AttentionEvent {
        kind: AttentionKind::ScheduleDone,
        thread_id: run
            .exec_thread_id
            .clone()
            .unwrap_or_else(|| run.source_thread_id.clone()),
        // skipped 没有起轮，也就没有 stream id。
        stream_id: note.stream_id.unwrap_or_default(),
        need_id: None,
        // 标题是定时任务自己的名字（不是 i18n 键），放在 `body_params.title`。
        title_hint: None,
        body_params: params,
        dedupe_key: format!("{DEDUPE_PREFIX}{}", run.run_id),
    }
}

/// `thread_schedule_run_changed` 进来一条。
pub(super) fn run_changed(payload: &Value) {
    let Ok(run) = serde_json::from_value::<ThreadScheduleRunChangedPayload>(payload.clone()) else {
        return;
    };
    if !should_notify(&run) {
        return;
    }
    let note = take_note(&run.run_id);
    if !host_notifies(host_claims(), crate::mobile::window_host_mode()) {
        return;
    }
    if note.title.is_some() {
        crate::host::attention::publish(schedule_done(&run, note));
        return;
    }
    // 名称没记下（窗口发起的定时轮、tick 记的 skipped）：从运行记录补上再发。
    crate::runtime::spawn_background(async move {
        let id = run.run_id.clone();
        let title = on_user_db("thread_schedule_run_title", move |conn| {
            settle::title_of(conn, &id).map_err(described!())
        })
        .await
        .flatten();
        crate::host::attention::publish(schedule_done(&run, RunNote { title, ..note }));
    });
}

#[cfg(test)]
#[path = "attention_hook_tests.rs"]
mod tests;
