//! 子代理沙箱池的槽位记录（v53 起，表 `subagent_sandbox`）。
//!
//! 每个仓库最多 [`crate::git_worktree::sandbox::POOL_SIZE`] 个槽位，一行一个。槽位目录不入库，
//! 由 `<user_root>/worktrees/sandboxes/<repo_key>/<slot>` 推出，用户数据目录搬家后照样能找到。
//! 状态机与回收规则见 `docs/mode/子代理状态与组合方案.md` §2.4.1。

#[cfg(test)]
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection, Row, Transaction, TransactionBehavior};

use super::migration::write_schema_version;

pub const TABLE_SUBAGENT_SANDBOX: &str = "subagent_sandbox";

const CREATE_SUBAGENT_SANDBOX: &str = r"
CREATE TABLE IF NOT EXISTS subagent_sandbox (
    repo_key        TEXT NOT NULL,
    slot            INTEGER NOT NULL,
    repo_root       TEXT NOT NULL,
    state           TEXT NOT NULL,
    thread_id       TEXT,
    scope_id        TEXT,
    branch          TEXT,
    base            TEXT,
    dep_state       TEXT NOT NULL DEFAULT '',
    created_at_ms   INTEGER NOT NULL,
    last_used_at_ms INTEGER NOT NULL,
    PRIMARY KEY (repo_key, slot)
);
";

pub const STATE_FREE: &str = "free";
pub const STATE_BUSY: &str = "busy";
pub const STATE_HELD: &str = "held";

const COLUMNS: &str = "repo_key, slot, repo_root, state, thread_id, scope_id, branch, base, \
                       dep_state, created_at_ms, last_used_at_ms";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SlotRow {
    pub repo_key: String,
    pub slot: u32,
    pub repo_root: String,
    pub state: String,
    /// busy / held 时占用它的主对话。
    pub thread_id: Option<String>,
    pub scope_id: Option<String>,
    pub branch: Option<String>,
    pub base: Option<String>,
    /// 上次检出时依赖文件的 `git ls-tree` 输出，用来判断要不要提醒重装依赖。
    pub dep_state: String,
    pub created_at_ms: i64,
    pub last_used_at_ms: i64,
}

/// v53：只建表。
pub(super) fn migrate_v52_to_v53(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_SUBAGENT_SANDBOX)?;
    write_schema_version(&tx, 53)?;
    tx.commit()
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<SlotRow> {
    Ok(SlotRow {
        repo_key: row.get(0)?,
        slot: row.get(1)?,
        repo_root: row.get(2)?,
        state: row.get(3)?,
        thread_id: row.get(4)?,
        scope_id: row.get(5)?,
        branch: row.get(6)?,
        base: row.get(7)?,
        dep_state: row.get(8)?,
        created_at_ms: row.get(9)?,
        last_used_at_ms: row.get(10)?,
    })
}

fn query(conn: &Connection, filter: &str, arg: &str) -> rusqlite::Result<Vec<SlotRow>> {
    let sql = format!("SELECT {COLUMNS} FROM subagent_sandbox {filter} ORDER BY repo_key, slot");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([arg], from_row)?;
    rows.collect()
}

pub fn list_repo(conn: &Connection, repo_key: &str) -> rusqlite::Result<Vec<SlotRow>> {
    query(conn, "WHERE repo_key = ?1", repo_key)
}

pub fn list_all(conn: &Connection) -> rusqlite::Result<Vec<SlotRow>> {
    let sql = format!("SELECT {COLUMNS} FROM subagent_sandbox ORDER BY repo_key, slot");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], from_row)?;
    rows.collect()
}

pub fn by_scope(conn: &Connection, scope_id: &str) -> rusqlite::Result<Option<SlotRow>> {
    Ok(query(conn, "WHERE scope_id = ?1", scope_id)?
        .into_iter()
        .next())
}

/// 新建或覆盖一行（分配新槽位、把空闲槽位转为 busy 时都用它）。
pub fn upsert(conn: &Connection, row: &SlotRow) -> rusqlite::Result<()> {
    conn.execute(
        &format!("INSERT OR REPLACE INTO subagent_sandbox ({COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)"),
        params![
            row.repo_key,
            row.slot,
            row.repo_root,
            row.state,
            row.thread_id,
            row.scope_id,
            row.branch,
            row.base,
            row.dep_state,
            row.created_at_ms,
            row.last_used_at_ms
        ],
    )?;
    Ok(())
}

pub fn set_dep_state(
    conn: &Connection,
    repo_key: &str,
    slot: u32,
    dep_state: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE subagent_sandbox SET dep_state = ?3 WHERE repo_key = ?1 AND slot = ?2",
        params![repo_key, slot, dep_state],
    )?;
    Ok(())
}

/// 交付后保留现场等主 Agent 审阅：作用域注销，占用者与分支留着。
pub fn mark_held(
    conn: &Connection,
    repo_key: &str,
    slot: u32,
    now_ms: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE subagent_sandbox SET state = ?3, scope_id = NULL, last_used_at_ms = ?4 \
         WHERE repo_key = ?1 AND slot = ?2",
        params![repo_key, slot, STATE_HELD, now_ms],
    )?;
    Ok(())
}

/// 归还：清掉占用信息，`base` 保留为槽位当前检出的提交（游离 HEAD）。
pub fn mark_free(
    conn: &Connection,
    repo_key: &str,
    slot: u32,
    now_ms: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE subagent_sandbox SET state = ?3, thread_id = NULL, scope_id = NULL, branch = NULL, \
         last_used_at_ms = ?4 WHERE repo_key = ?1 AND slot = ?2",
        params![repo_key, slot, STATE_FREE, now_ms],
    )?;
    Ok(())
}

pub fn delete(conn: &Connection, repo_key: &str, slot: u32) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM subagent_sandbox WHERE repo_key = ?1 AND slot = ?2",
        params![repo_key, slot],
    )?;
    Ok(())
}

/// 对话删除：它 held 的槽位直接回到空闲（分支留在用户仓库里，和隔离工作树一样不随对话删除）。
/// busy 的槽位由运行中的子代理收尾时归还，进程已不在时由启动回收处理。
pub fn release_thread(conn: &Connection, thread_id: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "UPDATE subagent_sandbox SET state = ?2, thread_id = NULL, scope_id = NULL, branch = NULL \
         WHERE thread_id = ?1 AND state = ?3",
        params![thread_id, STATE_FREE, STATE_HELD],
    )
}

#[cfg(test)]
pub fn get(conn: &Connection, repo_key: &str, slot: u32) -> rusqlite::Result<Option<SlotRow>> {
    let sql = format!("SELECT {COLUMNS} FROM subagent_sandbox WHERE repo_key = ?1 AND slot = ?2");
    conn.query_row(&sql, params![repo_key, slot], from_row)
        .optional()
}

#[cfg(test)]
#[path = "subagent_sandbox_tests.rs"]
mod tests;
