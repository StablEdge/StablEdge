//! 收起的条目（0.4.7 P8 H4，命令 `issue_intake_voided_list`）：本人拒绝的（`decided_by = self`、
//! `state = rejected`）与宿主作废的（`decided_by = host`，见 [`super::host_void`]）近
//! [`VOIDED_WINDOW_MS`] 内的行，最多 [`VOIDED_LIST_MAX`] 条，按决定时间倒序。
//!
//! 界面说明里的「`decided_by` 为 user」即这里的 [`DECIDED_BY_SELF`]（库里本人决定记 `self`）。
//! 行形状与 `issue_intake_list` 相同（同一份 SELECT 与读时字段），`decisionReason` 照原样带出；
//! `issue_intake_list` 的参数不变。

use super::decision_constants::{
    DECIDED_BY_HOST, DECIDED_BY_SELF, VOIDED_LIST_MAX, VOIDED_WINDOW_MS,
};
use super::ext_summary;
use super::service::with_quiet;
use super::settings;
use super::store::{map_row, IntakeRow, SELECT};
use super::types::{IntakeItem, IntakeState};
use crate::issues::codes::IssueResult;
use rusqlite::{params, Connection};

pub fn list(conn: &Connection, now: i64) -> IssueResult<Vec<IntakeItem>> {
    let mut stmt = conn.prepare(&format!(
        "{SELECT} WHERE ((i.decided_by = ?1 AND i.state = ?2) OR i.decided_by = ?3)
           AND i.decided_at >= ?4
         ORDER BY i.decided_at DESC, i.id LIMIT ?5"
    ))?;
    let rows = stmt.query_map(
        params![
            DECIDED_BY_SELF,
            IntakeState::Rejected.as_str(),
            DECIDED_BY_HOST,
            now - VOIDED_WINDOW_MS,
            VOIDED_LIST_MAX
        ],
        map_row,
    )?;
    let rows: Vec<IntakeRow> = rows.collect::<rusqlite::Result<_>>()?;
    let watch = settings::load(conn)?.notify_watch;
    let mut items: Vec<IntakeItem> = rows
        .into_iter()
        .map(|row| with_quiet(row, &watch))
        .collect();
    ext_summary::attach(conn, &mut items)?;
    Ok(items)
}
