use super::*;
use crate::storage::db::constants::{WORKSPACE_KIND_COMPOSITE, WORKSPACE_KIND_SSH};
use crate::storage::db::{workspace_upsert, WorkspaceRow};
use crate::storage::workspace_ops::{
    delete_workspace_records, register_workspace, workspace_delete_plan,
};
use rusqlite::params;
use tempfile::{tempdir, TempDir};

struct Fixture {
    user_root: TempDir,
    project: TempDir,
    uuid: String,
    store: CicdStore,
}

fn fixture() -> Fixture {
    let user_root = tempdir().expect("user root");
    let project = tempdir().expect("project");
    std::fs::create_dir(project.path().join(".git")).expect("git dir");
    let uuid = register_workspace(user_root.path(), project.path().into(), Some("p".into()))
        .expect("register")
        .uuid;
    let store = CicdStore::new(user_root.path());
    Fixture {
        user_root,
        project,
        uuid,
        store,
    }
}

fn insert_thread(user_root: &Path, thread_id: &str, workspace_uuid: Option<&str>) {
    let conn = open_user_db(user_root).expect("db");
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden, workspace_uuid) \
         VALUES (?1, 'T', '{}', '1', 1, 0, ?2)",
        params![thread_id, workspace_uuid],
    )
    .expect("insert thread");
    // 悬空绑定（项目已删）只写 thread 列：workspace_thread 有外键约束。
    let exists =
        workspace_uuid.is_some_and(|uuid| workspace_get(&conn, uuid).ok().flatten().is_some());
    if let (Some(uuid), true) = (workspace_uuid, exists) {
        conn.execute(
            "INSERT OR IGNORE INTO workspace_thread (workspace_uuid, thread_id) VALUES (?1, ?2)",
            params![uuid, thread_id],
        )
        .expect("bind thread");
    }
}

fn insert_workspace(user_root: &Path, kind: &str, path: &Path) -> String {
    let conn = open_user_db(user_root).expect("db");
    let uuid = uuid::Uuid::new_v4().to_string();
    workspace_upsert(
        &conn,
        &WorkspaceRow {
            uuid: uuid.clone(),
            path: path.into(),
            name: kind.into(),
            created_at: "1".into(),
            last_opened_at: "1".into(),
            is_pinned: false,
            kind: kind.into(),
            ssh_profile_id: (kind == WORKSPACE_KIND_SSH).then(|| "profile".to_string()),
            sort_order: None,
            archived_at: None,
        },
    )
    .expect("upsert");
    uuid
}

fn bind_code(f: &Fixture, thread_id: &str, repo: &Path) -> &'static str {
    bind(&f.store, f.user_root.path(), thread_id, repo, 1)
        .expect_err("should reject")
        .code
}

#[test]
fn bind_records_conversation_and_lists_it() {
    let f = fixture();
    insert_thread(f.user_root.path(), "t1", Some(&f.uuid));
    let record = bind(&f.store, f.user_root.path(), "t1", f.project.path(), 42).expect("bind");
    assert_eq!(record.workspace_uuid, f.uuid);
    assert_eq!(record.created_at, 42);
    assert!(!record.token_grant);
    assert!(!record.repo_root.starts_with(r"\\?\"));
    assert_eq!(f.store.conversations().expect("list"), vec![record]);
}

#[test]
fn bind_accepts_nested_repo_inside_project() {
    let f = fixture();
    let nested = f.project.path().join("sub");
    std::fs::create_dir_all(nested.join(".git")).expect("nested git");
    insert_thread(f.user_root.path(), "t1", Some(&f.uuid));
    let record = bind(&f.store, f.user_root.path(), "t1", &nested, 1).expect("bind");
    assert!(record.repo_root.ends_with("sub"));
}

#[test]
fn candidates_list_project_root_then_nested_repos() {
    let f = fixture();
    std::fs::create_dir_all(f.project.path().join("api").join(".git")).expect("api");
    std::fs::create_dir_all(f.project.path().join("node_modules/x/.git")).expect("skipped");
    let list = repo_candidates(f.user_root.path(), &f.uuid).expect("candidates");
    assert_eq!(list.len(), 2);
    assert_eq!(list[0], plain_path(f.project.path()));
    assert!(list[1].ends_with("api"));
    assert!(list.iter().all(|root| !root.starts_with(r"\\?\")));
}

#[test]
fn candidates_for_plain_folder_with_many_repos() {
    let user_root = tempdir().expect("user root");
    let project = tempdir().expect("project");
    for name in ["a", "b", "nested/c"] {
        std::fs::create_dir_all(project.path().join(name).join(".git")).expect("repo");
    }
    std::fs::create_dir(project.path().join("docs")).expect("plain");
    let uuid = register_workspace(user_root.path(), project.path().into(), None)
        .expect("register")
        .uuid;
    let mut names: Vec<String> = repo_candidates(user_root.path(), &uuid)
        .expect("candidates")
        .iter()
        .map(|root| root.replace('\\', "/"))
        .map(|root| root.rsplit('/').next().unwrap_or_default().to_string())
        .collect();
    names.sort();
    assert_eq!(names, vec!["a", "b", "c"]);
}

#[test]
fn candidates_reject_remote_and_missing_projects() {
    let f = fixture();
    let ssh = insert_workspace(f.user_root.path(), WORKSPACE_KIND_SSH, Path::new("/srv/p"));
    for uuid in [ssh.as_str(), "gone"] {
        let err = repo_candidates(f.user_root.path(), uuid).expect_err("reject");
        assert_eq!(err.code, codes::THREAD_NOT_LOCAL);
    }
}

#[test]
fn bind_rejects_missing_and_global_threads() {
    let f = fixture();
    assert_eq!(
        bind_code(&f, "missing", f.project.path()),
        codes::THREAD_NOT_FOUND
    );
    assert_eq!(
        bind_code(&f, "  ", f.project.path()),
        codes::THREAD_NOT_FOUND
    );
    insert_thread(f.user_root.path(), "global", None);
    assert_eq!(
        bind_code(&f, "global", f.project.path()),
        codes::THREAD_NOT_LOCAL
    );
}

#[test]
fn bind_rejects_ssh_composite_and_deleted_projects() {
    let f = fixture();
    let ssh = insert_workspace(f.user_root.path(), WORKSPACE_KIND_SSH, Path::new("/srv/p"));
    let composite = insert_workspace(
        f.user_root.path(),
        WORKSPACE_KIND_COMPOSITE,
        f.project.path(),
    );
    insert_thread(f.user_root.path(), "ssh", Some(&ssh));
    insert_thread(f.user_root.path(), "group", Some(&composite));
    insert_thread(f.user_root.path(), "dangling", Some("gone-uuid"));
    for thread in ["ssh", "group", "dangling"] {
        assert_eq!(
            bind_code(&f, thread, f.project.path()),
            codes::THREAD_NOT_LOCAL
        );
    }
}

#[test]
fn bind_rejects_repo_outside_project_or_missing() {
    let f = fixture();
    let outside = tempdir().expect("outside");
    std::fs::create_dir(outside.path().join(".git")).expect("git");
    insert_thread(f.user_root.path(), "t1", Some(&f.uuid));
    assert_eq!(
        bind_code(&f, "t1", outside.path()),
        codes::REPO_OUTSIDE_PROJECT
    );
    assert_eq!(
        bind_code(&f, "t1", &f.project.path().join("nope")),
        codes::REPO_OUTSIDE_PROJECT
    );
}

#[test]
fn bind_rejects_non_repo_directory() {
    let f = fixture();
    let plain = f.project.path().join("docs");
    std::fs::create_dir(&plain).expect("plain dir");
    insert_thread(f.user_root.path(), "t1", Some(&f.uuid));
    assert_eq!(bind_code(&f, "t1", &plain), codes::NOT_A_REPO);
    assert!(f.store.conversations().expect("list").is_empty());
}

#[test]
fn bind_rejects_rebinding() {
    let f = fixture();
    insert_thread(f.user_root.path(), "t1", Some(&f.uuid));
    bind(&f.store, f.user_root.path(), "t1", f.project.path(), 1).expect("bind");
    assert_eq!(bind_code(&f, "t1", f.project.path()), codes::ALREADY_BOUND);
    assert_eq!(f.store.conversations().expect("list").len(), 1);
}

#[test]
fn forget_removes_thread_and_workspace_bindings() {
    let f = fixture();
    let other = tempdir().expect("other");
    std::fs::create_dir(other.path().join(".git")).expect("git");
    let other_uuid = register_workspace(f.user_root.path(), other.path().into(), None)
        .expect("register")
        .uuid;
    insert_thread(f.user_root.path(), "a", Some(&f.uuid));
    insert_thread(f.user_root.path(), "b", Some(&f.uuid));
    insert_thread(f.user_root.path(), "c", Some(&other_uuid));
    for (thread, root) in [
        ("a", f.project.path()),
        ("b", f.project.path()),
        ("c", other.path()),
    ] {
        bind(&f.store, f.user_root.path(), thread, root, 1).expect("bind");
    }

    f.store
        .forget_conversations(&["a".to_string()])
        .expect("forget thread");
    let left: Vec<String> = f
        .store
        .conversations()
        .expect("list")
        .into_iter()
        .map(|item| item.thread_id)
        .collect();
    assert_eq!(left, vec!["b", "c"]);

    f.store
        .forget_workspace_conversations(&f.uuid)
        .expect("forget workspace");
    let left = f.store.conversations().expect("list");
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].thread_id, "c");
}

#[test]
fn forget_without_bindings_does_not_create_file() {
    let f = fixture();
    f.store
        .forget_conversations(&["x".to_string()])
        .expect("forget");
    f.store.forget_workspace_conversations("u").expect("forget");
    assert!(!f.store.dir.join(c::CONVERSATIONS_FILE).exists());
}

#[test]
fn workspace_delete_flow_leaves_no_stale_binding() {
    let f = fixture();
    insert_thread(f.user_root.path(), "t1", Some(&f.uuid));
    bind(&f.store, f.user_root.path(), "t1", f.project.path(), 1).expect("bind");
    let plan = workspace_delete_plan(f.user_root.path(), &f.uuid)
        .expect("plan")
        .expect("exists");
    delete_workspace_records(f.user_root.path(), &f.uuid).expect("delete");
    f.store
        .forget_conversations(&plan.thread_ids)
        .expect("forget threads");
    f.store
        .forget_workspace_conversations(&f.uuid)
        .expect("forget workspace");
    assert!(f.store.conversations().expect("list").is_empty());
}
