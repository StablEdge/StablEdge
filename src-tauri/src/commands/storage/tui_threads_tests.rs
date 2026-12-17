use super::*;
use crate::commands::storage::types::default_cache_epoch;
use crate::storage::db::open_user_db;
use serde_json::json;
use tempfile::tempdir;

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

/// `count` 段，第 `plan_at` 段（从 1 数）是方案段。
fn segments(count: usize, plan_at: &[usize]) -> Vec<Value> {
    (1..=count)
        .map(|seq| {
            let seg_type = if plan_at.contains(&seq) {
                SEG_TYPE_PLAN
            } else {
                "assistant_final"
            };
            json!({
                "id": format!("s-{seq}"),
                "seqNo": seq,
                "createdAt": seq,
                "segType": seg_type,
                "content": format!("m-{seq}"),
            })
        })
        .collect()
}

fn ids(values: &[Value]) -> Vec<String> {
    values
        .iter()
        .map(|v| v["id"].as_str().unwrap_or_default().to_owned())
        .collect()
}

fn saved(count: usize, plan_at: &[usize]) -> (tempfile::TempDir, Connection) {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    thread_db::upsert_thread(&conn, &thread("t1")).unwrap();
    let data = serde_json::to_string(&segments(count, plan_at)).unwrap();
    thread_db::save_messages(&conn, "t1", &data, count as i64).unwrap();
    (root, conn)
}

#[test]
fn tail_takes_only_the_last_rows_in_read_order() {
    let (_root, conn) = saved(8, &[]);
    let tail = tail_on(&conn, "t1", 3).unwrap();
    assert_eq!(ids(&tail.segments), ["s-6", "s-7", "s-8"]);
    assert_eq!(tail.omitted, 5);
}

#[test]
fn tail_larger_than_thread_returns_everything() {
    let (_root, conn) = saved(4, &[]);
    let tail = tail_on(&conn, "t1", 60).unwrap();
    assert_eq!(ids(&tail.segments), ["s-1", "s-2", "s-3", "s-4"]);
    assert_eq!(tail.omitted, 0);
}

#[test]
fn missing_thread_is_empty() {
    let (_root, conn) = saved(2, &[]);
    assert_eq!(tail_on(&conn, "nope", 10).unwrap(), Tail::default());
    assert!(plan_segments_on(&conn, "nope").unwrap().is_empty());
}

#[test]
fn plan_segments_are_filtered_in_sql_and_keep_read_order() {
    let (_root, conn) = saved(10, &[2, 7]);
    let plans = plan_segments_on(&conn, "t1").unwrap();
    assert_eq!(ids(&plans), ["s-2", "s-7"]);
}

/// 11-28 P0 回归：几万段的长对话，终端每次重拉只读 `limit` 行，不随对话长度增长。
#[test]
fn tail_of_a_huge_thread_reads_only_the_requested_rows() {
    const SEGMENTS: usize = 30_000;
    const LIMIT: usize = 60;
    const BODY_CHARS: usize = 512;
    /// 调试构建下几毫秒的事；给足余量，只拦「又退回整读整解析」这种量级的回归。
    const MAX_ELAPSED: std::time::Duration = std::time::Duration::from_secs(2);
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    thread_db::upsert_thread(&conn, &thread("t1")).unwrap();
    let body = "x".repeat(BODY_CHARS);
    let huge: Vec<Value> = (1..=SEGMENTS)
        .map(|seq| json!({ "id": format!("s-{seq}"), "seqNo": seq, "createdAt": seq, "content": body }))
        .collect();
    let data = serde_json::to_string(&huge).unwrap();
    drop(huge);
    thread_db::save_messages(&conn, "t1", &data, SEGMENTS as i64).unwrap();
    drop(data);

    // 有界的根据：尾页按序号索引倒序取，不走临时排序（临时排序要先读完整条对话）。
    let plan: Vec<String> = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {TAIL_ROWS}"))
        .unwrap()
        .query_map(params!["t1", LIMIT as i64], |row| row.get::<_, String>(3))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    let plan = plan.join(" | ");
    assert!(
        plan.contains(thread_content::INDEX_SEGMENT_ROW_ORDER),
        "{plan}"
    );
    assert!(!plan.contains("TEMP B-TREE"), "{plan}");

    let started = std::time::Instant::now();
    let tail = tail_on(&conn, "t1", LIMIT).unwrap();
    let elapsed = started.elapsed();
    assert_eq!(tail.segments.len(), LIMIT);
    assert_eq!(tail.omitted, SEGMENTS - LIMIT);
    assert_eq!(
        tail.segments[0]["id"],
        format!("s-{}", SEGMENTS - LIMIT + 1)
    );
    assert_eq!(tail.segments[LIMIT - 1]["id"], format!("s-{SEGMENTS}"));
    // 返回的正文量只和 `limit` 有关。
    let returned: usize = tail.segments.iter().map(|v| v.to_string().len()).sum();
    assert!(returned < LIMIT * (BODY_CHARS + 128), "{returned}");
    assert!(elapsed < MAX_ELAPSED, "{elapsed:?}");
}

#[test]
fn legacy_whole_array_threads_still_work() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    thread_db::upsert_thread(&conn, &thread("t1")).unwrap();
    let data = serde_json::to_string(&segments(5, &[3])).unwrap();
    conn.execute(
        "INSERT INTO segment (id, thread_id, content_json, created_at) VALUES ('legacy', 't1', ?1, '1')",
        [data],
    )
    .unwrap();
    let tail = tail_on(&conn, "t1", 2).unwrap();
    assert_eq!(ids(&tail.segments), ["s-4", "s-5"]);
    assert_eq!(tail.omitted, 3);
    assert_eq!(ids(&plan_segments_on(&conn, "t1").unwrap()), ["s-3"]);
}
