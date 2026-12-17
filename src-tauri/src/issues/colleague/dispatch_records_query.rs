//! 派出记录（待办历史 F3）的读库部分：取相关历史与派出方映射，按任务分组交给 [`super::derive`]。

use super::{derive, HistoryEvent, IssueDispatchRecord, MappingHint, DISPATCH_RECORDS_MAX};
use crate::issues::codes::IssueResult;
use crate::issues::colleague::constants::{
    HISTORY_ACTOR_COLLEAGUE_PREFIX, HISTORY_KIND_DISPATCH_FAILED, HISTORY_KIND_REASSIGNED,
    ROLE_ASSIGNER,
};
use crate::issues::constants::history_kind as hk;
use rusqlite::{params, Connection};
use std::collections::HashMap;

/// 只取派过同事（或派发失败过）的任务的相关条目，按任务、时间正序。任务行已不在的历史不算。
fn load_events(
    conn: &Connection,
    issue_id: Option<&str>,
) -> IssueResult<Vec<(String, HistoryEvent)>> {
    let sql = format!(
        "SELECT issue_id, id, at, actor, kind, text FROM issue_history
         WHERE kind IN ('{dispatched}', '{status}', '{submitted}', '{reassigned}', '{failed}')
           AND (?1 IS NULL OR issue_id = ?1)
           AND issue_id IN (SELECT id FROM issue)
           AND issue_id IN (SELECT issue_id FROM issue_history
               WHERE (kind = '{dispatched}' AND text LIKE '{prefix}%') OR kind = '{failed}')
         ORDER BY issue_id, at, rowid",
        dispatched = hk::DISPATCHED,
        status = hk::STATUS,
        submitted = hk::SUBMITTED,
        reassigned = HISTORY_KIND_REASSIGNED,
        failed = HISTORY_KIND_DISPATCH_FAILED,
        prefix = HISTORY_ACTOR_COLLEAGUE_PREFIX,
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![issue_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            HistoryEvent {
                id: row.get(1)?,
                at: row.get(2)?,
                actor: row.get(3)?,
                kind: row.get(4)?,
                text: row.get(5)?,
            },
        ))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// 派出方映射：任务 → 当前映射；接收人 uuid → 显示名（映射里出现过的）。
type Mappings = (HashMap<String, MappingHint>, HashMap<String, String>);

fn load_mappings(conn: &Connection) -> IssueResult<Mappings> {
    let mut stmt = conn.prepare(
        "SELECT issue_id, assignee_user_uuid, assignee_display, status, status_at, reason, reason_code
         FROM issue_colleague_task WHERE role = ?1",
    )?;
    let mut hints = HashMap::new();
    let mut names = HashMap::new();
    let rows = stmt.query_map([ROLE_ASSIGNER], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(2)?,
            MappingHint {
                assignee_user_uuid: row.get(1)?,
                status: row.get(3)?,
                status_at: row.get(4)?,
                reason: row.get(5)?,
                reason_code: row.get(6)?,
            },
        ))
    })?;
    for row in rows {
        let (issue_id, display, hint) = row?;
        if !display.trim().is_empty() {
            names.insert(hint.assignee_user_uuid.clone(), display);
        }
        hints.insert(issue_id, hint);
    }
    Ok((hints, names))
}

/// 派出记录，新的在前，最多 [`DISPATCH_RECORDS_MAX`] 条；给了 `issue_id` 只看那一条任务。
pub fn list(conn: &Connection, issue_id: Option<&str>) -> IssueResult<Vec<IssueDispatchRecord>> {
    let events = load_events(conn, issue_id)?;
    let (hints, names) = load_mappings(conn)?;
    let mut out = Vec::new();
    let mut start = 0;
    while start < events.len() {
        let id = &events[start].0;
        let end = events[start..]
            .iter()
            .position(|(other, _)| other != id)
            .map_or(events.len(), |n| start + n);
        let slice: Vec<HistoryEvent> = events[start..end].iter().map(|(_, e)| e.clone()).collect();
        out.extend(derive(id, &slice, hints.get(id)));
        start = end;
    }
    for record in &mut out {
        record.assignee_display = names.get(&record.assignee_user_uuid).cloned();
    }
    out.sort_by(|a, b| b.dispatched_at.cmp(&a.dispatched_at));
    out.truncate(DISPATCH_RECORDS_MAX);
    Ok(out)
}
