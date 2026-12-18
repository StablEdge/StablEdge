use super::*;
use serde_json::{json, Value};

fn database() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(
        "CREATE TABLE thread(id TEXT PRIMARY KEY, content_revision INTEGER);
         INSERT INTO thread VALUES ('t', 42);
         CREATE TABLE segment(thread_id TEXT, content_json TEXT);
         CREATE TABLE segment_row(thread_id TEXT, ord INTEGER, seg_id TEXT,
            seq_no INTEGER, created_at_ms INTEGER, content_json TEXT, PRIMARY KEY(thread_id, ord));
         CREATE INDEX lookup ON segment_row(thread_id, seg_id);
         CREATE INDEX sorted ON segment_row(thread_id, seq_no, created_at_ms, ord);",
    )
    .unwrap();
    db
}

fn insert(db: &Connection, ord: i64, kind: &str, text: &str) {
    let id = format!("s{ord}");
    let value = json!({"id": id, "seqNo": 7, "createdAt": 8, "segType": kind,
        "content": text, "metadata": {"ignored": "not returned"}});
    db.execute(
        "INSERT INTO segment_row VALUES ('t', ?1, ?2, 7, 8, ?3)",
        params![ord, id, value.to_string()],
    )
    .unwrap();
}

fn parse(raw: &str) -> Vec<Value> {
    serde_json::from_str(raw).unwrap()
}

#[test]
fn scan_advances_even_when_an_entire_page_is_invisible() {
    let db = database();
    for i in 0..SCAN_ROWS as i64 {
        insert(&db, i, "thinking", "hidden");
    }
    let first_visible = SCAN_ROWS as i64 + 20;
    insert(&db, first_visible, "user", "问题");
    insert(&db, first_visible + 1, "assistant_final", "reply");
    let first = find_page(&db, "t", None).unwrap();
    assert_eq!(first.revision, 42);
    assert_eq!(first.rows_json, "[]");
    let shared: Vec<String> =
        serde_json::from_str(include_str!("searchable_segments.json")).unwrap();
    assert!(!shared.is_empty());
    assert_eq!(first.searchable_types, shared);
    assert_eq!(first.next_ord, Some(SCAN_ROWS as i64 - 1));
    db.execute("UPDATE thread SET content_revision = 43", [])
        .unwrap();
    let second = find_page(&db, "t", first.next_ord).unwrap();
    assert_eq!(second.revision, 43);
    assert!(!second.legacy);
    assert!(second.next_ord.is_none());
    assert!(second.searchable_types.is_empty());
    let rows = parse(&second.rows_json);
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["content"], "问题");
    assert!(rows[0].get("metadata").is_none());
    assert_eq!(rows[1]["segType"], "assistant_final");
}

#[test]
fn tied_keys_have_a_stable_window_and_missing_does_not_fall_back() {
    let db = database();
    for ord in 0..70 {
        insert(&db, ord, "user", "body");
    }
    let hit = read_window(&db, "t", "s30").unwrap();
    assert!(hit.found && !hit.legacy);
    assert_eq!(hit.revision, 42);
    let first = hit.first.unwrap();
    let last = hit.last.unwrap();
    assert_eq!((first.seq_no, first.created_at, first.ord), (7, 8, 6));
    assert_eq!((last.seq_no, last.created_at, last.ord), (7, 8, 54));
    let rows = parse(&hit.segments_json);
    assert_eq!(rows.len(), 49);
    for (idx, row) in rows.iter().enumerate() {
        assert_eq!(row["id"], format!("s{}", idx + 6));
    }
    assert!(hit.has_before && hit.has_after);
    assert_eq!(hit.before_id.as_deref(), Some("s5"));
    assert_eq!(hit.after_id.as_deref(), Some("s55"));
    let previous = read_window(&db, "t", hit.before_id.as_deref().unwrap()).unwrap();
    let next = read_window(&db, "t", hit.after_id.as_deref().unwrap()).unwrap();
    assert_eq!(previous.first.unwrap().ord, 0);
    assert_eq!(next.last.unwrap().ord, 69);
    assert!(!previous.has_before && !next.has_after);
    let gone = read_window(&db, "t", "gone").unwrap();
    assert!(!gone.has_before && !gone.has_after);
    assert!(!gone.found && !gone.legacy && gone.first.is_none() && gone.last.is_none());
    assert_eq!(gone.segments_json, "[]");
}

#[test]
fn virtual_plan_target_resolves_a_real_segment_without_exposing_plan_text_in_find() {
    let db = database();
    db.execute(
        "INSERT INTO segment_row VALUES ('t',0,'card',1,2,?1)",
        [r#"{"id":"card","segType":"plan","metadata":{"plan":{"plan_id":"p"}}}"#],
    )
    .unwrap();
    let hit = read_window(&db, "t", "plan:p").unwrap();
    assert!(hit.found && !hit.legacy);
    assert_eq!(parse(&hit.segments_json)[0]["id"], "card");
    assert!(!read_window(&db, "t", "plan:gone").unwrap().found);
    assert_eq!(find_page(&db, "t", None).unwrap().rows_json, "[]");
}

#[test]
fn oversized_target_is_not_skipped_or_truncated() {
    let db = database();
    insert(&db, 1, "user", "left");
    insert(&db, 2, "assistant_final", &"x".repeat(MAX_BYTES + 1));
    insert(&db, 3, "user", "right");
    let page = find_page(&db, "t", None).unwrap();
    assert_eq!(page.next_ord, Some(1));
    let page = find_page(&db, "t", page.next_ord).unwrap();
    assert_eq!(page.next_ord, Some(2));
    assert_eq!(parse(&page.rows_json)[0]["id"], "s2");
    let hit = read_window(&db, "t", "s2").unwrap();
    let rows = parse(&hit.segments_json);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["content"].as_str().unwrap().len(), MAX_BYTES + 1);
    assert_eq!(hit.first.unwrap().ord, hit.last.unwrap().ord);
    assert_eq!(hit.before_id.as_deref(), Some("s1"));
    assert_eq!(hit.after_id.as_deref(), Some("s3"));
}

#[test]
fn oversized_rows_can_advance_twice_in_either_direction_without_skipping_ties() {
    let db = database();
    let large = "x".repeat(MAX_BYTES + 1);
    for ord in 0..5 {
        insert(&db, ord, "user", &large);
    }
    for direction in [-1_i64, 1] {
        let mut window = read_window(&db, "t", "s2").unwrap();
        for step in 1..=2 {
            let id = if direction < 0 {
                &window.before_id
            } else {
                &window.after_id
            };
            window = read_window(&db, "t", id.as_deref().unwrap()).unwrap();
            assert_eq!(window.first.unwrap().ord, 2 + direction * step);
            assert_eq!(window.last.unwrap().ord, 2 + direction * step);
            assert_eq!(window.revision, 42);
        }
        assert!(
            !(if direction < 0 {
                window.has_before
            } else {
                window.has_after
            })
        );
    }
}

#[test]
fn normalized_legacy_id_can_resolve_even_when_the_old_row_uses_a_message_id() {
    let db = database();
    db.execute(
        "INSERT INTO segment_row VALUES ('t',0,'old',NULL,NULL,?1)",
        [r#"{"id":"old","role":"user","timestamp":1,"content":"first"}"#],
    )
    .unwrap();
    assert!(find_page(&db, "t", None).unwrap().legacy);
    let window = read_window(&db, "t", "seg-t-1").unwrap();
    assert!(window.legacy && !window.found);
}

#[test]
fn untyped_legacy_and_null_tool_payload_are_distinct() {
    let db = database();
    db.execute("INSERT INTO segment VALUES ('t','[]')", [])
        .unwrap();
    let page = find_page(&db, "t", None).unwrap();
    assert!(page.legacy);
    assert_eq!(page.rows_json, "[]");
    assert!(read_window(&db, "t", "missing").unwrap().legacy);
    db.execute(
        "INSERT INTO segment_row VALUES ('t',0,'',NULL,NULL,?1)",
        [r#"{"segType":"tool_result","content":null}"#],
    )
    .unwrap();
    insert(&db, 1, "user", "ok");
    db.execute(
        "INSERT INTO segment_row VALUES ('t',2,'tool',8,9,?1)",
        [r#"{"segType":"tool_result","content":{"items":[1,2]}}"#],
    )
    .unwrap();
    let rows = find_page(&db, "t", None).unwrap().rows_json;
    assert_eq!(parse(&rows).len(), 1);
    db.execute(
        "UPDATE segment_row SET content_json = ?1 WHERE ord = 0",
        [r#"{"id":"old","role":"assistant","content":"old"}"#],
    )
    .unwrap();
    let old = find_page(&db, "t", None).unwrap();
    assert!(old.legacy);
    assert_eq!(old.rows_json, "[]");
    db.execute(
        "UPDATE segment_row SET content_json = ?1 WHERE ord = 0",
        [r#"{"id":"u","segType":"user","content":["broken"]}"#],
    )
    .unwrap();
    assert!(find_page(&db, "t", None).is_err());
}
