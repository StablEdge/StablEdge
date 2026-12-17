//! 办公室的任务卡片（`team_task`）：负责人每派一次新活就是一张卡片，打回、追问后再派仍是同一张。
//!
//! 状态只由 sidecar 经网关推进，界面只读：
//! `running` → 成员打勾交付 → `review` → 负责人验收 → `accepted` / 打回 `rejected`；
//! 成员没打勾就交回同样记 `rejected`（`ticked = false`）；提问 → `todo`；中止、失败、应用重启 → `interrupted`。
//! 同一成员在一间办公室里同一时间只做一张卡片。

use super::codes::*;
use super::constants::{
    TASK_DETAIL_MAX_CHARS, TASK_FILES_MAX, TASK_PROGRESS_MAX, TASK_PROGRESS_TEXT_MAX_CHARS,
    TASK_REASON_MAX_CHARS, TASK_RESULT_MAX_CHARS, TASK_TITLE_MAX_CHARS,
};
use super::conversations::get_conversation;
use super::store::{new_id, to_json};
use super::tasks_model::{clip, read_task, COLUMNS};
pub use super::tasks_model::{TaskProgress, TaskProgressKind, TeamTask, TeamTaskStatus};
use super::teams::get_team;
use rusqlite::{params, Connection, OptionalExtension};

/// 卡片只派给这间办公室所属团队的成员，负责人自己不建卡片。
fn check_member(conn: &Connection, thread_id: &str, member_id: &str) -> Result<(), TeamError> {
    let binding = get_conversation(conn, thread_id)?
        .ok_or_else(|| TeamError::new(TEAM_CONVERSATION_NOT_FOUND, "这条对话不属于任何团队"))?;
    let team = get_team(conn, &binding.team_id)?
        .ok_or_else(|| TeamError::new(TEAM_NOT_FOUND, "团队不存在"))?;
    if team.member_role_ids.iter().any(|id| id == member_id) {
        Ok(())
    } else {
        Err(TeamError::new(TEAM_MEMBER_NOT_FOUND, "成员不在这个团队里"))
    }
}

fn check_member_free(conn: &Connection, thread_id: &str, member_id: &str) -> Result<(), TeamError> {
    let busy: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM team_task
             WHERE thread_id = ?1 AND member_id = ?2 AND status = 'running')",
        [thread_id, member_id],
        |row| row.get(0),
    )?;
    if busy {
        return Err(TeamError::new(
            TEAM_TASK_MEMBER_BUSY,
            "这个成员手上还有没做完的卡片",
        ));
    }
    Ok(())
}

pub fn get_task(
    conn: &Connection,
    thread_id: &str,
    task_id: &str,
) -> rusqlite::Result<Option<TeamTask>> {
    conn.query_row(
        &format!("SELECT {COLUMNS} FROM team_task WHERE thread_id = ?1 AND id = ?2"),
        [thread_id, task_id],
        read_task,
    )
    .optional()
}

fn require_task(conn: &Connection, thread_id: &str, task_id: &str) -> Result<TeamTask, TeamError> {
    get_task(conn, thread_id, task_id)?
        .ok_or_else(|| TeamError::new(TEAM_TASK_NOT_FOUND, "没有这张卡片"))
}

fn require_status(task: &TeamTask, allowed: &[TeamTaskStatus]) -> Result<(), TeamError> {
    if allowed.contains(&task.status) {
        return Ok(());
    }
    Err(TeamError::new(
        TEAM_TASK_STATE,
        format!("卡片现在是 {}，不能这样操作", task.status.as_str()),
    ))
}

/// 按派出先后。
pub fn list_tasks(conn: &Connection, thread_id: &str) -> rusqlite::Result<Vec<TeamTask>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM team_task WHERE thread_id = ?1 ORDER BY created_at, rowid"
    ))?;
    let rows = stmt.query_map([thread_id], read_task)?;
    rows.collect()
}

fn push_progress(task: &mut TeamTask, kind: TaskProgressKind, text: &str, now: i64) {
    push_step(task, kind, text, None, now);
}

fn push_step(
    task: &mut TeamTask,
    kind: TaskProgressKind,
    text: &str,
    peer: Option<String>,
    now: i64,
) {
    task.progress.push(TaskProgress {
        at: now,
        kind,
        text: clip(text, TASK_PROGRESS_TEXT_MAX_CHARS),
        peer,
    });
    // 先丢最早的工具步骤，派活、交付、验收这些节点尽量留着。
    while task.progress.len() > TASK_PROGRESS_MAX {
        let oldest = task
            .progress
            .iter()
            .position(|step| step.kind == TaskProgressKind::Tool)
            .unwrap_or(0);
        task.progress.remove(oldest);
    }
}

fn save(conn: &Connection, task: &TeamTask, now: i64) -> Result<TeamTask, TeamError> {
    conn.execute(
        "UPDATE team_task SET detail = ?1, status = ?2, ticked = ?3, result = ?4, files_json = ?5,
             reject_reason = ?6, progress_json = ?7, attempt = ?8, worker_id = ?9, updated_at = ?10
         WHERE thread_id = ?11 AND id = ?12",
        params![
            task.detail,
            task.status.as_str(),
            task.ticked,
            task.result,
            to_json(&task.files)?,
            task.reject_reason,
            to_json(&task.progress)?,
            task.attempt,
            task.worker_id,
            now,
            task.thread_id,
            task.id,
        ],
    )?;
    require_task(conn, &task.thread_id, &task.id)
}

/// 派一张新卡片，直接进入执行中。
pub fn create_task(
    conn: &Connection,
    thread_id: &str,
    member_id: &str,
    detail: &str,
    worker_id: &str,
    now: i64,
) -> Result<TeamTask, TeamError> {
    if detail.trim().is_empty() {
        return Err(TeamError::new(TEAM_INVALID_INPUT, "任务不能为空"));
    }
    check_member(conn, thread_id, member_id)?;
    check_member_free(conn, thread_id, member_id)?;
    let id = new_id();
    let progress = vec![TaskProgress {
        at: now,
        kind: TaskProgressKind::Start,
        text: String::new(),
        peer: None,
    }];
    conn.execute(
        "INSERT INTO team_task (id, thread_id, member_id, title, detail, status, ticked, result,
             files_json, reject_reason, progress_json, attempt, worker_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'running', 0, '', '[]', '', ?6, 1, ?7, ?8, ?8)",
        params![
            id,
            thread_id,
            member_id,
            clip(
                detail.lines().next().unwrap_or_default(),
                TASK_TITLE_MAX_CHARS
            ),
            clip(detail, TASK_DETAIL_MAX_CHARS),
            to_json(&progress)?,
            worker_id,
            now,
        ],
    )?;
    require_task(conn, thread_id, &id)
}

/// 同一张卡片再派一次：回答提问、追问没打勾的原因、打回或中断后重做。
/// 打回与中断之后算新的一次尝试；`note` 是这次给成员的话。
pub fn redispatch_task(
    conn: &Connection,
    thread_id: &str,
    task_id: &str,
    note: &str,
    worker_id: &str,
    now: i64,
) -> Result<TeamTask, TeamError> {
    let mut task = require_task(conn, thread_id, task_id)?;
    require_status(
        &task,
        &[
            TeamTaskStatus::Todo,
            TeamTaskStatus::Rejected,
            TeamTaskStatus::Interrupted,
        ],
    )?;
    check_member_free(conn, thread_id, &task.member_id)?;
    if task.status != TeamTaskStatus::Todo {
        task.attempt += 1;
    }
    task.status = TeamTaskStatus::Running;
    task.worker_id = worker_id.to_owned();
    push_progress(&mut task, TaskProgressKind::Start, note, now);
    save(conn, &task, now)
}

/// 执行中的步骤：成员的工具调用，负责人的补充要求，成员问同事与同事的回答（`peer` 是同事）。
pub fn record_progress(
    conn: &Connection,
    thread_id: &str,
    task_id: &str,
    kind: TaskProgressKind,
    text: &str,
    peer: Option<&str>,
    now: i64,
) -> Result<TeamTask, TeamError> {
    let consult = matches!(
        kind,
        TaskProgressKind::Consult | TaskProgressKind::ConsultReply
    );
    if !consult && !matches!(kind, TaskProgressKind::Tool | TaskProgressKind::Steer) {
        return Err(TeamError::new(
            TEAM_INVALID_INPUT,
            "只能记录工具步骤、补充要求或问同事",
        ));
    }
    let peer = peer.map(str::trim).filter(|id| !id.is_empty());
    if consult != peer.is_some() {
        return Err(TeamError::new(TEAM_INVALID_INPUT, "问同事的记录要写明同事"));
    }
    let mut task = require_task(conn, thread_id, task_id)?;
    require_status(&task, &[TeamTaskStatus::Running])?;
    if let Some(peer) = peer {
        check_member(conn, thread_id, peer)?;
    }
    push_step(&mut task, kind, text, peer.map(str::to_owned), now);
    save(conn, &task, now)
}

/// 成员交回：打了勾进待验收，没打勾直接算未通过，由负责人去问原因。
pub fn submit_task(
    conn: &Connection,
    thread_id: &str,
    task_id: &str,
    ticked: bool,
    summary: &str,
    files: Vec<String>,
    now: i64,
) -> Result<TeamTask, TeamError> {
    let mut task = require_task(conn, thread_id, task_id)?;
    require_status(&task, &[TeamTaskStatus::Running])?;
    task.ticked = ticked;
    task.result = clip(summary, TASK_RESULT_MAX_CHARS);
    task.files = files
        .into_iter()
        .map(|file| file.trim().to_owned())
        .filter(|file| !file.is_empty())
        .take(TASK_FILES_MAX)
        .collect();
    task.reject_reason = String::new();
    task.status = if ticked {
        TeamTaskStatus::Review
    } else {
        TeamTaskStatus::Rejected
    };
    push_progress(&mut task, TaskProgressKind::Submit, summary, now);
    save(conn, &task, now)
}

/// 成员向负责人提问：卡片回到待执行，负责人回答时再派。
pub fn ask_on_task(
    conn: &Connection,
    thread_id: &str,
    task_id: &str,
    question: &str,
    now: i64,
) -> Result<TeamTask, TeamError> {
    let mut task = require_task(conn, thread_id, task_id)?;
    require_status(&task, &[TeamTaskStatus::Running])?;
    task.status = TeamTaskStatus::Todo;
    push_progress(&mut task, TaskProgressKind::Question, question, now);
    save(conn, &task, now)
}

/// 执行没有正常收尾：被中止（`Interrupt`）或出错（`Fail`）。
pub fn end_task(
    conn: &Connection,
    thread_id: &str,
    task_id: &str,
    kind: TaskProgressKind,
    text: &str,
    now: i64,
) -> Result<TeamTask, TeamError> {
    if !matches!(kind, TaskProgressKind::Interrupt | TaskProgressKind::Fail) {
        return Err(TeamError::new(TEAM_INVALID_INPUT, "只能记为中止或失败"));
    }
    let mut task = require_task(conn, thread_id, task_id)?;
    require_status(&task, &[TeamTaskStatus::Running])?;
    task.status = TeamTaskStatus::Interrupted;
    push_progress(&mut task, kind, text, now);
    save(conn, &task, now)
}

/// 负责人验收：只验待验收的卡片，打回必须写原因。
pub fn review_task(
    conn: &Connection,
    thread_id: &str,
    task_id: &str,
    accept: bool,
    reason: &str,
    now: i64,
) -> Result<TeamTask, TeamError> {
    let mut task = require_task(conn, thread_id, task_id)?;
    require_status(&task, &[TeamTaskStatus::Review])?;
    let reason = clip(reason, TASK_REASON_MAX_CHARS);
    if accept {
        task.status = TeamTaskStatus::Accepted;
        push_progress(&mut task, TaskProgressKind::Accept, &reason, now);
    } else {
        if reason.is_empty() {
            return Err(TeamError::new(TEAM_INVALID_INPUT, "打回要写原因"));
        }
        task.status = TeamTaskStatus::Rejected;
        task.reject_reason = reason.clone();
        push_progress(&mut task, TaskProgressKind::Reject, &reason, now);
    }
    save(conn, &task, now)
}

/// 还在执行中的卡片全部记为中断：整轮被中止，或新的一轮开始时发现上一轮没收尾（应用重启）。
pub fn interrupt_running(conn: &Connection, thread_id: &str, now: i64) -> Result<usize, TeamError> {
    let running: Vec<TeamTask> = list_tasks(conn, thread_id)?
        .into_iter()
        .filter(|task| task.status == TeamTaskStatus::Running)
        .collect();
    for mut task in running.iter().cloned() {
        task.status = TeamTaskStatus::Interrupted;
        push_progress(&mut task, TaskProgressKind::Interrupt, "", now);
        save(conn, &task, now)?;
    }
    Ok(running.len())
}
