use super::*;

fn database() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(
        "CREATE TABLE thread(id TEXT PRIMARY KEY, content_revision INTEGER);
         INSERT INTO thread VALUES ('t',7);
         CREATE TABLE segment_row(thread_id TEXT, ord INTEGER, content_json TEXT,
             PRIMARY KEY(thread_id,ord));
         CREATE TABLE segment(thread_id TEXT, content_json TEXT, created_at TEXT);",
    )
    .unwrap();
    db
}

fn insert(db: &Connection, ord: i64, content: &str) {
    db.execute(
        "INSERT INTO segment_row VALUES ('t',?1,?2)",
        params![ord, content],
    )
    .unwrap();
}

#[test]
fn empty_thread_has_no_cursor() {
    let db = database();
    let part = read_chunk(&db, "t", None).unwrap();
    assert_eq!(part.revision, 7);
    assert_eq!(part.total_count, Some(0));
    assert_eq!(part.segments_json, "[]");
    assert_eq!(part.next_ord, None);
}

#[test]
fn pages_seek_by_primary_key_even_with_gaps_and_equal_sequences() {
    let db = database();
    let n = MAX_ROWS * 3;
    for i in (0..n).rev() {
        let row = format!(r#"{{"seqNo":2,"createdAt":1,"id":{i}}}"#);
        insert(&db, (i * 2) as i64, &row);
    }
    db.execute("INSERT INTO segment_row VALUES ('other',0,'{}')", [])
        .unwrap();
    let mut cursor = None;
    let mut received = 0;
    loop {
        let part = read_chunk(&db, "t", cursor).unwrap();
        assert_eq!(part.total_count, cursor.is_none().then_some(n));
        assert_eq!(part.revision, 7);
        let values: Vec<serde_json::Value> = serde_json::from_str(&part.segments_json).unwrap();
        assert_eq!(values.len(), MAX_ROWS);
        for item in values {
            assert_eq!(item["id"], received);
            received += 1;
        }
        cursor = part.next_ord;
        if cursor.is_none() {
            break;
        }
        assert_eq!(cursor, Some(((received - 1) * 2) as i64));
    }
    assert_eq!(received, n);
    let fetched: usize = db
        .query_row(
            &format!("SELECT COUNT(*) FROM ({READ_ROWS})"),
            params!["t", BEFORE_FIRST, QUERY_ROWS],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(fetched, MAX_ROWS + 1);
    let plan: String = db
        .query_row(
            &format!("EXPLAIN QUERY PLAN {READ_ROWS}"),
            params!["t", 0, QUERY_ROWS],
            |r| r.get(3),
        )
        .unwrap();
    assert!(plan.contains("SEARCH") && plan.contains("ord>"), "{plan}");
}

#[test]
fn byte_budget_allows_one_oversize_row_and_next_snapshot_has_new_revision() {
    let db = database();
    let huge = format!(r#"{{"content":"{}"}}"#, "大".repeat(MAX_BYTES / 2));
    insert(&db, 0, "{}");
    insert(&db, 1, &huge);
    insert(&db, 3, "{}");
    let first = read_chunk(&db, "t", None).unwrap();
    assert_eq!(first.segments_json, "[{}]");
    assert_eq!(first.next_ord, Some(0));
    db.execute("UPDATE thread SET content_revision = 8", [])
        .unwrap();
    let second = read_chunk(&db, "t", first.next_ord).unwrap();
    assert_eq!(second.revision, 8);
    assert_eq!(second.segments_json, format!("[{huge}]"));
    assert_eq!(second.next_ord, Some(1));
    let third = read_chunk(&db, "t", second.next_ord).unwrap();
    assert_eq!(third.next_ord, None);
    assert_eq!(third.segments_json, "[{}]");
}

#[test]
fn legacy_uses_array_indices_and_invalid_data_is_not_an_empty_history() {
    let db = database();
    let array = format!("[{}]", vec![r#"{"role":"user"}"#; MAX_ROWS + 1].join(","));
    db.execute("INSERT INTO segment VALUES ('t',?1,'1')", [array])
        .unwrap();
    let first = read_chunk(&db, "t", None).unwrap();
    assert_eq!(first.total_count, Some(MAX_ROWS + 1));
    assert_eq!(first.next_ord, Some(MAX_ROWS as i64 - 1));
    let last = read_chunk(&db, "t", first.next_ord).unwrap();
    assert_eq!(last.segments_json, r#"[{"role":"user"}]"#);
    assert_eq!(last.next_ord, None);
    db.execute("UPDATE segment SET content_json = '{}'", [])
        .unwrap();
    assert!(read_chunk(&db, "t", None).is_err());
}
