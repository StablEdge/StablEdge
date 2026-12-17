//! 对话卡片的只读镜像（`docs/mode/待决面板全卡片入表方案.md` §3、§5.3–§5.4）：审批 / 安全确认、
//! 凭据、登录态、分享卡在主对话问题表里的一行记录，`card_kind` 非空。
//!
//! * **开库幂等补列**：`card_kind` 列与部分索引不走版本迁移、不升 `USER_SCHEMA_VERSION`，由
//!   [`ensure_card_kind_column`] 在开库校验时补齐（先查 `pragma_table_info`，IMMEDIATE 事务内复查，
//!   同进程多次开库、多连接并发开库都只会加一次）。降级后旧版不认识这一列，照常忽略它。
//! * **upsert**：以 `(master_thread_id, via_peer_message_id)` 为键；只有 `pending` 能变成终态，
//!   终态不再改（晚到的 open 事件不会覆盖结局），唯一例外是轮结束清扫写的作废可被晚到的卡片结局
//!   改写；新行的 `no` 取负数（从 -1 往下），不占问题编号。
//! * **清扫与留存**：轮结束作废本轮遗留的 pending 镜像；启动时作废全部 pending 镜像；已结束的
//!   镜像每个主对话只留最近 `keep` 条且不早于 `cutoff_ms`。
//!
//! 只做行读写，取值（作废人、原因、上限）由 `crate::thread_question::mirror` 传入。

use rusqlite::{params, Connection, Transaction, TransactionBehavior};

use super::{
    insert, query_rows, QuestionRow, CLEAR_LEASE, STATUS_DELIVERED, STATUS_PENDING, STATUS_VOID,
};

pub const COLUMN_CARD_KIND: &str = "card_kind";
/// 开库补齐的列与索引（不在 `THREAD_QUESTION_COLUMNS` / 索引契约里：那是 v62 建表的契约）。
pub const INDEX_THREAD_QUESTION_MIRROR: &str = "idx_thread_question_mirror";
const ADD_CARD_KIND: &str = "ALTER TABLE thread_question ADD COLUMN card_kind TEXT NULL";
const CREATE_MIRROR_INDEX: &str = "CREATE INDEX IF NOT EXISTS idx_thread_question_mirror
    ON thread_question (master_thread_id, status) WHERE card_kind IS NOT NULL";
const MIRROR_FILTER: &str = "card_kind IS NOT NULL";

fn has_column(conn: &Connection, column: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM pragma_table_info('thread_question') WHERE name = ?1",
        [column],
        |row| row.get(0),
    )
}

fn has_index(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'index' AND name = ?1",
        [INDEX_THREAD_QUESTION_MIRROR],
        |row| row.get(0),
    )
}

/// 开库幂等补齐 `card_kind` 列与部分索引；已齐时只读不写。失败原样返回，由开库报错。
pub fn ensure_card_kind_column(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, COLUMN_CARD_KIND)? && has_index(conn)? {
        return Ok(());
    }
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    // 拿到写锁后复查：并发开库时另一条连接可能刚加完。
    if !has_column(&tx, COLUMN_CARD_KIND)? {
        tx.execute_batch(ADD_CARD_KIND)?;
    }
    tx.execute_batch(CREATE_MIRROR_INDEX)?;
    tx.commit()
}

/// 普通问题的待答数（不含镜像）：组内待答上限、主对话待答上限用它，横条的 `pending_count` 不用它。
pub fn count_open_questions(conn: &Connection, master_thread_id: &str) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM thread_question
         WHERE master_thread_id = ?1 AND status = ?2 AND card_kind IS NULL",
        params![master_thread_id, STATUS_PENDING],
        |row| row.get(0),
    )
}

/// 新镜像的编号：本主对话最小的负数编号再减一，从 -1 开始。
pub fn next_no(conn: &Connection, master_thread_id: &str) -> rusqlite::Result<i64> {
    let min: Option<i64> = conn.query_row(
        "SELECT MIN(no) FROM thread_question WHERE master_thread_id = ?1 AND no < 0",
        [master_thread_id],
        |row| row.get(0),
    )?;
    Ok(min.map_or(-1, |no| no - 1))
}

/// 主对话下这张卡的镜像（任何状态）。
pub fn find(
    conn: &Connection,
    master_thread_id: &str,
    card_id: &str,
) -> rusqlite::Result<Option<QuestionRow>> {
    let rows = query_rows(
        conn,
        &format!("master_thread_id = ?1 AND via_peer_message_id = ?2 AND {MIRROR_FILTER}"),
        params![master_thread_id, card_id],
    )?;
    Ok(rows.into_iter().next())
}

/// 卡片的结局：批准 / 拒绝 / 已答 / 已保存记 `delivered`（结局放 `answer_option`），其余作废。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MirrorEnd<'a> {
    Delivered { outcome: &'a str },
    Void { void_by: &'a str, reason: &'a str },
}

/// 把结局写到行上（新行插入前、或 pending 行更新时共用）。
fn apply_end(row: &mut QuestionRow, end: MirrorEnd<'_>, at_ms: i64) {
    match end {
        MirrorEnd::Delivered { outcome } => {
            row.status = STATUS_DELIVERED.to_owned();
            row.answer_option = Some(outcome.to_owned());
            row.answered_at_ms = Some(at_ms);
            row.delivered_at_ms = Some(at_ms);
            row.void_by = None;
            row.void_reason = None;
        }
        MirrorEnd::Void { void_by, reason } => {
            row.status = STATUS_VOID.to_owned();
            row.void_by = Some(void_by.to_owned());
            row.void_reason = Some(reason.to_owned());
        }
    }
}

/// pending 行，或被清扫按 `replaceable_void` 作废、还能被卡片自己的结局改写的行。
fn settleable(row: &QuestionRow, replaceable_void: Option<&str>) -> bool {
    row.status == STATUS_PENDING
        || (row.status == STATUS_VOID
            && replaceable_void.is_some()
            && row.void_reason.as_deref() == replaceable_void)
}

/// 写入一条镜像快照：没有就按 `row`（`status` 为 pending）插入；已有且 pending 时只写结局；
/// 已是终态、或这次没有结局时不动。例外：原因是 `replaceable_void` 的作废（轮结束清扫写的）仍能
/// 被晚到的卡片结局改写——sidecar 异步投递，结算事件可能排在清扫之后。返回有变化的行 id。
pub fn upsert(
    conn: &Connection,
    mut row: QuestionRow,
    end: Option<MirrorEnd<'_>>,
    replaceable_void: Option<&str>,
    now_ms: i64,
) -> rusqlite::Result<Option<String>> {
    let card_id = row.via_peer_message_id.clone().unwrap_or_default();
    match find(conn, &row.master_thread_id, &card_id)? {
        None => {
            row.no = next_no(conn, &row.master_thread_id)?;
            if let Some(end) = end {
                apply_end(&mut row, end, now_ms);
            }
            insert(conn, &row)?;
            Ok(Some(row.id))
        }
        Some(mut known) if settleable(&known, replaceable_void) => {
            let Some(end) = end else { return Ok(None) };
            let previous = known.status.clone();
            apply_end(&mut known, end, now_ms);
            conn.execute(
                &format!(
                    "UPDATE thread_question SET status = ?2, answer_option = ?3, answered_at_ms = ?4,
                            delivered_at_ms = ?5, void_by = ?6, void_reason = ?7, {CLEAR_LEASE},
                            revision = revision + 1, updated_at_ms = ?8
                     WHERE id = ?1 AND status = ?9 AND revision = ?10"
                ),
                params![
                    known.id,
                    known.status,
                    known.answer_option,
                    known.answered_at_ms,
                    known.delivered_at_ms,
                    known.void_by,
                    known.void_reason,
                    now_ms,
                    previous,
                    known.revision
                ],
            )?;
            Ok(Some(known.id))
        }
        Some(_) => Ok(None),
    }
}

/// 补齐卡片段的定位（只在还没有时写）；不算用户可见的状态变化，不动 `revision`。
pub fn set_segment(
    conn: &Connection,
    id: &str,
    seq_no: Option<i64>,
    segment_id: &str,
) -> rusqlite::Result<usize> {
    conn.execute(
        "UPDATE thread_question SET source_seq_no = ?2, source_message_id = ?3
         WHERE id = ?1 AND source_seq_no IS NULL AND source_message_id IS NULL",
        params![id, seq_no, segment_id],
    )
}

/// 作废 pending 镜像：`source_thread_id` 为 `Some` 时只收这条对话的（轮结束），`None` 时收全部
/// （启动清扫）。返回 `(主对话, 行 id)`，按主对话、编号排序。
pub fn void_pending(
    conn: &Connection,
    source_thread_id: Option<&str>,
    void_by: &str,
    reason: &str,
    now_ms: i64,
) -> rusqlite::Result<Vec<(String, String)>> {
    let rows = query_rows(
        conn,
        &format!(
            "status = ?1 AND {MIRROR_FILTER} AND (?2 IS NULL OR source_thread_id = ?2)
             ORDER BY master_thread_id, no"
        ),
        params![STATUS_PENDING, source_thread_id],
    )?;
    let mut voided = Vec::with_capacity(rows.len());
    for row in rows {
        let end = MirrorEnd::Void { void_by, reason };
        if upsert(conn, row.clone(), Some(end), None, now_ms)?.is_some() {
            voided.push((row.master_thread_id, row.id));
        }
    }
    Ok(voided)
}

/// 删掉主对话已不存在的镜像（启动清扫用）：写入器不拿对话索引锁，删除对话与写镜像之间的窄窗口
/// 可能留下孤行。返回删除的行数。
pub fn delete_orphans(conn: &Connection) -> rusqlite::Result<usize> {
    conn.execute(
        &format!(
            "DELETE FROM thread_question
             WHERE {MIRROR_FILTER} AND master_thread_id NOT IN (SELECT id FROM thread)"
        ),
        [],
    )
}

/// 有镜像的主对话（留存清理用）；`source_thread_id` 为 `Some` 时只看这条对话提的。
pub fn mirror_masters(
    conn: &Connection,
    source_thread_id: Option<&str>,
) -> rusqlite::Result<Vec<String>> {
    let mut statement = conn.prepare(&format!(
        "SELECT DISTINCT master_thread_id FROM thread_question
         WHERE {MIRROR_FILTER} AND (?1 IS NULL OR source_thread_id = ?1) ORDER BY master_thread_id"
    ))?;
    let rows = statement.query_map([source_thread_id], |row| row.get(0))?;
    rows.collect()
}

/// 留存：主对话里已结束的镜像只留最近 `keep` 条（按结束时间），且删掉早于 `cutoff_ms` 的。
/// pending 镜像不设上限。返回删除的行数。
pub fn prune_settled(
    conn: &Connection,
    master_thread_id: &str,
    keep: i64,
    cutoff_ms: i64,
) -> rusqlite::Result<usize> {
    conn.execute(
        &format!(
            "DELETE FROM thread_question
             WHERE master_thread_id = ?1 AND {MIRROR_FILTER} AND status IN (?2, ?3)
               AND (updated_at_ms < ?4 OR id NOT IN (
                   SELECT id FROM thread_question
                    WHERE master_thread_id = ?1 AND {MIRROR_FILTER} AND status IN (?2, ?3)
                    ORDER BY updated_at_ms DESC, no LIMIT ?5))"
        ),
        params![
            master_thread_id,
            STATUS_DELIVERED,
            STATUS_VOID,
            cutoff_ms,
            keep
        ],
    )
}

#[cfg(test)]
#[path = "thread_question_mirror_tests.rs"]
mod tests;
