//! 任务的发起人显示名（待办历史 F5「按对方搜索」）：从待接入转来的任务，发起人名字只记在接入记录
//! （`issue_intake.actor_display`：同事转发的发送人、飞书等渠道的发消息人），任务行上没有。
//! 这里一次读出全部，前端拼进搜索文字；不受待接入列表分页影响。同事派任务的对方名字已在任务行的
//! `colleague.assigneeDisplay` 上（接收方那一行存的是派发人），不在这里重复。

use crate::issues::codes::IssueResult;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

/// 一条任务的发起人显示名。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueActorName {
    pub issue_id: String,
    pub actor_display: String,
}

/// 有发起人名字、且任务行还在的接入记录；同一任务多条时取最新的那条。
pub fn list(conn: &Connection) -> IssueResult<Vec<IssueActorName>> {
    let mut stmt = conn.prepare(
        "SELECT issue_id, TRIM(actor_display) FROM issue_intake
         WHERE issue_id IN (SELECT id FROM issue) AND TRIM(COALESCE(actor_display, '')) <> ''
         ORDER BY issue_id, created_at DESC, rowid DESC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(IssueActorName {
            issue_id: row.get(0)?,
            actor_display: row.get(1)?,
        })
    })?;
    let mut out: Vec<IssueActorName> = Vec::new();
    for row in rows {
        let row = row?;
        if out.last().is_none_or(|last| last.issue_id != row.issue_id) {
            out.push(row);
        }
    }
    Ok(out)
}

#[cfg(test)]
#[path = "actor_names_tests.rs"]
mod tests;
