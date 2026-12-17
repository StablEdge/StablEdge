//! 主对话问题表（v62 起，表 `thread_question`）：用户记下的问题、回答与回传状态。
//!
//! 只做行读写；正文上限、状态机、租约与权限判断在 `crate::thread_question::service`。设计见
//! `docs/mode/主从对话归属方案.md` §3.2、§4。`via_peer_message_id` 只有卡片镜像（`agent_card` /
//! `agent_confirm`）用来存卡 id，对外 DTO 只在这两种来源时把它作为 `via_card_id` 带出。
//! 卡片只读镜像的 `card_kind` 列开库幂等补齐，不升 schema 版本（见 [`mirror`]）。

use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior};

use super::migration::write_schema_version;

pub const TABLE_THREAD_QUESTION: &str = "thread_question";
pub const INDEX_THREAD_QUESTION_MASTER: &str = "idx_thread_question_master";
pub const INDEX_THREAD_QUESTION_INBOX: &str = "idx_thread_question_inbox";
/// 引入问题表的 user.db 版本；迁移步骤与原子性审计记录都引用它。
pub(crate) const SCHEMA_VERSION_THREAD_QUESTION: u32 = 62;
/// `status` 列取值，见设计 §4.2。
pub const STATUS_PENDING: &str = "pending";
pub const STATUS_ANSWERED: &str = "answered";
pub const STATUS_DELIVERED: &str = "delivered";
pub const STATUS_VOID: &str = "void";
/// 与 `CREATE_THREAD_QUESTION` 同步维护；`user_schema_contract` 用它校验已迁移库的列。
pub const THREAD_QUESTION_COLUMNS: &[&str] = &[
    "id",
    "master_thread_id",
    "no",
    "source_kind",
    "source_thread_id",
    "source_turn_id",
    "source_message_id",
    "source_seq_no",
    "source_turn_no",
    "source_excerpt",
    "source_title",
    "via_peer_message_id",
    "title",
    "body",
    "options_json",
    "answer_to_thread_id",
    "status",
    "answer_text",
    "answer_option",
    "answered_at_ms",
    "delivery_claim_id",
    "lease_until_ms",
    "delivery_attempts",
    "delivery_error",
    "delivered_at_ms",
    "delivered_segment_id",
    "void_by",
    "void_reason",
    "revision",
    "created_at_ms",
    "updated_at_ms",
];

const CREATE_THREAD_QUESTION: &str = r"
CREATE TABLE IF NOT EXISTS thread_question (
    id                   TEXT PRIMARY KEY,
    master_thread_id     TEXT NOT NULL,
    no                   INTEGER NOT NULL,
    source_kind          TEXT NOT NULL,
    source_thread_id     TEXT NOT NULL,
    source_turn_id       TEXT NOT NULL,
    source_message_id    TEXT,
    source_seq_no        INTEGER,
    source_turn_no       INTEGER,
    source_excerpt       TEXT,
    source_title         TEXT,
    via_peer_message_id  TEXT,
    title                TEXT NOT NULL,
    body                 TEXT NOT NULL,
    options_json         TEXT NOT NULL DEFAULT '[]',
    answer_to_thread_id  TEXT NOT NULL,
    status               TEXT NOT NULL,
    answer_text          TEXT,
    answer_option        TEXT,
    answered_at_ms       INTEGER,
    delivery_claim_id    TEXT,
    lease_until_ms       INTEGER,
    delivery_attempts    INTEGER NOT NULL DEFAULT 0,
    delivery_error       TEXT,
    delivered_at_ms      INTEGER,
    delivered_segment_id TEXT,
    void_by              TEXT,
    void_reason          TEXT,
    revision             INTEGER NOT NULL,
    created_at_ms        INTEGER NOT NULL,
    updated_at_ms        INTEGER NOT NULL,
    UNIQUE (master_thread_id, no)
);
CREATE INDEX IF NOT EXISTS idx_thread_question_master
    ON thread_question (master_thread_id, status, created_at_ms);
CREATE INDEX IF NOT EXISTS idx_thread_question_inbox
    ON thread_question (answer_to_thread_id, status);
";

/// 一行问题（不含租约 id）。`options` 已从 `options_json` 解出。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuestionRow {
    pub id: String,
    pub master_thread_id: String,
    pub no: i64,
    pub source_kind: String,
    pub source_thread_id: String,
    pub source_turn_id: String,
    pub source_message_id: Option<String>,
    pub source_seq_no: Option<i64>,
    pub source_turn_no: Option<i64>,
    pub source_excerpt: Option<String>,
    pub source_title: Option<String>,
    pub title: String,
    pub body: String,
    pub options: Vec<String>,
    pub answer_to_thread_id: String,
    pub status: String,
    pub answer_text: Option<String>,
    pub answer_option: Option<String>,
    pub answered_at_ms: Option<i64>,
    pub lease_until_ms: Option<i64>,
    pub delivery_attempts: i64,
    pub delivery_error: Option<String>,
    pub delivered_at_ms: Option<i64>,
    pub delivered_segment_id: Option<String>,
    pub void_by: Option<String>,
    pub void_reason: Option<String>,
    pub revision: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    /// 原始列；`agent_card` / `agent_confirm` 时是卡片 id。
    pub via_peer_message_id: Option<String>,
    /// 卡片镜像类别（开库补齐的列）；`None` 是普通问题。
    pub card_kind: Option<String>,
}

const SELECT_QUESTION: &str = "id, master_thread_id, no, source_kind, source_thread_id, \
     source_turn_id, source_message_id, source_seq_no, source_turn_no, source_excerpt, \
     source_title, title, body, options_json, answer_to_thread_id, status, answer_text, \
     answer_option, answered_at_ms, lease_until_ms, delivery_attempts, delivery_error, \
     delivered_at_ms, delivered_segment_id, void_by, void_reason, revision, created_at_ms, \
     updated_at_ms, via_peer_message_id, card_kind";
const INSERT_PLACEHOLDERS: &str = "?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, \
     ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31";
const OPTIONS_COLUMN: usize = 13;
/// 租约与状态复位：改答、作废、结算都清掉在途认领。
const CLEAR_LEASE: &str = "delivery_claim_id = NULL, lease_until_ms = NULL";

fn options_from_json(text: &str) -> rusqlite::Result<Vec<String>> {
    serde_json::from_str(text).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            OPTIONS_COLUMN,
            rusqlite::types::Type::Text,
            Box::new(error),
        )
    })
}

fn question_from_row(row: &Row<'_>) -> rusqlite::Result<QuestionRow> {
    Ok(QuestionRow {
        id: row.get(0)?,
        master_thread_id: row.get(1)?,
        no: row.get(2)?,
        source_kind: row.get(3)?,
        source_thread_id: row.get(4)?,
        source_turn_id: row.get(5)?,
        source_message_id: row.get(6)?,
        source_seq_no: row.get(7)?,
        source_turn_no: row.get(8)?,
        source_excerpt: row.get(9)?,
        source_title: row.get(10)?,
        title: row.get(11)?,
        body: row.get(12)?,
        options: options_from_json(&row.get::<_, String>(OPTIONS_COLUMN)?)?,
        answer_to_thread_id: row.get(14)?,
        status: row.get(15)?,
        answer_text: row.get(16)?,
        answer_option: row.get(17)?,
        answered_at_ms: row.get(18)?,
        lease_until_ms: row.get(19)?,
        delivery_attempts: row.get(20)?,
        delivery_error: row.get(21)?,
        delivered_at_ms: row.get(22)?,
        delivered_segment_id: row.get(23)?,
        void_by: row.get(24)?,
        void_reason: row.get(25)?,
        revision: row.get(26)?,
        created_at_ms: row.get(27)?,
        updated_at_ms: row.get(28)?,
        via_peer_message_id: row.get(29)?,
        card_kind: row.get(30)?,
    })
}

/// v62：只建表与索引，老数据无需迁移。
pub(super) fn migrate_v61_to_v62(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_THREAD_QUESTION)?;
    write_schema_version(&tx, SCHEMA_VERSION_THREAD_QUESTION)?;
    tx.commit()
}

pub fn insert(conn: &Connection, row: &QuestionRow) -> rusqlite::Result<()> {
    let options = serde_json::to_string(&row.options)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    conn.execute(
        &format!("INSERT INTO thread_question ({SELECT_QUESTION}) VALUES ({INSERT_PLACEHOLDERS})"),
        params![
            row.id,
            row.master_thread_id,
            row.no,
            row.source_kind,
            row.source_thread_id,
            row.source_turn_id,
            row.source_message_id,
            row.source_seq_no,
            row.source_turn_no,
            row.source_excerpt,
            row.source_title,
            row.title,
            row.body,
            options,
            row.answer_to_thread_id,
            row.status,
            row.answer_text,
            row.answer_option,
            row.answered_at_ms,
            row.lease_until_ms,
            row.delivery_attempts,
            row.delivery_error,
            row.delivered_at_ms,
            row.delivered_segment_id,
            row.void_by,
            row.void_reason,
            row.revision,
            row.created_at_ms,
            row.updated_at_ms,
            row.via_peer_message_id,
            row.card_kind,
        ],
    )?;
    Ok(())
}

fn query_rows<P: rusqlite::Params>(
    conn: &Connection,
    filter: &str,
    args: P,
) -> rusqlite::Result<Vec<QuestionRow>> {
    let mut statement = conn.prepare(&format!(
        "SELECT {SELECT_QUESTION} FROM thread_question WHERE {filter}"
    ))?;
    let rows = statement.query_map(args, question_from_row)?;
    rows.collect()
}

pub fn get(conn: &Connection, id: &str) -> rusqlite::Result<Option<QuestionRow>> {
    conn.query_row(
        &format!("SELECT {SELECT_QUESTION} FROM thread_question WHERE id = ?1"),
        [id],
        question_from_row,
    )
    .optional()
}

/// 主对话的问题，按 `no` 升序；`status` 为 `None` 时返回全部。
pub fn list(
    conn: &Connection,
    master_thread_id: &str,
    status: Option<&str>,
) -> rusqlite::Result<Vec<QuestionRow>> {
    query_rows(
        conn,
        "master_thread_id = ?1 AND (?2 IS NULL OR status = ?2) ORDER BY no",
        params![master_thread_id, status],
    )
}

/// 问题的最大编号（只看正数；卡片镜像用负数编号，见 [`mirror::next_no`]）。
pub fn max_no(conn: &Connection, master_thread_id: &str) -> rusqlite::Result<Option<i64>> {
    conn.query_row(
        "SELECT MAX(no) FROM thread_question WHERE master_thread_id = ?1 AND no > 0",
        [master_thread_id],
        |row| row.get(0),
    )
}

pub fn count_pending(conn: &Connection, master_thread_id: &str) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM thread_question WHERE master_thread_id = ?1 AND status = ?2",
        params![master_thread_id, STATUS_PENDING],
        |row| row.get(0),
    )
}

// 来源信息（标题快照、第几轮、卡片段定位）只读 thread / segment_row。
#[path = "thread_question_source.rs"]
mod source;
pub use source::*;
// 卡片只读镜像：开库补列、upsert、清扫与留存。
#[path = "thread_question_mirror.rs"]
pub mod mirror;
// 状态迁移（回答、作废、认领、结算、对话删除级联）放在子模块，复用本文件的列清单与行解码。
#[path = "thread_question_state.rs"]
mod state;
pub use state::*;
// 跨主对话的待答汇总（只读）。
#[path = "thread_question_pending.rs"]
mod pending;
pub use pending::*;

#[cfg(test)]
#[path = "thread_question_tests.rs"]
mod tests;
