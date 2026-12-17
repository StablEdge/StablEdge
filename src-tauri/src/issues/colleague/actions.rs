//! 本人对一条派任务的动作（接受、拒绝、提交、通过、打回、取消、催一下）：按本机角色与迁移表
//! 先拦一遍，再交给命令层发 UB。纯函数，不碰网络；读库只为拿映射。
//!
//! StablEdge Me 没有同事派任务（经 UB 的 share，Q-604 乙）：只留 [`TaskAction`]（任务行上的数据），
//! 发 UB 的规划（[`Planned`]、[`plan_for`]、[`local_writable`]）只在团队版编。

use super::constants::status;
#[cfg(not(feature = "me"))]
use super::constants::{ROLE_ASSIGNEE, ROLE_ASSIGNER};
#[cfg(not(feature = "me"))]
use super::store::{self, TaskRow};
#[cfg(not(feature = "me"))]
use super::transitions::{check, may_nudge, Required, TaskActor};
#[cfg(not(feature = "me"))]
use crate::collab::share::task_types::TaskStatusBody;
#[cfg(all(test, not(feature = "me")))]
use crate::issues::codes::ISSUE_COLLEAGUE_TASK_NOT_FOUND;
#[cfg(not(feature = "me"))]
use crate::issues::codes::{IssueError, IssueResult, ISSUE_COLLEAGUE_TRANSITION};
#[cfg(not(feature = "me"))]
use crate::issues::sync_shared::todo::{ensure_writable, WriteKind};
#[cfg(not(feature = "me"))]
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

/// 前端传来的动作。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum TaskAction {
    Accept,
    Decline,
    Submit,
    Approve,
    Return,
    Cancel,
    Nudge,
    /// 只走本机：UB 已是 accepted、本机缺映射时补建待办（`accept::repair`），不发 UB。
    Repair,
    /// 只读本机：查这条 share 在本机有没有映射，有就带出那条任务（已结束、已归档的也算）。不连 UB、不写库。
    Lookup,
    /// 只在本机（Q272③a）：接收方「开始做」，记 `started_at`，不发 UB。
    Start,
    /// 只在本机：「撤回开始」，清 `started_at`，不发 UB。
    Unstart,
    /// 派出方「收回」（Q274）：UB 上取消，再把本机负责人改回自己、删映射（`recall`）。
    /// 由命令层单独编排，不走 [`plan_for`]。
    Recall,
}

impl TaskAction {
    /// 只在本机做、不发 UB 的动作。
    pub fn is_local(self) -> bool {
        matches!(
            self,
            Self::Repair | Self::Lookup | Self::Start | Self::Unstart
        )
    }

    /// 改状态接口的目标状态；催一下、补建没有。
    pub fn target(self) -> Option<&'static str> {
        match self {
            Self::Accept => Some(status::ACCEPTED),
            Self::Decline => Some(status::DECLINED),
            Self::Submit => Some(status::SUBMITTED),
            Self::Approve => Some(status::APPROVED),
            Self::Return => Some(status::RETURNED),
            Self::Cancel => Some(status::CANCELLED),
            Self::Nudge
            | Self::Repair
            | Self::Lookup
            | Self::Start
            | Self::Unstart
            | Self::Recall => None,
        }
    }
}

/// 要发给 UB 的那一步。
#[cfg(not(feature = "me"))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Planned {
    Status { row: TaskRow, body: TaskStatusBody },
    Nudge { row: TaskRow },
}

#[cfg(not(feature = "me"))]
fn denied(message: &str) -> IssueError {
    IssueError::new(ISSUE_COLLEAGUE_TRANSITION, message)
}

#[cfg(not(feature = "me"))]
fn actor_of(row: &TaskRow) -> TaskActor {
    if row.info.role == ROLE_ASSIGNER {
        TaskActor::Assigner
    } else {
        debug_assert_eq!(row.info.role, ROLE_ASSIGNEE);
        TaskActor::Assignee
    }
}

/// 发 UB 之前取本机映射：映射到的任务是 UB 拉回的只读镜像（Q242）时返回
/// `ISSUE_SYNC_READ_ONLY`，命令层到此为止、不发 UB。没有映射返回 `None`（接收方第一次接受 / 拒绝）。
#[cfg(not(feature = "me"))]
pub fn local_writable(conn: &Connection, share_uuid: &str) -> IssueResult<Option<TaskRow>> {
    let row = store::by_share(conn, share_uuid)?;
    if let Some(row) = &row {
        ensure_writable(conn, &row.issue_id, WriteKind::Execution)?;
    }
    Ok(row)
}

/// 按本机映射规划这一步。`text` 是原因（拒绝、打回、取消）或交付说明（提交）。
/// 命令层经 [`local_writable`] 取映射后直接调 [`plan_for`]，这里只留给测试。
#[cfg(all(test, not(feature = "me")))]
pub fn plan(
    conn: &Connection,
    share_uuid: &str,
    action: TaskAction,
    text: Option<&str>,
    suggest_user_uuid: Option<&str>,
) -> IssueResult<Planned> {
    let row = store::by_share(conn, share_uuid)?
        .ok_or_else(|| IssueError::new(ISSUE_COLLEAGUE_TASK_NOT_FOUND, "本机没有这条派任务"))?;
    plan_for(row, action, text, suggest_user_uuid)
}

/// `plan` 的纯函数部分。
#[cfg(not(feature = "me"))]
pub fn plan_for(
    row: TaskRow,
    action: TaskAction,
    text: Option<&str>,
    suggest_user_uuid: Option<&str>,
) -> IssueResult<Planned> {
    if action.is_local() || action == TaskAction::Recall {
        return Err(denied("补建待办、查本机映射、开始做只在本机做，不发 UB"));
    }
    let actor = actor_of(&row);
    let Some(target) = action.target() else {
        if !may_nudge(&row.info.status, actor) {
            return Err(denied("只有派出方能在对方还没接受时催一下"));
        }
        return Ok(Planned::Nudge { row });
    };
    let required =
        check(&row.info.status, target, actor).ok_or_else(|| denied("当前状态下不能做这一步"))?;
    let text = text
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_owned);
    let mut body = TaskStatusBody {
        status: target.to_owned(),
        ..TaskStatusBody::default()
    };
    match required {
        Required::Reason if text.is_none() => return Err(denied("这一步要写原因")),
        Required::Summary if text.is_none() => return Err(denied("提交前要写交付说明")),
        Required::Summary => body.summary = text,
        Required::Reason | Required::Nothing => body.reason = text,
    }
    if action == TaskAction::Decline {
        body.suggest_user_uuid = suggest_user_uuid
            .map(str::trim)
            .filter(|u| !u.is_empty())
            .map(str::to_owned);
    }
    Ok(Planned::Status { row, body })
}
