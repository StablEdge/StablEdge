use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use tempfile::{tempdir, TempDir};

const NOW: i64 = 1_000;
const LEASE_UNTIL: i64 = NOW + 100;
const MAX_ATTEMPTS: i64 = 3;

fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for id in ["m", "s", "other"] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
             VALUES (?1, ?1 || '-title', '{}', 0, 0, NULL)",
            [id],
        )
        .unwrap();
    }
    (dir, conn)
}

fn row(id: &str, master: &str, no: i64, source: &str) -> QuestionRow {
    QuestionRow {
        id: id.to_owned(),
        master_thread_id: master.to_owned(),
        no,
        source_kind: "user".to_owned(),
        source_thread_id: source.to_owned(),
        source_turn_id: String::new(),
        source_message_id: None,
        source_seq_no: None,
        source_turn_no: None,
        source_excerpt: None,
        source_title: None,
        title: format!("title {no}"),
        body: "body".to_owned(),
        options: vec!["是".to_owned(), "否".to_owned()],
        answer_to_thread_id: source.to_owned(),
        status: STATUS_PENDING.to_owned(),
        answer_text: None,
        answer_option: None,
        answered_at_ms: None,
        lease_until_ms: None,
        delivery_attempts: 0,
        delivery_error: None,
        delivered_at_ms: None,
        delivered_segment_id: None,
        void_by: None,
        void_reason: None,
        revision: 0,
        created_at_ms: NOW,
        updated_at_ms: NOW,
        via_peer_message_id: None,
        card_kind: None,
    }
}

fn answered(conn: &Connection, id: &str) {
    assert_eq!(answer(conn, id, 0, "ok", Some("是"), NOW).unwrap(), 1);
}

#[test]
fn migration_creates_table_and_is_idempotent() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    migrate_v61_to_v62(&conn).unwrap();
    assert_eq!(
        read_schema_version(&conn).unwrap(),
        SCHEMA_VERSION_THREAD_QUESTION
    );
    // B2 合批后 v63 thread_error_notice 接在本表之后，最大号守护移到 thread_error_notice_tests。
    assert_eq!(
        SCHEMA_VERSION_THREAD_QUESTION + 1,
        crate::storage::db::thread_error_notice::SCHEMA_VERSION_THREAD_ERROR_NOTICE
    );
}

#[test]
fn migration_upgrades_a_v61_database_with_all_columns() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta (key, value) VALUES ('schema_version', '61');",
    )
    .unwrap();
    migrate_v61_to_v62(&conn).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), 62);
    let columns: Vec<String> = conn
        .prepare("SELECT name FROM pragma_table_info('thread_question')")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(columns, THREAD_QUESTION_COLUMNS);
}

#[test]
fn insert_get_list_round_trip_and_numbering() {
    let (_dir, conn) = setup();
    assert_eq!(max_no(&conn, "m").unwrap(), None);
    insert(&conn, &row("q2", "m", 2, "m")).unwrap();
    insert(&conn, &row("q1", "m", 1, "m")).unwrap();
    assert_eq!(max_no(&conn, "m").unwrap(), Some(2));
    assert_eq!(get(&conn, "q1").unwrap().unwrap(), row("q1", "m", 1, "m"));
    let all: Vec<i64> = list(&conn, "m", None)
        .unwrap()
        .iter()
        .map(|q| q.no)
        .collect();
    assert_eq!(all, [1, 2]);
    answered(&conn, "q1");
    assert_eq!(list(&conn, "m", Some(STATUS_PENDING)).unwrap().len(), 1);
    assert_eq!(count_pending(&conn, "m").unwrap(), 1);
    assert!(insert(&conn, &row("dup", "m", 1, "m")).is_err());
}

#[test]
fn answer_and_void_respect_revision_and_status() {
    let (_dir, conn) = setup();
    insert(&conn, &row("q", "m", 1, "m")).unwrap();
    assert_eq!(answer(&conn, "q", 5, "x", None, NOW).unwrap(), 0);
    answered(&conn, "q");
    let after = get(&conn, "q").unwrap().unwrap();
    assert_eq!(after.status, STATUS_ANSWERED);
    assert_eq!(after.revision, 1);
    assert_eq!(void(&conn, "q", 1, "user", "dup", NOW).unwrap(), 1);
    let gone = get(&conn, "q").unwrap().unwrap();
    assert_eq!(gone.status, STATUS_VOID);
    assert_eq!(gone.answer_text.as_deref(), Some("ok"));
    assert_eq!(void(&conn, "q", 2, "user", "again", NOW).unwrap(), 0);
}

#[test]
fn claim_lease_and_settle_delivered() {
    let (_dir, conn) = setup();
    insert(&conn, &row("q", "m", 1, "m")).unwrap();
    assert!(claimable(&conn, "m", MAX_ATTEMPTS, NOW).unwrap().is_empty());
    answered(&conn, "q");
    let ids = vec!["q".to_owned()];
    lease(&conn, &ids, "c1", LEASE_UNTIL).unwrap();
    assert!(claimable(&conn, "m", MAX_ATTEMPTS, NOW).unwrap().is_empty());
    let expired = claimable(&conn, "m", MAX_ATTEMPTS, LEASE_UNTIL).unwrap();
    assert_eq!(expired.len(), 1);
    assert_eq!(claimed(&conn, "c1").unwrap().len(), 1);
    let delivered = settle_delivered(&conn, "c1", Some("seg-1"), NOW).unwrap();
    assert_eq!(delivered, 1);
    let done = get(&conn, "q").unwrap().unwrap();
    assert_eq!(done.status, STATUS_DELIVERED);
    assert_eq!(done.delivered_segment_id.as_deref(), Some("seg-1"));
    assert_eq!(done.lease_until_ms, None);
    assert_eq!(settle_delivered(&conn, "c1", None, NOW).unwrap(), 0);
}

#[test]
fn soft_release_keeps_attempts_and_hard_failure_counts() {
    let (_dir, conn) = setup();
    insert(&conn, &row("q", "m", 1, "m")).unwrap();
    answered(&conn, "q");
    let ids = vec!["q".to_owned()];
    lease(&conn, &ids, "c1", LEASE_UNTIL).unwrap();
    assert_eq!(settle_failed(&conn, "c1", None, NOW).unwrap(), 1);
    let soft = get(&conn, "q").unwrap().unwrap();
    assert_eq!((soft.delivery_attempts, soft.lease_until_ms), (0, None));
    lease(&conn, &ids, "c2", LEASE_UNTIL).unwrap();
    assert_eq!(settle_failed(&conn, "c2", Some("boom"), NOW).unwrap(), 1);
    let hard = get(&conn, "q").unwrap().unwrap();
    assert_eq!(hard.delivery_attempts, 1);
    assert_eq!(hard.delivery_error.as_deref(), Some("boom"));
    assert_eq!(hard.revision, 1, "bookkeeping keeps revision");
}

#[test]
fn delete_master_drops_rows_and_delete_source_voids_undelivered() {
    let (_dir, conn) = setup();
    insert(&conn, &row("own", "s", 1, "s")).unwrap();
    insert(&conn, &row("pending", "m", 1, "s")).unwrap();
    insert(&conn, &row("ans", "m", 2, "s")).unwrap();
    insert(&conn, &row("unrelated", "m", 3, "m")).unwrap();
    answered(&conn, "ans");
    let voided = CascadeVoid {
        void_by: "system",
        source_deleted: "source_deleted",
        target_deleted: "target_deleted",
    };
    let mut to_other = row("to-other", "m", 4, "m");
    to_other.answer_to_thread_id = "other".to_owned();
    insert(&conn, &to_other).unwrap();
    let other = delete_thread(&conn, "other", voided, NOW).unwrap();
    assert_eq!(
        other.masters,
        [("m".to_owned(), vec!["to-other".to_owned()])]
    );
    let target_gone = get(&conn, "to-other").unwrap().unwrap();
    assert_eq!(target_gone.void_reason.as_deref(), Some("target_deleted"));
    let outcome = delete_thread(&conn, "s", voided, NOW).unwrap();
    assert_eq!(
        outcome.masters,
        [
            ("s".to_owned(), Vec::new()),
            ("m".to_owned(), vec!["pending".to_owned(), "ans".to_owned()])
        ]
    );
    assert!(get(&conn, "own").unwrap().is_none());
    let ans = get(&conn, "ans").unwrap().unwrap();
    assert_eq!(ans.status, STATUS_VOID);
    assert_eq!(ans.void_by.as_deref(), Some("system"));
    assert_eq!(ans.void_reason.as_deref(), Some("source_deleted"));
    assert_eq!(ans.answer_text.as_deref(), Some("ok"));
    let unrelated = get(&conn, "unrelated").unwrap().unwrap();
    assert_eq!(unrelated.status, STATUS_PENDING);
}

#[test]
fn turn_no_counts_user_segments_up_to_anchor() {
    let (_dir, conn) = setup();
    for (ord, seq, json) in [
        (0, 1, r#"{"segType":"user","turnId":"tu-1"}"#),
        (1, 2, r#"{"role":"assistant","turnId":"ta-1"}"#),
        (2, 3, r#"{"segType":"user","turnId":"tu-2"}"#),
        (3, 4, r#"{"role":"assistant","turnId":"ta-2"}"#),
    ] {
        conn.execute(
            "INSERT INTO segment_row (thread_id, ord, seg_id, seq_no, created_at_ms, content_json) \
             VALUES ('m', ?1, '', ?2, 0, ?3)",
            params![ord, seq, json],
        )
        .unwrap();
    }
    assert_eq!(user_turn_no(&conn, "m", "ta-2", None).unwrap(), Some(2));
    assert_eq!(user_turn_no(&conn, "m", "ta-1", None).unwrap(), Some(1));
    assert_eq!(user_turn_no(&conn, "m", "", Some(3)).unwrap(), Some(2));
    assert_eq!(user_turn_no(&conn, "m", "missing", None).unwrap(), None);
    let title = thread_title(&conn, "m").unwrap();
    assert_eq!(title.as_deref(), Some("m-title"));
    assert_eq!(thread_title(&conn, "gone").unwrap(), None);
}
