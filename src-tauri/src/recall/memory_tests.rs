use super::generated_memory_contract::{MemoryKind, MemoryScope, MemorySource};
use super::memory;

#[test]
fn structured_memory_is_workspace_confined_and_fts_stays_transactional() {
    let root = tempfile::tempdir().expect("user root");
    let mut conn = crate::storage::db::open_user_db(root.path()).expect("user db");
    let entry = memory::append(
        &mut conn,
        MemoryScope::Project,
        Some("workspace-a"),
        "The desktop uses Tauri 2",
        &["architecture".to_string()],
        MemorySource::Agent,
        Some("thread-1"),
    )
    .expect("append");

    assert!(memory::get(&conn, &entry.id, Some("workspace-b"))
        .expect("get other workspace")
        .is_none());
    let hits = memory::search(
        &mut conn,
        MemoryScope::Project,
        Some("workspace-a"),
        "Tauri",
        10,
        &["architecture".to_string()],
        None,
    )
    .expect("search");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].entry.id, entry.id);

    let updated = memory::update(
        &mut conn,
        &entry.id,
        Some("workspace-a"),
        "The desktop uses Rust",
        &["architecture".to_string()],
    )
    .expect("update")
    .expect("visible entry");
    assert_eq!(updated.text, "The desktop uses Rust");
    assert_eq!(
        updated.title, "The desktop uses Tauri 2",
        "editing the body keeps the experience title"
    );
    let by_old_word = memory::search(
        &mut conn,
        MemoryScope::Project,
        Some("workspace-a"),
        "Tauri",
        10,
        &[],
        None,
    )
    .expect("old search");
    assert_eq!(
        by_old_word.len(),
        1,
        "old FTS row must be replaced, not kept"
    );
    assert_eq!(by_old_word[0].entry.text, "The desktop uses Rust");
    assert_eq!(
        memory::search(
            &mut conn,
            MemoryScope::Project,
            Some("workspace-a"),
            "Rust",
            10,
            &[],
            None,
        )
        .expect("new search")
        .len(),
        1
    );

    assert!(memory::forget(&mut conn, &entry.id, Some("workspace-a")).expect("forget"));
    assert!(memory::search(
        &mut conn,
        MemoryScope::Project,
        Some("workspace-a"),
        "Rust",
        10,
        &[],
        None,
    )
    .expect("search deleted")
    .is_empty());
}

#[test]
fn mixed_language_search_uses_ranked_and_substring_fallback_without_duplicates() {
    let root = tempfile::tempdir().expect("user root");
    let mut conn = crate::storage::db::open_user_db(root.path()).expect("user db");
    let target = memory::append(
        &mut conn,
        MemoryScope::User,
        None,
        "rule_proposal denial audit 相关：审批拒绝后需排查内部回执",
        &["排错经验".to_string()],
        MemorySource::Agent,
        None,
    )
    .unwrap();
    memory::append(
        &mut conn,
        MemoryScope::User,
        None,
        "rule_proposal 的普通使用说明",
        &["documentation".to_string()],
        MemorySource::Agent,
        None,
    )
    .unwrap();

    let mixed = memory::search(
        &mut conn,
        MemoryScope::User,
        None,
        "rule_proposal denial audit 排查",
        10,
        &[],
        None,
    )
    .unwrap();
    assert_eq!(mixed.first().map(|hit| &hit.entry.id), Some(&target.id));
    assert_eq!(
        mixed.iter().filter(|hit| hit.entry.id == target.id).count(),
        1
    );
    assert_eq!(
        memory::search(
            &mut conn,
            MemoryScope::User,
            None,
            "排查",
            10,
            &["排错经验".to_string()],
            None,
        )
        .unwrap()
        .len(),
        1
    );
    assert!(memory::search(
        &mut conn,
        MemoryScope::User,
        None,
        "排查",
        10,
        &["documentation".to_string()],
        None,
    )
    .unwrap()
    .is_empty());
    for query in ["%", "_", "\"", "rule_proposal 100%"] {
        memory::search(&mut conn, MemoryScope::User, None, query, 10, &[], None)
            .unwrap_or_else(|error| panic!("special query {query:?} must be safe: {error}"));
    }
}

#[test]
fn project_scope_requires_host_resolved_workspace() {
    let root = tempfile::tempdir().expect("user root");
    let mut conn = crate::storage::db::open_user_db(root.path()).expect("user db");
    let error = memory::append(
        &mut conn,
        MemoryScope::Project,
        None,
        "must not escape",
        &[],
        MemorySource::Agent,
        None,
    )
    .expect_err("workspace required");
    assert!(error.starts_with("MEMORY_PROJECT_REQUIRED"));
}

#[test]
fn revisions_soft_delete_and_audit_stay_consistent() {
    let root = tempfile::tempdir().expect("user root");
    let mut conn = crate::storage::db::open_user_db(root.path()).expect("user db");
    let entry = memory::append(
        &mut conn,
        MemoryScope::User,
        None,
        "first version",
        &["one".to_string()],
        MemorySource::User,
        None,
    )
    .unwrap();

    let updated =
        memory::update_if_revision(&mut conn, &entry.id, None, 1, "second version", &[]).unwrap();
    assert!(matches!(
        updated,
        memory::MutationResult::Applied { revision: 2, .. }
    ));
    assert!(matches!(
        memory::update_if_revision(&mut conn, &entry.id, None, 1, "stale", &[]).unwrap(),
        memory::MutationResult::Conflict { actual_revision: 2 }
    ));
    assert!(matches!(
        memory::forget_if_revision(&mut conn, &entry.id, None, 2).unwrap(),
        memory::MutationResult::Applied { revision: 3, .. }
    ));
    assert!(memory::get(&conn, &entry.id, None).unwrap().is_none());
    assert!(
        memory::search(&mut conn, MemoryScope::User, None, "second", 10, &[], None)
            .unwrap()
            .is_empty()
    );

    let persisted: (i64, bool) = conn
        .query_row(
            "SELECT revision, deleted_at IS NOT NULL FROM memory_entry WHERE id=?1",
            [&entry.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(persisted, (3, true), "forget must retain the main row");
    let revision_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_entry_revision WHERE entry_id=?1",
            [&entry.id],
            |row| row.get(0),
        )
        .unwrap();
    let audit_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_entry_audit WHERE entry_id=?1",
            [&entry.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!((revision_count, audit_count), (3, 3));
    let audit_has_text: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM pragma_table_info('memory_entry_audit') WHERE name='text'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!audit_has_text, "audit table must not retain memory bodies");
}

#[test]
fn concurrent_revision_cas_allows_only_one_writer() {
    use std::sync::{Arc, Barrier};

    let root = tempfile::tempdir().expect("user root");
    let mut conn = crate::storage::db::open_user_db(root.path()).expect("user db");
    let entry = memory::append(
        &mut conn,
        MemoryScope::User,
        None,
        "base",
        &[],
        MemorySource::User,
        None,
    )
    .unwrap();
    drop(conn);

    let barrier = Arc::new(Barrier::new(2));
    let results = std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for text in ["writer-a", "writer-b"] {
            let root = root.path().to_path_buf();
            let id = entry.id.clone();
            let barrier = barrier.clone();
            handles.push(scope.spawn(move || {
                let mut conn = crate::storage::db::open_user_db(&root).unwrap();
                barrier.wait();
                memory::update_if_revision(&mut conn, &id, None, 1, text, &[]).unwrap()
            }));
        }
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert_eq!(
        results
            .iter()
            .filter(|result| matches!(result, memory::MutationResult::Applied { .. }))
            .count(),
        1
    );
    assert_eq!(
        results
            .iter()
            .filter(|result| matches!(result, memory::MutationResult::Conflict { .. }))
            .count(),
        1
    );
}

#[test]
fn approved_append_receipt_is_consumed_atomically_once() {
    let root = tempfile::tempdir().expect("user root");
    let mut conn = crate::storage::db::open_user_db(root.path()).expect("user db");
    let audit = memory::MemoryAuditContext {
        approval_receipt_id: "approval-once",
        decision_source: "user",
        parent_thread_id: "thread-1",
        tool_call_id: "call-1",
    };

    let draft = memory::MemoryDraft {
        kind: MemoryKind::Experience,
        title: Some("once"),
        text: "approved once",
        tags: &[],
    };
    memory::append_approved(
        &mut conn,
        MemoryScope::User,
        None,
        draft,
        MemorySource::Agent,
        None,
        audit,
    )
    .expect("first use");
    assert!(
        memory::append_approved(
            &mut conn,
            MemoryScope::User,
            None,
            draft,
            MemorySource::Agent,
            None,
            audit,
        )
        .is_err(),
        "a single-call receipt must not be replayable"
    );

    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_entry WHERE text='approved once'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 1, "failed replay must roll back the inserted entry");
}
