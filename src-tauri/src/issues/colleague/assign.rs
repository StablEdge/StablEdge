//! 派出方：把一条任务派给同事。网络调用（`ShareClient::create_task`）在命令层，这里只做
//! 发前组装（[`task_definition`]）与派出成功后的落库（[`record_assigned`]），都是同步、可测的。
//!
//! 只发契约允许接收方看到的内容：标题、描述、验收标准（作为完成标准）、截止、附言，以及本人填的
//! `url` 种类链接。执行对话、来源渠道、外部来源链接、本地关联（分支、提交、PR、提醒）一律不发。

use super::constants::{
    status, HISTORY_ACTOR_COLLEAGUE_PREFIX, ROLE_ASSIGNEE, ROLE_ASSIGNER,
    TASK_DESCRIPTION_MAX_CHARS, TASK_DONE_CRITERIA_MAX_CHARS, TASK_LINKS_MAX, TASK_NOTE_MAX_CHARS,
    TASK_TITLE_MAX_CHARS,
};
use super::model::IssueColleagueInfo;
use super::store::{self, iso_ms, TaskRow};
use super::transitions::in_flight;
#[cfg(all(test, not(feature = "me")))]
use crate::collab::share::task_types::ShareTaskInput;
use crate::collab_types::task_views::{ShareTaskDefinition, ShareTaskLink, ShareTaskState};
use crate::issues::codes::{
    IssueError, IssueResult, ISSUE_COLLEAGUE_DISABLED, ISSUE_COLLEAGUE_IN_FLIGHT,
    ISSUE_INVALID_INPUT, ISSUE_STATE,
};
use crate::issues::constants::{history_kind as hk, HISTORY_ACTOR_SELF};
use crate::issues::delivery;
use crate::issues::model::{Activity, AssigneeKind, IssueRecord, LinkKind, Phase, ReviewerKind};
use crate::issues::rows::{self, add_history};
use crate::issues::validate;
use rusqlite::{params, Connection};

/// 开关关着时，派给同事与派任务的各项动作一律拒绝。开关由命令层传入（测试可注入）。
pub fn ensure_enabled(enabled: bool) -> IssueResult<()> {
    if enabled {
        return Ok(());
    }
    Err(disabled())
}

/// 「派给同事还没开放」（开关关着；StablEdge Me 没有同事派任务，也回这个）。
pub fn disabled() -> IssueError {
    IssueError::new(ISSUE_COLLEAGUE_DISABLED, "派给同事还没开放")
}

/// 派给同事前的检查（不改库）：同事派来的任务不能再转派给别的同事（UB 5637）。
pub fn ensure_forwardable(conn: &Connection, issue_id: &str) -> IssueResult<()> {
    if store::by_issue(conn, issue_id)?.is_some_and(|row| row.info.role == ROLE_ASSIGNEE) {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            "同事派来的任务不能再派给别的同事",
        ));
    }
    Ok(())
}

/// 本机作为派出方、还没到终态的那条派任务（改派、收回前要先取消它）。
pub fn in_flight_task(conn: &Connection, issue_id: &str) -> IssueResult<Option<TaskRow>> {
    Ok(store::by_issue(conn, issue_id)?
        .filter(|row| row.info.role == ROLE_ASSIGNER && in_flight(&row.info.status)))
}

fn clip(text: &str, max: usize) -> String {
    text.trim().chars().take(max).collect()
}

fn optional(text: &str, max: usize) -> Option<String> {
    Some(clip(text, max)).filter(|t| !t.is_empty())
}

/// 能派出的任务：未结束、没被停止。
pub fn open_issue(conn: &Connection, issue_id: &str, now: i64) -> IssueResult<IssueRecord> {
    let issue = rows::get(conn, issue_id, now)?.record;
    if issue.phase != Phase::Open || issue.stopped {
        return Err(IssueError::new(ISSUE_STATE, "任务已结束，不能派给同事"));
    }
    Ok(issue)
}

/// 发前组装 `task`（见 [`task_definition`]），带上本次派出的 `request_id`。只留给测试（团队版）。
#[cfg(all(test, not(feature = "me")))]
pub fn task_input(
    conn: &Connection,
    issue_id: &str,
    request_id: &str,
    due_wire: Option<&str>,
    note: Option<&str>,
    now: i64,
) -> IssueResult<ShareTaskInput> {
    Ok(ShareTaskInput {
        request_id: validate::id("request_id", request_id)?,
        definition: task_definition(conn, issue_id, due_wire, note, now)?,
    })
}

/// 发前组装任务定义。`due_wire` 是前端 `dueWire.ts` 换好的 ISO 8601，原样透传；
/// `url` 链接超过 [`TASK_LINKS_MAX`] 条整体拒绝，不截断。还有在途派任务时拒绝（`details.key` 是它的
/// share_uuid），命令层先取消它再来。
pub fn task_definition(
    conn: &Connection,
    issue_id: &str,
    due_wire: Option<&str>,
    note: Option<&str>,
    now: i64,
) -> IssueResult<ShareTaskDefinition> {
    let issue = open_issue(conn, issue_id, now)?;
    if let Some(row) = in_flight_task(conn, issue_id)? {
        return Err(IssueError::new(
            ISSUE_COLLEAGUE_IN_FLIGHT,
            "这条任务还有在途的派任务，先取消它",
        )
        .with_key(row.info.share_uuid));
    }
    let urls: Vec<ShareTaskLink> = rows::links(conn, issue_id)?
        .into_iter()
        .filter(|link| link.kind == LinkKind::Url && !link.deleted)
        .map(|link| -> IssueResult<ShareTaskLink> {
            Ok(ShareTaskLink {
                summary: None,
                url: validate::https_url(&link.value)?,
            })
        })
        .collect::<IssueResult<_>>()?;
    if urls.len() > TASK_LINKS_MAX {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            format!("派给同事最多带 {TASK_LINKS_MAX} 条链接"),
        ));
    }
    let note = note
        .map(|n| validate::text("附言", n, TASK_NOTE_MAX_CHARS))
        .transpose()?
        .filter(|n| !n.is_empty());
    Ok(ShareTaskDefinition {
        title: clip(&issue.title, TASK_TITLE_MAX_CHARS),
        description: optional(&issue.description, TASK_DESCRIPTION_MAX_CHARS),
        done_criteria: optional(&issue.acceptance, TASK_DONE_CRITERIA_MAX_CHARS),
        due_at: due_wire
            .map(str::trim)
            .filter(|d| !d.is_empty())
            .map(str::to_owned),
        note,
        links: urls,
    })
}

/// 派出时接收方的身份。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Assignee {
    pub user_uuid: String,
    pub display: String,
}

/// 派出成功后落库：映射记为派出方；负责人改成同事、没有本机对话、进展回到 Idle；验收人改回本人
/// （同事交付后由本人验收）；没送出的投递作废；历史记 `dispatched`（actor = 本人，正文
/// `colleague:<user_uuid>`）。
pub fn record_assigned(
    conn: &Connection,
    issue_id: &str,
    share_uuid: &str,
    assignee: &Assignee,
    task: &ShareTaskState,
    now: i64,
) -> IssueResult<IssueRecord> {
    open_issue(conn, issue_id, now)?;
    let status = if task.status.is_empty() {
        status::PENDING.to_owned()
    } else {
        task.status.clone()
    };
    store::upsert(
        conn,
        &TaskRow {
            issue_id: issue_id.to_owned(),
            info: IssueColleagueInfo {
                share_uuid: share_uuid.to_owned(),
                request_id: task.request_id.clone(),
                role: ROLE_ASSIGNER.to_owned(),
                assignee_user_uuid: assignee.user_uuid.clone(),
                assignee_display: assignee.display.clone(),
                status,
                status_at: iso_ms(task.status_at.as_deref(), now),
                reason: None,
                reason_code: None,
                suggest_user_uuid: None,
                submitted_summary: None,
                started_at: None,
            },
        },
        now,
    )?;
    conn.execute(
        "UPDATE issue SET assignee_kind = ?1, assignee_thread_id = NULL, reviewer_kind = ?2,
             reviewer_thread_id = NULL, activity = ?3, activity_at = ?4, accepted = 0,
             question = NULL, updated_at = ?4, self_started_at = NULL
         WHERE id = ?5",
        params![
            AssigneeKind::Colleague.as_str(),
            ReviewerKind::Human.as_str(),
            Activity::Idle.as_str(),
            now,
            issue_id
        ],
    )?;
    delivery::drop_unsent(conn, issue_id)?;
    let text = format!("{HISTORY_ACTOR_COLLEAGUE_PREFIX}{}", assignee.user_uuid);
    add_history(
        conn,
        issue_id,
        HISTORY_ACTOR_SELF,
        hk::DISPATCHED,
        &text,
        now,
    )?;
    Ok(rows::get(conn, issue_id, now)?.record)
}
