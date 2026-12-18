use super::*;
use crate::storage::db::{open_user_db, thread_content};
use rusqlite::params;

#[test]
fn navigation_is_the_same_for_users_models_and_stable_ties() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_user_db(dir.path()).unwrap();
    let raw = serde_json::json!([
        {"id":"u2","role":"user","seqNo":4,"content":"问".repeat(400)},
        {"id":"u1","segType":"user","seqNo":1,"content":"first"},
        {"id":"one","role":"assistant","seqNo":1,"metadata":{"modelKey":"one"}},
        {"id":"two","role":"assistant","seqNo":1,"metadata":{"modelKey":"two"}},
        {"id":"auto","role":"assistant","seqNo":6,"metadata":{"modelKey":"auto"}}
    ])
    .to_string();
    db.execute(
        "INSERT INTO thread (id,title,meta_json,updated_at) VALUES ('t','','{}',1)",
        [],
    )
    .unwrap();
    thread_content::write(&db, "t", &raw).unwrap();
    let actual = user_index(&db, "t").unwrap();
    let old = thread_paging::user_message_summaries(&raw).unwrap();
    assert_eq!(actual.len(), 2);
    assert_eq!(actual[0].model_key.as_deref(), Some("one"));
    for (a, b) in actual.iter().zip(old) {
        assert_eq!((&a.id, &a.turn_id, a.seq_no), (&b.id, &b.turn_id, b.seq_no));
        assert_eq!(a.content, b.content);
        assert_eq!(a.origin, b.origin);
        assert_eq!(a.model_key, b.model_key);
    }
    thread_content::write(
        &db,
        "t",
        r#"[{"id":"tool","seqNo":1,"segType":"tool_result"}]"#,
    )
    .unwrap();
    assert!(user_index(&db, "t").unwrap().is_empty());
}

#[test]
fn deep_pages_seek_by_sequence() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_user_db(dir.path()).unwrap();
    let plan: String = db
        .query_row(
            &format!("EXPLAIN QUERY PLAN {}", page_sql(Some(5))),
            params!["t", 5, 51],
            |row| row.get(3),
        )
        .unwrap();
    assert!(
        plan.contains("idx_segment_row_order") && plan.contains("seq_no<"),
        "{plan}"
    );
}
