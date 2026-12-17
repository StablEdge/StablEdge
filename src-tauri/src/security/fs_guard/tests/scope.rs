use super::*;

#[test]
fn reconfigure_replaces_allowed_roots_with_new_workspace_paths() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb_old = user_root.join("kb_old");
    let kb_new = user_root.join("kb_new");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(&kb_old).unwrap();
    std::fs::create_dir_all(&kb_new).unwrap();

    let mut guard = make_restricted_guard(user_root, &kb_old, &conv);
    let initial_roots: Vec<PathBuf> = guard.allowed_roots().to_vec();
    assert!(initial_roots
        .iter()
        .any(|p| p == &FileSecurityGuard::norm(&kb_old)));

    // Switch to a different KB and add a workspace path.
    let ws = user_root.join("workspace1");
    std::fs::create_dir_all(&ws).unwrap();
    let mut new_config = UserConfig::default_config(user_root);
    new_config.access_scope = AccessScope::Restricted;
    new_config.knowledge_base_path = kb_new.clone();
    new_config.workspace_paths = vec![ws.clone()];
    guard.reconfigure(&new_config, user_root);

    let new_roots: Vec<PathBuf> = guard.allowed_roots().to_vec();
    assert!(new_roots
        .iter()
        .any(|p| p == &FileSecurityGuard::norm(&kb_new)));
    assert!(new_roots.iter().any(|p| p == &FileSecurityGuard::norm(&ws)));
    // Old kb root is no longer allowed.
    assert!(!new_roots
        .iter()
        .any(|p| p == &FileSecurityGuard::norm(&kb_old)));

    // Workspace listing should also expose the new path.
    assert_eq!(
        guard.workspace_paths(),
        &[FileSecurityGuard::norm(&ws)] as &[PathBuf]
    );
}

#[test]
fn thread_in_a_session_worktree_executes_there_but_keeps_its_logical_cwd() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    let wt = user_root.join("worktrees").join("abc");
    std::fs::create_dir_all(&kb).unwrap();
    std::fs::create_dir_all(&wt).unwrap();
    let guard = make_restricted_guard(user_root, &kb, &conv);
    let thread = "thread-in-worktree-scope-test";
    let logical = guard.cwd_path_for_thread(Some(thread));

    crate::git_worktree::set_session_for_test(
        thread,
        Some(crate::git_worktree::WorktreeOverlay {
            parent_thread_id: thread.into(),
            origin_root: user_root.join("project"),
            project_root: wt.clone(),
            worktree_dir: wt.clone(),
            repo_root: user_root.join("project"),
            branch: "stabledge/x".into(),
            base: "0".into(),
            session_thread_id: Some(thread.into()),
        }),
    );
    let executed = guard.cwd_path_for_thread(Some(thread));
    let extra = guard.scope_extra_roots(Some(thread));
    let reported = guard.scope_cwd_path(Some(thread));
    crate::git_worktree::set_session_for_test(thread, None);

    assert_eq!(executed, FileSecurityGuard::norm(&wt));
    assert!(extra.contains(&FileSecurityGuard::norm(&wt)));
    assert_eq!(reported, logical);
    assert_ne!(reported, executed);
}

#[test]
fn full_scope_clears_allowed_list_and_populates_blocked_paths() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(&kb).unwrap();

    let mut config = UserConfig::default_config(user_root);
    config.access_scope = AccessScope::Full;
    config.knowledge_base_path = kb;
    let guard = FileSecurityGuard::new(&config, user_root, &conv);

    // 1. Full scope reports correctly.
    assert!(matches!(
        guard.access_scope_for_thread(None),
        AccessScope::Full
    ));
    // 2. Full scope clears the allowlist (Restricted-only invariant).
    assert!(guard.allowed_roots().is_empty());

    // 3. Behavioural assertion that Full scope still **blocks** at least one
    //    canonical system directory. We pick the OS-native path that is
    //    guaranteed to exist on a normal developer/CI machine and live in
    //    `system_blocked_paths`. If `apply_config` ever forgets to populate
    //    `blocked_paths` under Full scope, this assertion fails immediately.
    #[cfg(target_os = "windows")]
    let system_path = {
        let drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_string());
        format!("{}\\Windows", drive)
    };
    #[cfg(not(target_os = "windows"))]
    let system_path = "/bin".to_string();

    // Skip the assertion if the platform-specific path is somehow absent
    // (e.g. minimal sandbox); we don't want a false failure unrelated to
    // the guard logic itself.
    if std::path::Path::new(&system_path).exists() {
        let err = guard
            .validate_path(&system_path)
            .expect_err("Full scope must reject blocked system directories");
        assert!(
            matches!(err, SecurityError::PathTraversal(_)),
            "expected PathTraversal for blocked system path, got {err:?}",
        );
    }
}

#[test]
fn window_scopes_extend_allowlist_and_remote_scope() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    let other = tempdir().expect("other window project");
    std::fs::create_dir_all(&kb).unwrap();
    std::fs::write(other.path().join("a.txt"), "x").unwrap();
    let mut guard = make_restricted_guard(user_root, &kb, &conv);
    guard.set_remote_scope(Some(("p1".into(), "/srv/main".into())));
    let other_file = other.path().join("a.txt");
    let other_file = other_file.to_str().unwrap();
    assert!(guard.validate_path(other_file).is_err());

    guard.set_window_scopes(
        vec![other.path().to_path_buf()],
        vec![("p2".into(), "/srv/other".into())],
    );
    assert!(guard.validate_path(other_file).is_ok());
    assert!(guard.validate_remote_path("p1", "/srv/main/x").is_ok());
    assert!(guard.validate_remote_path("p2", "/srv/other/x").is_ok());
    assert!(guard.validate_remote_path("p2", "/srv/main/x").is_err());
    assert_eq!(guard.active_remote_scopes().count(), 2);

    guard.set_window_scopes(Vec::new(), Vec::new());
    assert!(guard.validate_path(other_file).is_err());
    assert!(guard.validate_remote_path("p2", "/srv/other/x").is_err());
}

/// 纯终端宿主 / 云端沙箱：没有活动项目、也没配 Projects home。`exec --cwd` 绑了项目的对话仍在项目里跑，
/// 没绑的照旧落数据目录。
#[test]
fn a_bound_thread_keeps_its_project_when_the_host_has_no_active_workspace() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    let project = tempdir().expect("project");
    std::fs::create_dir_all(&kb).unwrap();
    let mut guard = make_restricted_guard(user_root, &kb, &conv);
    guard.set_workspace_runtime(user_root.join("projects"), None, false);
    insert_bound_thread(user_root, project.path(), "bound");

    let root = FileSecurityGuard::norm(project.path());
    assert_eq!(guard.cwd_for_thread(Some("bound")), root);
    assert_eq!(guard.logical_cwd_for_thread(Some("bound")), root);
    // 没绑项目（含对话还没落库）照旧走老口径，和不带对话时同一个落点。
    let fallback = guard.cwd_for_thread(None);
    assert_ne!(fallback, root);
    assert_eq!(guard.cwd_for_thread(Some("unbound")), fallback);
}

/// 登记 `project` 为本地项目，并落一条绑到它的对话。
fn insert_bound_thread(user_root: &Path, project: &Path, thread_id: &str) {
    let uuid = crate::storage::workspace_ops::register_workspace(
        user_root,
        project.into(),
        Some("work".into()),
    )
    .unwrap()
    .uuid;
    let conn = crate::storage::db::open_user_db(user_root).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden, workspace_uuid) \
         VALUES (?1, 'T', '{}', '1', 1, 0, ?2)",
        rusqlite::params![thread_id, uuid],
    )
    .unwrap();
}

/// 0.4.6-2 装包实测：纯终端宿主没配 Projects home，`exec --cwd` 绑了项目的对话写项目里的文件被
/// 「Global workspace folder is not configured」整体拒掉。绑了项目就放行到项目根（受限档照旧裁范围），
/// 没绑的照旧整体拒；系统提示的工作目录也跟着绑定给出。
#[test]
fn a_bound_thread_can_write_its_project_without_projects_home() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    let project = tempdir().expect("project");
    let outside = tempdir().expect("outside");
    std::fs::create_dir_all(&kb).unwrap();
    let mut guard = make_restricted_guard(user_root, &kb, &conv);
    guard.set_workspace_runtime(user_root.join("projects"), None, false);
    insert_bound_thread(user_root, project.path(), "bound");

    let root = FileSecurityGuard::norm(project.path());
    let relative = guard
        .validate_write_target("hello.txt", Some("bound"))
        .expect("相对路径落在项目根");
    assert!(relative.starts_with(&root), "{relative:?}");
    let absolute = project.path().join("sub").join("b.txt");
    assert!(guard
        .validate_write_target(&absolute.to_string_lossy(), Some("bound"))
        .is_ok());
    // 受限档：项目外照旧拦。
    let elsewhere = outside.path().join("x.txt");
    assert!(guard
        .validate_write_target(&elsewhere.to_string_lossy(), Some("bound"))
        .is_err());
    assert!(guard.has_cwd_context(Some("bound")));

    // 没绑项目、不带对话：照旧整体拒，也不报工作目录。
    for thread in [Some("unbound"), None] {
        let denied = guard
            .validate_write_target(&absolute.to_string_lossy(), thread)
            .expect_err("没绑项目要拒");
        assert!(denied.to_string().contains("not configured"), "{denied}");
        assert!(!guard.has_cwd_context(thread));
    }
}
