//! Thread 消息正文的只读分页投影。
//!
//! 逐段行（`segment_row`）直接按序号倒序取一页，不解析其余段；仍是旧格式整段数组的对话
//! 在 Host 内解析并切片。两条路径都避免把完整历史传给 WebView；写入语义由 `thread_db` 独占。

use rusqlite::{params, Connection};
use serde_json::Value;

use super::thread_user_source::{classify, is_user_segment, ThreadUserMessageOrigin};

const USER_MESSAGE_PREVIEW_CHARS: usize = 300;

pub(super) const DEFAULT_PAGE_SEGMENTS: usize = 50;
pub(super) const MAX_PAGE_SEGMENTS: usize = 200;
pub(super) const DEFAULT_PAGE_BYTES: usize = 128 * 1024;
pub(super) const MAX_PAGE_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone)]
pub(super) struct MessagePage {
    pub segments_json: String,
    pub has_more: bool,
    pub min_seq_no: Option<i64>,
    pub max_seq_no: Option<i64>,
    pub total_count: usize,
}

#[derive(Debug, Clone)]
pub(super) struct UserMessageSummary {
    pub id: String,
    pub turn_id: String,
    pub seq_no: i64,
    pub created_at: i64,
    pub content: String,
    /// 这条消息之后第一段助手回复记录的模型；旧数据与"自动"选择为 `None`。
    pub model_key: Option<String>,
    /// 按完整正文与 metadata 分类的来源（截断前算）。
    pub origin: ThreadUserMessageOrigin,
}

fn segment_seq(value: &Value) -> i64 {
    value.get("seqNo").and_then(Value::as_i64).unwrap_or(0)
}

fn segment_created_at(value: &Value) -> i64 {
    value.get("createdAt").and_then(Value::as_i64).unwrap_or(0)
}

fn clamp_page(requested_limit: Option<u32>, requested_max_bytes: Option<u32>) -> (usize, usize) {
    let limit = requested_limit
        .map(|value| value as usize)
        .unwrap_or(DEFAULT_PAGE_SEGMENTS)
        .clamp(1, MAX_PAGE_SEGMENTS);
    let max_bytes = requested_max_bytes
        .map(|value| value as usize)
        .unwrap_or(DEFAULT_PAGE_BYTES)
        .clamp(1, MAX_PAGE_BYTES);
    (limit, max_bytes)
}

/// 从逐段行取一页；该对话没有逐段行（旧格式或空对话）时返回 `None`，由调用方走整段解析。
pub(super) fn page_rows(
    conn: &Connection,
    thread_id: &str,
    before_seq_no: Option<i64>,
    requested_limit: Option<u32>,
    requested_max_bytes: Option<u32>,
) -> rusqlite::Result<Option<MessagePage>> {
    let total_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM segment_row WHERE thread_id = ?1",
        [thread_id],
        |row| row.get(0),
    )?;
    if total_count == 0 {
        return Ok(None);
    }
    let (limit, max_bytes) = clamp_page(requested_limit, requested_max_bytes);
    let mut statement = conn.prepare_cached(
        "SELECT content_json, seq_no FROM segment_row
         WHERE thread_id = ?1 AND (?2 IS NULL OR seq_no < ?2)
         ORDER BY seq_no DESC, created_at_ms DESC, ord DESC",
    )?;
    let mut rows = statement.query(params![thread_id, before_seq_no])?;
    let mut selected: Vec<(String, i64)> = Vec::new();
    let mut selected_bytes = 2usize;
    let mut has_more = false;
    while let Some(row) = rows.next()? {
        let content: String = row.get(0)?;
        let encoded_len = content.len() + usize::from(!selected.is_empty());
        if selected.len() >= limit
            || (!selected.is_empty() && selected_bytes.saturating_add(encoded_len) > max_bytes)
        {
            has_more = true;
            break;
        }
        selected_bytes = selected_bytes.saturating_add(encoded_len);
        selected.push((content, row.get::<_, Option<i64>>(1)?.unwrap_or(0)));
    }
    selected.reverse();
    let mut segments_json = String::with_capacity(selected_bytes);
    segments_json.push('[');
    for (index, (content, _)) in selected.iter().enumerate() {
        if index > 0 {
            segments_json.push(',');
        }
        segments_json.push_str(content);
    }
    segments_json.push(']');
    Ok(Some(MessagePage {
        segments_json,
        has_more,
        min_seq_no: selected.first().map(|(_, seq)| *seq),
        max_seq_no: selected.last().map(|(_, seq)| *seq),
        total_count: total_count as usize,
    }))
}

/// 用户消息索引的输入：逐段行取用户段，以及带模型记录的助手段（只投影序号与模型，
/// 不带正文）；旧格式返回整段数组。
pub(super) fn user_message_source(conn: &Connection, thread_id: &str) -> rusqlite::Result<String> {
    let mut statement = conn.prepare_cached(
        "SELECT CASE
                  WHEN json_extract(content_json, '$.segType') = 'user'
                       OR json_extract(content_json, '$.role') = 'user'
                  THEN content_json
                  ELSE json_object(
                    'id', json_extract(content_json, '$.id'),
                    'seqNo', json_extract(content_json, '$.seqNo'),
                    'createdAt', json_extract(content_json, '$.createdAt'),
                    'role', 'assistant',
                    'metadata', json_object(
                      'modelKey', json_extract(content_json, '$.metadata.modelKey')))
                END
         FROM segment_row
         WHERE thread_id = ?1
           AND (json_extract(content_json, '$.segType') = 'user'
                OR json_extract(content_json, '$.role') = 'user'
                OR (json_extract(content_json, '$.role') = 'assistant'
                    AND json_extract(content_json, '$.metadata.modelKey') IS NOT NULL))
         ORDER BY seq_no, created_at_ms, ord",
    )?;
    let parts = statement
        .query_map([thread_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if !parts.is_empty() {
        return Ok(format!("[{}]", parts.join(",")));
    }
    Ok(crate::storage::db::thread_content::read(conn, thread_id)?
        .unwrap_or_else(|| "[]".to_owned()))
}

pub(super) fn page_messages(
    raw: &str,
    before_seq_no: Option<i64>,
    requested_limit: Option<u32>,
    requested_max_bytes: Option<u32>,
) -> Result<MessagePage, serde_json::Error> {
    let mut all: Vec<Value> = serde_json::from_str(raw)?;
    all.sort_by_key(|segment| (segment_seq(segment), segment_created_at(segment)));
    let total_count = all.len();
    let (limit, max_bytes) = clamp_page(requested_limit, requested_max_bytes);

    let eligible: Vec<Value> = all
        .into_iter()
        .filter(|segment| {
            before_seq_no
                .map(|cursor| segment_seq(segment) < cursor)
                .unwrap_or(true)
        })
        .collect();
    let mut selected_reversed = Vec::new();
    let mut selected_bytes = 2usize;
    for segment in eligible.iter().rev() {
        if selected_reversed.len() >= limit {
            break;
        }
        let encoded_len =
            serde_json::to_vec(segment)?.len() + usize::from(!selected_reversed.is_empty());
        if !selected_reversed.is_empty() && selected_bytes.saturating_add(encoded_len) > max_bytes {
            break;
        }
        selected_bytes = selected_bytes.saturating_add(encoded_len);
        selected_reversed.push(segment.clone());
    }
    selected_reversed.reverse();

    let min_seq_no = selected_reversed.first().map(segment_seq);
    let max_seq_no = selected_reversed.last().map(segment_seq);
    let has_more = eligible.len() > selected_reversed.len();
    Ok(MessagePage {
        segments_json: serde_json::to_string(&selected_reversed)?,
        has_more,
        min_seq_no,
        max_seq_no,
        total_count,
    })
}

fn assistant_model_key(segment: &Value) -> Option<&str> {
    if segment.get("role").and_then(Value::as_str) != Some("assistant") {
        return None;
    }
    segment
        .pointer("/metadata/modelKey")
        .and_then(Value::as_str)
        .filter(|key| !key.is_empty() && *key != "auto")
}

pub(super) fn user_message_summaries(
    raw: &str,
) -> Result<Vec<UserMessageSummary>, serde_json::Error> {
    let mut segments: Vec<Value> = serde_json::from_str(raw)?;
    segments.sort_by_key(|segment| (segment_seq(segment), segment_created_at(segment)));
    let mut messages: Vec<UserMessageSummary> = Vec::new();
    // 只有紧跟在用户消息之后、下一条用户消息之前的回复才算这条消息的模型。
    let mut awaiting_model = false;
    for segment in &segments {
        if is_user_segment(segment) {
            let Some(id) = segment.get("id").and_then(Value::as_str) else {
                continue;
            };
            messages.push(UserMessageSummary {
                turn_id: segment
                    .get("turnId")
                    .and_then(Value::as_str)
                    .unwrap_or(id)
                    .to_string(),
                id: id.to_string(),
                seq_no: segment_seq(segment),
                created_at: segment_created_at(segment),
                content: segment
                    .get("content")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .chars()
                    .take(USER_MESSAGE_PREVIEW_CHARS)
                    .collect(),
                model_key: None,
                origin: classify(segment),
            });
            awaiting_model = true;
        } else if awaiting_model {
            if let (Some(key), Some(last)) = (assistant_model_key(segment), messages.last_mut()) {
                last.model_key = Some(key.to_string());
                awaiting_model = false;
            }
        }
    }
    Ok(messages)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn segments(count: usize) -> String {
        let values: Vec<Value> = (1..=count)
            .map(|seq| {
                serde_json::json!({
                    "id": format!("s-{seq}"),
                    "seqNo": seq,
                    "createdAt": seq,
                    "content": format!("message-{seq}")
                })
            })
            .collect();
        serde_json::to_string(&values).unwrap()
    }

    #[test]
    fn returns_tail_in_ascending_order() {
        let page = page_messages(&segments(8), None, Some(3), None).unwrap();
        let values: Vec<Value> = serde_json::from_str(&page.segments_json).unwrap();
        assert_eq!(
            values.iter().map(segment_seq).collect::<Vec<_>>(),
            [6, 7, 8]
        );
        assert!(page.has_more);
        assert_eq!(page.min_seq_no, Some(6));
        assert_eq!(page.max_seq_no, Some(8));
        assert_eq!(page.total_count, 8);
    }

    #[test]
    fn cursor_excludes_itself_and_keeps_previous_tail() {
        let page = page_messages(&segments(8), Some(6), Some(2), None).unwrap();
        let values: Vec<Value> = serde_json::from_str(&page.segments_json).unwrap();
        assert_eq!(values.iter().map(segment_seq).collect::<Vec<_>>(), [4, 5]);
        assert!(page.has_more);
    }

    #[test]
    fn byte_budget_keeps_at_least_one_segment() {
        let raw = serde_json::to_string(&vec![serde_json::json!({
            "seqNo": 1,
            "createdAt": 1,
            "content": "x".repeat(2048)
        })])
        .unwrap();
        let page = page_messages(&raw, None, Some(50), Some(1)).unwrap();
        let values: Vec<Value> = serde_json::from_str(&page.segments_json).unwrap();
        assert_eq!(values.len(), 1);
        assert!(!page.has_more);
    }

    #[test]
    fn user_summary_projection_excludes_assistant_content() {
        let raw = serde_json::json!([
            {
                "id": "u-1",
                "turnId": "turn-u-1",
                "seqNo": 1,
                "createdAt": 10,
                "role": "user",
                "segType": "user",
                "content": "first"
            },
            {
                "id": "a-1",
                "turnId": "turn-a-1",
                "seqNo": 2,
                "createdAt": 11,
                "role": "assistant",
                "segType": "assistant_final",
                "content": "large answer"
            }
        ])
        .to_string();
        let summaries = user_message_summaries(&raw).unwrap();
        assert_eq!(summaries.len(), 1);
        assert_eq!(summaries[0].id, "u-1");
        assert_eq!(summaries[0].content, "first");
    }

    fn db_with(raw: &str) -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::storage::db::open_user_db(dir.path()).unwrap();
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at) VALUES ('t', '', '{}', '1')",
            [],
        )
        .unwrap();
        crate::storage::db::thread_content::write(&conn, "t", raw).unwrap();
        (dir, conn)
    }

    #[test]
    fn row_pages_match_whole_array_pages() {
        let raw = segments(12);
        let (_dir, conn) = db_with(&raw);
        for (cursor, limit, bytes) in [
            (None, Some(5), None),
            (Some(8), Some(3), None),
            (Some(2), Some(10), None),
            (None, Some(50), Some(60)),
        ] {
            let expected = page_messages(&raw, cursor, limit, bytes).unwrap();
            let actual = page_rows(&conn, "t", cursor, limit, bytes)
                .unwrap()
                .unwrap();
            let parse = |json: &str| serde_json::from_str::<Vec<Value>>(json).unwrap();
            assert_eq!(parse(&actual.segments_json), parse(&expected.segments_json));
            assert_eq!(actual.has_more, expected.has_more, "{cursor:?} {limit:?}");
            assert_eq!(actual.min_seq_no, expected.min_seq_no);
            assert_eq!(actual.max_seq_no, expected.max_seq_no);
            assert_eq!(actual.total_count, expected.total_count);
        }
    }

    #[test]
    fn empty_thread_falls_back_to_whole_array_path() {
        let (_dir, conn) = db_with("[]");
        assert!(page_rows(&conn, "t", None, None, None).unwrap().is_none());
    }

    #[test]
    fn user_message_source_keeps_only_user_segments() {
        let raw = serde_json::json!([
            {"id": "u-1", "seqNo": 1, "segType": "user", "content": "q"},
            {"id": "a-1", "seqNo": 2, "segType": "assistant_final", "content": "a"},
            {"id": "u-2", "seqNo": 3, "role": "user", "content": "q2"}
        ])
        .to_string();
        let (_dir, conn) = db_with(&raw);
        let source: Vec<Value> =
            serde_json::from_str(&user_message_source(&conn, "t").unwrap()).unwrap();
        let ids: Vec<&str> = source.iter().map(|s| s["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["u-1", "u-2"]);
    }

    #[test]
    fn user_summaries_carry_the_model_of_the_following_reply() {
        let raw = serde_json::json!([
            {"id": "u-1", "turnId": "t-u1", "seqNo": 1, "role": "user", "segType": "user", "content": "q1"},
            {"id": "a-1", "turnId": "t-a1", "seqNo": 2, "role": "assistant", "segType": "thinking", "content": "x"},
            {"id": "a-2", "turnId": "t-a1", "seqNo": 3, "role": "assistant", "segType": "assistant_final",
             "content": "big answer", "metadata": {"modelKey": "gpt"}},
            {"id": "u-2", "turnId": "t-u2", "seqNo": 4, "role": "user", "segType": "user", "content": "q2"},
            {"id": "a-3", "turnId": "t-a2", "seqNo": 5, "role": "assistant", "segType": "assistant_final",
             "content": "", "metadata": {"modelKey": "auto"}},
            {"id": "u-3", "turnId": "t-u3", "seqNo": 6, "role": "user", "segType": "user", "content": "q3"},
            {"id": "a-4", "turnId": "t-a3", "seqNo": 7, "role": "assistant", "segType": "assistant_final",
             "content": "", "metadata": {"modelKey": "claude"}},
            {"id": "a-5", "turnId": "t-a4", "seqNo": 8, "role": "assistant", "segType": "assistant_final",
             "content": "", "metadata": {"modelKey": "gemini"}}
        ])
        .to_string();
        let (_dir, conn) = db_with(&raw);
        let from_rows = user_message_summaries(&user_message_source(&conn, "t").unwrap()).unwrap();
        let from_array = user_message_summaries(&raw).unwrap();
        for summaries in [from_rows, from_array] {
            let models: Vec<Option<&str>> =
                summaries.iter().map(|m| m.model_key.as_deref()).collect();
            assert_eq!(models, [Some("gpt"), None, Some("claude")]);
            assert_eq!(summaries[0].content, "q1");
        }
    }

    #[test]
    fn user_message_source_projects_assistant_rows_without_content() {
        let raw = serde_json::json!([
            {"id": "u-1", "seqNo": 1, "role": "user", "segType": "user", "content": "q"},
            {"id": "a-1", "seqNo": 2, "role": "assistant", "segType": "assistant_final",
             "content": "large answer", "metadata": {"modelKey": "gpt", "other": 1}}
        ])
        .to_string();
        let (_dir, conn) = db_with(&raw);
        let source = user_message_source(&conn, "t").unwrap();
        assert!(!source.contains("large answer"));
        assert!(!source.contains("other"));
        assert!(source.contains("\"gpt\""));
    }
}
