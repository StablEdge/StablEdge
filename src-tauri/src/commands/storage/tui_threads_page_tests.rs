use serde_json::json;
use tempfile::tempdir;

use super::super::thread_db;
use super::super::tui_threads::tail_on;
use super::*;
use crate::commands::storage::types::{default_cache_epoch, ThreadInfo};
use crate::storage::db::open_user_db;

fn thread(id: &str) -> ThreadInfo {
    ThreadInfo {
        id: id.into(),
        title: "t".into(),
        created_at: 1,
        updated_at: 2,
        is_pinned: false,
        msg_count: 0,
        token_count: 0,
        summary: None,
        workspace_uuid: None,
        cache_epoch: default_cache_epoch(),
        history_trim_fingerprint: String::new(),
        structure_fingerprint: String::new(),
        scope_fingerprint: String::new(),
        model_config_fingerprint: String::new(),
        cache_boundary_pending: None,
        usage_segment_id: None,
        mode_signature: None,
        forked_from: None,
        archived_at: None,
    }
}

fn segments(count: usize) -> Vec<Value> {
    (1..=count)
        .map(|seq| json!({ "id": format!("s-{seq}"), "seqNo": seq, "createdAt": seq, "content": "m" }))
        .collect()
}

fn ids(values: &[Value]) -> Vec<String> {
    values
        .iter()
        .map(|v| v["id"].as_str().unwrap_or_default().to_owned())
        .collect()
}

fn saved(count: usize) -> (tempfile::TempDir, Connection) {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    thread_db::upsert_thread(&conn, &thread("t1")).unwrap();
    let data = serde_json::to_string(&segments(count)).unwrap();
    thread_db::save_messages(&conn, "t1", &data, count as i64).unwrap();
    (root, conn)
}

fn legacy(count: usize) -> (tempfile::TempDir, Connection) {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    thread_db::upsert_thread(&conn, &thread("t1")).unwrap();
    let data = serde_json::to_string(&segments(count)).unwrap();
    conn.execute(
        "INSERT INTO segment (id, thread_id, content_json, created_at) VALUES ('legacy', 't1', ?1, '1')",
        [data],
    )
    .unwrap();
    (root, conn)
}

#[test]
fn cursors_round_trip_and_reject_garbage() {
    let row = Cursor::Row(RowKey {
        seq: -1,
        ms: 1_700_000_000_000,
        ord: 7,
    });
    assert_eq!(Cursor::parse(&row.encode()), Some(row));
    let legacy = Cursor::Legacy(42);
    assert_eq!(legacy.encode(), "l1.42");
    assert_eq!(Cursor::parse("l1.42"), Some(legacy));
    for bad in [
        "", "r1", "r1.1.2", "r1.a.b.c", "l1.-3", "r2.1.2.3", "l1.1.2", "x",
    ] {
        assert_eq!(Cursor::parse(bad), None, "{bad:?}");
    }
}

#[test]
fn before_limit_defaults_and_caps() {
    assert_eq!(before_limit(None), BEFORE_DEFAULT_LIMIT);
    assert_eq!(before_limit(Some(0)), BEFORE_DEFAULT_LIMIT);
    assert_eq!(before_limit(Some(30)), 30);
    assert_eq!(before_limit(Some(BEFORE_MAX_LIMIT + 1)), BEFORE_MAX_LIMIT);
}

#[test]
fn tail_hands_out_a_cursor_only_when_older_rows_exist() {
    let (_root, conn) = saved(8);
    let tail = tail_on(&conn, "t1", 3).unwrap();
    assert!(tail.next_before.is_some());
    let whole = tail_on(&conn, "t1", 50).unwrap();
    assert_eq!(whole.next_before, None);
}

#[test]
fn paging_back_walks_the_whole_thread_without_gaps() {
    let (_root, conn) = saved(10);
    let tail = tail_on(&conn, "t1", 4).unwrap();
    assert_eq!(ids(&tail.segments), ["s-7", "s-8", "s-9", "s-10"]);
    let cursor = Cursor::parse(tail.next_before.as_deref().unwrap()).unwrap();
    let page = page_on(&conn, "t1", cursor, 4).unwrap().unwrap();
    assert_eq!(ids(&page.segments), ["s-3", "s-4", "s-5", "s-6"]);
    assert_eq!(page.omitted, 2);
    let cursor = Cursor::parse(page.next_before.as_deref().unwrap()).unwrap();
    let last = page_on(&conn, "t1", cursor, 4).unwrap().unwrap();
    assert_eq!(ids(&last.segments), ["s-1", "s-2"]);
    assert_eq!(last.omitted, 0);
    assert_eq!(last.next_before, None);
}

#[test]
fn legacy_threads_page_by_index() {
    let (_root, conn) = legacy(5);
    let tail = tail_on(&conn, "t1", 2).unwrap();
    assert_eq!(tail.next_before.as_deref(), Some("l1.3"));
    let page = page_on(&conn, "t1", Cursor::Legacy(3), 2).unwrap().unwrap();
    assert_eq!(ids(&page.segments), ["s-2", "s-3"]);
    assert_eq!(page.omitted, 1);
    assert_eq!(page.next_before.as_deref(), Some("l1.1"));
    assert_eq!(page_on(&conn, "t1", Cursor::Legacy(9), 2).unwrap(), None);
}

#[test]
fn cursor_of_the_other_storage_format_is_refused() {
    let (_root, rows) = saved(3);
    assert_eq!(page_on(&rows, "t1", Cursor::Legacy(1), 2).unwrap(), None);
    let (_root2, old) = legacy(3);
    let key = RowKey {
        seq: 2,
        ms: 2,
        ord: 1,
    };
    assert_eq!(page_on(&old, "t1", Cursor::Row(key), 2).unwrap(), None);
}

/// 不整读正文：往前翻的查询也走序号索引，不做临时排序。
#[test]
fn page_query_uses_the_order_index() {
    let (_root, conn) = saved(3);
    let plan: Vec<String> = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {PAGE_ROWS}"))
        .unwrap()
        .query_map(params!["t1", 2, 2, 1, 10], |row| row.get::<_, String>(3))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    let plan = plan.join(" | ");
    assert!(
        plan.contains(crate::storage::db::thread_content::INDEX_SEGMENT_ROW_ORDER),
        "{plan}"
    );
    assert!(!plan.contains("TEMP B-TREE"), "{plan}");
}
