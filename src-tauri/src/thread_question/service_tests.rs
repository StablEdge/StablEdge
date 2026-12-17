use super::*;
use crate::peer::types::CLAIM_LEASE_MS;
use crate::storage::db::open_user_db;
use crate::storage::db::thread_link::NewLink;
use crate::storage::db::thread_question::{STATUS_ANSWERED, STATUS_DELIVERED, STATUS_VOID};
use crate::thread_question::constants::{QUESTION_DELIVERY_MAX_ATTEMPTS, VOID_BY_USER};
use crate::thread_question::types::ThreadQuestionClaim;
use tempfile::{tempdir, TempDir};

const NOW: i64 = 1_000;

fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for (id, hidden) in [("m", 0), ("s", 0), ("lonely", 0), ("hidden", 1)] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
             VALUES (?1, ?1 || ' 标题', '{}', 0, ?2, NULL)",
            rusqlite::params![id, hidden],
        )
        .unwrap();
    }
    let link = NewLink {
        slave_thread_id: "s",
        master_thread_id: "m",
        sort_order: 0,
        created_at_ms: 0,
        cross_workspace: false,
    };
    thread_link::upsert(&conn, &link).unwrap();
    (dir, conn)
}

fn input(master: &str, options: &[&str]) -> NewQuestion {
    NewQuestion {
        master_thread_id: master.to_owned(),
        title: "Win10 一起发吗？".to_owned(),
        body: "正文".to_owned(),
        options: options.iter().map(|o| (*o).to_owned()).collect(),
        source_turn_id: String::new(),
        ..NewQuestion::default()
    }
}

fn add_one(conn: &Connection, options: &[&str]) -> ThreadQuestion {
    add(conn, &input("m", options), NOW).unwrap().value
}

fn code<T: std::fmt::Debug>(result: QuestionResult<T>) -> &'static str {
    result.unwrap_err().code
}

fn claim_one(conn: &Connection) -> ThreadQuestionClaim {
    claim(conn, "m", NOW)
        .unwrap()
        .expect("one answered question")
}

#[test]
fn add_numbers_questions_and_fills_source_from_master() {
    let (_dir, conn) = setup();
    let first = add(&conn, &input("m", &[]), NOW).unwrap();
    assert_eq!(first.changed.len(), 1);
    assert_eq!(
        first.changed[0].question_ids,
        std::slice::from_ref(&first.value.id)
    );
    assert_eq!(first.changed[0].pending_count, 1);
    assert!(first.inbox.is_empty());
    let q = first.value;
    assert!(q.id.starts_with("tq_"));
    assert_eq!((q.no, q.status.as_str()), (1, STATUS_PENDING));
    assert_eq!(q.source_kind, "user");
    assert_eq!(q.source_thread_id, "m");
    assert_eq!(q.answer_to_thread_id, "m");
    assert_eq!(q.source_title.as_deref(), Some("m 标题"));
    assert_eq!(q.source_turn_no, None);
    assert!(q.options.is_empty());
    assert_eq!(add_one(&conn, &["是"]).no, 2);
}

#[test]
fn add_requires_a_visible_master_with_sub_conversations() {
    let (_dir, conn) = setup();
    for master in ["lonely", "hidden", "gone", "s"] {
        assert_eq!(
            code(add(&conn, &input(master, &[]), NOW)),
            codes::QUESTION_NOT_PERMITTED,
            "{master}"
        );
    }
    let mut blank = input("m", &[]);
    blank.title = " ".to_owned();
    assert_eq!(code(add(&conn, &blank, NOW)), codes::QUESTION_BODY_INVALID);
}

#[test]
fn add_stops_at_pending_limit_but_answered_ones_do_not_count() {
    let (_dir, conn) = setup();
    let first = add_one(&conn, &[]);
    for _ in 1..QUESTION_PENDING_MAX {
        add_one(&conn, &[]);
    }
    assert_eq!(
        code(add(&conn, &input("m", &[]), NOW)),
        codes::QUESTION_PENDING_LIMIT
    );
    answer(&conn, &first.id, "答", None, 0, NOW).unwrap();
    assert!(add(&conn, &input("m", &[]), NOW).is_ok());
}

#[test]
fn list_filters_by_status_in_number_order() {
    let (_dir, conn) = setup();
    let first = add_one(&conn, &[]);
    add_one(&conn, &[]);
    answer(&conn, &first.id, "答", None, 0, NOW).unwrap();
    let all = list(&conn, "m", None).unwrap();
    let numbers: Vec<i64> = all.questions.iter().map(|q| q.no).collect();
    assert_eq!((numbers, all.pending_count), (vec![1, 2], 1));
    let answered = list(&conn, "m", Some(STATUS_ANSWERED)).unwrap();
    assert_eq!(answered.questions.len(), 1);
    assert_eq!(answered.pending_count, 1);
}

#[test]
fn answer_with_option_only_and_rejections() {
    let (_dir, conn) = setup();
    let q = add_one(&conn, &["是", "否"]);
    assert_eq!(
        code(answer(&conn, &q.id, "", Some("也许"), 0, NOW)),
        codes::QUESTION_BODY_INVALID
    );
    assert_eq!(
        code(answer(&conn, &q.id, "", None, 0, NOW)),
        codes::QUESTION_BODY_INVALID
    );
    assert_eq!(
        code(answer(&conn, &q.id, "x", None, 7, NOW)),
        codes::QUESTION_STATE_CONFLICT
    );
    assert_eq!(
        code(answer(&conn, "tq_missing", "x", None, 0, NOW)),
        codes::QUESTION_NOT_FOUND
    );
    let applied = answer(&conn, &q.id, "", Some("是"), 0, NOW).unwrap();
    assert_eq!(applied.inbox, ["m"]);
    assert_eq!(applied.changed[0].pending_count, 0);
    let value = applied.value;
    assert_eq!(value.status, STATUS_ANSWERED);
    assert_eq!(value.answer_option.as_deref(), Some("是"));
    assert_eq!(value.revision, 1);
}

#[test]
fn reanswer_resets_delivery_failures() {
    let (_dir, conn) = setup();
    let q = add_one(&conn, &[]);
    answer(&conn, &q.id, "一", None, 0, NOW).unwrap();
    let claimed = claim_one(&conn);
    settle(&conn, &claimed.claim_id, false, None, Some("boom"), NOW).unwrap();
    let again = answer(&conn, &q.id, "二", None, 1, NOW).unwrap().value;
    assert_eq!(again.delivery_attempts, 0);
    assert_eq!(again.delivery_error, None);
    assert_eq!(again.answer_text.as_deref(), Some("二"));
}

#[test]
fn void_requires_reason_and_cannot_touch_delivered() {
    let (_dir, conn) = setup();
    let q = add_one(&conn, &[]);
    assert_eq!(
        code(void(&conn, &q.id, " ", 0, NOW)),
        codes::QUESTION_BODY_INVALID
    );
    let gone = void(&conn, &q.id, "重复", 0, NOW).unwrap().value;
    assert_eq!(gone.status, STATUS_VOID);
    assert_eq!(gone.void_by.as_deref(), Some(VOID_BY_USER));
    assert_eq!(
        code(answer(&conn, &q.id, "x", None, 1, NOW)),
        codes::QUESTION_STATE_CONFLICT
    );
    let sent = add_one(&conn, &[]);
    answer(&conn, &sent.id, "答", None, 0, NOW).unwrap();
    let claimed = claim_one(&conn);
    settle(&conn, &claimed.claim_id, true, Some("seg-9"), None, NOW).unwrap();
    assert_eq!(
        code(void(&conn, &sent.id, "晚了", 2, NOW)),
        codes::QUESTION_STATE_CONFLICT
    );
}

#[test]
fn claim_leases_once_and_delivered_settle_records_segment() {
    let (_dir, conn) = setup();
    assert_eq!(claim(&conn, "m", NOW).unwrap(), None);
    let q = add_one(&conn, &[]);
    answer(&conn, &q.id, "答", None, 0, NOW).unwrap();
    let claimed = claim_one(&conn);
    assert!(claimed.claim_id.starts_with("qclaim_"));
    assert_eq!(claimed.lease_until_ms, NOW + CLAIM_LEASE_MS);
    assert_eq!(claimed.questions.len(), 1);
    assert_eq!(claim(&conn, "m", NOW).unwrap(), None);
    let settled = settle(&conn, &claimed.claim_id, true, Some("seg-1"), None, NOW).unwrap();
    assert!(settled.inbox.is_empty());
    assert_eq!(settled.changed[0].question_ids, std::slice::from_ref(&q.id));
    let done = store::get(&conn, &q.id).unwrap().unwrap();
    assert_eq!(done.status, STATUS_DELIVERED);
    assert_eq!(done.delivered_segment_id.as_deref(), Some("seg-1"));
    assert_eq!(done.delivered_at_ms, Some(NOW));
    let late = settle(&conn, &claimed.claim_id, false, None, Some("x"), NOW).unwrap();
    assert!(late.changed.is_empty() && late.inbox.is_empty());
}

#[test]
fn soft_release_keeps_attempts_and_asks_for_reclaim() {
    let (_dir, conn) = setup();
    let q = add_one(&conn, &[]);
    answer(&conn, &q.id, "答", None, 0, NOW).unwrap();
    let claimed = claim_one(&conn);
    let settled = settle(&conn, &claimed.claim_id, false, None, None, NOW).unwrap();
    assert_eq!(settled.inbox, ["m"]);
    let row = store::get(&conn, &q.id).unwrap().unwrap();
    assert_eq!((row.delivery_attempts, row.delivery_error), (0, None));
    assert!(claim(&conn, "m", NOW).unwrap().is_some());
}

#[test]
fn hard_failures_count_and_stop_reclaim_at_the_limit() {
    let (_dir, conn) = setup();
    let q = add_one(&conn, &[]);
    answer(&conn, &q.id, "答", None, 0, NOW).unwrap();
    for attempt in 1..=QUESTION_DELIVERY_MAX_ATTEMPTS {
        let claimed = claim_one(&conn);
        let settled = settle(&conn, &claimed.claim_id, false, None, Some("断网"), NOW).unwrap();
        assert_eq!(settled.changed.len(), 1);
        let row = store::get(&conn, &q.id).unwrap().unwrap();
        assert_eq!(row.delivery_attempts, attempt);
        assert_eq!(row.delivery_error.as_deref(), Some("断网"));
        if attempt < QUESTION_DELIVERY_MAX_ATTEMPTS {
            assert_eq!(settled.inbox, ["m"]);
        } else {
            assert!(settled.inbox.is_empty());
        }
    }
    assert_eq!(claim(&conn, "m", NOW).unwrap(), None);
}

#[test]
fn cascade_reports_deleted_master_and_voided_sources() {
    let (_dir, conn) = setup();
    let q = add_one(&conn, &[]);
    let events = cascade_thread_deleted(&conn, "m", NOW).unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].master_thread_id, "m");
    assert!(events[0].question_ids.is_empty());
    assert_eq!(events[0].pending_count, 0);
    assert!(store::get(&conn, &q.id).unwrap().is_none());
    assert!(cascade_thread_deleted(&conn, "s", NOW).unwrap().is_empty());
}
