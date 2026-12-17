//! 子代理分支与集成分支记录（v54 起，表 `subagent_branch`）。
//!
//! 主键 `(thread_id, repo_key, name)`（v57 起）：任务分支名在对话内唯一（部分唯一索引
//! [`INDEX_SUBAGENT_BRANCH_TASK_NAME`]），集成分支每个对话每个仓库一行（`name` 固定为
//! [`INTEGRATION_NAME`]），同一对话可以同时在多个仓库各有一条。槽位不记在这里：分支当前
//! 检出在哪个槽位看 `subagent_sandbox.branch`。流程见 `docs/mode/子代理状态与组合方案.md` §2.4.2。

use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior};

use super::migration::write_schema_version;

pub const TABLE_SUBAGENT_BRANCH: &str = "subagent_branch";
pub const INDEX_SUBAGENT_BRANCH_REF: &str = "idx_subagent_branch_ref";
pub const INDEX_SUBAGENT_BRANCH_TASK_NAME: &str = "idx_subagent_branch_task_name";

/// v54 的表结构（主键 `(thread_id, name)`）；v57 按 [`super::subagent_branch_v57`] 重建。
const CREATE_SUBAGENT_BRANCH: &str = r"
CREATE TABLE IF NOT EXISTS subagent_branch (
    thread_id        TEXT NOT NULL,
    name             TEXT NOT NULL,
    branch           TEXT NOT NULL,
    kind             TEXT NOT NULL,
    repo_key         TEXT NOT NULL,
    repo_root        TEXT NOT NULL,
    base_root        TEXT NOT NULL,
    base_branch      TEXT,
    base_commit      TEXT NOT NULL,
    state            TEXT NOT NULL,
    pending_rev      TEXT,
    pending_name     TEXT,
    pending_strategy TEXT,
    created_at_ms    INTEGER NOT NULL,
    updated_at_ms    INTEGER NOT NULL,
    PRIMARY KEY (thread_id, name)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_subagent_branch_ref ON subagent_branch(repo_key, branch);
";

pub const KIND_TASK: &str = "task";
pub const KIND_INTEGRATION: &str = "integration";
/// 集成分支在本对话里的短名，`run(branch="integration")` 用它。
pub const INTEGRATION_NAME: &str = "integration";
/// 还没合进集成分支。
pub const STATE_OPEN: &str = "open";
/// 已合进集成分支（任务分支）。
pub const STATE_MERGED: &str = "merged";
/// 已应用到执行根目录（集成分支）。
pub const STATE_APPLIED: &str = "applied";

pub(super) const COLUMNS: &str =
    "thread_id, name, branch, kind, repo_key, repo_root, base_root, base_branch, \
                       base_commit, state, pending_rev, pending_name, pending_strategy, \
                       created_at_ms, updated_at_ms";

/// 集成分支上中止了、等子代理解决冲突的那次合并。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingMerge {
    /// 要合进来的提交或分支（任务分支全名，或变基时执行根目录的 HEAD）。
    pub rev: String,
    /// 给人看的来源：任务分支短名，或 `HEAD`。
    pub name: String,
    pub strategy: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BranchRow {
    pub thread_id: String,
    pub name: String,
    /// 完整分支名 `stabledge/<对话短 id>/<name>`。
    pub branch: String,
    pub kind: String,
    pub repo_key: String,
    pub repo_root: String,
    /// 建分支时主 Agent 的执行根目录；`integration_apply` 应用到这里。
    pub base_root: String,
    /// 建分支时执行根目录所在分支；游离 HEAD 为 `None`。
    pub base_branch: Option<String>,
    pub base_commit: String,
    pub state: String,
    pub pending: Option<PendingMerge>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// v54：只建表。
pub(super) fn migrate_v53_to_v54(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_SUBAGENT_BRANCH)?;
    write_schema_version(&tx, 54)?;
    tx.commit()
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<BranchRow> {
    let pending_rev: Option<String> = row.get(10)?;
    let pending = match pending_rev {
        Some(rev) => Some(PendingMerge {
            rev,
            name: row.get::<_, Option<String>>(11)?.unwrap_or_default(),
            strategy: row.get::<_, Option<String>>(12)?.unwrap_or_default(),
        }),
        None => None,
    };
    Ok(BranchRow {
        thread_id: row.get(0)?,
        name: row.get(1)?,
        branch: row.get(2)?,
        kind: row.get(3)?,
        repo_key: row.get(4)?,
        repo_root: row.get(5)?,
        base_root: row.get(6)?,
        base_branch: row.get(7)?,
        base_commit: row.get(8)?,
        state: row.get(9)?,
        pending,
        created_at_ms: row.get(13)?,
        updated_at_ms: row.get(14)?,
    })
}

/// 新建一行；同一对话已有同名分支时返回 `Ok(false)`。
pub fn insert(conn: &Connection, row: &BranchRow) -> rusqlite::Result<bool> {
    let pending = row.pending.as_ref();
    let inserted = conn.execute(
        &format!(
            "INSERT OR IGNORE INTO subagent_branch ({COLUMNS}) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)"
        ),
        params![
            row.thread_id,
            row.name,
            row.branch,
            row.kind,
            row.repo_key,
            row.repo_root,
            row.base_root,
            row.base_branch,
            row.base_commit,
            row.state,
            pending.map(|p| &p.rev),
            pending.map(|p| &p.name),
            pending.map(|p| &p.strategy),
            row.created_at_ms,
            row.updated_at_ms
        ],
    )?;
    Ok(inserted > 0)
}

/// 本对话的任务分支 `name`（集成分支用 [`get_integration`]）。
pub fn get_task(
    conn: &Connection,
    thread_id: &str,
    name: &str,
) -> rusqlite::Result<Option<BranchRow>> {
    let sql = format!(
        "SELECT {COLUMNS} FROM subagent_branch \
         WHERE thread_id = ?1 AND name = ?2 AND kind = '{KIND_TASK}'"
    );
    conn.query_row(&sql, params![thread_id, name], from_row)
        .optional()
}

/// 本对话在仓库 `repo_key` 里的集成分支。
pub fn get_integration(
    conn: &Connection,
    thread_id: &str,
    repo_key: &str,
) -> rusqlite::Result<Option<BranchRow>> {
    let sql = format!(
        "SELECT {COLUMNS} FROM subagent_branch \
         WHERE thread_id = ?1 AND repo_key = ?2 AND kind = '{KIND_INTEGRATION}'"
    );
    conn.query_row(&sql, params![thread_id, repo_key], from_row)
        .optional()
}

/// 本对话的全部集成分支（每个仓库至多一条），按创建时间。
pub fn integrations(conn: &Connection, thread_id: &str) -> rusqlite::Result<Vec<BranchRow>> {
    let sql = format!(
        "SELECT {COLUMNS} FROM subagent_branch \
         WHERE thread_id = ?1 AND kind = '{KIND_INTEGRATION}' ORDER BY created_at_ms, repo_key"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([thread_id], from_row)?;
    rows.collect()
}

/// 所有对话里还记着待解决合并的集成分支：启动对账用。
pub fn pending_integrations(conn: &Connection) -> rusqlite::Result<Vec<BranchRow>> {
    let sql = format!(
        "SELECT {COLUMNS} FROM subagent_branch \
         WHERE kind = '{KIND_INTEGRATION}' AND pending_rev IS NOT NULL ORDER BY thread_id, repo_key"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], from_row)?;
    rows.collect()
}

/// 本对话的分支，任务分支按创建时间在前，集成分支在最后。
pub fn list_thread(conn: &Connection, thread_id: &str) -> rusqlite::Result<Vec<BranchRow>> {
    let sql = format!(
        "SELECT {COLUMNS} FROM subagent_branch WHERE thread_id = ?1 \
         ORDER BY kind = '{KIND_INTEGRATION}', created_at_ms, name, repo_key"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([thread_id], from_row)?;
    rows.collect()
}

/// 有分支记录的仓库（去重）：影子仓库回收时据此判断还有没有对话在用它。
pub fn repo_keys(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT DISTINCT repo_key FROM subagent_branch")?;
    let rows = stmt.query_map([], |row| row.get(0))?;
    rows.collect()
}

/// 对话已删除（`thread` 表里没有它）的分支：等宿主删掉 git 分支后再删记录。
pub fn orphans(conn: &Connection) -> rusqlite::Result<Vec<BranchRow>> {
    let sql = format!(
        "SELECT {COLUMNS} FROM subagent_branch \
         WHERE thread_id NOT IN (SELECT id FROM thread) ORDER BY thread_id, name"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], from_row)?;
    rows.collect()
}

/// 一行的主键：`(thread_id, repo_key, name)`。
#[derive(Debug, Clone, Copy)]
pub struct BranchKey<'a> {
    pub thread_id: &'a str,
    pub repo_key: &'a str,
    pub name: &'a str,
}

impl BranchRow {
    pub fn key(&self) -> BranchKey<'_> {
        BranchKey {
            thread_id: &self.thread_id,
            repo_key: &self.repo_key,
            name: &self.name,
        }
    }
}

const KEY_FILTER: &str = "thread_id = ?1 AND repo_key = ?2 AND name = ?3";

pub fn set_state(
    conn: &Connection,
    key: BranchKey<'_>,
    state: &str,
    now_ms: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        &format!("UPDATE subagent_branch SET state = ?4, updated_at_ms = ?5 WHERE {KEY_FILTER}"),
        params![key.thread_id, key.repo_key, key.name, state, now_ms],
    )?;
    Ok(())
}

pub fn set_pending(
    conn: &Connection,
    key: BranchKey<'_>,
    pending: Option<&PendingMerge>,
    now_ms: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "UPDATE subagent_branch SET pending_rev = ?4, pending_name = ?5, \
             pending_strategy = ?6, updated_at_ms = ?7 WHERE {KEY_FILTER}"
        ),
        params![
            key.thread_id,
            key.repo_key,
            key.name,
            pending.map(|p| &p.rev),
            pending.map(|p| &p.name),
            pending.map(|p| &p.strategy),
            now_ms
        ],
    )?;
    Ok(())
}

pub fn delete(conn: &Connection, key: BranchKey<'_>) -> rusqlite::Result<()> {
    conn.execute(
        &format!("DELETE FROM subagent_branch WHERE {KEY_FILTER}"),
        params![key.thread_id, key.repo_key, key.name],
    )?;
    Ok(())
}

#[cfg(test)]
#[path = "subagent_branch_tests.rs"]
mod tests;
