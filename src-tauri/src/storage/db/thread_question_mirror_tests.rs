//! `card_kind` 开库幂等补列与镜像行读写（不升 schema 版本）。

use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use crate::storage::db::thread_question as store;
use crate::storage::db::user_schema::USER_SCHEMA_VERSION;
use crate::storage::db::USER_DB_FILE;
use tempfile::{tempdir, TempDir};

/// 补列不升版本：开库后仍是当前 user.db 最高版本（v68 功力包，v67 插件发起 Agent 审计）。
/// 须与 storage-locator 的 `USER_SCHEMA_VERSION` 同步，每次升 user.db 版本时一起改；
/// 故意写死数字而不引用该常量，否则「补列不顺手升版本」的断言就成了同义反复。
const EXPECTED_SCHEMA_VERSION: u32 = 68;
const NOW: i64 = 5_000;
const DROP_MIRROR: &str = "DROP INDEX IF EXISTS idx_thread_question_mirror;
     ALTER TABLE thread_question DROP COLUMN card_kind;";

fn columns(conn: &Connection) -> Vec<String> {
    conn.prepare("SELECT name FROM pragma_table_info('thread_question')")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn card_kind_count(conn: &Connection) -> usize {
    columns(conn)
        .iter()
        .filter(|name| name.as_str() == COLUMN_CARD_KIND)
        .count()
}

/// 模拟旧版库：去掉补的列与索引，再按旧列清单写一行普通问题。
fn downgrade_with_legacy_row(conn: &Connection) {
    conn.execute_batch(DROP_MIRROR).unwrap();
    conn.execute(
        "INSERT INTO thread_question (id, master_thread_id, no, source_kind, source_thread_id,
             source_turn_id, title, body, options_json, answer_to_thread_id, status, revision,
             created_at_ms, updated_at_ms)
         VALUES ('tq_old', 'm', 1, 'user', 'm', '', 'old', 'body', '[]', 'm', 'pending', 0, 1, 1)",
        [],
    )
    .unwrap();
}

fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    (dir, conn)
}

fn mirror(id: &str, card: &str) -> QuestionRow {
    QuestionRow {
        id: id.to_owned(),
        master_thread_id: "m".to_owned(),
        no: 0,
        source_kind: "agent_confirm".to_owned(),
        source_thread_id: "m".to_owned(),
        source_turn_id: "turn-1".to_owned(),
        source_message_id: None,
        source_seq_no: None,
        source_turn_no: None,
        source_excerpt: None,
        source_title: None,
        title: "file_edit".to_owned(),
        body: String::new(),
        options: Vec::new(),
        answer_to_thread_id: "m".to_owned(),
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
        via_peer_message_id: Some(card.to_owned()),
        card_kind: Some("confirm".to_owned()),
    }
}

#[test]
fn open_adds_column_and_index_without_bumping_the_version() {
    let (dir, conn) = setup();
    assert_eq!(card_kind_count(&conn), 1);
    assert!(has_index(&conn).unwrap());
    assert_eq!(USER_SCHEMA_VERSION, EXPECTED_SCHEMA_VERSION);
    assert_eq!(read_schema_version(&conn).unwrap(), EXPECTED_SCHEMA_VERSION);
    // 同进程反复开库、反复补列都只加一次。
    ensure_card_kind_column(&conn).unwrap();
    ensure_card_kind_column(&conn).unwrap();
    drop(open_user_db(dir.path()).unwrap());
    assert_eq!(card_kind_count(&conn), 1);
}

#[test]
fn old_database_gets_the_column_and_old_rows_read_as_plain_questions() {
    let (dir, conn) = setup();
    downgrade_with_legacy_row(&conn);
    assert_eq!(card_kind_count(&conn), 0);
    drop(conn);
    // 删列改了 schema cookie：重新开库会再校验一次并补上列。
    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(card_kind_count(&conn), 1);
    assert!(has_index(&conn).unwrap());
    let old = store::get(&conn, "tq_old").unwrap().unwrap();
    assert_eq!(old.card_kind, None);
    assert_eq!(count_open_questions(&conn, "m").unwrap(), 1);
    assert_eq!(read_schema_version(&conn).unwrap(), EXPECTED_SCHEMA_VERSION);
}

#[test]
fn concurrent_opens_add_the_column_once() {
    let (dir, conn) = setup();
    downgrade_with_legacy_row(&conn);
    drop(conn);
    let path = dir.path().to_path_buf();
    let workers: Vec<_> = (0..4)
        .map(|_| {
            let path = path.clone();
            std::thread::spawn(move || open_user_db(&path).map(|_| ()))
        })
        .collect();
    for worker in workers {
        worker.join().unwrap().unwrap();
    }
    let conn = Connection::open(path.join(USER_DB_FILE)).unwrap();
    assert_eq!(card_kind_count(&conn), 1);
}

#[test]
fn ensure_reports_errors_instead_of_swallowing_them() {
    let conn = Connection::open_in_memory().unwrap();
    // 没有 thread_question 表：ALTER 失败必须原样返回。
    assert!(ensure_card_kind_column(&conn).is_err());
}

#[test]
fn upsert_numbers_negatively_and_only_settles_pending_rows() {
    let (_dir, conn) = setup();
    let first = upsert(&conn, mirror("tq_a", "card-a"), None, None, NOW).unwrap();
    assert_eq!(first.as_deref(), Some("tq_a"));
    upsert(&conn, mirror("tq_b", "card-b"), None, None, NOW).unwrap();
    assert_eq!(find(&conn, "m", "card-a").unwrap().unwrap().no, -1);
    assert_eq!(find(&conn, "m", "card-b").unwrap().unwrap().no, -2);
    assert_eq!(store::max_no(&conn, "m").unwrap(), None);
    // 重复 open 不动；结算一次生效，之后的结局不再覆盖。
    assert_eq!(
        upsert(&conn, mirror("tq_x", "card-a"), None, None, NOW).unwrap(),
        None
    );
    let approved = MirrorEnd::Delivered {
        outcome: "approved",
    };
    let rejected = MirrorEnd::Delivered {
        outcome: "rejected",
    };
    let settled = upsert(&conn, mirror("tq_x", "card-a"), Some(approved), None, NOW).unwrap();
    assert_eq!(settled.as_deref(), Some("tq_a"));
    assert_eq!(
        upsert(&conn, mirror("tq_x", "card-a"), Some(rejected), None, NOW).unwrap(),
        None
    );
    let row = find(&conn, "m", "card-a").unwrap().unwrap();
    assert_eq!(
        (row.status.as_str(), row.answer_option.as_deref()),
        (STATUS_DELIVERED, Some("approved"))
    );
    assert_eq!(row.revision, 1);
    // 镜像不占普通问题的待答数，横条的 pending_count 照算。
    assert_eq!(count_open_questions(&conn, "m").unwrap(), 0);
    assert_eq!(store::count_pending(&conn, "m").unwrap(), 1);
}

#[test]
fn sweep_void_can_be_replaced_by_a_late_card_outcome() {
    let (_dir, conn) = setup();
    upsert(&conn, mirror("tq_a", "card-a"), None, None, NOW).unwrap();
    let voided = void_pending(&conn, Some("m"), "system", "turn_interrupted", NOW).unwrap();
    assert_eq!(voided, vec![("m".to_owned(), "tq_a".to_owned())]);
    let saved = MirrorEnd::Delivered { outcome: "saved" };
    // 不允许改写时保持作废；允许改写清扫写的原因时换成卡片的结局。
    assert_eq!(
        upsert(&conn, mirror("tq_x", "card-a"), Some(saved), None, NOW).unwrap(),
        None
    );
    let replaced = upsert(
        &conn,
        mirror("tq_x", "card-a"),
        Some(saved),
        Some("turn_interrupted"),
        NOW,
    );
    assert_eq!(replaced.unwrap().as_deref(), Some("tq_a"));
    let row = find(&conn, "m", "card-a").unwrap().unwrap();
    assert_eq!(row.status, STATUS_DELIVERED);
    assert_eq!((row.void_by, row.void_reason), (None, None));
}

#[test]
fn orphans_are_deleted_and_segments_are_filled_once() {
    let (_dir, conn) = setup();
    upsert(&conn, mirror("tq_a", "card-a"), None, None, NOW).unwrap();
    assert_eq!(set_segment(&conn, "tq_a", Some(7), "seg-7").unwrap(), 1);
    assert_eq!(set_segment(&conn, "tq_a", Some(9), "seg-9").unwrap(), 0);
    assert_eq!(
        store::get(&conn, "tq_a").unwrap().unwrap().source_seq_no,
        Some(7)
    );
    // 主对话 m 不在 thread 表里：启动清扫会删掉这条孤行。
    assert_eq!(delete_orphans(&conn).unwrap(), 1);
    assert!(store::get(&conn, "tq_a").unwrap().is_none());
}
