//! 主从对话关系（v61 起，表 `thread_link`）：一行一条边，从对话 → 主对话。
//!
//! 只做行读写；不能连自己、只一层、上限、改挂等规则在 `crate::thread_link::service`。
//! 设计见 `docs/mode/主从对话归属方案.md` §3.1。`report_*` 四列留给 P2 的从对话状态上报，
//! 本期只建列、原样读出，不写入。

use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior};

use super::migration::write_schema_version;

pub const TABLE_THREAD_LINK: &str = "thread_link";
pub const INDEX_THREAD_LINK_MASTER: &str = "idx_thread_link_master";
/// 与 `CREATE_THREAD_LINK` 同步维护；`user_schema_contract` 用它校验已迁移库的列。
pub const THREAD_LINK_COLUMNS: &[&str] = &[
    "slave_thread_id",
    "master_thread_id",
    "sort_order",
    "created_at_ms",
    "cross_workspace",
    "report_state",
    "report_seq",
    "report_at_ms",
    "report_error_json",
];
const SCHEMA_VERSION_THREAD_LINK: u32 = 61;

const CREATE_THREAD_LINK: &str = r"
CREATE TABLE IF NOT EXISTS thread_link (
    slave_thread_id   TEXT PRIMARY KEY,
    master_thread_id  TEXT NOT NULL,
    sort_order        INTEGER NOT NULL,
    created_at_ms     INTEGER NOT NULL,
    cross_workspace   INTEGER NOT NULL DEFAULT 0,
    report_state      TEXT,
    report_seq        INTEGER NOT NULL DEFAULT 0,
    report_at_ms      INTEGER,
    report_error_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_thread_link_master
    ON thread_link (master_thread_id, sort_order);
";

/// 一条关系（不含 `report_error_json`：P1 不对外暴露错误正文）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadLinkRow {
    pub slave_thread_id: String,
    pub master_thread_id: String,
    pub sort_order: i64,
    pub created_at_ms: i64,
    pub cross_workspace: bool,
    pub report_state: Option<String>,
    pub report_seq: i64,
    pub report_at_ms: Option<i64>,
}

/// 关系行连同两端对话当前所属项目（列表视图用）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkedRow {
    pub link: ThreadLinkRow,
    pub slave_workspace_uuid: Option<String>,
    pub master_workspace_uuid: Option<String>,
}

/// 新建 / 改挂时写入的字段；`report_*` 不动（那是从对话自身的状态，与挂在谁下面无关）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewLink<'a> {
    pub slave_thread_id: &'a str,
    pub master_thread_id: &'a str,
    pub sort_order: i64,
    pub created_at_ms: i64,
    pub cross_workspace: bool,
}

/// 对话是否存在、是否隐藏、属于哪个项目（规则判断用）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadPresence {
    pub hidden: bool,
    pub workspace_uuid: Option<String>,
}

const SELECT_LINK: &str = "l.slave_thread_id, l.master_thread_id, l.sort_order, \
     l.created_at_ms, l.cross_workspace, l.report_state, l.report_seq, l.report_at_ms";

fn link_from_row(row: &Row<'_>) -> rusqlite::Result<ThreadLinkRow> {
    Ok(ThreadLinkRow {
        slave_thread_id: row.get(0)?,
        master_thread_id: row.get(1)?,
        sort_order: row.get(2)?,
        created_at_ms: row.get(3)?,
        cross_workspace: row.get::<_, i64>(4)? != 0,
        report_state: row.get(5)?,
        report_seq: row.get(6)?,
        report_at_ms: row.get(7)?,
    })
}

/// v61：只建表与索引，老数据无需迁移。
pub(super) fn migrate_v60_to_v61(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_THREAD_LINK)?;
    write_schema_version(&tx, SCHEMA_VERSION_THREAD_LINK)?;
    tx.commit()
}

/// 空串与 NULL 等价，比较前先归一成 `None`。
fn non_empty(value: Option<&str>) -> Option<&str> {
    value.filter(|uuid| !uuid.is_empty())
}

/// 两个对话算不算跨项目。
///
/// `thread.workspace_uuid` 为空表示全局对话（不属于任何项目，见 `thread_set_workspace`）。
/// 两端都是全局对话时它们在左栏同处「全局」列表，按同一项目处理；只有一端为空时，一个在
/// 项目里、一个不在，左栏无法把从对话收进主对话所在的项目，按跨项目处理。空串与 NULL 等价。
pub fn is_cross_workspace(a: Option<&str>, b: Option<&str>) -> bool {
    non_empty(a) != non_empty(b)
}

pub fn thread_presence(
    conn: &Connection,
    thread_id: &str,
) -> rusqlite::Result<Option<ThreadPresence>> {
    conn.query_row(
        "SELECT is_hidden, workspace_uuid FROM thread WHERE id = ?1",
        [thread_id],
        |row| {
            Ok(ThreadPresence {
                hidden: row.get::<_, i64>(0)? != 0,
                workspace_uuid: row.get(1)?,
            })
        },
    )
    .optional()
}

pub fn get(conn: &Connection, slave_thread_id: &str) -> rusqlite::Result<Option<ThreadLinkRow>> {
    conn.query_row(
        &format!("SELECT {SELECT_LINK} FROM thread_link l WHERE l.slave_thread_id = ?1"),
        [slave_thread_id],
        link_from_row,
    )
    .optional()
}

/// 主对话名下的从对话 id，按 `sort_order`。
pub fn slave_ids(conn: &Connection, master_thread_id: &str) -> rusqlite::Result<Vec<String>> {
    let mut statement = conn.prepare(
        "SELECT slave_thread_id FROM thread_link WHERE master_thread_id = ?1 \
         ORDER BY sort_order, slave_thread_id",
    )?;
    let rows = statement.query_map([master_thread_id], |row| row.get(0))?;
    rows.collect()
}

pub fn max_sort_order(conn: &Connection, master_thread_id: &str) -> rusqlite::Result<Option<i64>> {
    conn.query_row(
        "SELECT MAX(sort_order) FROM thread_link WHERE master_thread_id = ?1",
        [master_thread_id],
        |row| row.get(0),
    )
}

/// 建立或改挂（主键冲突即改挂：换主对话、排到新位置、重算跨项目）。
pub fn upsert(conn: &Connection, link: &NewLink<'_>) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO thread_link (
            slave_thread_id, master_thread_id, sort_order, created_at_ms, cross_workspace
         ) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(slave_thread_id) DO UPDATE SET
            master_thread_id = excluded.master_thread_id,
            sort_order = excluded.sort_order,
            created_at_ms = excluded.created_at_ms,
            cross_workspace = excluded.cross_workspace",
        params![
            link.slave_thread_id,
            link.master_thread_id,
            link.sort_order,
            link.created_at_ms,
            i64::from(link.cross_workspace),
        ],
    )?;
    Ok(())
}

/// 换主对话但保留建立时间与上报状态（promote 时其余从对话跟着挂过去）。
pub fn reparent(
    conn: &Connection,
    slave_thread_id: &str,
    master_thread_id: &str,
    sort_order: i64,
    cross_workspace: bool,
) -> rusqlite::Result<usize> {
    conn.execute(
        "UPDATE thread_link SET master_thread_id = ?2, sort_order = ?3, cross_workspace = ?4 \
         WHERE slave_thread_id = ?1",
        params![
            slave_thread_id,
            master_thread_id,
            sort_order,
            i64::from(cross_workspace)
        ],
    )
}

pub fn set_sort_order(
    conn: &Connection,
    slave_thread_id: &str,
    sort_order: i64,
) -> rusqlite::Result<usize> {
    conn.execute(
        "UPDATE thread_link SET sort_order = ?2 WHERE slave_thread_id = ?1",
        params![slave_thread_id, sort_order],
    )
}

pub fn delete_slave(conn: &Connection, slave_thread_id: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM thread_link WHERE slave_thread_id = ?1",
        [slave_thread_id],
    )
}

pub fn delete_master(conn: &Connection, master_thread_id: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM thread_link WHERE master_thread_id = ?1",
        [master_thread_id],
    )
}

/// 全部关系（`master` 为 `Some` 时只取该主对话），按主对话、`sort_order` 排序。
/// 只返回两端对话都还在的行：删除对话时已级联删行，这里再兜一层，避免左栏出现悬空组。
pub fn list(conn: &Connection, master_thread_id: Option<&str>) -> rusqlite::Result<Vec<LinkedRow>> {
    let mut statement = conn.prepare(&format!(
        "SELECT {SELECT_LINK}, s.workspace_uuid, m.workspace_uuid
         FROM thread_link l
         JOIN thread s ON s.id = l.slave_thread_id
         JOIN thread m ON m.id = l.master_thread_id
         WHERE ?1 IS NULL OR l.master_thread_id = ?1
         ORDER BY l.master_thread_id, l.sort_order, l.slave_thread_id"
    ))?;
    let rows = statement.query_map([master_thread_id], |row| {
        Ok(LinkedRow {
            link: link_from_row(row)?,
            slave_workspace_uuid: row.get(8)?,
            master_workspace_uuid: row.get(9)?,
        })
    })?;
    rows.collect()
}

/// 与该对话有关的主对话：它自己是主对话时含它自己，它是从对话时含它的主对话。
fn masters_touching(conn: &Connection, thread_id: &str) -> rusqlite::Result<Vec<String>> {
    let mut statement = conn.prepare(
        "SELECT DISTINCT master_thread_id FROM thread_link \
         WHERE slave_thread_id = ?1 OR master_thread_id = ?1 ORDER BY master_thread_id",
    )?;
    let rows = statement.query_map([thread_id], |row| row.get(0))?;
    rows.collect()
}

/// 对话删除：删掉它作为从对话或主对话的所有行，返回受影响的主对话（含它自己）。
pub fn delete_thread(conn: &Connection, thread_id: &str) -> rusqlite::Result<Vec<String>> {
    let masters = masters_touching(conn, thread_id)?;
    conn.execute(
        "DELETE FROM thread_link WHERE slave_thread_id = ?1 OR master_thread_id = ?1",
        [thread_id],
    )?;
    Ok(masters)
}

/// 对话改归属项目后重算相关行的 `cross_workspace`，返回值有变化的主对话。
pub fn refresh_cross_workspace(
    conn: &Connection,
    thread_id: &str,
) -> rusqlite::Result<Vec<String>> {
    let mut changed: Vec<String> = Vec::new();
    for row in list(conn, None)? {
        let link = &row.link;
        if link.slave_thread_id != thread_id && link.master_thread_id != thread_id {
            continue;
        }
        let cross = is_cross_workspace(
            row.slave_workspace_uuid.as_deref(),
            row.master_workspace_uuid.as_deref(),
        );
        if cross == link.cross_workspace {
            continue;
        }
        conn.execute(
            "UPDATE thread_link SET cross_workspace = ?2 WHERE slave_thread_id = ?1",
            params![link.slave_thread_id, i64::from(cross)],
        )?;
        if !changed.contains(&link.master_thread_id) {
            changed.push(link.master_thread_id.clone());
        }
    }
    Ok(changed)
}

#[cfg(test)]
#[path = "thread_link_tests.rs"]
mod tests;
