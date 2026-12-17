use super::*;
use crate::recall::conversation::{has_unindexed_threads, index_missing_batch, reindex_thread};
use crate::storage::db::open_user_db;
use rusqlite::params;
use tempfile::tempdir;

fn insert_thread(conn: &Connection, id: &str, workspace: Option<&str>, hidden: i64, updated: i64) {
    conn.execute(
        "INSERT INTO thread (
            id, title, meta_json, updated_at, created_at, is_pinned,
            msg_count, token_count, summary, workspace_uuid, is_hidden
         ) VALUES (?1, ?1, '{}', ?4, 100, 0, 1, 0, NULL, ?2, ?3)",
        params![id, workspace, hidden, updated.to_string()],
    )
    .expect("thread fixture");
}

fn insert_segment(conn: &Connection, thread_id: &str, content: &str) {
    conn.execute(
        "INSERT INTO segment (id, thread_id, content_json, created_at)
         VALUES (?1, ?1, ?2, '100')",
        params![thread_id, content],
    )
    .expect("segment fixture");
}

fn seed(
    conn: &Connection,
    id: &str,
    workspace: Option<&str>,
    hidden: i64,
    updated: i64,
    text: &str,
) {
    insert_thread(conn, id, workspace, hidden, updated);
    let content =
        serde_json::json!([{ "id": format!("{id}-u"), "segType": "user", "content": text }])
            .to_string();
    insert_segment(conn, id, &content);
    reindex_thread(conn, id, workspace, &content).expect("index");
}

fn ids(hits: &[ConversationSearchHit]) -> Vec<&str> {
    hits.iter().map(|hit| hit.thread_id.as_str()).collect()
}

#[test]
fn multi_keyword_query_matches_any_term_and_ranks_fuller_matches_first() {
    let dir = tempdir().expect("tempdir");
    let conn = open_user_db(dir.path()).expect("user db");
    seed(
        &conn,
        "both",
        None,
        0,
        100,
        "park design notes and pedestrian flow",
    );
    seed(&conn, "one", None, 0, 200, "a quiet park nearby");
    seed(&conn, "none", None, 0, 300, "unrelated content");

    let hits = search(&conn, None, "pedestrian park", 20, None, None).expect("search");

    assert_eq!(ids(&hits), vec!["both", "one"]);
}

#[test]
fn cjk_substring_fills_in_what_fts_tokenization_misses() {
    let dir = tempdir().expect("tempdir");
    let conn = open_user_db(dir.path()).expect("user db");
    seed(
        &conn,
        "cjk",
        None,
        0,
        100,
        "我们讨论了新的插件结构和建筑多样性",
    );
    seed(&conn, "other", None, 0, 200, "完全无关的内容");

    let hits = search(&conn, None, "插件 公园", 20, None, None).expect("search");

    assert_eq!(ids(&hits), vec!["cjk"]);
    assert!(
        hits[0].snippet.contains("<mark>插件</mark>"),
        "{}",
        hits[0].snippet
    );
}

#[test]
fn substring_results_do_not_duplicate_fts_hits() {
    let dir = tempdir().expect("tempdir");
    let conn = open_user_db(dir.path()).expect("user db");
    seed(&conn, "ascii", None, 0, 100, "the iframe sandbox");

    let hits = search(&conn, None, "IFRAME", 20, None, None).expect("search");

    assert_eq!(ids(&hits), vec!["ascii"]);
}

#[test]
fn substring_path_respects_workspace_hidden_and_time_filters() {
    let dir = tempdir().expect("tempdir");
    let conn = open_user_db(dir.path()).expect("user db");
    seed(&conn, "ws-a", Some("a"), 0, 100, "这里有插件");
    seed(&conn, "ws-b", Some("b"), 0, 200, "那里有插件");
    seed(&conn, "hidden", Some("a"), 1, 300, "隐藏的插件");

    let scoped = search(&conn, Some("a"), "插件", 20, None, None).expect("scoped");
    assert_eq!(ids(&scoped), vec!["ws-a"]);
    let all = search(&conn, None, "插件", 20, None, None).expect("all");
    assert_eq!(ids(&all), vec!["ws-b", "ws-a"]);
    let before = search(&conn, None, "插件", 20, Some(150), None).expect("before");
    assert_eq!(ids(&before), vec!["ws-a"]);
}

#[test]
fn substring_snippet_marks_terms_and_trims_long_content() {
    let content = format!("{}关键片段{}", "前".repeat(100), "后".repeat(100));
    let snippet = substring_snippet(&content, &["关键".to_string()]);
    assert!(
        snippet.starts_with('…') && snippet.ends_with('…'),
        "{snippet}"
    );
    assert!(snippet.contains("<mark>关键</mark>片段"), "{snippet}");

    let mixed = substring_snippet("Use IFrame here", &["iframe".to_string()]);
    assert_eq!(mixed, "Use <mark>IFrame</mark> here");
}

#[test]
fn threads_without_visible_content_do_not_keep_index_pending() {
    let dir = tempdir().expect("tempdir");
    let conn = open_user_db(dir.path()).expect("user db");
    insert_thread(&conn, "empty", None, 0, 100);
    insert_segment(&conn, "empty", "[]");
    insert_thread(&conn, "tools-only", None, 0, 100);
    insert_segment(
        &conn,
        "tools-only",
        r#"[{"id":"t","segType":"tool_result","content":"internal"},{"id":"u","segType":"user","content":" \n "}]"#,
    );
    insert_thread(&conn, "broken", None, 0, 100);
    insert_segment(&conn, "broken", "not json");

    assert!(!has_unindexed_threads(&conn).unwrap());
    assert_eq!(index_missing_batch(&conn, 10).unwrap(), 0);

    insert_thread(&conn, "legacy", None, 0, 100);
    insert_segment(
        &conn,
        "legacy",
        r#"[{"id":"a","role":"assistant","content":"legacy answer"}]"#,
    );
    assert!(has_unindexed_threads(&conn).unwrap());
    assert_eq!(index_missing_batch(&conn, 10).unwrap(), 1);
    assert!(!has_unindexed_threads(&conn).unwrap());
}
