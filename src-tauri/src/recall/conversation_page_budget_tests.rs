//! 分页读取的扫描预算（046 故障）：可见段之间隔着大量工具段时分几次翻完，不一次扫穿整条线程。

use super::*;
use crate::recall::conversation::get;
use crate::storage::db::{open_user_db, thread_content};
use serde_json::json;
use tempfile::{tempdir, TempDir};

fn db_with(segments: &[serde_json::Value]) -> (TempDir, Connection) {
    let dir = tempdir().expect("tempdir");
    let conn = open_user_db(dir.path()).expect("user db");
    conn.execute(
        "INSERT INTO thread (
            id, title, meta_json, updated_at, created_at, is_pinned,
            msg_count, token_count, summary, workspace_uuid, is_hidden
         ) VALUES ('t', 't', '{}', '100', 100, 0, 1, 0, NULL, NULL, 0)",
        [],
    )
    .expect("thread fixture");
    thread_content::write_segments(&conn, "t", segments).expect("segments");
    (dir, conn)
}

/// ord：u0=0，a1=1，工具段 t2..t7=2..7，u8=8。
fn tool_heavy_thread() -> (TempDir, Connection) {
    let mut segments = vec![
        json!({"id": "u0", "segType": "user", "content": "first question"}),
        json!({"id": "a1", "segType": "assistant_final", "content": "first answer"}),
    ];
    for n in 2..8 {
        segments.push(
            json!({"id": format!("t{n}"), "segType": "tool_result", "content": "tool output"}),
        );
    }
    segments.push(json!({"id": "u8", "segType": "user", "content": "second question"}));
    db_with(&segments)
}

const SMALL: ScanBudget = ScanBudget {
    rows: 4,
    bytes: 1_000_000,
    row_max_bytes: 1_000_000,
};

fn page(conn: &Connection, before: Option<i64>, after: Option<i64>) -> ConversationPage {
    let request = PageRequest {
        limit: Some(3),
        before,
        after,
    };
    get_page_with_budget(conn, None, "t", request, SMALL).expect("page")
}

fn ids(page: &ConversationPage) -> Vec<&str> {
    page.segments
        .iter()
        .map(|s| s.segment_id.as_str())
        .collect()
}

#[test]
fn backward_scan_stops_at_budget_and_resumes_from_scanned_position() {
    let (_dir, conn) = tool_heavy_thread();
    let first = page(&conn, None, None);
    assert_eq!(ids(&first), vec!["u8"]);
    assert!(first.has_more && first.scan_limited);
    assert_eq!(
        first.next_before,
        Some(5),
        "游标指向扫到的位置，不是本页第一段"
    );

    let second = page(&conn, first.next_before, None);
    assert_eq!(ids(&second), vec!["a1"]);
    assert!(second.scan_limited);
    assert_eq!(second.next_before, Some(1));

    let last = page(&conn, second.next_before, None);
    assert_eq!(ids(&last), vec!["u0"]);
    assert!(!last.has_more && !last.scan_limited);
    assert_eq!(last.next_before, None);
}

#[test]
fn forward_scan_resumes_after_scanned_position() {
    let (_dir, conn) = tool_heavy_thread();
    let first = page(&conn, None, Some(1));
    assert!(ids(&first).is_empty(), "预算内只扫到工具段");
    assert!(first.has_more && first.scan_limited);
    assert_eq!(first.next_after, Some(5));
    let rest = page(&conn, None, first.next_after);
    assert_eq!(ids(&rest), vec!["u8"]);
    assert!(!rest.has_more);
}

#[test]
fn oversized_rows_are_skipped_without_reading() {
    let big = "x".repeat(4_096);
    let (_dir, conn) = db_with(&[
        json!({"id": "u0", "segType": "user", "content": "question"}),
        json!({"id": "t1", "segType": "tool_result", "content": big}),
        json!({"id": "a2", "segType": "assistant_final", "content": big}),
        json!({"id": "a3", "segType": "assistant_final", "content": "answer"}),
    ]);
    let budget = ScanBudget {
        row_max_bytes: 1_024,
        ..ScanBudget::DEFAULT
    };
    let got = get_page_with_budget(&conn, None, "t", PageRequest::default(), budget).expect("page");
    assert_eq!(ids(&got), vec!["u0", "a3"], "超过单行上限的行按不可见处理");
    assert!(!got.scan_limited);
}

#[test]
fn unlimited_page_does_not_serialize_scan_flag() {
    let (_dir, conn) = tool_heavy_thread();
    let got = get_page(&conn, None, "t", PageRequest::default()).expect("page");
    let value = serde_json::to_value(&got).expect("json");
    assert!(value.get("scan_limited").is_none());
}

#[test]
fn segment_ids_are_read_by_index_without_whole_thread() {
    let (_dir, conn) = tool_heavy_thread();
    let wanted = [
        "u8".to_owned(),
        "t3".to_owned(),
        "a1".to_owned(),
        "missing".to_owned(),
    ];
    let selected = get(&conn, None, "t", Some(wanted.as_slice())).expect("get");
    let got: Vec<_> = selected.iter().map(|s| s.segment_id.as_str()).collect();
    assert_eq!(
        got,
        vec!["a1", "u8"],
        "按线程顺序返回，工具段与不存在的 id 不返回"
    );
    assert!(selected.iter().all(|s| s.index.is_none()));
}
