//! 外部任务「允许运行命令和联网」的生效值（宿主方案 v2）：
//! 有手动值用手动值，没有就用现算的默认值。允许即封顶 `local_edit`，不允许即
//! `no_exec`；Q315 的其余守门不变，放开也不交出密钥。
//!
//! - 手动值：`exec_cap`（允许）/ `exec_cap_revoked`（不允许）/ `exec_cap_cleared`（清除、跟随默认）三种
//!   intake 事件里按写入先后（rowid）取最新一条，不按 `at` 排（防本机时钟回拨）。
//! - 默认值（命中即停）：不是收到的同事派任务 → 不允许（`external_source`）；派发人是垂直上级
//!   （[`super::assigner_relation`] 快照）→ 允许；派发人在本人的派发白名单里且未到期
//!   （[`super::dispatch_allowlist`]）→ 允许（`allowlisted`）；上级关系快照没有或已过期 → 不允许
//!   （`relation_unknown`，前端据此不说「不是你的上级」；关系拉到后可能变成允许，所以排在「已到期」
//!   前面）；仍在名单但已到期 → 不允许（`allowlist_lapsed`）；其余（不在名单、已移出、派发人已不是
//!   本企业在职成员）→ 不允许（`not_allowlisted`）。
//! - 默认值不落库、每次判定现算；收回或到期都不中断正在跑的命令，从下一次放行判定起生效。

use super::assigner_relation::{relation, Relation};
use super::codes::IssueResult;
use super::colleague::constants::ROLE_ASSIGNEE;
use super::colleague::store as task_store;
use super::dispatch_allowlist::{standing, Standing};
use super::intake::store::event_kind;
use super::store::now_ms;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

/// 垂直上级派来的任务，接收人能否单条改成「不允许」。只在这里定义：状态里以 `manualEditable` 带给
/// 前端（前端只读、不另存），收回命令也读它。维护者代判（待用户复核）：可以改；改成只读只动这一处和用例。
pub const VERTICAL_SUPERIOR_MANUAL_DENY: bool = true;

/// 允许 / 不允许。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ExecChoice {
    Allow,
    Deny,
}

impl ExecChoice {
    pub fn allows(self) -> bool {
        self == ExecChoice::Allow
    }
}

/// 默认值的原因。`relation_unknown`：同事派任务的上级关系还没拉到或已过期（按不允许）；
/// `allowlisted` / `allowlist_lapsed`：派发人在本人的派发白名单里、未到期 / 已到期。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ExecDefaultReason {
    VerticalSuperior,
    Allowlisted,
    NotAllowlisted,
    AllowlistLapsed,
    ExternalSource,
    RelationUnknown,
}

/// 现算的默认值。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExecDefault {
    pub value: ExecChoice,
    pub reason: ExecDefaultReason,
}

impl ExecDefault {
    fn deny(reason: ExecDefaultReason) -> Self {
        Self {
            value: ExecChoice::Deny,
            reason,
        }
    }

    /// 本条能否手动改：垂直上级派来的、且 [`VERTICAL_SUPERIOR_MANUAL_DENY`] 为假时只读。
    pub fn manual_editable(self) -> bool {
        VERTICAL_SUPERIOR_MANUAL_DENY || self.reason != ExecDefaultReason::VerticalSuperior
    }
}

/// 手动值：三种事件里最新一条；`None` 表示从没设过或已清除（跟随默认）。
pub fn manual(conn: &Connection, issue_id: &str) -> IssueResult<Option<ExecChoice>> {
    let latest: Option<String> = conn
        .query_row(
            "SELECT x.kind FROM issue_intake k JOIN issue_intake_event x ON x.intake_id = k.id
             WHERE k.issue_id = ?1 AND x.kind IN (?2, ?3, ?4)
             ORDER BY x.rowid DESC LIMIT 1",
            params![
                issue_id,
                event_kind::EXEC_CAP,
                event_kind::EXEC_CAP_REVOKED,
                event_kind::EXEC_CAP_CLEARED
            ],
            |row| row.get(0),
        )
        .optional()?;
    Ok(match latest.as_deref() {
        Some(event_kind::EXEC_CAP) => Some(ExecChoice::Allow),
        Some(event_kind::EXEC_CAP_REVOKED) => Some(ExecChoice::Deny),
        _ => None,
    })
}

/// 本机作为接收方收到的同事派任务：对应的 share_uuid；不是就 `None`。
#[cfg_attr(feature = "me", allow(dead_code))]
pub fn received_share(conn: &Connection, issue_id: &str) -> IssueResult<Option<String>> {
    Ok(received(conn, issue_id)?.map(|(share_uuid, _)| share_uuid))
}

/// 本机收到的同事派任务：`(share_uuid, 派发人 user_uuid)`。接收方的任务行里 `assignee_user_uuid`
/// 记的是对方（派发人），见 `colleague::accept`。
fn received(conn: &Connection, issue_id: &str) -> IssueResult<Option<(String, String)>> {
    Ok(task_store::by_issue(conn, issue_id)?
        .filter(|row| row.info.role == ROLE_ASSIGNEE)
        .map(|row| (row.info.share_uuid, row.info.assignee_user_uuid)))
}

fn allow(reason: ExecDefaultReason) -> ExecDefault {
    ExecDefault {
        value: ExecChoice::Allow,
        reason,
    }
}

/// 默认值（调用方已确认是外部任务）。顺序见模块注释。
pub fn default_for(conn: &Connection, issue_id: &str) -> IssueResult<ExecDefault> {
    let Some((share_uuid, assigner)) = received(conn, issue_id)? else {
        return Ok(ExecDefault::deny(ExecDefaultReason::ExternalSource));
    };
    let related = relation(conn, &share_uuid);
    Ok(default_from(related, || {
        standing(conn, &assigner, now_ms())
    }))
}

/// 同事派任务的默认值，只按上级关系和白名单情况算（顺序见模块注释）。[`default_for`] 和
/// Agent 接受卡的只读预览（`issues::agent_inbox`，派任务还没落本机时）共用这一处。
pub fn default_from(related: Relation, standing: impl FnOnce() -> Standing) -> ExecDefault {
    if related == Relation::Superior {
        return allow(ExecDefaultReason::VerticalSuperior);
    }
    match (standing(), related) {
        (Standing::Allowlisted, _) => allow(ExecDefaultReason::Allowlisted),
        (_, Relation::Unknown) => ExecDefault::deny(ExecDefaultReason::RelationUnknown),
        (Standing::Lapsed, _) => ExecDefault::deny(ExecDefaultReason::AllowlistLapsed),
        _ => ExecDefault::deny(ExecDefaultReason::NotAllowlisted),
    }
}

/// 拒绝原因的补充说明：没有手动值、且是因为上级关系还没拉到或已过期才不允许时，提示稍后重试
/// （后台已在重拉）。不是失败，照常按不允许拒绝，也不给绕路的说法。
pub const RELATION_PENDING_HINT: &str = "；正在核对派发关系，请稍后重试";

/// 被拒时附在原因后面的说明（见 [`RELATION_PENDING_HINT`]）；其余情况为空串。
pub fn deny_hint(conn: &Connection, issue_id: &str) -> &'static str {
    let pending = matches!(manual(conn, issue_id), Ok(None))
        && matches!(
            default_for(conn, issue_id),
            Ok(found) if found.reason == ExecDefaultReason::RelationUnknown
        );
    if pending {
        RELATION_PENDING_HINT
    } else {
        ""
    }
}

/// 生效值是不是「允许」（调用方已确认是外部任务）。
pub fn allowed(conn: &Connection, issue_id: &str) -> IssueResult<bool> {
    match manual(conn, issue_id)? {
        Some(choice) => Ok(choice.allows()),
        None => Ok(default_for(conn, issue_id)?.value.allows()),
    }
}
