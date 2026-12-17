//! `issue_colleague_task` 的读写。一条任务至多一条映射（`issue_id` 主键），一条派任务至多映射到
//! 一条任务（`share_uuid` 唯一）：「接受任务」与「加入待办」都按 share_uuid 落到同一条任务。

use super::model::IssueColleagueInfo;
use crate::issues::codes::IssueResult;
use rusqlite::{params, Connection, OptionalExtension, Row};

const SELECT: &str = "SELECT issue_id, share_uuid, request_id, role, assignee_user_uuid,
        assignee_display, status, status_at, reason, reason_code, suggest_user_uuid,
        submitted_summary, started_at
     FROM issue_colleague_task";

/// 映射一行：任务 id + 对外的派任务信息。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskRow {
    pub issue_id: String,
    pub info: IssueColleagueInfo,
}

fn map_row(row: &Row<'_>) -> rusqlite::Result<TaskRow> {
    Ok(TaskRow {
        issue_id: row.get(0)?,
        info: IssueColleagueInfo {
            share_uuid: row.get(1)?,
            request_id: row.get(2)?,
            role: row.get(3)?,
            assignee_user_uuid: row.get(4)?,
            assignee_display: row.get(5)?,
            status: row.get(6)?,
            status_at: row.get(7)?,
            reason: row.get(8)?,
            reason_code: row.get(9)?,
            suggest_user_uuid: row.get(10)?,
            submitted_summary: row.get(11)?,
            started_at: row.get(12)?,
        },
    })
}

pub fn by_share(conn: &Connection, share_uuid: &str) -> IssueResult<Option<TaskRow>> {
    Ok(conn
        .query_row(
            &format!("{SELECT} WHERE share_uuid = ?1"),
            [share_uuid.trim()],
            map_row,
        )
        .optional()?)
}

pub fn by_issue(conn: &Connection, issue_id: &str) -> IssueResult<Option<TaskRow>> {
    Ok(conn
        .query_row(
            &format!("{SELECT} WHERE issue_id = ?1"),
            [issue_id],
            map_row,
        )
        .optional()?)
}

/// 还没到终态的映射（同步时逐条去 UB 取最新状态），最多 `limit` 条，旧的在前。
pub fn in_flight(conn: &Connection, limit: usize) -> IssueResult<Vec<TaskRow>> {
    let ended = ended_list();
    let mut stmt = conn.prepare(&format!(
        "{SELECT} WHERE status NOT IN ({ended}) ORDER BY status_at, issue_id LIMIT ?1"
    ))?;
    let rows = stmt.query_map([limit as i64], map_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// 这一次同步要去 UB 取的映射：给了 share 只取那一条（已标成 `gone` 的也取，打开详情时能自愈）；
/// 否则取在途的前 `limit` 条，`gone`（Q278）是终态，批量同步不再 GET。
pub fn sync_targets(
    conn: &Connection,
    only: Option<&str>,
    limit: usize,
) -> IssueResult<Vec<TaskRow>> {
    Ok(match only {
        Some(share) => by_share(conn, share)?.into_iter().collect(),
        None => in_flight(conn, limit)?,
    })
}

/// 写入或替换这条任务的映射（改派给另一位同事时旧映射被新的一条覆盖，旧 share 的回流随即被忽略）。
pub fn upsert(conn: &Connection, row: &TaskRow, now: i64) -> IssueResult<()> {
    let info = &row.info;
    conn.execute(
        "INSERT INTO issue_colleague_task (issue_id, share_uuid, request_id, role,
             assignee_user_uuid, assignee_display, status, status_at, reason, reason_code,
             suggest_user_uuid, submitted_summary, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)
         ON CONFLICT(issue_id) DO UPDATE SET
             share_uuid = excluded.share_uuid, request_id = excluded.request_id,
             role = excluded.role, assignee_user_uuid = excluded.assignee_user_uuid,
             assignee_display = excluded.assignee_display, status = excluded.status,
             status_at = excluded.status_at, reason = excluded.reason,
             reason_code = excluded.reason_code, suggest_user_uuid = excluded.suggest_user_uuid,
             submitted_summary = excluded.submitted_summary, started_at = NULL,
             updated_at = excluded.updated_at",
        params![
            row.issue_id,
            info.share_uuid,
            info.request_id,
            info.role,
            info.assignee_user_uuid,
            info.assignee_display,
            info.status,
            info.status_at,
            info.reason,
            info.reason_code,
            info.suggest_user_uuid,
            info.submitted_summary,
            now
        ],
    )?;
    Ok(())
}

/// 远端状态回流：只改状态相关的列。
pub fn update_status(conn: &Connection, row: &TaskRow, now: i64) -> IssueResult<()> {
    let info = &row.info;
    conn.execute(
        "UPDATE issue_colleague_task SET status = ?1, status_at = ?2, reason = ?3,
             reason_code = ?4, suggest_user_uuid = ?5, submitted_summary = ?6, updated_at = ?7
         WHERE issue_id = ?8",
        params![
            info.status,
            info.status_at,
            info.reason,
            info.reason_code,
            info.suggest_user_uuid,
            info.submitted_summary,
            now,
            row.issue_id
        ],
    )?;
    Ok(())
}

/// 删掉这条任务的映射（派出方收回，Q274）。没有映射时什么都不做。
pub fn delete(conn: &Connection, issue_id: &str) -> IssueResult<()> {
    conn.execute(
        "DELETE FROM issue_colleague_task WHERE issue_id = ?1",
        [issue_id],
    )?;
    Ok(())
}

/// 接收方本机「开始做」（`Some(now)`）或「撤回开始」（`None`），Q272③a。只改这一列，不碰任务的
/// phase / activity / 交付 / 授权；返回是否真的改了（没有映射或值未变时为 `false`）。
pub fn set_started(
    conn: &Connection,
    issue_id: &str,
    started_at: Option<i64>,
    now: i64,
) -> IssueResult<bool> {
    let changed = conn.execute(
        "UPDATE issue_colleague_task SET started_at = ?1, updated_at = ?2
         WHERE issue_id = ?3 AND started_at IS NOT ?1",
        params![started_at, now, issue_id],
    )?;
    Ok(changed > 0)
}

/// 清掉本机「开始做」标记。远端状态一变（`remote::apply`）就调它；Q242 软删也调。
/// 已经没有标记时什么都不改，返回 `false`。
pub fn clear_started(conn: &Connection, issue_id: &str, now: i64) -> IssueResult<bool> {
    set_started(conn, issue_id, None, now)
}

/// 同步时 UB 回 `SHARE_NOT_FOUND`（Q278）：把映射标成本机终态 `gone`，之后的同步不再去 UB 取它。
/// 只改映射，不碰任务本身（本机待办保留）。已是终态的行不改；返回是否真的改了。
pub fn mark_gone(conn: &Connection, issue_id: &str, now: i64) -> IssueResult<bool> {
    mark_ended(conn, issue_id, super::constants::status::GONE, now)
}

/// 同步时 UB 回 5625（转发已被撤回）：映射标成 `revoked`，接收方随后能在本机删除（Q291），
/// 批量同步也不再去 UB 取它。只改映射；已结束或已标过的不改，返回是否真的改了。
pub fn mark_revoked(conn: &Connection, issue_id: &str, now: i64) -> IssueResult<bool> {
    mark_ended(conn, issue_id, super::constants::status::REVOKED, now)
}

fn mark_ended(conn: &Connection, issue_id: &str, status: &str, now: i64) -> IssueResult<bool> {
    let ended = ended_list();
    let changed = conn.execute(
        &format!(
            "UPDATE issue_colleague_task SET status = ?1, status_at = ?2, updated_at = ?2
             WHERE issue_id = ?3 AND status NOT IN ({ended})"
        ),
        params![status, now, issue_id],
    )?;
    if changed > 0 {
        // 不走 remote::apply，所以在这里清本机「开始做」。
        clear_started(conn, issue_id, now)?;
    }
    Ok(changed > 0)
}

/// 终态加上 `revoked`：撤回不进迁移表的终态，但本机同样不再同步、不再标记。
fn ended_list() -> String {
    use super::constants::status;
    status::TERMINAL
        .iter()
        .chain(std::iter::once(&status::REVOKED))
        .map(|s| format!("'{s}'"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// UB 的 ISO 8601 时间转毫秒；缺失或解析不了时取 `fallback`。
pub fn iso_ms(raw: Option<&str>, fallback: i64) -> i64 {
    raw.and_then(|r| chrono::DateTime::parse_from_rfc3339(r.trim()).ok())
        .map_or(fallback, |at| at.timestamp_millis())
}
