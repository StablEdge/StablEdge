//! 对话最近一轮的结局（v52 起，表 `thread_turn_interrupt`）。
//!
//! 每个对话最多一行：一轮开始时写成 `running`，正常结束删除，中途结束改成 `interrupted`
//! 并留下中断记录。下一次发送若历史仍以那一轮结尾，就把记录随请求交给模型（head 的
//! `interrupt` 键），新一轮开始时这一行被覆盖，记录因此只送达一次。启动后仍是 `running`
//! 的行说明那一轮跑到一半应用就退出了，读出时按 `app_exit` 处理。
//! 规则见 `docs/prompt/用户消息Definition分段架构方案.md` §5.5。

use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};

use super::migration::write_schema_version;

pub const TABLE_THREAD_TURN_INTERRUPT: &str = "thread_turn_interrupt";

const CREATE_THREAD_TURN_INTERRUPT: &str = r"
CREATE TABLE IF NOT EXISTS thread_turn_interrupt (
    thread_id         TEXT PRIMARY KEY,
    assistant_turn_id TEXT NOT NULL,
    state             TEXT NOT NULL,
    record_json       TEXT NOT NULL,
    updated_at_ms     INTEGER NOT NULL,
    FOREIGN KEY (thread_id) REFERENCES thread(id) ON DELETE CASCADE
);
";

const STATE_RUNNING: &str = "running";
const STATE_INTERRUPTED: &str = "interrupted";

/// 中断记录。字段与 sidecar 请求里的 `interrupt` 一致，Python 负责写成 head 文本。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct InterruptRecord {
    /// `user_stop` / `user_insert` / `quota_exhausted` / `upstream_error` / `network` /
    /// `timeout` / `step_limit` / `internal_error` / `app_exit`；一轮还在进行时为空。
    #[serde(default)]
    pub reason: String,
    /// 空串 = 还没开始输出；`generating` = 生成回复时；`tool` = 有工具已开始、结果未返回。
    #[serde(default)]
    pub stage: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tools: Vec<String>,
    #[serde(default)]
    pub approval_requested: bool,
    #[serde(default)]
    pub partial_output: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream_status: Option<u16>,
    #[serde(default)]
    pub retries: u32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub detail: String,
    /// 这一轮之前已经连续中断的次数。
    #[serde(default)]
    pub prior_interrupts: u32,
    #[serde(default)]
    pub at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredTurn {
    pub assistant_turn_id: String,
    pub running: bool,
    pub record: InterruptRecord,
}

/// v52：只建表。
pub(super) fn migrate_v51_to_v52(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_THREAD_TURN_INTERRUPT)?;
    write_schema_version(&tx, 52)?;
    tx.commit()
}

pub fn get(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<StoredTurn>> {
    let row = conn
        .query_row(
            "SELECT assistant_turn_id, state, record_json \
             FROM thread_turn_interrupt WHERE thread_id = ?1",
            [thread_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?;
    Ok(
        row.map(|(assistant_turn_id, state, record_json)| StoredTurn {
            assistant_turn_id,
            running: state == STATE_RUNNING,
            record: serde_json::from_str(&record_json).unwrap_or_default(),
        }),
    )
}

/// 一轮开始：覆盖该对话原有的行。对话不存在（任务节点等临时流）时什么都不写。
pub fn begin(
    conn: &Connection,
    thread_id: &str,
    assistant_turn_id: &str,
    record: &InterruptRecord,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO thread_turn_interrupt \
         (thread_id, assistant_turn_id, state, record_json, updated_at_ms) \
         SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM thread WHERE id = ?1)",
        params![
            thread_id,
            assistant_turn_id,
            STATE_RUNNING,
            record_json(record),
            record.at_ms
        ],
    )?;
    Ok(())
}

/// 进行中的一轮更新阶段，供应用中途退出后还原现场。
pub fn update_running(
    conn: &Connection,
    thread_id: &str,
    assistant_turn_id: &str,
    record: &InterruptRecord,
) -> rusqlite::Result<()> {
    write_state(conn, thread_id, assistant_turn_id, STATE_RUNNING, record)
}

pub fn mark_interrupted(
    conn: &Connection,
    thread_id: &str,
    assistant_turn_id: &str,
    record: &InterruptRecord,
) -> rusqlite::Result<()> {
    write_state(
        conn,
        thread_id,
        assistant_turn_id,
        STATE_INTERRUPTED,
        record,
    )
}

/// 正常结束：删掉这一轮的行，连续中断的计数随之归零。
pub fn mark_completed(
    conn: &Connection,
    thread_id: &str,
    assistant_turn_id: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM thread_turn_interrupt WHERE thread_id = ?1 AND assistant_turn_id = ?2",
        params![thread_id, assistant_turn_id],
    )?;
    Ok(())
}

fn write_state(
    conn: &Connection,
    thread_id: &str,
    assistant_turn_id: &str,
    state: &str,
    record: &InterruptRecord,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE thread_turn_interrupt SET state = ?3, record_json = ?4, updated_at_ms = ?5 \
         WHERE thread_id = ?1 AND assistant_turn_id = ?2",
        params![
            thread_id,
            assistant_turn_id,
            state,
            record_json(record),
            record.at_ms
        ],
    )?;
    Ok(())
}

/// 应用中途退出留下的 `running` 行（调用方已确认这条对话没有在途流）改记为 `reason` 中断，
/// 返回改写后的记录；不是 `running` 时返回 None。下次发送的下发结果不变：`pending_delivery`
/// 对 `running` 本来也按 `app_exit` 处理，`prior_interrupts` 等字段原样保留。
pub fn settle_stale_running(
    conn: &Connection,
    thread_id: &str,
    reason: &str,
) -> rusqlite::Result<Option<StoredTurn>> {
    let Some(stored) = get(conn, thread_id)? else {
        return Ok(None);
    };
    if !stored.running {
        return Ok(None);
    }
    let mut record = stored.record;
    record.reason = reason.to_string();
    let changed = conn.execute(
        "UPDATE thread_turn_interrupt SET state = ?3, record_json = ?4 \
         WHERE thread_id = ?1 AND assistant_turn_id = ?2 AND state = ?5",
        params![
            thread_id,
            stored.assistant_turn_id,
            STATE_INTERRUPTED,
            record_json(&record),
            STATE_RUNNING
        ],
    )?;
    Ok((changed == 1).then_some(StoredTurn {
        assistant_turn_id: stored.assistant_turn_id,
        running: false,
        record,
    }))
}

fn record_json(record: &InterruptRecord) -> String {
    serde_json::to_string(record).unwrap_or_else(|_| "{}".to_string())
}

#[cfg(test)]
#[path = "turn_interrupt_tests.rs"]
mod tests;
