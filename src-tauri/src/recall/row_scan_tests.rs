use super::*;
use crate::storage::db::{open_user_db, thread_content};
use serde_json::json;
use tempfile::{tempdir, TempDir};

fn db_with_rows(sizes: &[usize]) -> (TempDir, Connection) {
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
    let segments: Vec<_> = sizes
        .iter()
        .enumerate()
        .map(|(n, size)| json!({"id": format!("s{n}"), "segType": "tool_result", "content": "x".repeat(*size)}))
        .collect();
    thread_content::write_segments(&conn, "t", &segments).expect("segments");
    (dir, conn)
}

fn forward(thread_id: &str) -> ScanQuery<'_> {
    ScanQuery {
        thread_id,
        condition: String::new(),
        params: Vec::new(),
        order: ORDER_FORWARD,
    }
}

fn budget(rows: usize, bytes: i64, row_max_bytes: i64) -> ScanBudget {
    ScanBudget {
        rows,
        bytes,
        row_max_bytes,
    }
}

#[test]
fn oversized_rows_are_visited_without_content() {
    let (_dir, conn) = db_with_rows(&[10, 5_000, 10]);
    let mut seen = Vec::new();
    let outcome = scan_rows(
        &conn,
        forward("t"),
        budget(100, 1_000_000, 1_000),
        |ord, content| {
            seen.push((ord, content.is_some()));
            true
        },
    )
    .expect("scan");
    assert_eq!(seen, vec![(0, true), (1, false), (2, true)]);
    assert_eq!(outcome.stopped_after, None, "扫完不算预算用完");
}

#[test]
fn row_budget_stops_after_last_processed_row() {
    let (_dir, conn) = db_with_rows(&[10; 6]);
    let mut seen = Vec::new();
    let outcome = scan_rows(
        &conn,
        forward("t"),
        budget(4, 1_000_000, 1_000),
        |ord, _| {
            seen.push(ord);
            true
        },
    )
    .expect("scan");
    assert_eq!(seen, vec![0, 1, 2, 3]);
    assert_eq!(outcome.stopped_after, Some(3));
}

#[test]
fn byte_budget_skips_oversized_rows_and_always_processes_first_row() {
    let (_dir, conn) = db_with_rows(&[300, 900, 300, 300]);
    let mut seen = Vec::new();
    let outcome = scan_rows(&conn, forward("t"), budget(100, 500, 800), |ord, _| {
        seen.push(ord);
        true
    })
    .expect("scan");
    assert_eq!(
        seen,
        vec![0, 1],
        "第 2 行（过大）不占字节预算，第 3 行超出预算时停下"
    );
    assert_eq!(outcome.stopped_after, Some(1));
}

#[test]
fn visitor_stop_is_not_budget_exhaustion() {
    let (_dir, conn) = db_with_rows(&[10; 5]);
    let outcome =
        scan_rows(&conn, forward("t"), ScanBudget::DEFAULT, |ord, _| ord < 2).expect("scan");
    assert_eq!(outcome.stopped_after, None);
}

#[test]
fn cursor_condition_uses_index_columns_only() {
    let (_dir, conn) = db_with_rows(&[10; 5]);
    let condition = format!(" AND {}", key_lt(ROW_KEY, ["?2", "?3", "?4"]));
    let key: [SqlValue; 3] = conn
        .query_row(
            "SELECT seq_no, created_at_ms, ord FROM segment_row WHERE thread_id = 't' AND ord = 3",
            [],
            |row| Ok([row.get(0)?, row.get(1)?, row.get(2)?]),
        )
        .expect("key");
    let query = ScanQuery {
        thread_id: "t",
        condition,
        params: key.to_vec(),
        order: ORDER_BACKWARD,
    };
    let mut seen = Vec::new();
    scan_rows(&conn, query, ScanBudget::DEFAULT, |ord, _| {
        seen.push(ord);
        true
    })
    .expect("scan");
    assert_eq!(seen, vec![2, 1, 0]);
}
