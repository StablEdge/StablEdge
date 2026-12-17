use super::generated_memory_contract::{MemoryEntry, MemoryKind, MemoryScope, MemorySource};
use super::memory::{self, MemoryAuditContext, MemoryChange, MemoryDraft, MutationResult};
use rusqlite::Connection;

fn db() -> (tempfile::TempDir, Connection) {
    let root = tempfile::tempdir().expect("user root");
    let conn = crate::storage::db::open_user_db(root.path()).expect("user db");
    (root, conn)
}

fn write(
    conn: &mut Connection,
    kind: MemoryKind,
    title: Option<&str>,
    text: &str,
) -> Result<MemoryEntry, String> {
    let receipt = uuid::Uuid::new_v4().to_string();
    memory::append_approved(
        conn,
        MemoryScope::User,
        None,
        MemoryDraft {
            kind,
            title,
            text,
            tags: &[],
        },
        MemorySource::Agent,
        None,
        audit(&receipt),
    )
}

fn change(
    conn: &mut Connection,
    id: &str,
    revision: i64,
    kind: Option<MemoryKind>,
    title: Option<&str>,
    text: &str,
) -> Result<MutationResult<MemoryEntry>, String> {
    let receipt = uuid::Uuid::new_v4().to_string();
    memory::update_approved_if_revision(
        conn,
        id,
        None,
        revision,
        MemoryChange {
            kind,
            title,
            text,
            tags: &[],
        },
        audit(&receipt),
    )
}

fn audit(receipt: &str) -> MemoryAuditContext<'_> {
    MemoryAuditContext {
        approval_receipt_id: receipt,
        decision_source: "user",
        parent_thread_id: "thread",
        tool_call_id: "call",
    }
}

fn error_code(result: Result<impl std::fmt::Debug, String>) -> String {
    let error = result.expect_err("must be rejected");
    error.split(':').next().unwrap_or_default().to_string()
}

fn last_action(conn: &Connection, id: &str) -> String {
    conn.query_row(
        "SELECT action FROM memory_entry_audit WHERE entry_id=?1 ORDER BY audit_id DESC LIMIT 1",
        [id],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn deep_memory_enforces_length_and_entry_budget() {
    let (_root, mut conn) = db();
    assert_eq!(
        error_code(write(&mut conn, MemoryKind::Deep, None, &"字".repeat(201))),
        "MEMORY_DEEP_TOO_LONG"
    );
    write(&mut conn, MemoryKind::Deep, None, &"字".repeat(200)).expect("200 chars fit");
    for index in 1..20 {
        write(&mut conn, MemoryKind::Deep, None, &format!("d{index}")).expect("within budget");
    }
    let rejected = write(&mut conn, MemoryKind::Deep, None, "one more");
    assert_eq!(error_code(rejected.clone()), "MEMORY_DEEP_BUDGET_EXCEEDED");
    assert!(rejected.unwrap_err().contains("20/20 entries"));
}

#[test]
fn deep_memory_enforces_total_char_budget() {
    let (_root, mut conn) = db();
    for _ in 0..7 {
        write(&mut conn, MemoryKind::Deep, None, &"a".repeat(200)).unwrap();
    }
    assert_eq!(
        error_code(write(&mut conn, MemoryKind::Deep, None, &"b".repeat(101))),
        "MEMORY_DEEP_BUDGET_EXCEEDED"
    );
    write(&mut conn, MemoryKind::Deep, None, &"b".repeat(100)).expect("exactly 1500");
}

#[test]
fn experience_memory_requires_bounded_title_and_text() {
    let (_root, mut conn) = db();
    assert_eq!(
        error_code(write(&mut conn, MemoryKind::Experience, None, "body")),
        "MEMORY_TITLE_REQUIRED"
    );
    assert_eq!(
        error_code(write(&mut conn, MemoryKind::Experience, Some("  "), "body")),
        "MEMORY_TITLE_REQUIRED"
    );
    assert_eq!(
        error_code(write(
            &mut conn,
            MemoryKind::Experience,
            Some(&"题".repeat(31)),
            "body"
        )),
        "MEMORY_TITLE_TOO_LONG"
    );
    assert_eq!(
        error_code(write(
            &mut conn,
            MemoryKind::Experience,
            Some("长文"),
            &"x".repeat(4001)
        )),
        "MEMORY_EXPERIENCE_TOO_LONG"
    );
    let entry = write(&mut conn, MemoryKind::Experience, Some(" 标题 "), "body").unwrap();
    assert_eq!(entry.title, "标题");
}

#[test]
fn promote_and_demote_are_validated_and_audited() {
    let (_root, mut conn) = db();
    let entry = write(
        &mut conn,
        MemoryKind::Experience,
        Some("偏好"),
        "回复用中文",
    )
    .unwrap();

    let promoted = change(
        &mut conn,
        &entry.id,
        1,
        Some(MemoryKind::Deep),
        None,
        "回复用中文",
    )
    .unwrap();
    let MutationResult::Applied { value, revision } = promoted else {
        panic!("promote applied");
    };
    assert_eq!(
        (value.kind, value.title.as_str(), revision),
        (MemoryKind::Deep, "", 2)
    );
    assert_eq!(last_action(&conn, &entry.id), "promote");

    assert_eq!(
        error_code(change(
            &mut conn,
            &entry.id,
            2,
            Some(MemoryKind::Experience),
            None,
            "回复用中文"
        )),
        "MEMORY_TITLE_REQUIRED"
    );
    let demoted = change(
        &mut conn,
        &entry.id,
        2,
        Some(MemoryKind::Experience),
        Some("语言偏好"),
        "回复用中文",
    )
    .unwrap();
    assert!(matches!(
        demoted,
        MutationResult::Applied { revision: 3, .. }
    ));
    assert_eq!(last_action(&conn, &entry.id), "demote");

    let kept = change(&mut conn, &entry.id, 3, None, None, "回复一律用中文").unwrap();
    let MutationResult::Applied { value, .. } = kept else {
        panic!("update applied");
    };
    assert_eq!(
        (value.kind, value.title.as_str()),
        (MemoryKind::Experience, "语言偏好")
    );
    assert_eq!(last_action(&conn, &entry.id), "update");
}

#[test]
fn promote_over_budget_changes_nothing() {
    let (_root, mut conn) = db();
    for index in 0..20 {
        write(&mut conn, MemoryKind::Deep, None, &format!("d{index}")).unwrap();
    }
    let entry = write(&mut conn, MemoryKind::Experience, Some("t"), "x").unwrap();
    assert_eq!(
        error_code(change(
            &mut conn,
            &entry.id,
            1,
            Some(MemoryKind::Deep),
            None,
            "x"
        )),
        "MEMORY_DEEP_BUDGET_EXCEEDED"
    );
    let stored = memory::get(&conn, &entry.id, None).unwrap().unwrap();
    assert_eq!(stored.kind, MemoryKind::Experience);
    let revision: i64 = conn
        .query_row(
            "SELECT revision FROM memory_entry WHERE id=?1",
            [&entry.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(revision, 1);
}

#[test]
fn deep_edit_counts_budget_without_itself() {
    let (_root, mut conn) = db();
    for _ in 0..7 {
        write(&mut conn, MemoryKind::Deep, None, &"a".repeat(200)).unwrap();
    }
    let last = write(&mut conn, MemoryKind::Deep, None, &"b".repeat(100)).unwrap();
    let edited = change(&mut conn, &last.id, 1, None, None, &"c".repeat(100)).unwrap();
    assert!(matches!(edited, MutationResult::Applied { .. }));
}

#[test]
fn get_accepts_unique_short_id_and_reports_ambiguity() {
    let (_root, mut conn) = db();
    let entry = write(&mut conn, MemoryKind::Experience, Some("t"), "body").unwrap();
    let short = super::memory_kind::short_id(&entry.id);
    assert_eq!(
        memory::get(&conn, &short, None).unwrap().unwrap().id,
        entry.id
    );
    assert_eq!(
        memory::get(&conn, &short.to_ascii_uppercase(), None)
            .unwrap()
            .unwrap()
            .id,
        entry.id
    );
    assert_eq!(
        memory::get(&conn, &entry.id, None).unwrap().unwrap().id,
        entry.id
    );

    for suffix in ["0000-4000-8000-000000000001", "0000-4000-8000-000000000002"] {
        conn.execute(
            "INSERT INTO memory_entry (id,scope,text,created_at,updated_at,kind,title)
             VALUES (?1,'user','dup',1,1,'experience','dup')",
            [format!("mem-abcdef12-{suffix}")],
        )
        .unwrap();
    }
    let ambiguous = memory::get(&conn, "abcdef12", None).unwrap_err();
    assert!(ambiguous.starts_with("MEMORY_SHORT_ID_AMBIGUOUS"));
    assert!(ambiguous.contains("mem-abcdef12-0000-4000-8000-000000000002"));
    assert!(memory::get(&conn, "00000000", None).unwrap().is_none());
}

#[test]
fn search_matches_title_filters_kind_and_returns_short_id() {
    let (_root, mut conn) = db();
    let experience = write(
        &mut conn,
        MemoryKind::Experience,
        Some("pasteboard 踩坑"),
        "先排版再移入",
    )
    .unwrap();
    write(&mut conn, MemoryKind::Deep, None, "pasteboard 必须先清空").unwrap();

    let all = memory::search(
        &mut conn,
        MemoryScope::User,
        None,
        "pasteboard",
        10,
        &[],
        None,
    )
    .unwrap();
    assert_eq!(all.len(), 2);
    let only_experience = memory::search(
        &mut conn,
        MemoryScope::User,
        None,
        "pasteboard",
        10,
        &[],
        Some(MemoryKind::Experience),
    )
    .unwrap();
    assert_eq!(only_experience.len(), 1);
    assert_eq!(only_experience[0].entry.id, experience.id);
    assert_eq!(
        only_experience[0].short_id,
        super::memory_kind::short_id(&experience.id)
    );
}
