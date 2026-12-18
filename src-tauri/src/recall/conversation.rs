use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;

use super::generated_contract::VisibleConversationRole;

#[path = "conversation_search.rs"]
mod conversation_search;
pub use conversation_search::search;

#[path = "conversation_index.rs"]
pub(crate) mod conversation_index;
pub use conversation_index::{delete_thread_index, reindex_thread, SegmentReindex};

#[path = "conversation_page.rs"]
mod conversation_page;
use conversation_page::{ensure_visible_thread, visible_content_sql};
pub use conversation_page::{get_page, ConversationPage, PageRequest, RECALL_CURSOR_INVALID};
#[path = "conversation_select.rs"]
mod conversation_select;

pub const RECALL_INDEX_UNAVAILABLE: &str = "RECALL_INDEX_UNAVAILABLE";
pub const CONVERSATION_NOT_VISIBLE: &str = "CONVERSATION_NOT_VISIBLE";
pub const RECALL_RESULT_LIMIT_EXCEEDED: &str = "RECALL_RESULT_LIMIT_EXCEEDED";

const MAX_CONTENT_CHARS: usize = 24_000;

#[derive(Debug, Clone, Serialize)]
pub struct VisibleConversationSegment {
    pub segment_id: String,
    pub role: String,
    pub content: String,
    /// 分页读取的游标（见 conversation_page.rs）与字数预算截断标记；按 segment_ids 读取时都不输出。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<i64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
}

pub fn get(
    conn: &Connection,
    workspace_uuid: Option<&str>,
    thread_id: &str,
    segment_ids: Option<&[String]>,
) -> Result<Vec<VisibleConversationSegment>, String> {
    ensure_visible_thread(conn, workspace_uuid, thread_id)?;
    let mut segments = conversation_select::select(conn, thread_id, segment_ids)?;
    let mut used = 0;
    for segment in &mut segments {
        let remaining = MAX_CONTENT_CHARS.saturating_sub(used);
        segment.content = segment.content.chars().take(remaining).collect();
        used += segment.content.chars().count();
        if used >= MAX_CONTENT_CHARS {
            break;
        }
    }
    segments.retain(|segment| !segment.content.is_empty());
    Ok(segments)
}

pub fn visible_thread_workspace(
    conn: &Connection,
    thread_id: &str,
) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT workspace_uuid FROM thread WHERE id = ?1 AND is_hidden = 0",
        [thread_id],
        |row| row.get(0),
    )
    .map_err(|_| format!("{CONVERSATION_NOT_VISIBLE}: thread is not visible"))
}

/// 对话 `t` 的正文里是否有 [`visible_segments`] 会收录的段（SQL 版，二者须保持一致）。
///
/// 没有可见段的线程（新建未发言、只有工具段）建不出任何索引行；不排除它们，
/// `has_unindexed_threads` 永远为真，每次检索都会报 indexing 并空跑一次补建。
/// `thread_id` 在 FTS 表里不建索引，逐线程 EXISTS 会对每个线程全表扫一遍；改用
/// 不相关的 NOT IN 子查询只物化一次。它只引用 `t`，规划器会在外层循环先过滤，
/// 只有缺索引的线程才会走到 JSON 解析，已索引的大线程不付这份代价。
///
/// 正文有两种存法（见 `storage::db::thread_content`）：逐段行逐行判断；旧格式整段数组
/// 用 `json_each` 展开判断。
fn pending_visible_content() -> String {
    format!(
        "t.id NOT IN (
    SELECT thread_id FROM conversation_visible_fts WHERE thread_id IS NOT NULL
)
AND (
    EXISTS (
        SELECT 1 FROM segment_row r
        WHERE r.thread_id = t.id
          AND json_valid(r.content_json)
          AND json_type(r.content_json) = 'object'
          AND {rows}
    )
    OR EXISTS (
        SELECT 1 FROM segment s
        WHERE s.thread_id = t.id
          AND json_valid(s.content_json)
          AND json_type(s.content_json) = 'array'
          AND EXISTS (
              SELECT 1 FROM json_each(s.content_json) seg
              WHERE seg.type = 'object' AND {legacy}
          )
    )
)",
        rows = visible_content_sql("r.content_json"),
        legacy = visible_content_sql("seg.value"),
    )
}

pub fn has_unindexed_threads(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        &format!(
            "SELECT EXISTS (
                SELECT 1
                FROM thread t
                WHERE t.is_hidden = 0 AND {}
            )",
            pending_visible_content()
        ),
        [],
        |row| row.get(0),
    )
}

fn index_complete_roots() -> &'static std::sync::Mutex<std::collections::HashSet<std::path::PathBuf>>
{
    static ROOTS: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashSet<std::path::PathBuf>>,
    > = std::sync::OnceLock::new();
    ROOTS.get_or_init(Default::default)
}

/// [`has_unindexed_threads`] 的进程内缓存版：一旦确认索引完整就不再探测。
///
/// 常规写入（`save_messages` 差量写带行数自检 / 原地改写 / 数据恢复合并）都在同一事务里建索引，
/// 写入成功即已索引；只有旧会话导入绕过索引，它执行后必须调 [`mark_index_incomplete`]。
pub fn has_unindexed_threads_cached(
    conn: &Connection,
    user_root: &std::path::Path,
) -> rusqlite::Result<bool> {
    let known_complete = index_complete_roots()
        .lock()
        .map(|roots| roots.contains(user_root))
        .unwrap_or(false);
    if known_complete {
        return Ok(false);
    }
    let pending = has_unindexed_threads(conn)?;
    if !pending {
        if let Ok(mut roots) = index_complete_roots().lock() {
            roots.insert(user_root.to_path_buf());
        }
    }
    Ok(pending)
}

pub fn mark_index_incomplete(user_root: &std::path::Path) {
    if let Ok(mut roots) = index_complete_roots().lock() {
        roots.remove(user_root);
    }
}

pub fn index_missing_batch(conn: &Connection, limit: usize) -> rusqlite::Result<usize> {
    if limit == 0 {
        return Ok(0);
    }
    let mut stmt = conn.prepare(&format!(
        "SELECT t.id, t.workspace_uuid
         FROM thread t
         WHERE t.is_hidden = 0 AND {}
         ORDER BY CAST(t.updated_at AS INTEGER) DESC
         LIMIT ?1",
        pending_visible_content()
    ))?;
    let rows = stmt
        .query_map([limit as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let indexed = rows.len();
    for (thread_id, workspace_uuid) in rows {
        let content_json =
            crate::storage::db::thread_content::read(conn, &thread_id)?.unwrap_or_default();
        reindex_thread(conn, &thread_id, workspace_uuid.as_deref(), &content_json)?;
    }
    Ok(indexed)
}

fn visible_segments(content_json: &str) -> Vec<VisibleConversationSegment> {
    let Ok(Value::Array(segments)) = serde_json::from_str::<Value>(content_json) else {
        return Vec::new();
    };
    segments
        .iter()
        .enumerate()
        .filter_map(|(index, segment)| visible_segment(index, segment))
        .collect()
}

fn visible_text(segment: &Value) -> Option<(&'static str, &str)> {
    let field = |key: &str| segment.get(key).and_then(Value::as_str);
    // 仅在没有有效 segType 文本时回退到 role，避免公开标为 assistant 的工具或思考段。
    let seg_type = field("segType").unwrap_or_default();
    let role = match (seg_type, field("role")) {
        ("user", _) | ("", Some("user")) => "user",
        ("assistant_final", _) | ("", Some("assistant")) => "assistant_final",
        _ => return None,
    };
    let content = field("content")?.trim();
    (!content.is_empty()).then_some((role, content))
}

/// 计数与索引构建共用同一份可见性条件；只计数时不复制正文。
pub(crate) fn visible_segment(index: usize, segment: &Value) -> Option<VisibleConversationSegment> {
    let (role, content) = visible_text(segment)?;
    let segment_id = segment
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| format!("{role}-{index}"));
    Some(VisibleConversationSegment {
        segment_id,
        role: role.to_string(),
        content: content.to_string(),
        index: None,
        truncated: false,
    })
}

fn index_error(error: rusqlite::Error) -> String {
    format!("{RECALL_INDEX_UNAVAILABLE}: {error}")
}

fn parse_visible_role(value: String) -> rusqlite::Result<VisibleConversationRole> {
    match value.as_str() {
        "user" => Ok(VisibleConversationRole::User),
        "assistant_final" => Ok(VisibleConversationRole::AssistantFinal),
        _ => Err(rusqlite::Error::InvalidQuery),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::open_user_db;
    use rusqlite::params;
    use tempfile::tempdir;

    #[test]
    fn visible_projection_excludes_system_tools_and_streaming() {
        let segments = visible_segments(
            r#"[
              {"id":"u1","segType":"user","content":"visible user"},
              {"id":"s1","segType":"system","content":"secret"},
              {"id":"t1","segType":"tool_result","content":"internal"},
              {"id":"a0","segType":"assistant_streaming","content":"partial"},
              {"id":"a1","segType":"assistant_final","content":"visible answer"}
            ]"#,
        );
        assert_eq!(segments.len(), 2);
        assert_eq!(segments[0].segment_id, "u1");
        assert_eq!(segments[1].segment_id, "a1");
    }

    #[test]
    fn visible_projection_excludes_thinking_blocks_with_redacted_data() {
        let blocks = serde_json::json!([
            {"type": "redacted_thinking", "data": "EmwK/+=", "signature": "sig"},
            {"type": "thinking", "signature": "sig"}
        ]);
        let content = serde_json::json!([
            {"id": "b1", "segType": "thinking_blocks", "role": "assistant", "content": blocks.to_string()},
            {"id": "a1", "segType": "assistant_final", "content": "visible answer"}
        ])
        .to_string();
        let segments = visible_segments(&content);
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].segment_id, "a1");
    }

    #[test]
    fn search_and_get_support_scoped_global_and_cross_workspace_content() {
        let dir = tempdir().expect("tempdir");
        let conn = open_user_db(dir.path()).expect("user db");
        for (id, workspace, hidden) in [
            ("visible-a", Some("workspace-a"), 0),
            ("visible-b", Some("workspace-b"), 0),
            ("visible-global", None, 0),
            ("hidden-a", Some("workspace-a"), 1),
        ] {
            conn.execute(
                "INSERT INTO thread (
                    id, title, meta_json, updated_at, created_at, is_pinned,
                    msg_count, token_count, summary, workspace_uuid, is_hidden
                 ) VALUES (?1, ?1, '{}', '100', 100, 0, 1, 0, NULL, ?2, ?3)",
                params![id, workspace, hidden],
            )
            .expect("thread fixture");
            let content = r#"[
              {"id":"system","segType":"system","content":"needle secret"},
              {"id":"user","segType":"user","content":"needle visible"},
              {"id":"tool","segType":"tool_result","content":"needle tool"}
            ]"#;
            conn.execute(
                "INSERT INTO segment (id, thread_id, content_json, created_at)
                 VALUES (?1, ?1, ?2, '100')",
                params![id, content],
            )
            .expect("segment fixture");
            reindex_thread(&conn, id, workspace, content).expect("index");
        }

        let hits = search(&conn, Some("workspace-a"), "needle", 20, None, None).expect("search");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].thread_id, "visible-a");

        let all_hits = search(&conn, None, "needle", 20, None, None).expect("cross search");
        assert_eq!(all_hits.len(), 3);
        assert!(all_hits.iter().any(|hit| hit.thread_id == "visible-global"));

        let segments = get(&conn, Some("workspace-a"), "visible-a", None).expect("get");
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].role, "user");
        assert!(get(&conn, Some("workspace-a"), "visible-b", None).is_err());
        assert!(get(&conn, None, "visible-b", None).is_ok());
        assert!(get(&conn, Some(""), "visible-global", None).is_ok());
        assert!(get(&conn, None, "hidden-a", None).is_err());
        assert_eq!(
            visible_thread_workspace(&conn, "visible-global").expect("global workspace"),
            None
        );
    }

    #[test]
    fn search_does_not_block_on_backfill_and_batch_indexing_recovers_history() {
        let dir = tempdir().expect("tempdir");
        let conn = open_user_db(dir.path()).expect("user db");
        conn.execute(
            "INSERT INTO thread (
                id, title, meta_json, updated_at, created_at, is_pinned,
                msg_count, token_count, summary, workspace_uuid, is_hidden
             ) VALUES ('legacy', 'legacy', '{}', '100', 100, 0, 1, 0, NULL, NULL, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO segment (id, thread_id, content_json, created_at)
             VALUES ('legacy-segment', 'legacy',
             '[{\"id\":\"user\",\"segType\":\"user\",\"content\":\"legacy needle\"}]', '100')",
            [],
        )
        .unwrap();

        assert!(has_unindexed_threads(&conn).unwrap());
        assert!(search(&conn, None, "needle", 20, None, None)
            .unwrap()
            .is_empty());
        assert_eq!(index_missing_batch(&conn, 10).unwrap(), 1);
        assert!(!has_unindexed_threads(&conn).unwrap());
        assert_eq!(
            search(&conn, None, "needle", 20, None, None).unwrap().len(),
            1
        );
    }

    #[test]
    fn cached_probe_skips_until_marked_incomplete() {
        let dir = tempdir().expect("tempdir");
        let conn = open_user_db(dir.path()).expect("user db");
        let insert_unindexed = |id: &str| {
            conn.execute(
                "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden)
                 VALUES (?1, ?1, '{}', '100', 100, 0)",
                [id],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO segment (id, thread_id, content_json, created_at)
                 VALUES (?1, ?1, '[{\"id\":\"u\",\"segType\":\"user\",\"content\":\"hi\"}]', '100')",
                [id],
            )
            .unwrap();
        };

        assert!(!has_unindexed_threads_cached(&conn, dir.path()).unwrap());
        insert_unindexed("bypass");
        assert!(!has_unindexed_threads_cached(&conn, dir.path()).unwrap());

        mark_index_incomplete(dir.path());
        assert!(has_unindexed_threads_cached(&conn, dir.path()).unwrap());
        assert_eq!(index_missing_batch(&conn, 10).unwrap(), 1);
        assert!(!has_unindexed_threads_cached(&conn, dir.path()).unwrap());
    }
}
