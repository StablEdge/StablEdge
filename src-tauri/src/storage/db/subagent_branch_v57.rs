//! v57：`subagent_branch` 主键从 `(thread_id, name)` 改为 `(thread_id, repo_key, name)`。
//!
//! 一个对话可以在多个仓库各有一条集成分支（0.4.4「子代理沙箱按仓库定位」）。SQLite 改不了主键，
//! 只能重建表：新表建好、旧行原样拷过去、删旧表、改名，再补两个索引；全在一个 IMMEDIATE 事务里，
//! 版本号也在同一事务写入。旧数据每个对话至多一条集成分支，拷过去不会撞新主键。

use rusqlite::{Connection, Transaction, TransactionBehavior};

use super::migration::write_schema_version;
use super::subagent_branch::{COLUMNS, KIND_TASK};

const STAGING_TABLE: &str = "subagent_branch_v57";

fn rebuild_sql() -> String {
    format!(
        r"
DROP TABLE IF EXISTS {STAGING_TABLE};
CREATE TABLE {STAGING_TABLE} (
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
    PRIMARY KEY (thread_id, repo_key, name)
);
INSERT INTO {STAGING_TABLE} ({COLUMNS}) SELECT {COLUMNS} FROM subagent_branch;
DROP TABLE subagent_branch;
ALTER TABLE {STAGING_TABLE} RENAME TO subagent_branch;
CREATE UNIQUE INDEX IF NOT EXISTS idx_subagent_branch_ref ON subagent_branch(repo_key, branch);
CREATE UNIQUE INDEX IF NOT EXISTS idx_subagent_branch_task_name
    ON subagent_branch(thread_id, name) WHERE kind = '{KIND_TASK}';
"
    )
}

pub(super) fn migrate_v56_to_v57(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(&rebuild_sql())?;
    write_schema_version(&tx, 57)?;
    tx.commit()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::migration::read_schema_version;
    use crate::storage::db::subagent_branch::{
        get_integration, get_task, insert, migrate_v53_to_v54, BranchRow, INTEGRATION_NAME,
        KIND_INTEGRATION, STATE_OPEN,
    };

    fn row(thread: &str, name: &str, kind: &str, repo: &str) -> BranchRow {
        BranchRow {
            thread_id: thread.into(),
            name: name.into(),
            branch: format!("stabledge/{thread}/{name}"),
            kind: kind.into(),
            repo_key: repo.into(),
            repo_root: format!("/{repo}"),
            base_root: format!("/{repo}"),
            base_branch: None,
            base_commit: "abc".into(),
            state: STATE_OPEN.into(),
            pending: None,
            created_at_ms: 1,
            updated_at_ms: 1,
        }
    }

    fn v54_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
            .unwrap();
        migrate_v53_to_v54(&conn).unwrap();
        conn
    }

    #[test]
    fn rebuild_keeps_existing_rows_and_writes_version() {
        let conn = v54_db();
        insert(&conn, &row("t1", "a", KIND_TASK, "r1")).unwrap();
        insert(&conn, &row("t1", INTEGRATION_NAME, KIND_INTEGRATION, "r1")).unwrap();
        migrate_v56_to_v57(&conn).unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), 57);
        assert!(get_task(&conn, "t1", "a").unwrap().is_some());
        assert!(get_integration(&conn, "t1", "r1").unwrap().is_some());
        let staging: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name = ?1",
                [STAGING_TABLE],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(staging, 0);
    }

    #[test]
    fn one_integration_per_repo_and_task_names_stay_unique_per_thread() {
        let conn = v54_db();
        migrate_v56_to_v57(&conn).unwrap();
        assert!(insert(&conn, &row("t1", INTEGRATION_NAME, KIND_INTEGRATION, "r1")).unwrap());
        let mut second = row("t1", INTEGRATION_NAME, KIND_INTEGRATION, "r2");
        second.branch = "stabledge/t1/integration".into();
        assert!(insert(&conn, &second).unwrap());
        assert!(!insert(&conn, &row("t1", INTEGRATION_NAME, KIND_INTEGRATION, "r1")).unwrap());
        assert!(insert(&conn, &row("t1", "a", KIND_TASK, "r1")).unwrap());
        let mut other_repo = row("t1", "a", KIND_TASK, "r2");
        other_repo.branch = "stabledge/t1/a-other".into();
        assert!(!insert(&conn, &other_repo).unwrap());
    }
}
