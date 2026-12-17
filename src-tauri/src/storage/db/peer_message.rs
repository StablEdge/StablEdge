//! Agent 跨对话消息（v56 起，表 `peer_message`）。
//!
//! 只做行读写，校验、限流与租约判断在 `crate::peer::service`。设计见
//! `docs/mode/Agent跨对话通信方案.md` §3。

use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior};

use super::migration::write_schema_version;

pub const TABLE_PEER_MESSAGE: &str = "peer_message";
/// `status` 列取值：排队待投递 / 已送达（用户段已落盘）。
pub const STATUS_QUEUED: &str = "queued";
pub const STATUS_DELIVERED: &str = "delivered";
/// 与 `CREATE_PEER_MESSAGE` 同步维护；`user_schema_contract` 用它校验已迁移库的列。
pub const PEER_MESSAGE_COLUMNS: &[&str] = &[
    "id",
    "chain_id",
    "from_thread_id",
    "from_title",
    "from_workspace_uuid",
    "to_thread_id",
    "in_reply_to",
    "hop",
    "body",
    "status",
    "claim_id",
    "lease_until_ms",
    "replied_at_ms",
    "created_at_ms",
    "delivered_at_ms",
];

const CREATE_PEER_MESSAGE: &str = r"
CREATE TABLE IF NOT EXISTS peer_message (
    id                  TEXT PRIMARY KEY,
    chain_id            TEXT NOT NULL,
    from_thread_id      TEXT NOT NULL,
    from_title          TEXT NOT NULL,
    from_workspace_uuid TEXT,
    to_thread_id        TEXT NOT NULL,
    in_reply_to         TEXT,
    hop                 INTEGER NOT NULL,
    body                TEXT NOT NULL,
    status              TEXT NOT NULL,
    claim_id            TEXT,
    lease_until_ms      INTEGER,
    replied_at_ms       INTEGER,
    created_at_ms       INTEGER NOT NULL,
    delivered_at_ms     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_peer_message_to_status
    ON peer_message (to_thread_id, status, created_at_ms);
";

/// 0.4.6 `conversation status` 查「本对话发出、还没收到回复」用的索引（`recall/conversation_status_extra.rs`）。
pub const INDEX_PEER_MESSAGE_FROM_REPLIED: &str = "idx_peer_message_from_replied";
const FROM_REPLIED_INDEX_COLUMNS: &str =
    "peer_message (from_thread_id, replied_at_ms, created_at_ms)";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerMessageRow {
    pub id: String,
    pub chain_id: String,
    pub from_thread_id: String,
    pub from_title: String,
    pub from_workspace_uuid: Option<String>,
    pub to_thread_id: String,
    pub in_reply_to: Option<String>,
    pub hop: u32,
    pub body: String,
    pub status: String,
    pub claim_id: Option<String>,
    pub lease_until_ms: Option<i64>,
    pub replied_at_ms: Option<i64>,
    pub created_at_ms: i64,
}

const SELECT_COLUMNS: &str = "id, chain_id, from_thread_id, from_title, from_workspace_uuid, \
     to_thread_id, in_reply_to, hop, body, status, claim_id, lease_until_ms, replied_at_ms, \
     created_at_ms";

fn from_row(row: &Row<'_>) -> rusqlite::Result<PeerMessageRow> {
    Ok(PeerMessageRow {
        id: row.get(0)?,
        chain_id: row.get(1)?,
        from_thread_id: row.get(2)?,
        from_title: row.get(3)?,
        from_workspace_uuid: row.get(4)?,
        to_thread_id: row.get(5)?,
        in_reply_to: row.get(6)?,
        hop: row.get(7)?,
        body: row.get(8)?,
        status: row.get(9)?,
        claim_id: row.get(10)?,
        lease_until_ms: row.get(11)?,
        replied_at_ms: row.get(12)?,
        created_at_ms: row.get(13)?,
    })
}

/// v56：只建表。
pub(super) fn migrate_v55_to_v56(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_PEER_MESSAGE)?;
    write_schema_version(&tx, 56)?;
    tx.commit()
}

/// 开库幂等补建 [`INDEX_PEER_MESSAGE_FROM_REPLIED`]：可重建的派生索引，不升版本（旧版降级后忽略它）；
/// 补不上（如手工造的缺表旧库）只记日志，只影响查询速度。
pub fn ensure_from_replied_index(conn: &Connection) {
    let sql = format!(
        "CREATE INDEX IF NOT EXISTS {INDEX_PEER_MESSAGE_FROM_REPLIED} ON {FROM_REPLIED_INDEX_COLUMNS}"
    );
    if let Err(error) = conn.execute_batch(&sql) {
        tracing::warn!(
            index = INDEX_PEER_MESSAGE_FROM_REPLIED,
            error = %error,
            "peer message index unavailable; status falls back to a table scan"
        );
    }
}

pub fn insert(conn: &Connection, row: &PeerMessageRow) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO peer_message (
            id, chain_id, from_thread_id, from_title, from_workspace_uuid, to_thread_id,
            in_reply_to, hop, body, status, claim_id, lease_until_ms, replied_at_ms, created_at_ms
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        params![
            row.id,
            row.chain_id,
            row.from_thread_id,
            row.from_title,
            row.from_workspace_uuid,
            row.to_thread_id,
            row.in_reply_to,
            row.hop,
            row.body,
            row.status,
            row.claim_id,
            row.lease_until_ms,
            row.replied_at_ms,
            row.created_at_ms,
        ],
    )?;
    Ok(())
}

pub fn get(conn: &Connection, id: &str) -> rusqlite::Result<Option<PeerMessageRow>> {
    conn.query_row(
        &format!("SELECT {SELECT_COLUMNS} FROM peer_message WHERE id = ?1"),
        [id],
        from_row,
    )
    .optional()
}

/// 只在还没被回复过时标记，返回是否抢到（并发两次 reply 只有一次成功）。
pub fn mark_replied(conn: &Connection, id: &str, now_ms: i64) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "UPDATE peer_message SET replied_at_ms = ?2 WHERE id = ?1 AND replied_at_ms IS NULL",
        params![id, now_ms],
    )?;
    Ok(changed == 1)
}

/// 发往 `to_thread_id`、创建时间不早于 `since_ms` 的消息数（限流用）。
pub fn count_recent_to(
    conn: &Connection,
    to_thread_id: &str,
    since_ms: i64,
) -> rusqlite::Result<u32> {
    conn.query_row(
        "SELECT COUNT(*) FROM peer_message WHERE to_thread_id = ?1 AND created_at_ms >= ?2",
        params![to_thread_id, since_ms],
        |row| row.get(0),
    )
}

/// 可认领：排队中，且没有租约或租约已过期。按创建先后。
pub fn claimable(
    conn: &Connection,
    to_thread_id: &str,
    now_ms: i64,
) -> rusqlite::Result<Vec<PeerMessageRow>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {SELECT_COLUMNS} FROM peer_message
         WHERE to_thread_id = ?1 AND status = ?3
           AND (lease_until_ms IS NULL OR lease_until_ms <= ?2)
         ORDER BY created_at_ms, id"
    ))?;
    let rows = stmt.query_map(params![to_thread_id, now_ms, STATUS_QUEUED], from_row)?;
    rows.collect()
}

/// 有排队消息的收件对话（含租约中的：启动补投时租约早已失效）。
pub fn queued_threads(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT to_thread_id FROM peer_message WHERE status = ?1 ORDER BY to_thread_id",
    )?;
    let rows = stmt.query_map([STATUS_QUEUED], |row| row.get(0))?;
    rows.collect()
}

pub fn lease(
    conn: &Connection,
    ids: &[String],
    claim_id: &str,
    until_ms: i64,
) -> rusqlite::Result<()> {
    for id in ids {
        conn.execute(
            "UPDATE peer_message SET claim_id = ?2, lease_until_ms = ?3
             WHERE id = ?1 AND status = ?4",
            params![id, claim_id, until_ms, STATUS_QUEUED],
        )?;
    }
    Ok(())
}

/// 结算一次认领：送达则标记 delivered，否则释放租约。返回生效行数（迟到的结算为 0）。
pub fn settle(
    conn: &Connection,
    to_thread_id: &str,
    claim_id: &str,
    delivered: bool,
    now_ms: i64,
) -> rusqlite::Result<usize> {
    if delivered {
        conn.execute(
            "UPDATE peer_message SET status = ?5, delivered_at_ms = ?3,
                    claim_id = NULL, lease_until_ms = NULL
             WHERE to_thread_id = ?1 AND claim_id = ?2 AND status = ?4",
            params![
                to_thread_id,
                claim_id,
                now_ms,
                STATUS_QUEUED,
                STATUS_DELIVERED
            ],
        )
    } else {
        conn.execute(
            "UPDATE peer_message SET claim_id = NULL, lease_until_ms = NULL
             WHERE to_thread_id = ?1 AND claim_id = ?2 AND status = ?3",
            params![to_thread_id, claim_id, STATUS_QUEUED],
        )
    }
}

/// 对话删除：发给它、还没送达的消息作废；双方都已不在的已送达消息一并清掉。
pub fn delete_thread(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM peer_message WHERE to_thread_id = ?1 AND status = ?2",
        params![thread_id, STATUS_QUEUED],
    )?;
    conn.execute(
        "DELETE FROM peer_message
         WHERE (from_thread_id = ?1 AND to_thread_id NOT IN (SELECT id FROM thread))
            OR (to_thread_id = ?1 AND from_thread_id NOT IN (SELECT id FROM thread))",
        [thread_id],
    )?;
    Ok(())
}

#[cfg(test)]
#[path = "peer_message_tests.rs"]
mod tests;
