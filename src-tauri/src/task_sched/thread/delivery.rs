//! 投递：待投递列表与认领（租约），供命令 `thread_schedule_pending / claim` 调用；结算在
//! [`super::settle`]（经本模块转出），开跑在 [`super::run_start`]。
//!
//! - 归属：运行记录跟着原对话走——它在某个窗口打开着就只归那个窗口，否则按它当前所在的项目；
//!   都没有时任何窗口都可以，靠认领时的状态条件去重（同 `peer::inbox::window_may_deliver`）。归属判断由
//!   调用方以 `deliverable(source_thread_id, workspace_uuid)` 传入，单测不依赖全局窗口登记表。
//! - 租约：认领把 `lease_owner` 写成本进程（[`process_lease_owner`]），`lease_until` 为运行超时
//!   加余量（开跑时从开跑重新计）；过期未结算的由 tick 记 failed + `INTERRUPTED`，不重跑（宁可
//!   少跑一次）。还没发出的认领由前端以 `released` 结算放回 queued。
//! - `new_thread`：认领提交后在事务外建对话，再回填 `exec_thread_id`（见 [`super::create_target`]）；
//!   释放过的运行若已建过且对话还在，接着用那条对话，不再新建。
//!
//! [`process_lease_owner`]: super::tick::process_lease_owner

use rusqlite::{Connection, Transaction, TransactionBehavior};

use super::codes::THREAD_SCHEDULE_TARGET_MISSING;
use super::constants::{
    MS_PER_MINUTE, MS_PER_SECOND, THREAD_SCHEDULE_CLAIM_LEASE_GRACE_MINUTES,
    THREAD_SCHEDULE_DELAYED_THRESHOLD_SECONDS, THREAD_SCHEDULE_RUN_TIMEOUT_MINUTES,
};
use super::create_target::{create_exec_thread, discard};
use super::dto::{run_changed, run_dto, schedule_changed};
use super::events::{Applied, Changes};
use super::store;
use super::store_lease::{self, Lease};
use super::store_run::{self, RunRow};
use super::types::{ScheduleError, ThreadScheduleRunDto};
use super::vocab::{
    CHANGE_UPDATED, RUN_STATUS_CLAIMED, RUN_STATUS_FAILED, RUN_STATUS_QUEUED, TARGET_NEW_THREAD,
};
use crate::peer::types::ConversationCreatedPayload;
use crate::storage::db::thread_link::thread_presence;

pub(crate) use super::settle::{settle, Settlement};

/// 认领的结局。`TargetMissing` 时记录已记 failed（未读），命令把它报成
/// `THREAD_SCHEDULE_TARGET_MISSING`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ClaimOutcome {
    Claimed {
        run: Box<ThreadScheduleRunDto>,
        /// `new_thread` 去处新建的对话；命令据此广播 `conversation_created`。
        created: Option<ConversationCreatedPayload>,
    },
    NotClaimed,
    TargetMissing,
}

pub(super) fn immediate(conn: &Connection) -> rusqlite::Result<Transaction<'_>> {
    Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
}

/// 原对话现在所在的项目；对话已删或已隐藏为 `None`。
fn source_workspace(conn: &Connection, run: &RunRow) -> rusqlite::Result<Option<Option<String>>> {
    Ok(thread_presence(conn, &run.source_thread_id)?
        .filter(|presence| !presence.hidden)
        .map(|presence| presence.workspace_uuid.filter(|uuid| !uuid.is_empty())))
}

/// 调用窗口可投递的 queued 记录。原对话已不在的也给出（任何窗口认领时把它记成失败）。
pub(crate) fn pending(
    conn: &Connection,
    deliverable: &dyn Fn(&str, Option<&str>) -> bool,
) -> Result<Vec<ThreadScheduleRunDto>, ScheduleError> {
    let mut mine = Vec::new();
    for id in store_lease::queued_ids(conn)? {
        let Some(run) = store_run::get(conn, &id)? else {
            continue;
        };
        let visible = match source_workspace(conn, &run)? {
            Some(workspace) => deliverable(&run.source_thread_id, workspace.as_deref()),
            None => true,
        };
        if visible {
            mine.push(run_dto(&run));
        }
    }
    Ok(mine)
}

/// 租约到期时刻：运行超时加余量（认领与开跑都从当时起算）。
pub(super) fn lease_until(now_ms: i64) -> i64 {
    now_ms
        + (THREAD_SCHEDULE_RUN_TIMEOUT_MINUTES + THREAD_SCHEDULE_CLAIM_LEASE_GRACE_MINUTES)
            * MS_PER_MINUTE
}

/// 开跑比到点晚过 [`THREAD_SCHEDULE_DELAYED_THRESHOLD_SECONDS`] 即「延迟执行」。
pub(super) fn is_late(due_at: i64, now_ms: i64) -> bool {
    now_ms - due_at > THREAD_SCHEDULE_DELAYED_THRESHOLD_SECONDS * MS_PER_SECOND
}

/// 释放过的 `new_thread` 运行已建过执行对话；它还在（没删、没隐藏）就接着用。
fn reusable_exec_thread(conn: &Connection, run: &RunRow) -> rusqlite::Result<bool> {
    let Some(thread_id) = run.exec_thread_id.as_deref() else {
        return Ok(false);
    };
    Ok(thread_presence(conn, thread_id)?.is_some_and(|presence| !presence.hidden))
}

/// 记录失败并同步到定时项的「上次运行」；返回要广播的事件。
fn fail(conn: &Connection, run_id: &str, now_ms: i64) -> Result<Changes, ScheduleError> {
    let mut changes = Changes::default();
    if store_lease::fail_delivery(conn, run_id, THREAD_SCHEDULE_TARGET_MISSING, now_ms)? {
        if let Some(run) = store_run::get(conn, run_id)? {
            sync_schedule(conn, &run, RUN_STATUS_FAILED, &mut changes)?;
            changes.runs.push(run_changed(&run));
        }
    }
    Ok(changes)
}

/// 运行状态变了且它仍是定时项的「上次运行」时同步过去，并攒下 `updated` 事件。
pub(super) fn sync_schedule(
    conn: &Connection,
    run: &RunRow,
    status: &str,
    changes: &mut Changes,
) -> rusqlite::Result<()> {
    if store::sync_last_run_status(conn, &run.schedule_id, run.due_at, status)? {
        if let Some(row) = store::get(conn, &run.schedule_id)? {
            changes
                .schedules
                .push(schedule_changed(&row, CHANGE_UPDATED));
        }
    }
    Ok(())
}

/// 认领一条 queued 记录。不存在、不是 queued、不归调用窗口时 `NotClaimed`；原对话已删
/// （或 `new_thread` 没建成）时把记录记 failed 并返回 `TargetMissing`。
pub(crate) fn claim(
    conn: &Connection,
    run_id: &str,
    owner: &str,
    deliverable: &dyn Fn(&str, Option<&str>) -> bool,
    now_ms: i64,
) -> Result<Applied<ClaimOutcome>, ScheduleError> {
    let tx = immediate(conn)?;
    let Some(run) = store_run::get(&tx, run_id)?.filter(|run| run.status == RUN_STATUS_QUEUED)
    else {
        return Ok(Applied::quiet(ClaimOutcome::NotClaimed));
    };
    let Some(workspace) = source_workspace(&tx, &run)? else {
        let changes = fail(&tx, run_id, now_ms)?;
        tx.commit()?;
        return Ok(Applied {
            value: ClaimOutcome::TargetMissing,
            changes,
        });
    };
    if !deliverable(&run.source_thread_id, workspace.as_deref()) {
        return Ok(Applied::quiet(ClaimOutcome::NotClaimed));
    }
    let lease = Lease {
        owner,
        until_ms: lease_until(now_ms),
        started_at: now_ms,
        late: is_late(run.due_at, now_ms),
    };
    if !store_lease::lease(&tx, &run, &lease)? {
        return Ok(Applied::quiet(ClaimOutcome::NotClaimed));
    }
    let mut changes = Changes::default();
    sync_schedule(&tx, &run, RUN_STATUS_CLAIMED, &mut changes)?;
    let reuse = run.target == TARGET_NEW_THREAD && reusable_exec_thread(&tx, &run)?;
    tx.commit()?;
    let created = if run.target == TARGET_NEW_THREAD && !reuse {
        match attach_new_thread(conn, &run, workspace.as_deref(), owner, now_ms)? {
            Attached::Created(payload) => Some(payload),
            Attached::Lost => return Ok(Applied::quiet(ClaimOutcome::NotClaimed)),
            Attached::Failed(failed) => {
                changes.extend(failed);
                return Ok(Applied {
                    value: ClaimOutcome::TargetMissing,
                    changes,
                });
            }
        }
    } else {
        None
    };
    let Some(claimed) = store_run::get(conn, run_id)? else {
        return Ok(Applied::quiet(ClaimOutcome::NotClaimed));
    };
    changes.runs.push(run_changed(&claimed));
    Ok(Applied {
        value: ClaimOutcome::Claimed {
            run: Box::new(run_dto(&claimed)),
            created,
        },
        changes,
    })
}

enum Attached {
    Created(ConversationCreatedPayload),
    /// 建好之前租约已被回收：撤掉新对话，按没认领到处理。
    Lost,
    /// 建不出来：记录已记 failed，附要广播的事件。
    Failed(Changes),
}

fn attach_new_thread(
    conn: &Connection,
    run: &RunRow,
    workspace: Option<&str>,
    owner: &str,
    now_ms: i64,
) -> Result<Attached, ScheduleError> {
    let payload = match create_exec_thread(conn, run, workspace) {
        Ok(payload) => payload,
        Err(error) => {
            tracing::warn!(%error, run_id = %run.id, "thread_schedule.create_exec_thread_failed");
            return Ok(Attached::Failed(fail(conn, &run.id, now_ms)?));
        }
    };
    if store_lease::set_exec_thread(conn, &run.id, &payload.thread_id, owner)? {
        Ok(Attached::Created(payload))
    } else {
        discard(conn, &payload.thread_id);
        Ok(Attached::Lost)
    }
}

#[cfg(test)]
#[path = "delivery_tests.rs"]
mod tests;
