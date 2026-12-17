use super::*;
use crate::recall::conversation::{get, MAX_CONTENT_CHARS};
use crate::storage::db::{open_user_db, thread_content};
use rusqlite::params;
use serde_json::{json, Value};
use tempfile::{tempdir, TempDir};

fn db() -> (TempDir, Connection) {
    let dir = tempdir().expect("tempdir");
    let conn = open_user_db(dir.path()).expect("user db");
    (dir, conn)
}

fn add_thread(conn: &Connection, id: &str, workspace: Option<&str>, hidden: i64) {
    conn.execute(
        "INSERT INTO thread (
            id, title, meta_json, updated_at, created_at, is_pinned,
            msg_count, token_count, summary, workspace_uuid, is_hidden
         ) VALUES (?1, ?1, '{}', '100', 100, 0, 1, 0, NULL, ?2, ?3)",
        params![id, workspace, hidden],
    )
    .expect("thread fixture");
}

/// `count` 段交替 user / assistant_final，每 3 段插一段 system、一段工具结果、一段流式中的回答。
fn visible_thread(conn: &Connection, id: &str, count: usize) {
    add_thread(conn, id, None, 0);
    let mut segments = Vec::new();
    for n in 0..count {
        let seg_type = if n % 2 == 0 {
            "user"
        } else {
            "assistant_final"
        };
        segments.push(
            json!({"id": format!("v{n}"), "segType": seg_type, "content": format!("visible {n}")}),
        );
        if n % 3 == 0 {
            segments.push(
                json!({"id": format!("s{n}"), "segType": "system", "content": "system secret"}),
            );
            segments.push(
                json!({"id": format!("t{n}"), "segType": "tool_result", "content": "tool output"}),
            );
            segments.push(json!({"id": format!("p{n}"), "segType": "assistant_streaming", "content": "partial"}));
        }
    }
    thread_content::write_segments(conn, id, &segments).expect("segments");
}

fn ids(page: &ConversationPage) -> Vec<String> {
    page.segments.iter().map(|s| s.segment_id.clone()).collect()
}

fn expected(range: std::ops::Range<usize>) -> Vec<String> {
    range.map(|n| format!("v{n}")).collect()
}

fn request(limit: Option<usize>, before: Option<i64>, after: Option<i64>) -> PageRequest {
    PageRequest {
        limit,
        before,
        after,
    }
}

#[test]
fn default_returns_most_recent_segments_in_order() {
    let (_dir, conn) = db();
    visible_thread(&conn, "t", DEFAULT_PAGE_LIMIT + 5);
    let page = get_page(&conn, None, "t", PageRequest::default()).expect("page");
    assert_eq!(page.limit, DEFAULT_PAGE_LIMIT);
    assert_eq!(ids(&page), expected(5..DEFAULT_PAGE_LIMIT + 5));
    assert!(page.has_more);
    assert_eq!(page.direction, PageDirection::Backward);
    assert_eq!(page.next_before, page.segments[0].index);
    assert_eq!(page.next_after, None);
}

#[test]
fn short_thread_has_no_more() {
    let (_dir, conn) = db();
    visible_thread(&conn, "t", 3);
    let page = get_page(&conn, None, "t", PageRequest::default()).expect("page");
    assert_eq!(ids(&page), expected(0..3));
    assert!(!page.has_more);
    assert_eq!(page.next_before, None);
}

#[test]
fn limit_is_clamped_to_maximum_and_minimum() {
    let (_dir, conn) = db();
    visible_thread(&conn, "t", MAX_PAGE_LIMIT + 10);
    let page = get_page(
        &conn,
        None,
        "t",
        request(Some(MAX_PAGE_LIMIT * 4), None, None),
    )
    .expect("page");
    assert_eq!(page.limit, MAX_PAGE_LIMIT);
    assert_eq!(page.segments.len(), MAX_PAGE_LIMIT);
    assert!(page.has_more);
    let page = get_page(&conn, None, "t", request(Some(0), None, None)).expect("page");
    assert_eq!(page.segments.len(), 1);
}

#[test]
fn backward_paging_covers_every_visible_segment_once() {
    let (_dir, conn) = db();
    let total = 23;
    visible_thread(&conn, "t", total);
    let mut seen = Vec::new();
    let mut before = None;
    loop {
        let page = get_page(&conn, None, "t", request(Some(5), before, None)).expect("page");
        let mut chunk = ids(&page);
        chunk.extend(seen);
        seen = chunk;
        if !page.has_more {
            assert_eq!(page.next_before, None);
            break;
        }
        before = page.next_before;
        assert!(before.is_some());
    }
    assert_eq!(seen, expected(0..total));
}

#[test]
fn forward_paging_covers_every_visible_segment_once() {
    let (_dir, conn) = db();
    let total = 17;
    visible_thread(&conn, "t", total);
    let first = get_page(&conn, None, "t", request(Some(total), None, None)).expect("page");
    let start = first.segments[0].index.expect("index");
    let mut seen = vec![first.segments[0].segment_id.clone()];
    let mut after = Some(start);
    loop {
        let page = get_page(&conn, None, "t", request(Some(4), None, after)).expect("page");
        assert_eq!(page.direction, PageDirection::Forward);
        seen.extend(ids(&page));
        if !page.has_more {
            assert_eq!(page.next_after, None);
            break;
        }
        after = page.next_after;
    }
    assert_eq!(seen, expected(0..total));
}

#[test]
fn before_and_after_together_bound_a_window() {
    let (_dir, conn) = db();
    visible_thread(&conn, "t", 10);
    let all = get_page(&conn, None, "t", request(Some(10), None, None)).expect("page");
    let index = |n: usize| all.segments[n].index;
    let page = get_page(&conn, None, "t", request(None, index(7), index(2))).expect("page");
    assert_eq!(ids(&page), expected(3..7));
    assert!(!page.has_more);
}

#[test]
fn order_follows_seq_no_not_write_order() {
    let (_dir, conn) = db();
    add_thread(&conn, "t", None, 0);
    let segments = vec![
        json!({"id": "late", "segType": "user", "content": "late", "seqNo": 3}),
        json!({"id": "early", "segType": "user", "content": "early", "seqNo": 1}),
        json!({"id": "middle", "segType": "assistant_final", "content": "middle", "seqNo": 2}),
    ];
    thread_content::write_segments(&conn, "t", &segments).expect("segments");
    let page = get_page(&conn, None, "t", request(Some(2), None, None)).expect("page");
    assert_eq!(ids(&page), vec!["middle", "late"]);
    let older = get_page(&conn, None, "t", request(Some(2), page.next_before, None)).expect("page");
    assert_eq!(ids(&older), vec!["early"]);
    assert!(!older.has_more);
}

#[test]
fn unknown_cursor_is_rejected() {
    let (_dir, conn) = db();
    visible_thread(&conn, "t", 3);
    let error = get_page(&conn, None, "t", request(None, Some(9_999), None)).unwrap_err();
    assert!(error.starts_with(RECALL_CURSOR_INVALID), "{error}");
}

#[test]
fn hidden_missing_and_out_of_scope_threads_are_not_visible() {
    let (_dir, conn) = db();
    add_thread(&conn, "hidden", None, 1);
    thread_content::write_segments(
        &conn,
        "hidden",
        &[json!({"id": "u", "segType": "user", "content": "hidden secret"})],
    )
    .expect("segments");
    add_thread(&conn, "scoped", Some("workspace-a"), 0);
    for (workspace, thread) in [
        (None, "hidden"),
        (None, "missing"),
        (Some("workspace-b"), "scoped"),
    ] {
        let error = get_page(&conn, workspace, thread, PageRequest::default()).unwrap_err();
        assert!(
            error.starts_with(super::super::CONVERSATION_NOT_VISIBLE),
            "{error}"
        );
    }
}

#[test]
fn cursor_on_hidden_segment_only_positions_and_never_leaks_it() {
    let (_dir, conn) = db();
    visible_thread(&conn, "t", 4);
    let system_ord: i64 = conn
        .query_row(
            "SELECT ord FROM segment_row WHERE thread_id = 't' AND seg_id = 's3'",
            [],
            |row| row.get(0),
        )
        .expect("system row");
    let page = get_page(&conn, None, "t", request(Some(50), Some(system_ord), None)).expect("page");
    assert_eq!(ids(&page), expected(0..4));
    let page = get_page(&conn, None, "t", request(Some(50), None, Some(system_ord))).expect("page");
    assert!(page.segments.is_empty());
    let page = get_page(&conn, None, "t", request(Some(50), None, None)).expect("page");
    assert!(page
        .segments
        .iter()
        .all(|s| s.content.starts_with("visible")));
}

#[test]
fn content_budget_truncates_and_reports_more() {
    let (_dir, conn) = db();
    add_thread(&conn, "t", None, 0);
    let big = "x".repeat(MAX_CONTENT_CHARS * 2 / 3);
    let huge = "y".repeat(MAX_CONTENT_CHARS + 10);
    let mut segments: Vec<Value> = vec![json!({"id": "huge", "segType": "user", "content": huge})];
    segments
        .extend((0..2).map(|n| json!({"id": format!("b{n}"), "segType": "user", "content": big})));
    thread_content::write_segments(&conn, "t", &segments).expect("segments");

    let page = get_page(&conn, None, "t", PageRequest::default()).expect("page");
    assert_eq!(ids(&page), vec!["b1"], "放不下的段留到下一页整段返回");
    assert!(!page.segments[0].truncated);
    assert!(page.has_more);
    let page = get_page(&conn, None, "t", request(None, page.next_before, None)).expect("page");
    assert_eq!(ids(&page), vec!["b0"]);
    assert_eq!(
        page.segments[0].content.chars().count(),
        big.chars().count()
    );
    let page = get_page(&conn, None, "t", request(None, page.next_before, None)).expect("page");
    assert_eq!(ids(&page), vec!["huge"]);
    assert!(page.segments[0].truncated, "单段超预算只能截断");
    assert_eq!(page.segments[0].content.chars().count(), MAX_CONTENT_CHARS);
    assert!(!page.has_more);
}

#[test]
fn legacy_format_thread_pages_by_array_index() {
    let (_dir, conn) = db();
    add_thread(&conn, "legacy", None, 0);
    let content = json!([
        {"id": "u0", "segType": "user", "content": "first"},
        {"id": "s0", "segType": "system", "content": "secret"},
        {"id": "a0", "segType": "assistant_final", "content": "second"},
        {"id": "u1", "segType": "user", "content": "third"}
    ])
    .to_string();
    conn.execute(
        "INSERT INTO segment (id, thread_id, content_json, created_at) VALUES ('legacy', 'legacy', ?1, '100')",
        [content],
    )
    .expect("legacy row");
    let page = get_page(&conn, None, "legacy", request(Some(2), None, None)).expect("page");
    assert_eq!(ids(&page), vec!["a0", "u1"]);
    assert_eq!(page.next_before, Some(2));
    let rest = get_page(
        &conn,
        None,
        "legacy",
        request(Some(2), page.next_before, None),
    )
    .expect("page");
    assert_eq!(ids(&rest), vec!["u0"]);
    assert!(!rest.has_more);
    assert!(get_page(&conn, None, "legacy", request(None, Some(9), None)).is_err());
}

#[test]
fn segment_ids_path_is_unchanged() {
    let (_dir, conn) = db();
    visible_thread(&conn, "t", 6);
    let selected = get(
        &conn,
        None,
        "t",
        Some(["v1".to_owned(), "s0".to_owned(), "v4".to_owned()].as_slice()),
    )
    .expect("get");
    let selected_ids: Vec<_> = selected.iter().map(|s| s.segment_id.as_str()).collect();
    assert_eq!(selected_ids, vec!["v1", "v4"]);
    assert!(selected.iter().all(|s| s.index.is_none() && !s.truncated));
    let serialized = serde_json::to_value(&selected[0]).expect("json");
    assert_eq!(
        serialized.as_object().map(|o| o.len()),
        Some(3),
        "segment_ids 路径的输出字段保持 segment_id / role / content"
    );
}
