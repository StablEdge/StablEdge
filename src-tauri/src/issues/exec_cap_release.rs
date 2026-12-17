//! 外部任务「允许运行命令和联网」的手动值（Q315 / Q321，宿主方案 v2）：本人在接入卡片勾选或在任务
//! 详情页点「允许」记 intake 事件 `exec_cap`，点「不允许」记 `exec_cap_revoked`，「跟随默认」记
//! `exec_cap_cleared`。事件只追加，按最新一条定手动值，没有手动值用现算的默认值
//! （[`super::exec_cap_choice`]）。允许只到 `local_edit`；改动不中断正在跑的命令，调用方触发
//! `issue_events::changed` 让封顶缓存失效，下一次放行判定起生效。
//!
//! 只对外部任务有效（[`super::exec_cap_derive::is_external`]）；非外部任务一律以 [`ISSUE_INVALID_INPUT`]
//! 拒绝，免得界面以为改了什么。

use super::codes::{IssueError, IssueResult, ISSUE_INVALID_INPUT};
use super::exec_cap::{CAP_LOCAL_EDIT, CAP_NO_EXEC};
use super::exec_cap_choice::{default_for, manual, ExecChoice, ExecDefaultReason};
use super::exec_cap_derive::is_external;
use super::intake::store::{add_event, event_kind};
use super::model::Phase;
use super::store::now_ms;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

pub const NOT_EXTERNAL_MESSAGE: &str = "只有外部来源的任务才有执行封顶，不需要放开";
pub const NO_INTAKE_MESSAGE: &str = "找不到这条任务的接入记录，无法放开";
pub const SUPERIOR_LOCKED_MESSAGE: &str = "上级派来的任务不能单条改成不允许";

/// 任务详情里的执行封顶状态。`cap` 只在外部任务上有值：`no_exec` / `local_edit`（即生效值）。
/// 其余字段是宿主方案 v2 新增，旧宿主不带；`manual` 为 `null` 表示跟随默认。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueExecCapState {
    pub issue_id: String,
    pub external: bool,
    pub cap: Option<String>,
    /// 为假时前端整行不显示（不是外部任务，或任务已结束）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub applicable: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub effective: Option<ExecChoice>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub default_value: Option<ExecChoice>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub default_reason: Option<ExecDefaultReason>,
    #[serde(default)]
    #[specta(optional)]
    pub manual: Option<ExecChoice>,
    /// 宿主常量 `VERTICAL_SUPERIOR_MANUAL_DENY` 决定；前端只读。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub manual_editable: Option<bool>,
}

pub fn state(conn: &Connection, issue_id: &str) -> IssueResult<IssueExecCapState> {
    let row = super::rows::get(conn, issue_id, now_ms())?;
    if !is_external(conn, issue_id)? {
        return Ok(IssueExecCapState {
            issue_id: issue_id.to_owned(),
            applicable: Some(false),
            ..IssueExecCapState::default()
        });
    }
    let manual = manual(conn, issue_id)?;
    let default = default_for(conn, issue_id)?;
    let effective = manual.unwrap_or(default.value);
    let cap = if effective.allows() {
        CAP_LOCAL_EDIT
    } else {
        CAP_NO_EXEC
    };
    Ok(IssueExecCapState {
        issue_id: issue_id.to_owned(),
        external: true,
        cap: Some(cap.to_owned()),
        applicable: Some(row.record.phase == Phase::Open),
        effective: Some(effective),
        default_value: Some(default.value),
        default_reason: Some(default.reason),
        manual,
        manual_editable: Some(default.manual_editable()),
    })
}

/// 接入时勾选放开：在同一事务里记事件（调用方已确认是外部交接）。
pub fn record(conn: &Connection, intake_id: &str, issue_id: &str, now: i64) -> IssueResult<()> {
    add_event(conn, intake_id, event_kind::EXEC_CAP, issue_id, now)
}

/// 非外部交接路径收到放开：拒绝。
pub fn reject_if_requested(allow_exec: bool) -> IssueResult<()> {
    if allow_exec {
        return Err(IssueError::new(ISSUE_INVALID_INPUT, NOT_EXTERNAL_MESSAGE));
    }
    Ok(())
}

fn external_state(conn: &Connection, issue_id: &str) -> IssueResult<IssueExecCapState> {
    let current = state(conn, issue_id)?;
    if !current.external {
        return Err(IssueError::new(ISSUE_INVALID_INPUT, NOT_EXTERNAL_MESSAGE));
    }
    Ok(current)
}

/// 手动值已经是 `target`，或没有手动值但默认值恒为 `target`（其他外部来源恒为不允许）：不用再记。
/// 默认值会变的（上级关系、白名单）即使眼下等于 `target` 也要记下手动值，免得本人选了「不允许」、
/// 关系拉到以后又变成允许。
fn settled(current: &IssueExecCapState, target: ExecChoice) -> bool {
    match current.manual {
        Some(manual) => manual == target,
        None => {
            current.default_reason == Some(ExecDefaultReason::ExternalSource)
                && current.default_value == Some(target)
        }
    }
}

/// 设为允许（宿主命令 `issue_exec_cap_release`，本人确认一次）：手动值记为允许；已是则原样返回。
pub fn release(conn: &Connection, issue_id: &str, now: i64) -> IssueResult<IssueExecCapState> {
    let current = external_state(conn, issue_id)?;
    if settled(&current, ExecChoice::Allow) {
        return Ok(current);
    }
    record(conn, &first_intake(conn, issue_id)?, issue_id, now)?;
    state(conn, issue_id)
}

/// 设为不允许（宿主命令 `issue_exec_cap_revoke`）：手动值记为不允许，封顶回到 `no_exec`；已是则原样返回。
/// 上级派来的且常量不许单条改时拒绝。之后仍可再允许，按最新一条事件定状态。
pub fn revoke(conn: &Connection, issue_id: &str, now: i64) -> IssueResult<IssueExecCapState> {
    let current = external_state(conn, issue_id)?;
    if settled(&current, ExecChoice::Deny) {
        return Ok(current);
    }
    if current.manual_editable == Some(false) {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            SUPERIOR_LOCKED_MESSAGE,
        ));
    }
    let intake_id = first_intake(conn, issue_id)?;
    add_event(
        conn,
        &intake_id,
        event_kind::EXEC_CAP_REVOKED,
        issue_id,
        now,
    )?;
    state(conn, issue_id)
}

/// 清除手动值、跟随默认（宿主命令 `issue_exec_cap_clear`）。本来没有手动值的原样返回、不记事件。
pub fn clear(conn: &Connection, issue_id: &str, now: i64) -> IssueResult<IssueExecCapState> {
    let current = external_state(conn, issue_id)?;
    if current.manual.is_none() {
        return Ok(current);
    }
    let intake_id = first_intake(conn, issue_id)?;
    add_event(
        conn,
        &intake_id,
        event_kind::EXEC_CAP_CLEARED,
        issue_id,
        now,
    )?;
    state(conn, issue_id)
}

/// 任务最早的一条接入记录；三种手动值事件都挂在它下面。
fn first_intake(conn: &Connection, issue_id: &str) -> IssueResult<String> {
    let intake_id: Option<String> = conn
        .query_row(
            "SELECT id FROM issue_intake WHERE issue_id = ?1 ORDER BY decided_at, id LIMIT 1",
            [issue_id],
            |row| row.get(0),
        )
        .optional()?;
    intake_id.ok_or_else(|| IssueError::new(ISSUE_INVALID_INPUT, NO_INTAKE_MESSAGE))
}
