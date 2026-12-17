use super::generated_memory_contract::{MemoryKind, MemoryScope, MemorySource};
use super::memory::{self, MemoryChange, MutationResult};
use super::memory_admin::{
    self, MemoryAdminEntry, MemoryDeepUsage, MemoryListFilter, SETTINGS_DECISION_SOURCE,
};
use rusqlite::Connection;

fn db() -> (tempfile::TempDir, Connection) {
    let root = tempfile::tempdir().expect("user root");
    let conn = crate::storage::db::open_user_db(root.path()).expect("user db");
    (root, conn)
}

fn seed(conn: &mut Connection) {
    for (scope, workspace, text, tag) in [
        (MemoryScope::User, None, "prefers concise answers", "style"),
        (MemoryScope::Project, Some("ws-a"), "uses Tauri 2", "arch"),
        (
            MemoryScope::Project,
            Some("ws-a"),
            "tests run with vitest",
            "test",
        ),
        (
            MemoryScope::Project,
            Some("ws-b"),
            "deploys with 100% canary",
            "ops",
        ),
    ] {
        memory::append(
            conn,
            scope,
            workspace,
            text,
            &[tag.to_string()],
            MemorySource::Agent,
            None,
        )
        .expect("seed");
    }
}

fn filter() -> MemoryListFilter {
    MemoryListFilter::default()
}

#[test]
fn list_filters_by_scope_workspace_keyword_and_tag() {
    let (_root, mut conn) = db();
    seed(&mut conn);

    let all = memory_admin::list(&conn, &filter()).unwrap();
    assert_eq!(all.total, 4);
    assert_eq!(all.tags, vec!["arch", "ops", "style", "test"]);
    assert!(all.items.iter().all(|item| item.revision == 1));

    let user = memory_admin::list(
        &conn,
        &MemoryListFilter {
            scope: Some(MemoryScope::User),
            ..filter()
        },
    )
    .unwrap();
    assert_eq!(user.total, 1);

    let ws_a = memory_admin::list(
        &conn,
        &MemoryListFilter {
            scope: Some(MemoryScope::Project),
            workspace_uuid: Some("ws-a".into()),
            ..filter()
        },
    )
    .unwrap();
    assert_eq!(ws_a.total, 2);

    let keyword = memory_admin::list(
        &conn,
        &MemoryListFilter {
            keyword: Some("TAURI".into()),
            ..filter()
        },
    )
    .unwrap();
    assert_eq!(keyword.items[0].entry.text, "uses Tauri 2");

    let percent = memory_admin::list(
        &conn,
        &MemoryListFilter {
            keyword: Some("100%".into()),
            ..filter()
        },
    )
    .unwrap();
    assert_eq!(percent.total, 1, "LIKE wildcards in keywords are literal");

    let tagged = memory_admin::list(
        &conn,
        &MemoryListFilter {
            tag: Some("test".into()),
            ..filter()
        },
    )
    .unwrap();
    assert_eq!(tagged.total, 1);
    assert_eq!(tagged.items[0].entry.text, "tests run with vitest");
}

#[test]
fn list_pages_by_offset_and_keeps_total() {
    let (_root, mut conn) = db();
    seed(&mut conn);
    let page = memory_admin::list(
        &conn,
        &MemoryListFilter {
            offset: 1,
            limit: 2,
            ..filter()
        },
    )
    .unwrap();
    assert_eq!(page.total, 4);
    assert_eq!(page.items.len(), 2);
}

#[test]
fn settings_mutations_record_audit_source_and_detect_conflicts() {
    let (_root, mut conn) = db();
    let created = memory_admin::create(
        &mut conn,
        MemoryScope::Project,
        Some("ws-a"),
        MemoryKind::Experience,
        None,
        "  first  ",
        &["Tag".to_string()],
    )
    .unwrap();
    assert_eq!(created.entry.text, "first");
    assert_eq!(created.entry.title, "first");
    assert_eq!(created.entry.tags, vec!["tag"]);
    assert_eq!(created.entry.source, MemorySource::User);

    let updated = memory_admin::update(
        &mut conn,
        &created.entry.id,
        Some("ws-a"),
        1,
        text("second"),
    )
    .unwrap();
    assert!(matches!(
        updated,
        MutationResult::Applied { revision: 2, .. }
    ));

    let stale =
        memory_admin::update(&mut conn, &created.entry.id, Some("ws-a"), 1, text("third")).unwrap();
    assert_eq!(stale, MutationResult::Conflict { actual_revision: 2 });

    let stale_delete = memory_admin::delete(&mut conn, &created.entry.id, Some("ws-a"), 1).unwrap();
    assert_eq!(
        stale_delete,
        MutationResult::Conflict { actual_revision: 2 }
    );
    let deleted = memory_admin::delete(&mut conn, &created.entry.id, Some("ws-a"), 2).unwrap();
    assert!(matches!(
        deleted,
        MutationResult::Applied { revision: 3, .. }
    ));
    assert_eq!(memory_admin::list(&conn, &filter()).unwrap().total, 0);

    let sources: Vec<(String, String)> = conn
        .prepare("SELECT action, decision_source FROM memory_entry_audit ORDER BY audit_id")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(
        sources,
        vec![
            ("append".to_string(), SETTINGS_DECISION_SOURCE.to_string()),
            ("update".to_string(), SETTINGS_DECISION_SOURCE.to_string()),
            ("forget".to_string(), SETTINGS_DECISION_SOURCE.to_string()),
        ]
    );
}

#[test]
fn project_entry_is_not_reachable_through_another_workspace() {
    let (_root, mut conn) = db();
    let created = experience(&mut conn, MemoryScope::Project, Some("ws-a"), "x");
    let wrong = memory_admin::delete(&mut conn, &created.entry.id, Some("ws-b"), 1).unwrap();
    assert_eq!(wrong, MutationResult::NotFound);
}

const NO_TAGS: &[String] = &[];

fn text(value: &str) -> MemoryChange<'_> {
    MemoryChange {
        kind: None,
        title: None,
        text: value,
        tags: NO_TAGS,
    }
}

fn experience(
    conn: &mut Connection,
    scope: MemoryScope,
    workspace: Option<&str>,
    body: &str,
) -> MemoryAdminEntry {
    memory_admin::create(
        conn,
        scope,
        workspace,
        MemoryKind::Experience,
        None,
        body,
        &[],
    )
    .unwrap()
}

fn deep(
    conn: &mut Connection,
    scope: MemoryScope,
    workspace: Option<&str>,
    body: &str,
) -> Result<MemoryAdminEntry, String> {
    memory_admin::create(
        conn,
        scope,
        workspace,
        MemoryKind::Deep,
        Some("ignored"),
        body,
        &[],
    )
}

#[test]
fn create_keeps_given_title_and_drops_title_for_deep() {
    let (_root, mut conn) = db();
    let titled = memory_admin::create(
        &mut conn,
        MemoryScope::User,
        None,
        MemoryKind::Experience,
        Some("  发布流程  "),
        "先打 tag 再推送",
        &[],
    )
    .unwrap();
    assert_eq!(titled.entry.title, "发布流程");
    let fact = deep(&mut conn, MemoryScope::User, None, "回复用简体中文").unwrap();
    assert_eq!(fact.entry.kind, MemoryKind::Deep);
    assert_eq!(fact.entry.title, "");
    let too_long = deep(&mut conn, MemoryScope::User, None, &"字".repeat(201)).unwrap_err();
    assert!(too_long.starts_with("MEMORY_DEEP_TOO_LONG"));
}

#[test]
fn list_reports_deep_usage_per_scope() {
    let (_root, mut conn) = db();
    deep(&mut conn, MemoryScope::User, None, "一二三").unwrap();
    deep(&mut conn, MemoryScope::User, None, "四五").unwrap();
    deep(&mut conn, MemoryScope::Project, Some("ws-a"), "abcd").unwrap();
    experience(&mut conn, MemoryScope::Project, Some("ws-b"), "not counted");

    let page = memory_admin::list(
        &conn,
        &MemoryListFilter {
            scope: Some(MemoryScope::Project),
            workspace_uuid: Some("ws-b".into()),
            ..filter()
        },
    )
    .unwrap();
    assert_eq!(page.total, 1, "usage ignores the list filter");
    assert_eq!(
        page.deep_usage,
        vec![
            MemoryDeepUsage {
                scope: MemoryScope::Project,
                workspace_uuid: Some("ws-a".into()),
                entries: 1,
                chars: 4,
            },
            MemoryDeepUsage {
                scope: MemoryScope::User,
                workspace_uuid: None,
                entries: 2,
                chars: 5,
            },
        ]
    );
}

#[test]
fn list_puts_deep_memory_before_newer_experience() {
    let (_root, mut conn) = db();
    let old_deep = deep(&mut conn, MemoryScope::User, None, "回复用简体中文").unwrap();
    for index in 0..3 {
        experience(&mut conn, MemoryScope::User, None, &format!("经验 {index}"));
    }

    let page = memory_admin::list(
        &conn,
        &MemoryListFilter {
            limit: 1,
            ..filter()
        },
    )
    .unwrap();
    assert_eq!(page.total, 4);
    assert_eq!(page.items[0].entry.id, old_deep.entry.id);
}

#[test]
fn settings_promote_and_demote_follow_kind_rules() {
    let (_root, mut conn) = db();
    let created = experience(&mut conn, MemoryScope::User, None, "回复用简体中文");
    let promoted = memory_admin::update(
        &mut conn,
        &created.entry.id,
        None,
        1,
        MemoryChange {
            kind: Some(MemoryKind::Deep),
            ..text("回复用简体中文")
        },
    )
    .unwrap();
    let MutationResult::Applied { value, revision } = promoted else {
        panic!("promote applied");
    };
    assert_eq!(
        (value.kind, value.title.as_str(), revision),
        (MemoryKind::Deep, "", 2)
    );

    let untitled = memory_admin::update(
        &mut conn,
        &created.entry.id,
        None,
        2,
        MemoryChange {
            kind: Some(MemoryKind::Experience),
            ..text("回复用简体中文")
        },
    )
    .unwrap_err();
    assert!(untitled.starts_with("MEMORY_TITLE_REQUIRED"));

    let demoted = memory_admin::update(
        &mut conn,
        &created.entry.id,
        None,
        2,
        MemoryChange {
            kind: Some(MemoryKind::Experience),
            title: Some("语言偏好"),
            ..text("回复用简体中文")
        },
    )
    .unwrap();
    assert!(matches!(
        demoted,
        MutationResult::Applied { ref value, revision: 3 } if value.title == "语言偏好"
    ));

    let actions: Vec<String> = conn
        .prepare("SELECT action FROM memory_entry_audit ORDER BY audit_id")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(actions, vec!["append", "promote", "demote"]);
}

#[test]
fn settings_title_edit_keeps_experience_kind() {
    let (_root, mut conn) = db();
    let created = experience(&mut conn, MemoryScope::User, None, "第一行\n正文");
    let renamed = memory_admin::update(
        &mut conn,
        &created.entry.id,
        None,
        1,
        MemoryChange {
            title: Some("新标题"),
            ..text("第一行\n正文")
        },
    )
    .unwrap();
    assert!(matches!(
        renamed,
        MutationResult::Applied { ref value, .. }
            if value.title == "新标题" && value.kind == MemoryKind::Experience
    ));
}
