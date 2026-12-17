use super::*;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

const THREAD: &str = "thread-outbox";
const NOW: i64 = 1_700_000_000_000;
const TABLE_THREAD_OUTBOX: &str = "thread_outbox";
/// 与 `CREATE_THREAD_OUTBOX` 同步维护。
const THREAD_OUTBOX_COLUMNS: &[&str] = &[
    "id",
    "thread_id",
    "options_json",
    "draft_text",
    "hints_json",
    "quoted_text",
    "status",
    "last_error_code",
    "attempts",
    "created_at_ms",
    "updated_at_ms",
];

fn entry(id: &str, thread_id: &str, text: &str) -> OutboxPut {
    OutboxPut {
        id: id.into(),
        thread_id: thread_id.into(),
        options_json: "{}".into(),
        draft_text: text.into(),
        hints_json: None,
        quoted_text: None,
    }
}

fn insert_thread(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden) \
         VALUES (?1, ?1, '{}', '100', 100, 0)",
        [id],
    )
    .unwrap();
}

#[test]
fn open_user_db_creates_table_with_declared_columns() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({TABLE_THREAD_OUTBOX})"))
        .unwrap();
    let columns: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(columns, THREAD_OUTBOX_COLUMNS);
    // 幂等：再跑一次不报错、不丢数据。对话行要在，否则 NOW 早于孤儿保留期，会被当孤儿清掉。
    insert_thread(&conn, THREAD);
    put(&conn, &entry("m1", THREAD, "hi"), NOW).unwrap();
    ensure_table(&conn);
    assert_eq!(list(&conn, THREAD).unwrap().len(), 1);
}

#[test]
fn put_list_mark_failed_and_delete_round_trip() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let mut first = entry("m1", THREAD, "first");
    first.quoted_text = Some("quote".into());
    first.hints_json = Some(r#"[{"kind":"skill"}]"#.into());
    put(&conn, &first, NOW).unwrap();
    put(&conn, &entry("m2", THREAD, "second"), NOW + 1).unwrap();
    put(&conn, &entry("other", "thread-other", "x"), NOW).unwrap();

    let rows = list(&conn, THREAD).unwrap();
    assert_eq!(
        rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
        ["m1", "m2"]
    );
    assert_eq!(rows[0].status, STATUS_PENDING);
    assert_eq!(rows[0].quoted_text.as_deref(), Some("quote"));
    assert_eq!(rows[0].attempts, 0);

    assert!(mark_failed(&conn, "m1", "AGENT_THREAD_STREAM_ACTIVE", NOW + 5).unwrap());
    let failed = &list(&conn, THREAD).unwrap()[0];
    assert_eq!(failed.status, STATUS_FAILED);
    assert_eq!(
        failed.last_error_code.as_deref(),
        Some("AGENT_THREAD_STREAM_ACTIVE")
    );
    assert_eq!(failed.attempts, 1);
    assert_eq!(failed.updated_at_ms, NOW + 5);

    // 重发覆盖：回到 pending，保留创建时间与失败次数。
    put(&conn, &entry("m1", THREAD, "edited"), NOW + 9).unwrap();
    let resent = &list(&conn, THREAD).unwrap()[0];
    assert_eq!(resent.status, STATUS_PENDING);
    assert_eq!(resent.draft_text, "edited");
    assert_eq!(resent.created_at_ms, NOW);
    assert_eq!(resent.attempts, 1);

    assert!(delete(&conn, "m1").unwrap());
    assert!(!delete(&conn, "m1").unwrap());
    assert!(!mark_failed(&conn, "m1", "X", NOW).unwrap());
    assert_eq!(delete_thread(&conn, THREAD).unwrap(), 1);
    assert!(list(&conn, THREAD).unwrap().is_empty());
    assert_eq!(list(&conn, "thread-other").unwrap().len(), 1);
}

#[test]
fn per_thread_cap_prunes_oldest_failed_only() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let cap = OUTBOX_MAX_PER_THREAD;
    for index in 0..cap {
        let id = format!("f{index:02}");
        put(&conn, &entry(&id, THREAD, "x"), NOW + index).unwrap();
        mark_failed(&conn, &id, "E", NOW + index).unwrap();
    }
    put(&conn, &entry("newest", THREAD, "x"), NOW + cap).unwrap();
    let ids: Vec<String> = list(&conn, THREAD)
        .unwrap()
        .into_iter()
        .map(|r| r.id)
        .collect();
    assert_eq!(ids.len() as i64, cap);
    assert!(
        !ids.contains(&"f00".to_string()),
        "oldest failed entry pruned"
    );
    assert!(ids.contains(&"newest".to_string()));
}

#[test]
fn pending_entries_survive_the_cap() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for index in 0..=OUTBOX_MAX_PER_THREAD {
        put(
            &conn,
            &entry(&format!("p{index:02}"), THREAD, "x"),
            NOW + index,
        )
        .unwrap();
    }
    assert_eq!(
        list(&conn, THREAD).unwrap().len() as i64,
        OUTBOX_MAX_PER_THREAD + 1
    );
}

#[test]
fn ensure_table_sweeps_old_orphans_but_keeps_recent_and_live_threads() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_thread(&conn, THREAD);
    let old = now_ms() - OUTBOX_ORPHAN_TTL_MS - 1;
    put(&conn, &entry("orphan-old", "thread-gone", "x"), old).unwrap();
    put(&conn, &entry("orphan-new", "thread-draft", "x"), now_ms()).unwrap();
    put(&conn, &entry("live-old", THREAD, "x"), old).unwrap();
    ensure_table(&conn);
    assert!(list(&conn, "thread-gone").unwrap().is_empty());
    assert_eq!(list(&conn, "thread-draft").unwrap().len(), 1);
    assert_eq!(list(&conn, THREAD).unwrap().len(), 1);
}

/// 存储域按表登记（注册表 v27）：归对话宿主，含用户正文，敏感、不可重建，随 user.db 快照。
#[test]
fn table_is_registered_as_storage_domain() {
    use crate::storage::db::USER_DB_FILE;
    use crate::storage::domains::{AdapterKind, Lifecycle, STORAGE_DOMAINS};
    let id = format!("user.{TABLE_THREAD_OUTBOX}");
    let domain = STORAGE_DOMAINS
        .iter()
        .find(|domain| domain.id == id)
        .unwrap_or_else(|| panic!("{id} not registered"));
    assert_eq!(
        domain.location,
        format!("<user_root>/{USER_DB_FILE}#{TABLE_THREAD_OUTBOX}")
    );
    assert_eq!(domain.owner, "host.chat");
    assert_eq!(domain.adapter, AdapterKind::MachineRouting);
    assert_eq!(domain.lifecycle, Lifecycle::Active);
    assert!(!domain.rebuildable);
    assert!(domain.sensitive);
    assert!(domain.dependencies.contains(&"user.primary_db"));
}

#[test]
fn payload_bytes_counts_every_text_field() {
    let mut item = entry("m", THREAD, "abc");
    item.options_json = "{}".into();
    item.hints_json = Some("[]".into());
    item.quoted_text = Some("q".into());
    assert_eq!(item.payload_bytes(), 3 + 2 + 2 + 1);
}
