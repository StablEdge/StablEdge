//! `thread_question` 的状态迁移：回答 / 作废 / 认领 / 结算，以及对话删除时的级联。
//!
//! `revision` 只在用户可见的状态变化（回答、作废、送达、系统作废）时加一；租约的认领与释放、
//! 回传失败计数不动它，免得用户正在改的回答因为后台重试而被判冲突。

use rusqlite::{params, Connection};

use super::{
    query_rows, QuestionRow, CLEAR_LEASE, STATUS_ANSWERED, STATUS_DELIVERED, STATUS_PENDING,
    STATUS_VOID,
};

/// 写入或改写回答：只认 `pending` / `answered` 且版本一致的行；回传计数与错误清零。
pub fn answer(
    conn: &Connection,
    id: &str,
    base_revision: i64,
    answer_text: &str,
    answer_option: Option<&str>,
    now_ms: i64,
) -> rusqlite::Result<usize> {
    conn.execute(
        &format!(
            "UPDATE thread_question SET status = ?5, answer_text = ?3, answer_option = ?4,
                    answered_at_ms = ?6, delivery_attempts = 0, delivery_error = NULL,
                    {CLEAR_LEASE}, revision = revision + 1, updated_at_ms = ?6
             WHERE id = ?1 AND revision = ?2 AND status IN (?7, ?5)"
        ),
        params![
            id,
            base_revision,
            answer_text,
            answer_option,
            STATUS_ANSWERED,
            now_ms,
            STATUS_PENDING
        ],
    )
}

/// 作废：只认未送达、未作废且版本一致的行；已写的回答保留。
pub fn void(
    conn: &Connection,
    id: &str,
    base_revision: i64,
    void_by: &str,
    void_reason: &str,
    now_ms: i64,
) -> rusqlite::Result<usize> {
    conn.execute(
        &format!(
            "UPDATE thread_question SET status = ?5, void_by = ?3, void_reason = ?4,
                    {CLEAR_LEASE}, revision = revision + 1, updated_at_ms = ?6
             WHERE id = ?1 AND revision = ?2 AND status IN (?7, ?8)"
        ),
        params![
            id,
            base_revision,
            void_by,
            void_reason,
            STATUS_VOID,
            now_ms,
            STATUS_PENDING,
            STATUS_ANSWERED
        ],
    )
}

/// 来源对话某一轮（`turn_id` 非空）或某时刻之后（`turn_id` 为空）由 `kinds` 之一提的问题数，
/// 不分状态（关掉再问也算）。每轮提问限流用；卡片镜像（`card_kind` 非空）不计。
pub fn count_asked(
    conn: &Connection,
    source_thread_id: &str,
    kinds: &[&str],
    turn_id: &str,
    since_ms: i64,
) -> rusqlite::Result<i64> {
    let kinds = serde_json::to_string(kinds)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    conn.query_row(
        "SELECT COUNT(*) FROM thread_question
         WHERE source_thread_id = ?1
           AND source_kind IN (SELECT value FROM json_each(?2)) AND card_kind IS NULL
           AND CASE WHEN ?3 <> '' THEN source_turn_id = ?3 ELSE created_at_ms >= ?4 END",
        params![source_thread_id, kinds, turn_id, since_ms],
        |row| row.get(0),
    )
}

/// 按 `via_peer_message_id` 与 `source_kind` 找问题（任何状态），按编号升序。只认普通问题：
/// 卡片镜像由 [`super::mirror`] 按 `(master, card_id)` 自己管，卡上作答的回写碰不到它们。
pub fn find_by_via(conn: &Connection, via: &str, kind: &str) -> rusqlite::Result<Vec<QuestionRow>> {
    query_rows(
        conn,
        "via_peer_message_id = ?1 AND source_kind = ?2 AND card_kind IS NULL
         ORDER BY master_thread_id, no",
        params![via, kind],
    )
}

/// 答案已在卡片上当轮交给 Agent：直接记为已送达，不走认领。`answer` 为 `None` 时保留已写的回答。
/// 只认待答、已答的行。
pub fn mark_card_delivered(
    conn: &Connection,
    id: &str,
    answer: Option<(&str, Option<&str>)>,
    now_ms: i64,
) -> rusqlite::Result<usize> {
    let (text, option) = answer.unzip();
    conn.execute(
        &format!(
            "UPDATE thread_question SET status = ?2,
                    answer_text = CASE WHEN ?6 THEN ?3 ELSE answer_text END,
                    answer_option = CASE WHEN ?6 THEN ?4 ELSE answer_option END,
                    answered_at_ms = CASE WHEN ?6 THEN ?5 ELSE COALESCE(answered_at_ms, ?5) END,
                    delivered_at_ms = ?5, delivery_error = NULL, {CLEAR_LEASE},
                    revision = revision + 1, updated_at_ms = ?5
             WHERE id = ?1 AND status IN (?7, ?8)"
        ),
        params![
            id,
            STATUS_DELIVERED,
            text,
            option.flatten(),
            now_ms,
            answer.is_some(),
            STATUS_PENDING,
            STATUS_ANSWERED
        ],
    )
}

/// 暂缓认领到 `until_ms`（不挂认领 id，结算碰不到它）：表里答了提问卡问题后，留时间先转交给卡片。
pub fn hold(conn: &Connection, id: &str, until_ms: i64) -> rusqlite::Result<usize> {
    conn.execute(
        "UPDATE thread_question SET delivery_claim_id = NULL, lease_until_ms = ?2
         WHERE id = ?1 AND status = ?3",
        params![id, until_ms, STATUS_ANSWERED],
    )
}

/// 可认领：回答送往 `thread_id`、已答未送达、失败次数未满，且没有租约或租约已过期。
/// 卡片镜像永远不进 answered，这里再排除一次（防御）。
pub fn claimable(
    conn: &Connection,
    thread_id: &str,
    max_attempts: i64,
    now_ms: i64,
) -> rusqlite::Result<Vec<QuestionRow>> {
    query_rows(
        conn,
        "answer_to_thread_id = ?1 AND status = ?2 AND delivery_attempts < ?3 AND card_kind IS NULL
           AND (lease_until_ms IS NULL OR lease_until_ms <= ?4)
         ORDER BY master_thread_id, no",
        params![thread_id, STATUS_ANSWERED, max_attempts, now_ms],
    )
}

pub fn lease(
    conn: &Connection,
    ids: &[String],
    claim_id: &str,
    until_ms: i64,
) -> rusqlite::Result<()> {
    for id in ids {
        conn.execute(
            "UPDATE thread_question SET delivery_claim_id = ?2, lease_until_ms = ?3
             WHERE id = ?1 AND status = ?4",
            params![id, claim_id, until_ms, STATUS_ANSWERED],
        )?;
    }
    Ok(())
}

/// 这次认领仍然有效的行（已答且租约 id 一致）；迟到的结算返回空。
pub fn claimed(conn: &Connection, claim_id: &str) -> rusqlite::Result<Vec<QuestionRow>> {
    query_rows(
        conn,
        "delivery_claim_id = ?1 AND status = ?2 ORDER BY master_thread_id, no",
        params![claim_id, STATUS_ANSWERED],
    )
}

/// 送达：记下对方对话里那条用户段，释放租约。
pub fn settle_delivered(
    conn: &Connection,
    claim_id: &str,
    segment_id: Option<&str>,
    now_ms: i64,
) -> rusqlite::Result<usize> {
    conn.execute(
        &format!(
            "UPDATE thread_question SET status = ?4, delivered_segment_id = ?2,
                    delivered_at_ms = ?3, {CLEAR_LEASE}, revision = revision + 1,
                    updated_at_ms = ?3
             WHERE delivery_claim_id = ?1 AND status = ?5"
        ),
        params![
            claim_id,
            segment_id,
            now_ms,
            STATUS_DELIVERED,
            STATUS_ANSWERED
        ],
    )
}

/// 没送出去：`error` 为 `None` 是软释放（对话忙等），只清租约；带 `error` 是真失败，计一次并记下原因。
pub fn settle_failed(
    conn: &Connection,
    claim_id: &str,
    error: Option<&str>,
    now_ms: i64,
) -> rusqlite::Result<usize> {
    match error {
        None => conn.execute(
            &format!(
                "UPDATE thread_question SET {CLEAR_LEASE}
                 WHERE delivery_claim_id = ?1 AND status = ?2"
            ),
            params![claim_id, STATUS_ANSWERED],
        ),
        Some(error) => conn.execute(
            &format!(
                "UPDATE thread_question SET {CLEAR_LEASE}, delivery_attempts = delivery_attempts + 1,
                        delivery_error = ?2, updated_at_ms = ?3
                 WHERE delivery_claim_id = ?1 AND status = ?4"
            ),
            params![claim_id, error, now_ms, STATUS_ANSWERED],
        ),
    }
}

/// 对话删除的级联结果：受影响的主对话与其中变化的问题 id（主对话自身被删时 id 列表为空）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CascadeOutcome {
    pub masters: Vec<(String, Vec<String>)>,
}

/// 作废时写入的作废人与原因（来源对话被删 / 回答目标对话被删）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CascadeVoid<'a> {
    pub void_by: &'a str,
    pub source_deleted: &'a str,
    pub target_deleted: &'a str,
}

/// 删除对话：它是主对话时删掉整张问题表；它是别的问题的来源或回答目标时，未送达（待答、已答）
/// 的问题由系统作废，来源被删优先记 `source_deleted`；已写的回答保留。
pub fn delete_thread(
    conn: &Connection,
    thread_id: &str,
    voided: CascadeVoid<'_>,
    now_ms: i64,
) -> rusqlite::Result<CascadeOutcome> {
    let mut outcome = CascadeOutcome::default();
    let removed = conn.execute(
        "DELETE FROM thread_question WHERE master_thread_id = ?1",
        [thread_id],
    )?;
    if removed > 0 {
        outcome.masters.push((thread_id.to_owned(), Vec::new()));
    }
    let affected = query_rows(
        conn,
        "(source_thread_id = ?1 OR answer_to_thread_id = ?1) AND status IN (?2, ?3)
         ORDER BY master_thread_id, no",
        params![thread_id, STATUS_PENDING, STATUS_ANSWERED],
    )?;
    for row in affected {
        let reason = if row.source_thread_id == thread_id {
            voided.source_deleted
        } else {
            voided.target_deleted
        };
        conn.execute(
            &format!(
                "UPDATE thread_question SET status = ?2, void_by = ?3, void_reason = ?4,
                        {CLEAR_LEASE}, revision = revision + 1, updated_at_ms = ?5
                 WHERE id = ?1"
            ),
            params![row.id, STATUS_VOID, voided.void_by, reason, now_ms],
        )?;
        match outcome.masters.last_mut() {
            Some((master, ids)) if *master == row.master_thread_id => ids.push(row.id),
            _ => outcome.masters.push((row.master_thread_id, vec![row.id])),
        }
    }
    Ok(outcome)
}
