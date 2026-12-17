use super::*;
use crate::storage::db::{
    runtime_set, workspace_upsert, WorkspaceRow, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID,
};
use crate::storage::workspace_composite::{create_composite, CompositeMemberSpec};
use crate::storage::workspace_ops::register_workspace;
use rusqlite::params;
use tempfile::tempdir;

fn insert_thread(user_root: &Path, thread_id: &str, workspace_uuid: Option<&str>) {
    let conn = open_user_db(user_root).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden, workspace_uuid) \
         VALUES (?1, 'T', '{}', '1', 1, 0, ?2)",
        params![thread_id, workspace_uuid],
    )
    .unwrap();
}

fn insert_ssh_workspace(user_root: &Path, name: &str, root: &str) -> String {
    let conn = open_user_db(user_root).unwrap();
    let uuid = uuid::Uuid::new_v4().to_string();
    workspace_upsert(
        &conn,
        &WorkspaceRow {
            uuid: uuid.clone(),
            path: root.into(),
            name: name.into(),
            created_at: "1".into(),
            last_opened_at: "1".into(),
            is_pinned: false,
            kind: WORKSPACE_KIND_SSH.into(),
            ssh_profile_id: Some(format!("profile-{name}")),
            sort_order: None,
            archived_at: None,
        },
    )
    .unwrap();
    uuid
}

/// 并行对话各自解析到自己绑定的项目根，互不串台（D6 核心回归）。
#[test]
fn parallel_threads_resolve_to_their_own_roots() {
    let user_root = tempdir().unwrap();
    let a = tempdir().unwrap();
    let b = tempdir().unwrap();
    let ua = register_workspace(user_root.path(), a.path().into(), Some("pa".into()))
        .unwrap()
        .uuid;
    let ub = register_workspace(user_root.path(), b.path().into(), Some("pb".into()))
        .unwrap()
        .uuid;
    insert_thread(user_root.path(), "ta", Some(&ua));
    insert_thread(user_root.path(), "tb", Some(&ub));
    insert_thread(user_root.path(), "tg", None);
    let resolver = ThreadScopeResolver::new(user_root.path());
    match &*resolver.resolve("ta") {
        ThreadScope::Local { root } => assert_eq!(root, a.path()),
        other => panic!("expected Local, got {other:?}"),
    }
    match &*resolver.resolve("tb") {
        ThreadScope::Local { root } => assert_eq!(root, b.path()),
        other => panic!("expected Local, got {other:?}"),
    }
    assert!(matches!(&*resolver.resolve("tg"), ThreadScope::Global));
    // 不存在的 thread → Unknown（回落现状），且不缓存。
    assert!(matches!(&*resolver.resolve("nope"), ThreadScope::Unknown));
    insert_thread(user_root.path(), "nope", Some(&ua));
    assert!(matches!(
        &*resolver.resolve("nope"),
        ThreadScope::Local { .. }
    ));
    assert_eq!(
        resolver.project_memory_scope("ta"),
        ProjectMemoryScope::Project {
            workspace_uuid: ua.clone()
        }
    );
    assert_eq!(
        resolver.project_memory_scope("tb"),
        ProjectMemoryScope::Project { workspace_uuid: ub }
    );
    assert_eq!(
        resolver.project_memory_scope("tg"),
        ProjectMemoryScope::Global
    );
    assert_eq!(
        resolver.project_memory_scope("missing"),
        ProjectMemoryScope::Unknown
    );
    assert_eq!(
        resolver.project_memory_scope(""),
        ProjectMemoryScope::Unknown
    );
    assert!(matches!(
        &*resolver.resolve(" ta "),
        ThreadScope::Local { root } if root == a.path()
    ));
    assert_eq!(
        resolver.project_memory_scope(" ta "),
        ProjectMemoryScope::Project { workspace_uuid: ua }
    );
}

/// composite 对话按 position 解析出全体平级成员根。
#[test]
fn composite_thread_resolves_ordered_peer_members() {
    let user_root = tempdir().unwrap();
    let a = tempdir().unwrap();
    let b = tempdir().unwrap();
    let ua = register_workspace(user_root.path(), a.path().into(), Some("front".into()))
        .unwrap()
        .uuid;
    let ub = register_workspace(user_root.path(), b.path().into(), Some("back".into()))
        .unwrap()
        .uuid;
    let group = create_composite(
        user_root.path(),
        "联调",
        vec![
            CompositeMemberSpec {
                workspace_uuid: ua,
                name: None,
                role_description: "Web 前端".into(),
            },
            CompositeMemberSpec {
                workspace_uuid: ub,
                name: Some("Backend".into()),
                role_description: "订单微服务".into(),
            },
        ],
    )
    .unwrap();
    insert_thread(user_root.path(), "tc", Some(&group.uuid));

    let resolver = ThreadScopeResolver::new(user_root.path());
    let scope = resolver.resolve("tc");
    assert_eq!(scope.default_local_root(), Some(a.path()));
    let roots = scope.local_roots();
    assert_eq!(roots.len(), 2);
    assert!(roots.contains(&a.path().to_path_buf()));
    assert!(roots.contains(&b.path().to_path_buf()));
    // 别名大小写不敏感。
    assert!(scope.member_by_name("backend").is_some());
    assert!(scope.member_by_name("missing").is_none());
    assert_eq!(
        resolver.project_memory_scope("tc"),
        ProjectMemoryScope::Project {
            workspace_uuid: group.uuid
        }
    );
}

#[test]
fn composite_thread_preserves_ssh_member_routing_metadata() {
    let user_root = tempdir().unwrap();
    let local = tempdir().unwrap();
    let local_uuid = register_workspace(
        user_root.path(),
        local.path().into(),
        Some("desktop".into()),
    )
    .unwrap()
    .uuid;
    let ssh_uuid = insert_ssh_workspace(user_root.path(), "api", "/srv/api");
    let group = create_composite(
        user_root.path(),
        "mixed",
        vec![
            CompositeMemberSpec {
                workspace_uuid: local_uuid,
                name: None,
                role_description: "桌面端".into(),
            },
            CompositeMemberSpec {
                workspace_uuid: ssh_uuid.clone(),
                name: Some("remote-api".into()),
                role_description: "Linux API".into(),
            },
        ],
    )
    .unwrap();
    insert_thread(user_root.path(), "mixed-thread", Some(&group.uuid));
    insert_thread(user_root.path(), "remote-thread", Some(&ssh_uuid));

    let resolver = ThreadScopeResolver::new(user_root.path());
    let scope = resolver.resolve("mixed-thread");
    let remote = scope.member_by_name("remote-api").unwrap();
    assert_eq!(remote.kind, WORKSPACE_KIND_SSH);
    assert_eq!(remote.ssh_profile_id.as_deref(), Some("profile-api"));
    assert_eq!(remote.path, PathBuf::from("/srv/api"));
    assert_eq!(scope.default_local_root(), Some(local.path()));
    assert_eq!(
        resolver.project_memory_scope("mixed-thread"),
        ProjectMemoryScope::Project {
            workspace_uuid: group.uuid
        }
    );
    assert_eq!(
        resolver.project_memory_scope("remote-thread"),
        ProjectMemoryScope::Project {
            workspace_uuid: ssh_uuid
        }
    );
}

#[test]
fn project_memory_operations_stay_inside_thread_workspace() {
    use crate::recall::generated_memory_contract::{MemoryScope, MemorySource};
    use crate::recall::memory;
    use crate::security::memory::read_memory;

    let user_root = tempdir().unwrap();
    let a = tempdir().unwrap();
    let b = tempdir().unwrap();
    let workspace_a = register_workspace(user_root.path(), a.path().into(), Some("a".into()))
        .unwrap()
        .uuid;
    let workspace_b = register_workspace(user_root.path(), b.path().into(), Some("b".into()))
        .unwrap()
        .uuid;
    insert_thread(user_root.path(), "thread-a", Some(&workspace_a));
    insert_thread(user_root.path(), "thread-b", Some(&workspace_b));
    let resolver = ThreadScopeResolver::new(user_root.path());
    let resolved_a = match resolver.project_memory_scope("thread-a") {
        ProjectMemoryScope::Project { workspace_uuid } => workspace_uuid,
        other => panic!("expected project scope, got {other:?}"),
    };
    let resolved_b = match resolver.project_memory_scope("thread-b") {
        ProjectMemoryScope::Project { workspace_uuid } => workspace_uuid,
        other => panic!("expected project scope, got {other:?}"),
    };

    let mut conn = open_user_db(user_root.path()).unwrap();
    runtime_set(&conn, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID, &workspace_b).unwrap();
    assert_eq!(
        resolver.project_memory_scope("thread-a"),
        ProjectMemoryScope::Project {
            workspace_uuid: workspace_a.clone()
        }
    );
    let entry_a = memory::append(
        &mut conn,
        MemoryScope::Project,
        Some(&resolved_a),
        "project-a",
        &[],
        MemorySource::Agent,
        None,
    )
    .unwrap();
    let entry_b = memory::append(
        &mut conn,
        MemoryScope::Project,
        Some(&resolved_b),
        "project-b",
        &[],
        MemorySource::Agent,
        None,
    )
    .unwrap();

    let catalog_titles = |workspace: &str| -> Vec<String> {
        read_memory(&conn, "project", Some(workspace))
            .unwrap()
            .experience_catalog
            .into_iter()
            .map(|item| item.title)
            .collect()
    };
    assert_eq!(catalog_titles(&resolved_a), ["project-a"]);
    assert_eq!(catalog_titles(&resolved_b), ["project-b"]);
    assert!(memory::get(&conn, &entry_a.id, Some(&resolved_b))
        .unwrap()
        .is_none());
    assert!(memory::update(
        &mut conn,
        &entry_a.id,
        Some(&resolved_b),
        "cross-workspace",
        &[],
    )
    .unwrap()
    .is_none());
    assert!(!memory::forget(&mut conn, &entry_b.id, Some(&resolved_a)).unwrap());
    assert!(memory::forget(&mut conn, &entry_b.id, Some(&resolved_b)).unwrap());
}

#[test]
fn concurrent_project_memory_actions_remain_workspace_scoped() {
    use crate::recall::generated_memory_contract::{MemoryScope, MemorySource};
    use crate::recall::memory;
    use crate::security::memory::read_memory;
    use std::sync::Barrier;

    let user_root = tempdir().unwrap();
    let a = tempdir().unwrap();
    let b = tempdir().unwrap();
    let workspace_a = register_workspace(user_root.path(), a.path().into(), Some("a".into()))
        .unwrap()
        .uuid;
    let workspace_b = register_workspace(user_root.path(), b.path().into(), Some("b".into()))
        .unwrap()
        .uuid;
    insert_thread(user_root.path(), "thread-a", Some(&workspace_a));
    insert_thread(user_root.path(), "thread-b", Some(&workspace_b));

    let barrier = Arc::new(Barrier::new(2));
    std::thread::scope(|scope| {
        for (workspace_uuid, text) in [
            (workspace_a.clone(), "concurrent-a"),
            (workspace_b.clone(), "concurrent-b"),
        ] {
            let root = user_root.path().to_path_buf();
            let barrier = barrier.clone();
            scope.spawn(move || {
                barrier.wait();
                let mut conn = open_user_db(&root).unwrap();
                let entry = memory::append(
                    &mut conn,
                    MemoryScope::Project,
                    Some(&workspace_uuid),
                    text,
                    &[],
                    MemorySource::Agent,
                    None,
                )
                .unwrap();
                assert!(read_memory(&conn, "project", Some(&workspace_uuid))
                    .unwrap()
                    .experience_catalog
                    .iter()
                    .any(|item| item.title == text));
                assert!(memory::update(
                    &mut conn,
                    &entry.id,
                    Some(&workspace_uuid),
                    &format!("{text}-updated"),
                    &[],
                )
                .unwrap()
                .is_some());
                assert!(memory::forget(&mut conn, &entry.id, Some(&workspace_uuid)).unwrap());
            });
        }
    });

    let conn = open_user_db(user_root.path()).unwrap();
    assert!(read_memory(&conn, "project", Some(&workspace_a))
        .unwrap()
        .is_empty());
    assert!(read_memory(&conn, "project", Some(&workspace_b))
        .unwrap()
        .is_empty());
}
