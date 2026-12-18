//! 对话搜索：片段截取、正文命中规则，以及与旧实现（先读正文再比标题）的对拍。

use super::*;
use crate::storage::db::{open_user_db, thread_content};
use std::cell::Cell;
use tempfile::tempdir;

#[test]
fn build_snippet_returns_none_when_not_found() {
    assert!(build_snippet("hello world", "missing").is_none());
}

#[test]
fn build_snippet_truncates_long_source() {
    let source = format!("{}needle{}", "a".repeat(200), "b".repeat(200));
    let snippet = build_snippet(&source, "needle").expect("snippet");
    assert!(snippet.contains("needle"));
    assert!(snippet.starts_with("..."));
    assert!(snippet.ends_with("..."));
}

#[test]
fn build_snippet_handles_chinese_query() {
    let snippet = build_snippet("这是一段中文对话内容", "中文").expect("snippet");
    assert!(snippet.contains("中文"));
}

#[test]
fn content_match_ignores_system_and_tool_segments() {
    let json = r#"
    [
      {"segType":"system","content":"secret needle"},
      {"segType":"tool_result","content":"tool needle"},
      {"segType":"assistant_final","content":"visible needle"}
    ]
    "#;
    let (snippet, segment_id) = find_content_match(json, "needle").expect("matched");
    assert!(snippet.contains("visible needle"));
    assert!(!snippet.contains("secret needle"));
    assert_eq!(segment_id, None);
}

#[test]
fn content_match_skips_thinking_blocks_segments() {
    let blocks = serde_json::json!([
        {"type": "redacted_thinking", "data": "needle-ciphertext", "signature": "needle-sig"},
        {"type": "thinking", "thinking": "", "signature": "needle-sig"}
    ]);
    let json = serde_json::json!([
        {"id": "b", "segType": "thinking_blocks", "content": blocks.to_string()},
        {"id": "a", "segType": "assistant_final", "content": "no hit here"}
    ])
    .to_string();
    // 加密思考与签名不是可搜索的对话内容。
    assert!(find_content_match(&json, "needle").is_none());
}

#[test]
fn content_match_reads_legacy_visible_messages() {
    let json = r#"
    [
      {"role":"user","content":"legacy needle"},
      {"role":"assistant","content":"assistant reply"}
    ]
    "#;
    let (snippet, segment_id) = find_content_match(json, "needle").expect("matched");
    assert!(snippet.contains("legacy needle"));
    assert_eq!(segment_id, None);
}

#[test]
fn content_match_returns_segment_id_for_navigation() {
    let json = r#"[{"id":"seg-1","segType":"user","content":"find this needle"}]"#;
    let (_, segment_id) = find_content_match(json, "needle").expect("matched");
    assert_eq!(segment_id.as_deref(), Some("seg-1"));
}

/// 改造前 `thread_search::search_threads` 的原样副本（每条对话先读正文），只用来对拍。
fn reference_search(conn: &Connection, query_lower: &str, limit: usize) -> Vec<ThreadSearchHit> {
    let mut stmt = conn.prepare(SEARCH_SQL).unwrap();
    let rows = stmt
        .query_map([], super::super::thread_db::row_to_thread)
        .unwrap();
    let mut hits = Vec::new();
    for row in rows {
        let info = row.unwrap();
        let content_json = thread_content::read(conn, &info.id).unwrap();
        if info.title.to_lowercase().contains(query_lower) {
            hits.push(ThreadSearchHit::from_info(
                &info,
                MATCHED_FIELD_TITLE,
                build_snippet(&info.title, query_lower),
                None,
            ));
        } else if let Some(summary) = info.summary.as_ref() {
            if summary.to_lowercase().contains(query_lower) {
                hits.push(ThreadSearchHit::from_info(
                    &info,
                    MATCHED_FIELD_SUMMARY,
                    build_snippet(summary, query_lower),
                    None,
                ));
                if hits.len() >= limit {
                    break;
                }
                continue;
            }
            if let Some(content) = content_json.as_ref() {
                if let Some((snippet, segment_id)) = find_content_match(content, query_lower) {
                    hits.push(ThreadSearchHit::from_info(
                        &info,
                        MATCHED_FIELD_CONTENT,
                        Some(snippet),
                        segment_id,
                    ));
                }
            }
        } else if let Some(content) = content_json.as_ref() {
            if let Some((snippet, segment_id)) = find_content_match(content, query_lower) {
                hits.push(ThreadSearchHit::from_info(
                    &info,
                    MATCHED_FIELD_CONTENT,
                    Some(snippet),
                    segment_id,
                ));
            }
        }
        if hits.len() >= limit {
            break;
        }
    }
    hits
}

struct Row<'a> {
    id: &'a str,
    title: &'a str,
    summary: Option<&'a str>,
    updated_at: i64,
    pinned: bool,
    hidden: bool,
    archived_at: Option<i64>,
    content: Option<&'a str>,
}

fn insert(conn: &Connection, row: &Row<'_>) {
    conn.execute(
        "INSERT INTO thread (id, title, summary, meta_json, updated_at, created_at, is_pinned, is_hidden, archived_at) \
         VALUES (?1, ?2, ?3, '{}', ?4, 1, ?5, ?6, ?7)",
        rusqlite::params![
            row.id,
            row.title,
            row.summary,
            row.updated_at,
            i64::from(row.pinned),
            i64::from(row.hidden),
            row.archived_at,
        ],
    )
    .unwrap();
    if let Some(content) = row.content {
        thread_content::write(conn, row.id, content).unwrap();
    }
}

fn base(id: &str, updated_at: i64) -> Row<'_> {
    Row {
        id,
        title: id,
        summary: None,
        updated_at,
        pinned: false,
        hidden: false,
        archived_at: None,
        content: None,
    }
}

const SEGMENTS: &str = r#"[{"id":"s1","segType":"user","content":"ask about NEEDLE here"},{"id":"s2","segType":"assistant_final","content":"reply"}]"#;
const THINKING_ONLY: &str =
    r#"[{"id":"t1","segType":"thinking_blocks","content":"needle secret"}]"#;
const LEGACY_BLOB: &str = r#"{"not":"an array needle"}"#;

fn fixture(conn: &Connection) {
    insert(
        conn,
        &Row {
            title: "Needle in title",
            content: Some(SEGMENTS),
            ..base("a-title", 10)
        },
    );
    insert(
        conn,
        &Row {
            summary: Some("summary has needle"),
            ..base("b-summary", 20)
        },
    );
    insert(
        conn,
        &Row {
            summary: Some("no hit"),
            content: Some(SEGMENTS),
            ..base("c-summary-miss", 30)
        },
    );
    insert(
        conn,
        &Row {
            content: Some(SEGMENTS),
            pinned: true,
            ..base("d-pinned-content", 1)
        },
    );
    insert(
        conn,
        &Row {
            content: Some(SEGMENTS),
            hidden: true,
            ..base("e-hidden", 40)
        },
    );
    insert(
        conn,
        &Row {
            content: Some(THINKING_ONLY),
            ..base("f-thinking", 50)
        },
    );
    insert(
        conn,
        &Row {
            content: Some(LEGACY_BLOB),
            ..base("g-legacy-blob", 60)
        },
    );
    insert(
        conn,
        &Row {
            content: Some(SEGMENTS),
            archived_at: Some(99),
            ..base("h-archived", 70)
        },
    );
    insert(conn, &base("i-empty", 80));
}

fn as_json(hits: &[ThreadSearchHit]) -> serde_json::Value {
    serde_json::to_value(hits).unwrap()
}

#[test]
fn results_match_reference_implementation() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    fixture(&conn);
    for query in ["needle", "title", "summary", "reply", "absent", "hidden"] {
        for limit in [1, 2, 3, THREAD_SEARCH_RESULT_LIMIT] {
            let new =
                search_threads_with(&conn, query, limit, |c, id| first_body_match(c, id, query))
                    .unwrap();
            assert_eq!(
                as_json(&new),
                as_json(&reference_search(&conn, query, limit)),
                "query={query} limit={limit}"
            );
        }
    }
}

#[test]
fn hits_keep_gui_order_and_mark_archived() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    fixture(&conn);
    let hits = search_threads_with(&conn, "needle", THREAD_SEARCH_RESULT_LIMIT, |c, id| {
        first_body_match(c, id, "needle")
    })
    .unwrap();
    let ids: Vec<&str> = hits.iter().map(|hit| hit.id.as_str()).collect();
    assert_eq!(
        ids,
        [
            "d-pinned-content",
            "h-archived",
            "c-summary-miss",
            "b-summary",
            "a-title"
        ]
    );
    assert_eq!(hits[2].matched_field, MATCHED_FIELD_CONTENT);
    assert_eq!(hits[1].archived_at, Some(99));
    assert_eq!(hits[0].segment_id.as_deref(), Some("s1"));
}

#[test]
fn title_and_summary_hits_skip_content_read() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    insert(
        &conn,
        &Row {
            title: "needle",
            content: Some(SEGMENTS),
            ..base("x-title", 1)
        },
    );
    insert(
        &conn,
        &Row {
            summary: Some("needle"),
            content: Some(SEGMENTS),
            ..base("y-summary", 2)
        },
    );
    let reads = Cell::new(0_usize);
    let hits = search_threads_with(&conn, "needle", THREAD_SEARCH_RESULT_LIMIT, |conn, id| {
        reads.set(reads.get() + 1);
        first_body_match(conn, id, "needle")
    })
    .unwrap();
    assert_eq!(hits.len(), 2);
    assert_eq!(reads.get(), 0);
}

#[test]
fn content_read_error_only_matters_when_content_is_needed() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    insert(
        &conn,
        &Row {
            title: "needle",
            ..base("x-title", 2)
        },
    );
    let failing = |_: &Connection, _: &str| -> rusqlite::Result<BodyMatch> {
        Err(rusqlite::Error::InvalidQuery)
    };
    let title_only = search_threads_with(&conn, "needle", 1, failing).unwrap();
    assert_eq!(title_only.len(), 1);
    insert(&conn, &base("z-other", 1));
    assert!(search_threads_with(&conn, "needle", THREAD_SEARCH_RESULT_LIMIT, failing).is_err());
}
