//! 手机调整安全档的审计（`user.db.mobile_safety_audit`，docs/mode/手机安全档契约.md §9.2）。
//!
//! 一次操作一行，结果确定后再插入；没有 `pending`。只记手机发起的操作：桌面本机修改、到期、
//! 分叉、删除对话、发送兜底都不写。不存 nonce、签名、公钥原文、binding、对话标题。
//!
//! 建表用这里的幂等 [`ensure_table`]（`CREATE … IF NOT EXISTS`），不占 user.db schema 版本号，
//! 建表 SQL 只在这一处。回滚：备份 user.db 后删除该表与两个索引。
use std::path::Path;

use rusqlite::{params, Connection};

use super::thread_safety::SAFETY_AUDIT_MAX_ROWS;
use crate::storage::db::user_schema::open_user_db;

const AUDIT_DDL: &str = "CREATE TABLE IF NOT EXISTS mobile_safety_audit (
    audit_id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    device_name TEXT NOT NULL,
    conversation_id TEXT,
    from_level TEXT,
    to_level TEXT,
    proof_kind TEXT NOT NULL,
    result TEXT NOT NULL,
    error_code TEXT,
    expires_at INTEGER,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mobile_safety_audit_created ON mobile_safety_audit(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mobile_safety_audit_device ON mobile_safety_audit(device_id, created_at DESC);";

pub mod proof {
    /// 手机放宽（对话或全局），验过签名。
    pub const SIGNATURE: &str = "signature";
    /// 手机收紧（对话或全局）。
    pub const NONE: &str = "none";
    /// 公钥确认框的结果。
    pub const KEY_REGISTER: &str = "key_register";
}

pub mod result {
    pub const OK: &str = "ok";
    /// 规则拦下（开关、签名、unrestricted、not_found、拒绝登记等）。
    pub const REJECTED: &str = "rejected";
    /// 系统原因（写库失败、sidecar PUT 失败）。
    pub const FAILED: &str = "failed";
}

pub use super::safety_codes::DEVICE_REVOKED;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditRow {
    pub audit_id: String,
    pub device_id: String,
    pub device_name: String,
    /// 全局修改为 `None`。
    pub conversation_id: Option<String>,
    pub from_level: Option<String>,
    pub to_level: Option<String>,
    pub proof_kind: &'static str,
    pub result: &'static str,
    pub error_code: Option<String>,
    pub expires_at: Option<i64>,
    pub created_at: i64,
}

impl AuditRow {
    pub fn new(device_id: &str, device_name: &str, proof_kind: &'static str, now: i64) -> Self {
        Self {
            audit_id: uuid::Uuid::new_v4().to_string(),
            device_id: device_id.to_owned(),
            device_name: device_name.to_owned(),
            conversation_id: None,
            from_level: None,
            to_level: None,
            proof_kind,
            result: result::OK,
            error_code: None,
            expires_at: None,
            created_at: now,
        }
    }

    pub fn fail(mut self, result: &'static str, code: &str) -> Self {
        self.result = result;
        self.error_code = Some(code.to_owned());
        self
    }
}

pub fn ensure_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(AUDIT_DDL)
}

fn open(user_root: &Path) -> rusqlite::Result<Connection> {
    let conn = open_user_db(user_root)?;
    ensure_table(&conn)?;
    Ok(conn)
}

/// 插入一行并只保留最近 [`SAFETY_AUDIT_MAX_ROWS`] 行。
pub fn insert(user_root: &Path, row: &AuditRow) -> rusqlite::Result<()> {
    insert_on(&open(user_root)?, row)
}

/// 在已打开（已建表）的连接上写一行并裁剪；测试用它避免每行都重新开库迁移。
fn insert_on(conn: &Connection, row: &AuditRow) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO mobile_safety_audit (audit_id, device_id, device_name, conversation_id,
            from_level, to_level, proof_kind, result, error_code, expires_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            row.audit_id,
            row.device_id,
            row.device_name,
            row.conversation_id,
            row.from_level,
            row.to_level,
            row.proof_kind,
            row.result,
            row.error_code,
            row.expires_at,
            row.created_at
        ],
    )?;
    conn.execute(
        "DELETE FROM mobile_safety_audit WHERE audit_id NOT IN (
            SELECT audit_id FROM mobile_safety_audit ORDER BY created_at DESC, rowid DESC LIMIT ?1)",
        [SAFETY_AUDIT_MAX_ROWS as i64],
    )?;
    Ok(())
}

/// 宿主流程里写一行；失败只记日志（不影响已回给手机的结论）。
pub fn record_app(row: &AuditRow) {
    let root = crate::host::app_state().user_root();
    if let Err(error) = insert(&root, row) {
        tracing::warn!(target: "mobile_safety", %error, "audit insert failed");
    }
}

/// 测试用的一行审计：(result, error_code, proof_kind, conversation_id)。
#[cfg(test)]
pub type AuditTuple = (String, Option<String>, String, Option<String>);

/// 测试用：按时间读出全部审计行。
#[cfg(test)]
pub fn rows(user_root: &Path) -> rusqlite::Result<Vec<AuditTuple>> {
    let conn = open(user_root)?;
    let mut statement = conn.prepare(
        "SELECT result, error_code, proof_kind, conversation_id FROM mobile_safety_audit
         ORDER BY created_at, rowid",
    )?;
    let rows = statement
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .collect();
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(at: i64) -> AuditRow {
        let mut row = AuditRow::new("dev_T", "测试 iPhone", proof::SIGNATURE, at);
        row.conversation_id = Some("thread-T".into());
        row.to_level = Some("auto_allow".into());
        row
    }

    #[test]
    fn one_row_per_operation() {
        let dir = tempfile::tempdir().unwrap();
        insert(dir.path(), &row(1)).unwrap();
        insert(
            dir.path(),
            &AuditRow::new("dev_T", "iPhone", proof::NONE, 2)
                .fail(result::REJECTED, "safety_disabled"),
        )
        .unwrap();
        let rows = rows(dir.path()).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].0, "ok");
        assert_eq!(rows[0].2, "signature");
        assert_eq!(
            rows[1],
            (
                "rejected".into(),
                Some("safety_disabled".into()),
                "none".into(),
                None
            )
        );
    }

    #[test]
    fn keeps_only_the_newest_rows() {
        let dir = tempfile::tempdir().unwrap();
        // 开一次库连写：每行重新 open_user_db 在慢盘容器里会拖到几十分钟。
        let conn = open(dir.path()).unwrap();
        for at in 0..(SAFETY_AUDIT_MAX_ROWS as i64 + 5) {
            insert_on(&conn, &row(at)).unwrap();
        }
        let (count, oldest): (i64, i64) = conn
            .query_row(
                "SELECT COUNT(*), MIN(created_at) FROM mobile_safety_audit",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(count, SAFETY_AUDIT_MAX_ROWS as i64);
        assert_eq!(oldest, 5);
    }

    #[test]
    fn ensure_is_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open_user_db(dir.path()).unwrap();
        ensure_table(&conn).unwrap();
        ensure_table(&conn).unwrap();
    }
}
