//! 对话定时命令：`thread_schedule_list` / `_cancel` / `_set_paused` / `_pending` / `_claim` /
//! `_settle` / `_runs_list` / `_mark_read`（C0 契约，签名冻结），另加 `_delete`（0.4.5）。重复定时不过期，
//! 只能手动取消 / 删除或随对话删除；暂停 / 恢复、删除只给 UI，模型侧的 `schedule_delete` 只是取消。
//!
//! 薄入口：规则在 [`crate::task_sched::thread`]。写命令带 `scope_token`，持账号写锁；
//! `_pending` / `_claim` 收宿主注入的 `Window`（不是前端入参），投递归属与 peer / 问题表一致，只看窗口 label。
//! 开跑（claimed → running）不在这里：定时轮由 `agent_send_message` 带 `schedule_run_id` 发出，
//! 宿主在单飞登记后转 running（`commands::agent::schedule_turn`）；还没发出的认领以 `_settle(released)` 放回。
//! 列表 / 取消 / 删除 / 暂停 / 运行记录的核心与写操作共用的辅助在 [`super::thread_schedule_core`]
//! （终端桥也调它）。

use tauri::{State, Window};

use super::thread_schedule_core::{self as core, now, with_db, write};
use crate::commands::agent::wait_turn_record;
use crate::commands::error::{CommandResult, SerializableError};
use crate::peer::inbox::{notify_created, window_may_deliver};
use crate::state::{AccountScopeToken, AppState};
use crate::task_sched::thread::codes::THREAD_SCHEDULE_TARGET_MISSING;
use crate::task_sched::thread::delivery::{self, ClaimOutcome, Settlement};
use crate::task_sched::thread::settle;
use crate::task_sched::thread::tick::process_lease_owner;
use crate::task_sched::thread::types::{
    ClaimResult, RunOutcome, RunsPage, ThreadScheduleDto, ThreadScheduleRunDto,
};

/// 认领时去处已不在（原对话已删 / 新对话没建成）的报错正文；记录已记 failed。
const TARGET_MISSING_MESSAGE: &str = "the conversation this run should go to no longer exists";

/// 定时项列表：`thread_id` 为空列出全部；`include_inactive = false` 给 active 与 paused，
/// `true` 再加上 cancelled。
/// 按 `next_due_at` 升序（无下次时间的排最后）。
#[tauri::command]
#[specta::specta]
pub async fn thread_schedule_list(
    state: State<'_, AppState>,
    thread_id: Option<String>,
    include_inactive: bool,
) -> CommandResult<Vec<ThreadScheduleDto>> {
    core::list(&state, thread_id, include_inactive).await
}

/// 取消一个定时项（UI 侧不限所属对话）；已取消 / 不存在都按成功处理（幂等）。
#[tauri::command]
#[specta::specta]
pub async fn thread_schedule_cancel(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    core::cancel(&state, &scope_token, id).await
}

/// 删除一个定时项（UI 侧不限所属对话与状态）：连同它名下的运行记录一起删，对话消息不动；
/// 还在运行的那条记录留到结算。不存在按成功处理（幂等），事件 reason 为 `deleted`。
#[tauri::command]
#[specta::specta]
pub async fn thread_schedule_delete(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    core::delete(&state, &scope_token, id).await
}

/// 暂停 / 恢复一个定时项（幂等：已是目标状态时原样返回，不发事件）。暂停期间 tick 不入队、不补跑；
/// 恢复时从当前时刻重新推算 `next_due_at`，暂停期间错过的不补、也不记 skipped。单次任务恢复时
/// 若已过原定时刻：记一条未读的 skipped 运行记录并删除该项（返回的 Dto 为删除前的快照，
/// `status = cancelled`，事件 reason 为 `completed`）。已取消或不存在返回 `SCHEDULE_NOT_FOUND`。
#[tauri::command]
#[specta::specta]
pub async fn thread_schedule_set_paused(
    state: State<'_, AppState>,
    id: String,
    paused: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadScheduleDto> {
    core::set_paused(&state, &scope_token, id, paused).await
}

/// 本窗口可投递的 queued run（启动与窗口获得焦点时补拉）。
#[tauri::command]
#[specta::specta]
pub async fn thread_schedule_pending(
    window: Window,
    state: State<'_, AppState>,
) -> CommandResult<Vec<ThreadScheduleRunDto>> {
    let label = window.label().to_owned();
    with_db(&state, move |conn| {
        let deliverable =
            |thread: &str, workspace: Option<&str>| window_may_deliver(&label, thread, workspace);
        delivery::pending(conn, &deliverable)
    })
    .await
}

/// 认领一条 queued run。不归调用窗口投递或已被认领时 `claimed = false`；`new_thread` 去处在此
/// 新建对话并回填 `exec_thread_id`，原对话已删时返回 `THREAD_SCHEDULE_TARGET_MISSING`。
#[tauri::command]
#[specta::specta]
pub async fn thread_schedule_claim(
    window: Window,
    state: State<'_, AppState>,
    run_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<ClaimResult> {
    let label = window.label().to_owned();
    let outcome = write(&state, &scope_token, "thread_schedule_claim", move |conn| {
        let deliverable =
            |thread: &str, workspace: Option<&str>| window_may_deliver(&label, thread, workspace);
        let now_ms = now().timestamp_millis();
        delivery::claim(conn, &run_id, process_lease_owner(), &deliverable, now_ms)
    })
    .await?;
    match outcome {
        ClaimOutcome::Claimed { run, created } => {
            if let Some(payload) = created {
                notify_created(&payload);
            }
            Ok(ClaimResult {
                claimed: true,
                run: Some(*run),
            })
        }
        ClaimOutcome::NotClaimed => Ok(ClaimResult {
            claimed: false,
            run: None,
        }),
        ClaimOutcome::TargetMissing => Err(SerializableError::new(
            THREAD_SCHEDULE_TARGET_MISSING,
            TARGET_MISSING_MESSAGE,
        )),
    }
}

/// 结算一次运行（幂等：已是终态的 run 不再改写）。`attention_reason` 是被拦下的硬例外 kind 列表。
/// claimed（还没发出）只接受 failed / cancelled / released（放回 queued），running 只接受
/// succeeded / needs_attention / failed / cancelled，其余报 `THREAD_SCHEDULE_RUN_TRANSITION_INVALID`；
/// queued 报 `THREAD_SCHEDULE_RUN_NOT_CLAIMED`（released 除外）。succeeded 前先等执行对话的收尾记录
/// 落库：这一轮其实是被用户停掉的，宿主改记 cancelled。
#[tauri::command]
#[specta::specta]
pub async fn thread_schedule_settle(
    state: State<'_, AppState>,
    run_id: String,
    outcome: RunOutcome,
    error_code: Option<String>,
    attention_reason: Option<Vec<String>>,
    summary: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    if outcome == RunOutcome::Succeeded {
        let id = run_id.clone();
        let exec_thread = with_db(&state, move |conn| settle::exec_thread_of(conn, &id)).await?;
        if let Some(thread_id) = exec_thread {
            wait_turn_record(&thread_id).await;
        }
    }
    write(
        &state,
        &scope_token,
        "thread_schedule_settle",
        move |conn| {
            let settlement = Settlement {
                outcome,
                error_code: error_code.as_deref(),
                attention_reason: attention_reason.as_deref(),
                summary: summary.as_deref(),
            };
            let now_ms = now().timestamp_millis();
            delivery::settle(conn, &run_id, &settlement, process_lease_owner(), now_ms)
        },
    )
    .await
}

/// 运行记录分页（收件箱）：按 `due_at` 降序，`before` 为上一页的 `next_before`；`limit` 钳到
/// `THREAD_SCHEDULE_RUNS_PAGE_MAX`。
#[tauri::command]
#[specta::specta]
pub async fn thread_schedule_runs_list(
    state: State<'_, AppState>,
    unread_only: bool,
    limit: u32,
    before: Option<i64>,
) -> CommandResult<RunsPage> {
    core::runs_page(&state, unread_only, limit, before).await
}

/// 标为已读；`run_ids` 为空表示全部。返回实际改动的条数。
#[tauri::command]
#[specta::specta]
pub async fn thread_schedule_mark_read(
    state: State<'_, AppState>,
    run_ids: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<u32> {
    core::mark_read(&state, &scope_token, run_ids).await
}
