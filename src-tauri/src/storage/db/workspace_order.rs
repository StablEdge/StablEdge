//! 侧栏项目手动顺序（v59 起，`workspace.sort_order` 列；0.4.4 任务二十一第 31 项）。
//!
//! 规则：置顶段在上、普通段在下，段内按 `sort_order` 升序；没有顺序值的行（从没拖过、
//! 本段也还没有人拖过）排在该段最前，按最近打开降序。段里一旦有顺序值，新登记 / 换段的
//! 项目直接拿「本段最小值 - 1」，于是新项目仍出现在段首，又不会被最近列表截掉。
//! 顺序只存在本机 `user.db`，不跨设备同步。

use std::collections::HashSet;

use rusqlite::{params, Connection, Transaction, TransactionBehavior};

use super::constants::RECENT_WORKSPACES_MAX;
use super::migration::write_schema_version;
use super::WorkspaceRow;

pub const TABLE_WORKSPACE: &str = "workspace";
pub const WORKSPACE_SORT_ORDER_COLUMN: &str = "sort_order";
/// 一次写入的项目数上限：侧栏可见项目远小于它，超出视为非法请求。
pub const WORKSPACE_ORDER_MAX_ITEMS: usize = 1000;

/// `workspace_list` 的排序子句：段内有顺序值的按值升序，没有的排在前面按最近打开降序。
pub const WORKSPACE_LIST_ORDER_BY: &str = "ORDER BY is_pinned DESC, sort_order IS NOT NULL, \
     CASE WHEN sort_order IS NULL THEN last_opened_at END DESC, sort_order ASC";

const PLACE_AT_SEGMENT_TOP_SQL: &str = "UPDATE workspace SET sort_order = ( \
     SELECT MIN(other.sort_order) - 1 FROM workspace other \
     WHERE other.is_pinned = workspace.is_pinned AND other.sort_order IS NOT NULL \
       AND other.uuid <> workspace.uuid) \
     WHERE uuid = ?1";

/// 写顺序失败的原因：`Invalid` 是请求本身不合法（空、重复、过多、含未登记项目）。
#[derive(Debug)]
pub enum WorkspaceOrderError {
    Invalid(String),
    Db(rusqlite::Error),
}

impl From<rusqlite::Error> for WorkspaceOrderError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Db(error)
    }
}

impl std::fmt::Display for WorkspaceOrderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Invalid(detail) => write!(f, "invalid order: {detail}"),
            Self::Db(error) => write!(f, "db: {error}"),
        }
    }
}

fn has_workspace_table(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        params![TABLE_WORKSPACE],
        |row| row.get(0),
    )
}

fn has_sort_order_column(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM pragma_table_info(?1) WHERE name = ?2",
        params![TABLE_WORKSPACE, WORKSPACE_SORT_ORDER_COLUMN],
        |row| row.get(0),
    )
}

/// v59：`workspace` 加可空 `sort_order` 列（老库全部为 NULL，即保持原来的最近打开顺序）。
/// 只建了部分表的遗留 / 测试库没有 workspace 表时只推进版本号，与其他列级 repair 一致。
pub(super) fn migrate_v58_to_v59(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    if has_workspace_table(&tx)? && !has_sort_order_column(&tx)? {
        tx.execute_batch(&format!(
            "ALTER TABLE {TABLE_WORKSPACE} ADD COLUMN {WORKSPACE_SORT_ORDER_COLUMN} INTEGER;"
        ))?;
    }
    write_schema_version(&tx, 59)?;
    tx.commit()
}

fn validate(uuids: &[String]) -> Result<(), WorkspaceOrderError> {
    if uuids.is_empty() {
        return Err(WorkspaceOrderError::Invalid("empty".into()));
    }
    if uuids.len() > WORKSPACE_ORDER_MAX_ITEMS {
        return Err(WorkspaceOrderError::Invalid(format!(
            "too many items: {}",
            uuids.len()
        )));
    }
    let mut seen = HashSet::with_capacity(uuids.len());
    for uuid in uuids {
        if uuid.trim().is_empty() || !seen.insert(uuid.as_str()) {
            return Err(WorkspaceOrderError::Invalid(format!(
                "blank or duplicate uuid: {uuid}"
            )));
        }
    }
    Ok(())
}

/// 按下标写入一组项目的完整顺序；不改置顶状态。任一 uuid 未登记则整体回滚。
pub fn workspace_set_order(conn: &Connection, uuids: &[String]) -> Result<(), WorkspaceOrderError> {
    validate(uuids)?;
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    for (index, uuid) in uuids.iter().enumerate() {
        let changed = tx.execute(
            "UPDATE workspace SET sort_order = ?2 WHERE uuid = ?1",
            params![uuid, index as i64],
        )?;
        if changed == 0 {
            return Err(WorkspaceOrderError::Invalid(format!(
                "unknown uuid: {uuid}"
            )));
        }
    }
    tx.commit()?;
    Ok(())
}

/// 把项目放到所在段的最前：段内已有顺序值时取最小值 - 1，否则清空（随最近打开排序）。
pub fn workspace_place_at_segment_top(conn: &Connection, uuid: &str) -> rusqlite::Result<()> {
    conn.execute(PLACE_AT_SEGMENT_TOP_SQL, params![uuid])?;
    Ok(())
}

/// 截断最近列表：置顶项与有顺序值的项一律保留；没有顺序值的普通项只用来把总数补足到
/// `RECENT_WORKSPACES_MAX`。`rows` 须已按 `WORKSPACE_LIST_ORDER_BY` 排好。
///
/// 已归档项目（0.4.7）总是返回、也不占名额：设置页要列出它们供恢复，侧栏本来就滤掉它们。
pub fn cap_recent_workspaces(rows: &mut Vec<WorkspaceRow>) {
    let always_kept = rows
        .iter()
        .filter(|row| row.archived_at.is_none() && (row.is_pinned || row.sort_order.is_some()))
        .count();
    let mut unordered_budget = RECENT_WORKSPACES_MAX.saturating_sub(always_kept);
    rows.retain(|row| {
        if row.archived_at.is_some() || row.is_pinned || row.sort_order.is_some() {
            return true;
        }
        if unordered_budget == 0 {
            return false;
        }
        unordered_budget -= 1;
        true
    });
}

#[cfg(test)]
#[path = "workspace_order_tests.rs"]
mod tests;
