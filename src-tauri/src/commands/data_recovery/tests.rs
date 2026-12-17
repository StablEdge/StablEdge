//! 数据找回：共享夹具 + 合并语义（新增 / 更新 / 跳过、附件只补缺、任务索引追加、Skill
//! 注册表本地设置沿用）。扫描 / 归属判定的用例在 `scan_tests.rs`，复用这里的夹具。

use super::merge::{
    copy_missing_tree, create_target_snapshot, merge_managed_tree, merge_source,
    restore_target_snapshot, TreeMergeCounts,
};
use super::merge_assets::skill_manifest_name;
use super::{recovery_domains, recovery_plan_hash, RecoveryDomain, RecoveryMergeOptions};
use crate::state::paths::{tenant_user_root, CONVERSATIONS, DEFAULT_TENANT_ID, SKILLS, TASKS};
use crate::state::AccountScopeToken;
use crate::storage::db::open_user_db;
use rusqlite::{params, Connection};
use std::path::Path;
use tempfile::tempdir;

pub(super) const CURRENT_HASH: &str = "aaaaaaaaaaaaaaaa";
pub(super) const SOURCE_HASH: &str = "bbbbbbbbbbbbbbbb";
/// 真实 segment 形状（`segType` + `content`），FTS 才会索引。
const SOURCE_ONE: &str = r#"[{"id":"u1","segType":"user","content":"find my old chats"}]"#;

fn insert_thread(conn: &Connection, id: &str, title: &str, updated_at: i64, content: &str) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_pinned, msg_count, \
         token_count, summary, workspace_uuid, is_hidden) \
         VALUES (?1, ?2, '{}', ?3, ?3, 0, 1, 0, NULL, NULL, 0)",
        params![id, title, updated_at],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO segment (id, thread_id, content_json, created_at) VALUES (?1, ?1, ?2, ?3)",
        params![id, content, updated_at.to_string()],
    )
    .unwrap();
}

fn segment_of(conn: &Connection, id: &str) -> Option<String> {
    crate::storage::db::thread_content::read(conn, id).unwrap()
}

pub(super) fn write(path: &Path, body: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, body).unwrap();
}

fn task_definition(id: &str, name: &str, updated_at: &str) -> String {
    format!(
        r#"{{"schemaVersion":1,"id":"{id}","name":"{name}","enabled":false,"schedule":null,
"workspace":null,"graph":{{"nodes":[],"edges":[]}},"createdAt":"{updated_at}","updatedAt":"{updated_at}"}}"#
    )
}

pub(super) struct Fixture {
    _dir: tempfile::TempDir,
    pub config_dir: std::path::PathBuf,
    pub current_root: std::path::PathBuf,
    pub source_root: std::path::PathBuf,
}

/// 目标：thread-2(更新时间 200) / thread-3(100) / 任务 task_b / skill existing。
/// 源：thread-1(新) / thread-2(150，比目标旧) / thread-3(300，比目标新) / 任务 task_a /
/// skill my-skill（注册表 enabled=0 + 自定义名）。
pub(super) fn fixture() -> Fixture {
    let dir = tempdir().unwrap();
    let config_dir = dir.path().to_path_buf();
    let current_root = tenant_user_root(&config_dir, DEFAULT_TENANT_ID, CURRENT_HASH);
    let source_root = tenant_user_root(&config_dir, DEFAULT_TENANT_ID, SOURCE_HASH);

    {
        let target = open_user_db(&current_root).unwrap();
        insert_thread(
            &target,
            "thread-2",
            "target two",
            200,
            r#"[{"t":"target-2"}]"#,
        );
        insert_thread(
            &target,
            "thread-3",
            "target three",
            100,
            r#"[{"t":"target-3"}]"#,
        );
    }
    write(
        &current_root.join(TASKS).join("index.json"),
        r#"[{"id":"task_b","name":"B","enabled":false,"schedule":null,"updatedAt":"2026-01-01T00:00:00Z"}]"#,
    );
    write(
        &current_root
            .join(TASKS)
            .join("task_b")
            .join("definition.json"),
        &task_definition("task_b", "B", "2026-01-01T00:00:00Z"),
    );
    write(
        &current_root
            .join(SKILLS)
            .join("user")
            .join("existing")
            .join("SKILL.md"),
        "---\nname: existing\n---\nkeep me\n",
    );

    {
        let source = open_user_db(&source_root).unwrap();
        insert_thread(&source, "thread-1", "source one", 50, SOURCE_ONE);
        insert_thread(
            &source,
            "thread-2",
            "source two",
            150,
            r#"[{"t":"source-2"}]"#,
        );
        insert_thread(
            &source,
            "thread-3",
            "source three",
            300,
            r#"[{"t":"source-3"}]"#,
        );
        source
            .execute(
                "INSERT INTO skill_registry (name, custom_name, enabled, source, source_path) \
                 VALUES ('my-skill', 'My Renamed Skill', 0, 'upload', ?1)",
                [source_root
                    .join(SKILLS)
                    .join("user")
                    .join("my-skill")
                    .to_string_lossy()
                    .into_owned()],
            )
            .unwrap();
    }
    write(
        &source_root
            .join(CONVERSATIONS)
            .join("thread-1")
            .join("in")
            .join("a.txt"),
        "attachment",
    );
    write(
        &source_root
            .join(SKILLS)
            .join("user")
            .join("my-skill")
            .join("SKILL.md"),
        "---\nname: my-skill\ndescription: d\n---\nbody\n",
    );
    write(
        &source_root
            .join(SKILLS)
            .join("user")
            .join("existing")
            .join("SKILL.md"),
        "---\nname: existing\n---\nSOURCE VERSION\n",
    );
    write(
        &source_root.join(TASKS).join("index.json"),
        r#"[{"id":"task_a","name":"A","enabled":false,"schedule":null,"updatedAt":"2026-02-02T00:00:00Z"}]"#,
    );
    write(
        &source_root
            .join(TASKS)
            .join("task_a")
            .join("definition.json"),
        &task_definition("task_a", "A", "2026-02-02T00:00:00Z"),
    );
    write(
        &source_root
            .join(TASKS)
            .join("task_a")
            .join("scripts")
            .join("n1.py"),
        "print(1)\n",
    );

    Fixture {
        _dir: dir,
        config_dir,
        current_root,
        source_root,
    }
}

#[test]
fn merge_conversations_adds_updates_and_skips_by_updated_at() {
    let fx = fixture();
    let report = merge_source(
        &fx.source_root,
        &fx.current_root,
        RecoveryMergeOptions {
            conversations: true,
            skills: false,
            tasks: false,
            comprehensive: false,
        },
    )
    .unwrap();
    assert_eq!(report.conversations.imported, 1, "{:?}", report.warnings);
    assert_eq!(report.conversations.updated, 0);
    assert_eq!(report.conversations.skipped, 0);
    assert_eq!(report.conversations.conflicted, 2);
    assert_eq!(report.conversations.failed, 0);

    let target = open_user_db(&fx.current_root).unwrap();
    assert_eq!(segment_of(&target, "thread-1").as_deref(), Some(SOURCE_ONE));
    // 同 ID 不同内容不静默覆盖，目标保持原样并报告冲突。
    assert_eq!(
        segment_of(&target, "thread-3").as_deref(),
        Some(r#"[{"t":"target-3"}]"#)
    );
    // 即使源更旧，同 ID 不同内容也明确报告冲突并保留目标。
    assert_eq!(
        segment_of(&target, "thread-2").as_deref(),
        Some(r#"[{"t":"target-2"}]"#)
    );
    let title: String = target
        .query_row(
            "SELECT title FROM thread WHERE id = 'thread-2'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(title, "target two");
    // FTS 已建索引。
    let indexed: i64 = target
        .query_row(
            "SELECT COUNT(*) FROM conversation_visible_fts WHERE thread_id = 'thread-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(indexed >= 1);
    // 附件补齐。
    assert_eq!(
        std::fs::read_to_string(
            fx.current_root
                .join(CONVERSATIONS)
                .join("thread-1")
                .join("in")
                .join("a.txt")
        )
        .unwrap(),
        "attachment"
    );
    // 源目录未被改动。
    let source = open_user_db(&fx.source_root).unwrap();
    assert_eq!(
        segment_of(&source, "thread-2").as_deref(),
        Some(r#"[{"t":"source-2"}]"#)
    );
    // 快照已清理。
    let snapshot_root = fx.current_root.join("cache").join("data_recovery");
    let leftovers = std::fs::read_dir(&snapshot_root)
        .map(|it| it.count())
        .unwrap_or(0);
    assert_eq!(leftovers, 0);
}

#[test]
fn merge_preserves_orphan_workspace_binding_for_explicit_recovery() {
    let fx = fixture();
    let source = open_user_db(&fx.source_root).unwrap();
    source
        .execute(
            "UPDATE thread SET workspace_uuid='missing-workspace' WHERE id='thread-1'",
            [],
        )
        .unwrap();
    drop(source);

    merge_source(
        &fx.source_root,
        &fx.current_root,
        RecoveryMergeOptions {
            conversations: true,
            skills: false,
            tasks: false,
            comprehensive: false,
        },
    )
    .unwrap();

    let target = open_user_db(&fx.current_root).unwrap();
    assert_eq!(
        target
            .query_row(
                "SELECT workspace_uuid FROM thread WHERE id='thread-1'",
                [],
                |row| row.get::<_, Option<String>>(0),
            )
            .unwrap()
            .as_deref(),
        Some("missing-workspace")
    );
    assert_eq!(
        target
            .query_row(
                "SELECT COUNT(*) FROM workspace_thread WHERE thread_id='thread-1'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
        0,
        "derived index must wait until the workspace is restored"
    );
}

#[test]
fn merge_is_idempotent() {
    let fx = fixture();
    let options = RecoveryMergeOptions {
        conversations: true,
        skills: true,
        tasks: true,
        comprehensive: false,
    };
    merge_source(&fx.source_root, &fx.current_root, options).unwrap();
    let second = merge_source(&fx.source_root, &fx.current_root, options).unwrap();
    assert_eq!(second.conversations.imported, 0);
    assert_eq!(second.conversations.updated, 0);
    assert_eq!(second.conversations.skipped, 1);
    assert_eq!(second.conversations.conflicted, 2);
    assert_eq!(second.skills.imported, 0);
    assert_eq!(second.skills.skipped, 1);
    assert_eq!(second.skills.conflicted, 1);
    assert_eq!(second.tasks.imported, 0);
    assert_eq!(second.tasks.skipped, 1);
}

#[test]
fn merge_skills_copies_missing_dirs_and_keeps_local_settings() {
    let fx = fixture();
    let report = merge_source(
        &fx.source_root,
        &fx.current_root,
        RecoveryMergeOptions {
            conversations: false,
            skills: true,
            tasks: false,
            comprehensive: false,
        },
    )
    .unwrap();
    assert_eq!(report.skills.imported, 1, "{:?}", report.warnings);
    assert_eq!(report.skills.skipped, 0);
    assert_eq!(report.skills.conflicted, 1);

    let user_skills = fx.current_root.join(SKILLS).join("user");
    assert!(user_skills.join("my-skill").join("SKILL.md").is_file());
    // 同名目录不覆盖：本机版本优先。
    assert_eq!(
        std::fs::read_to_string(user_skills.join("existing").join("SKILL.md")).unwrap(),
        "---\nname: existing\n---\nkeep me\n"
    );
    let target = open_user_db(&fx.current_root).unwrap();
    let (custom_name, enabled, source, source_path): (String, i64, String, String) = target
        .query_row(
            "SELECT custom_name, enabled, source, source_path FROM skill_registry WHERE name = 'my-skill'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(custom_name, "My Renamed Skill");
    assert_eq!(enabled, 0);
    assert_eq!(source, "upload");
    assert!(Path::new(&source_path).starts_with(&fx.current_root));
}

#[test]
fn merge_tasks_copies_dirs_and_prepends_index() {
    let fx = fixture();
    let report = merge_source(
        &fx.source_root,
        &fx.current_root,
        RecoveryMergeOptions {
            conversations: false,
            skills: false,
            tasks: true,
            comprehensive: false,
        },
    )
    .unwrap();
    assert_eq!(report.tasks.imported, 1, "{:?}", report.warnings);
    assert_eq!(report.tasks.failed, 0);

    let tasks = fx.current_root.join(TASKS);
    assert!(tasks.join("task_a").join("scripts").join("n1.py").is_file());
    let index: Vec<serde_json::Value> =
        serde_json::from_str(&std::fs::read_to_string(tasks.join("index.json")).unwrap()).unwrap();
    let ids: Vec<&str> = index.iter().map(|e| e["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["task_a", "task_b"]);
}

#[test]
fn copy_missing_tree_never_overwrites() {
    let dir = tempdir().unwrap();
    let from = dir.path().join("from");
    let to = dir.path().join("to");
    write(&from.join("keep.txt"), "source");
    write(&from.join("sub").join("new.txt"), "new");
    write(&to.join("keep.txt"), "target");
    let copied = copy_missing_tree(&from, &to).unwrap();
    assert_eq!(copied, 1);
    assert_eq!(
        std::fs::read_to_string(to.join("keep.txt")).unwrap(),
        "target"
    );
    assert_eq!(
        std::fs::read_to_string(to.join("sub").join("new.txt")).unwrap(),
        "new"
    );
}

#[test]
fn managed_tree_reports_equal_and_conflicting_files() {
    let dir = tempdir().unwrap();
    let from = dir.path().join("from");
    let to = dir.path().join("to");
    write(&from.join("same.txt"), "same");
    write(&from.join("different.txt"), "source");
    write(&from.join("new.txt"), "new");
    write(&to.join("same.txt"), "same");
    write(&to.join("different.txt"), "target");
    let mut counts = TreeMergeCounts::default();
    merge_managed_tree(&from, &to, &mut counts).unwrap();
    assert_eq!(counts.imported, 1);
    assert_eq!(counts.skipped, 1);
    assert_eq!(counts.conflicted, 1);
    assert_eq!(
        std::fs::read_to_string(to.join("different.txt")).unwrap(),
        "target"
    );
}

#[test]
fn target_snapshot_restores_database_and_managed_directory() {
    let root = tempdir().unwrap();
    let target = root.path().join("target");
    let snapshot = root.path().join("snapshot");
    std::fs::create_dir_all(&target).unwrap();
    let db = open_user_db(&target).unwrap();
    db.execute(
        "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at)
         VALUES ('before', 'C:/before', 'before', '1', '1')",
        [],
    )
    .unwrap();
    drop(db);
    write(&target.join(TASKS).join("before.txt"), "before");
    let inputs = vec![
        std::path::PathBuf::from(crate::storage::db::USER_DB_FILE),
        std::path::PathBuf::from(TASKS),
        std::path::PathBuf::from("outputs/new.txt"),
    ];
    create_target_snapshot(&target, &snapshot, &inputs).unwrap();

    let db = open_user_db(&target).unwrap();
    db.execute(
        "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at)
         VALUES ('after', 'C:/after', 'after', '1', '1')",
        [],
    )
    .unwrap();
    drop(db);
    write(&target.join(TASKS).join("after.txt"), "after");
    write(&target.join("outputs").join("new.txt"), "new output");
    restore_target_snapshot(&target, &snapshot, &inputs).unwrap();

    let db = open_user_db(&target).unwrap();
    let count: i64 = db
        .query_row("SELECT COUNT(*) FROM workspace", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1);
    assert!(target.join(TASKS).join("before.txt").is_file());
    assert!(!target.join(TASKS).join("after.txt").exists());
    assert!(!target.join("outputs").join("new.txt").exists());
}

#[test]
fn target_snapshot_captures_independent_database_wal_and_restores_it() {
    let root = tempdir().unwrap();
    let target = root.path().join("target");
    let snapshot = root.path().join("snapshot");
    std::fs::create_dir_all(&target).unwrap();
    let db_path = target.join("ui_prefs.db");
    let conn = rusqlite::Connection::open(&db_path).unwrap();
    conn.pragma_update(None, "journal_mode", "WAL").unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         CREATE TABLE preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta VALUES ('schema_version', '1');
         INSERT INTO preferences VALUES ('theme', 'dark');",
    )
    .unwrap();
    let inputs = vec![std::path::PathBuf::from("ui_prefs.db")];

    create_target_snapshot(&target, &snapshot, &inputs).unwrap();
    let snapshot_db = rusqlite::Connection::open(snapshot.join("ui_prefs.db")).unwrap();
    let value: String = snapshot_db
        .query_row(
            "SELECT value FROM preferences WHERE key='theme'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(value, "dark");
    drop(snapshot_db);

    conn.execute("UPDATE preferences SET value='light' WHERE key='theme'", [])
        .unwrap();
    drop(conn);
    restore_target_snapshot(&target, &snapshot, &inputs).unwrap();
    let restored = rusqlite::Connection::open(db_path).unwrap();
    let value: String = restored
        .query_row(
            "SELECT value FROM preferences WHERE key='theme'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(value, "dark");
}

#[test]
fn skill_manifest_name_reads_frontmatter_only() {
    let dir = tempdir().unwrap();
    let manifest = dir.path().join("SKILL.md");
    write(
        &manifest,
        "---\ndescription: x\nname: \"Quoted Name\"\n---\nname: body\n",
    );
    assert_eq!(
        skill_manifest_name(&manifest).as_deref(),
        Some("Quoted Name")
    );
    write(&manifest, "no frontmatter\nname: nope\n");
    assert_eq!(skill_manifest_name(&manifest), None);
}

#[test]
fn comprehensive_plan_is_scope_bound_and_dependency_ordered() {
    let options = RecoveryMergeOptions {
        conversations: true,
        skills: true,
        tasks: true,
        comprehensive: true,
    };
    let domains = recovery_domains(options);
    assert!(
        domains
            .iter()
            .position(|value| *value == RecoveryDomain::Workspace)
            < domains
                .iter()
                .position(|value| *value == RecoveryDomain::Conversations)
    );
    assert!(
        domains
            .iter()
            .position(|value| *value == RecoveryDomain::Conversations)
            < domains
                .iter()
                .position(|value| *value == RecoveryDomain::Bindings)
    );
    assert_eq!(domains.last(), Some(&RecoveryDomain::Finalize));

    let token = AccountScopeToken {
        auth_tenant_id: "tenant".to_owned(),
        principal_key: "principal".to_owned(),
        storage_tenant_key: "storage-tenant".to_owned(),
        storage_user_key: "storage-user".to_owned(),
        generation: 1,
    };
    let first = recovery_plan_hash("source-a", &token, options).unwrap();
    assert_ne!(
        first,
        recovery_plan_hash("source-b", &token, options).unwrap()
    );
    assert_ne!(
        first,
        recovery_plan_hash(
            "source-a",
            &AccountScopeToken {
                generation: 2,
                ..token
            },
            options,
        )
        .unwrap()
    );
}
