//! `thread_question` 记录时读的来源信息（对话标题快照、「第几轮」）：只读 `thread` 与 `segment_row`。

use rusqlite::{params, Connection, OptionalExtension};

/// 对话标题快照；对话不存在时为 `None`。
pub fn thread_title(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT title FROM thread WHERE id = ?1",
        [thread_id],
        |row| row.get(0),
    )
    .optional()
}

/// 「第几轮」：截至锚点（`turn_id` 所在的最早一段，找不到时用 `seq_no`）的用户段数。
/// 用户段的判定与 `thread_paging` 一致；锚点都没有或数出 0 时返回 `None`。
pub fn user_turn_no(
    conn: &Connection,
    thread_id: &str,
    turn_id: &str,
    seq_no: Option<i64>,
) -> rusqlite::Result<Option<i64>> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM segment_row
         WHERE thread_id = ?1
           AND (json_extract(content_json, '$.segType') = 'user'
                OR json_extract(content_json, '$.role') = 'user')
           AND seq_no <= COALESCE(
               (SELECT MIN(seq_no) FROM segment_row
                 WHERE thread_id = ?1 AND ?2 <> ''
                   AND json_extract(content_json, '$.turnId') = ?2),
               ?3)",
        params![thread_id, turn_id, seq_no],
        |row| row.get(0),
    )?;
    Ok((count > 0).then_some(count))
}

/// 卡片段的定位：最近 `lookback` 段里 `metadata.approvalId` 或 `metadata.questionId` 等于 `card_id`
/// 的那一段，返回 `(seq_no, seg_id)`；段还没落库或找不到时为 `None`（定位回落到轮次）。
pub fn card_segment(
    conn: &Connection,
    thread_id: &str,
    card_id: &str,
    lookback: i64,
) -> rusqlite::Result<Option<(Option<i64>, String)>> {
    conn.query_row(
        "SELECT seq_no, seg_id FROM segment_row
         WHERE thread_id = ?1
           AND seq_no > COALESCE((SELECT MAX(seq_no) FROM segment_row WHERE thread_id = ?1), 0) - ?3
           AND (json_extract(content_json, '$.metadata.approvalId') = ?2
                OR json_extract(content_json, '$.metadata.questionId') = ?2)
         ORDER BY seq_no LIMIT 1",
        params![thread_id, card_id, lookback],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
}
