//! 对话定时的宿主投递（照前端 `scheduleDeliverer.ts` + `runWatcher` + `runOutcome.ts`）：
//! 认领 queued 运行（`new_thread` 去处在认领时建好对话并广播 `conversation_created`）→ 等两轮之间
//! 以 `systemOrigin=scheduled_task` + 无人值守发一轮（带 `schedule_run_id`，宿主
//! `schedule_turn::authorize` 核对认领、改用登记的权限档）→ 看守这一轮 → 结算。
//!
//! - 对话忙：保留认领，每 [`BUSY_RETRY`] 再试；持有超过 [`CLAIM_HOLD_MAX`] 或窗口半途登记了
//!   （宿主不再是认领者）就以 `released` 放回 queued。
//! - 起轮报错：记 failed 带该码；宿主命令回 `THREAD_SCHEDULE_RUN_NOT_CLAIMED`（认领已不归本进程）
//!   什么都不结算。
//! - 看守满 30 分钟：中止这一轮，记 failed + `THREAD_SCHEDULE_RUN_TIMEOUT`。
//! - 结局（[`verdict_of`]）：中止 → cancelled；出错 → failed（码取命令或错误帧，都没有用
//!   `INTERRUPTED`）；有硬例外被拦 → needs_attention；否则 succeeded（succeeded 前先等执行对话的
//!   收尾记录落库，宿主据此把被用户停掉的改记 cancelled）。

use std::time::Duration;

use serde_json::json;

use super::attention_hook::note_run;
use super::claimer::{self, deliverable, hold_run, Admit, RunHold};
use super::sources::{described, now_ms, on_user_db, on_user_db_guarded, LOG_TARGET};
use super::turn::{begin, Begun};
use crate::commands::agent::request::SystemOrigin;
use crate::task_sched::thread::codes::{
    THREAD_SCHEDULE_RUN_INTERRUPTED, THREAD_SCHEDULE_RUN_NOT_CLAIMED, THREAD_SCHEDULE_RUN_TIMEOUT,
};
use crate::task_sched::thread::constants::{MS_PER_MINUTE, THREAD_SCHEDULE_RUN_TIMEOUT_MINUTES};
use crate::task_sched::thread::delivery::{self, ClaimOutcome, Settlement};
use crate::task_sched::thread::tick::process_lease_owner;
use crate::task_sched::thread::types::{RunOutcome, ThreadScheduleRunDto};
use crate::task_sched::thread::vocab::TARGET_NEW_THREAD;
use crate::task_sched::thread::{events, settle};
use crate::tui_bridge::{self, DeliverySource, DeliverySpec, TurnEnd};

/// 对话忙时多久再试一次。
const BUSY_RETRY: Duration = Duration::from_secs(5);
/// 认领后最多等多久发出（同前端 `SCHEDULE_CLAIM_HOLD_MAX_MS`）。
const CLAIM_HOLD_MAX: Duration = Duration::from_secs(30 * 60);
/// 中止超时的一轮后最多再等多久它收尾。
const ABORT_GRACE: Duration = Duration::from_secs(60);
const ORIGIN_SCHEDULED_TASK: &str = "scheduled_task";
/// 展示正文（同前端 `scheduledTurnText.ts`）。
const NOTICE_PREFIX: &str = "⏰ ";
const DELAYED_MARK: &str = " ⏳";
const NOTICE_SEPARATOR: &str = "\n\n";

/// 一次结算。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Verdict {
    pub outcome: RunOutcome,
    pub error_code: Option<String>,
    pub reasons: Vec<String>,
    pub summary: Option<String>,
}

impl Verdict {
    fn bare(outcome: RunOutcome, error_code: Option<&str>) -> Self {
        Self {
            outcome,
            error_code: error_code.map(str::to_owned),
            reasons: Vec::new(),
            summary: None,
        }
    }
}

/// 一轮结束 → 结算；`None` 是认领已不归本进程，什么都不结算。
pub(super) fn verdict_of(end: &TurnEnd) -> Option<Verdict> {
    if end.command_code.as_deref() == Some(THREAD_SCHEDULE_RUN_NOT_CLAIMED) {
        return None;
    }
    let summary = Some(end.reply.trim().to_owned()).filter(|reply| !reply.is_empty());
    let verdict = if end.aborted {
        Verdict::bare(RunOutcome::Cancelled, None)
    } else if end.error.is_some() {
        let code = end.code();
        Verdict {
            summary,
            ..Verdict::bare(
                RunOutcome::Failed,
                Some(code.unwrap_or(THREAD_SCHEDULE_RUN_INTERRUPTED)),
            )
        }
    } else if !end.blocked_kinds.is_empty() {
        Verdict {
            reasons: end.blocked_kinds.clone(),
            summary,
            ..Verdict::bare(RunOutcome::NeedsAttention, None)
        }
    } else {
        Verdict {
            summary,
            ..Verdict::bare(RunOutcome::Succeeded, None)
        }
    };
    Some(verdict)
}

/// 前端 `scheduledDisplayContent`：`⏰ <标题>[ ⏳]` + 空行 + 要做的事。
pub(super) fn display_of(title: &str, prompt: &str, delayed: bool) -> String {
    // 换行（连同两边的空白）压成一个空格，再去掉首尾空白。
    let lines: Vec<&str> = title
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let title = lines.join(" ");
    let mark = if delayed { DELAYED_MARK } else { "" };
    format!("{NOTICE_PREFIX}{title}{mark}{NOTICE_SEPARATOR}{prompt}")
}

/// 补查：拉一次宿主可投的 queued 运行，没在投的各起一个投递任务。
pub(super) async fn sweep() {
    let runs = on_user_db("thread_schedule_pending", |conn| {
        delivery::pending(conn, &deliverable).map_err(described!())
    })
    .await
    .unwrap_or_default();
    for run in runs {
        if let Some(hold) = hold_run(&run.id) {
            crate::runtime::spawn_background(deliver(run.id, hold));
        }
    }
}

async fn settle_run(run_id: &str, verdict: Verdict) {
    if verdict.outcome == RunOutcome::Succeeded {
        let id = run_id.to_owned();
        let exec = on_user_db("thread_schedule_exec_thread", move |conn| {
            settle::exec_thread_of(conn, &id).map_err(described!())
        })
        .await
        .flatten();
        if let Some(thread_id) = exec {
            crate::commands::agent::wait_turn_record(&thread_id).await;
        }
    }
    note_run(run_id, |note| {
        note.summary = verdict.summary.clone();
        note.reasons = verdict.reasons.clone();
    });
    let id = run_id.to_owned();
    let applied = on_user_db_guarded("thread_schedule_settle", move |conn| {
        let settlement = Settlement {
            outcome: verdict.outcome,
            error_code: verdict.error_code.as_deref(),
            attention_reason: Some(verdict.reasons.as_slice()).filter(|r| !r.is_empty()),
            summary: verdict.summary.as_deref(),
        };
        delivery::settle(conn, &id, &settlement, process_lease_owner(), now_ms())
            .map_err(described!())
    })
    .await;
    if let Some(applied) = applied {
        events::notify(&applied.changes);
    }
}

async fn claim(run_id: &str) -> Option<ThreadScheduleRunDto> {
    let id = run_id.to_owned();
    let applied = on_user_db_guarded("thread_schedule_claim", move |conn| {
        delivery::claim(conn, &id, process_lease_owner(), &deliverable, now_ms())
            .map_err(described!())
    })
    .await?;
    events::notify(&applied.changes);
    match applied.value {
        ClaimOutcome::Claimed { run, created } => {
            if let Some(payload) = created {
                crate::peer::inbox::notify_created(&payload);
            }
            Some(*run)
        }
        ClaimOutcome::NotClaimed | ClaimOutcome::TargetMissing => None,
    }
}

fn spec_of(thread_id: &str, run: &ThreadScheduleRunDto) -> DeliverySpec {
    let (run_id, profile) = (run.id.clone(), run.permission_profile.clone());
    DeliverySpec {
        thread_id: thread_id.to_owned(),
        source: DeliverySource::Schedule,
        run_id: Some(run.id.clone()),
        text: run.prompt_snapshot.clone(),
        display: display_of(&run.title_snapshot, &run.prompt_snapshot, run.delayed),
        metadata: Some(json!({ "systemOrigin": ORIGIN_SCHEDULED_TASK })),
        configure: Box::new(move |request| {
            request.system_origin = Some(SystemOrigin::ScheduledTask);
            request.unattended = Some(true);
            // `authorize` 还会按登记的权限档改写一次。
            request.unattended_profile = Some(profile);
            request.schedule_run_id = Some(run_id);
        }),
    }
}

/// 认领一条运行并投出去，直到结算。
async fn deliver(run_id: String, _hold: RunHold) {
    let Some(run) = claim(&run_id).await else {
        return;
    };
    note_run(&run_id, |note| {
        note.title = Some(run.title_snapshot.clone())
    });
    let new_thread = run.target == TARGET_NEW_THREAD;
    let thread_id = match (&run.exec_thread_id, new_thread) {
        (Some(exec), _) => exec.clone(),
        (None, false) => run.source_thread_id.clone(),
        (None, true) => {
            let verdict = Verdict::bare(RunOutcome::Failed, Some(THREAD_SCHEDULE_RUN_INTERRUPTED));
            return settle_run(&run_id, verdict).await;
        }
    };
    let deadline = tokio::time::Instant::now() + CLAIM_HOLD_MAX;
    while tokio::time::Instant::now() < deadline {
        if !claimer::host_claims() {
            break;
        }
        let Admit::Go(lease) = claimer::admit(&thread_id, false) else {
            tokio::time::sleep(BUSY_RETRY).await;
            continue;
        };
        if tui_bridge::thread_busy(&thread_id).await {
            drop(lease);
            tokio::time::sleep(BUSY_RETRY).await;
            continue;
        }
        let started = match begin(&lease, spec_of(&thread_id, &run)).await {
            Begun::Started(started) => started,
            Begun::Busy => {
                drop(lease);
                tokio::time::sleep(BUSY_RETRY).await;
                continue;
            }
            Begun::Failed(code) if code == THREAD_SCHEDULE_RUN_NOT_CLAIMED => return,
            Begun::Failed(code) => {
                let verdict = Verdict::bare(RunOutcome::Failed, Some(code.as_str()));
                return settle_run(&run_id, verdict).await;
            }
        };
        let stream_id = started.stream_id.clone();
        // 这一轮的完成 / 失败提醒改由结算时的 `ScheduleDone` 发（见 `attention_hook.rs`），不重复推。
        crate::host::attention::mark_scheduled(&stream_id);
        note_run(&run_id, |note| note.stream_id = Some(stream_id.clone()));
        let limit_ms = THREAD_SCHEDULE_RUN_TIMEOUT_MINUTES * MS_PER_MINUTE;
        let limit = Duration::from_millis(u64::try_from(limit_ms).unwrap_or(u64::MAX));
        let mut end = started.end;
        let verdict = match tokio::time::timeout(limit, &mut end).await {
            Ok(Ok(outcome)) => verdict_of(&outcome),
            Ok(Err(_)) => Some(Verdict::bare(
                RunOutcome::Failed,
                Some(THREAD_SCHEDULE_RUN_INTERRUPTED),
            )),
            Err(_) => {
                tui_bridge::abort_delivery_turn(&stream_id).await;
                let _ = tokio::time::timeout(ABORT_GRACE, end).await;
                Some(Verdict::bare(
                    RunOutcome::Failed,
                    Some(THREAD_SCHEDULE_RUN_TIMEOUT),
                ))
            }
        };
        if let Some(verdict) = verdict {
            settle_run(&run_id, verdict).await;
        }
        drop(lease);
        super::kick_thread(&thread_id);
        return;
    }
    tracing::info!(target: LOG_TARGET, run_id, "host schedule delivery released the claim");
    settle_run(&run_id, Verdict::bare(RunOutcome::Released, None)).await;
}

#[cfg(test)]
#[path = "schedule_tests.rs"]
mod tests;
