use super::*;
use tempfile::tempdir;

fn git_available() -> bool {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("--version");
    crate::process::no_window::apply_std(&mut cmd);
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

fn git(root: &Path, args: &[&str]) -> String {
    let mut command = std::process::Command::new("git");
    command.current_dir(root).args(args);
    crate::process::no_window::apply_std(&mut command);
    let out = command.output().expect("run git");
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn init_repo(root: &Path) {
    git(root, &["init", "-q"]);
    git(root, &["config", "user.name", "Owner"]);
    git(root, &["config", "user.email", "owner@example.invalid"]);
    std::fs::write(root.join("app.txt"), "base\n").unwrap();
    git(root, &["add", "app.txt"]);
    git(root, &["commit", "-q", "-m", "base"]);
}

fn branches(root: &Path) -> String {
    git(root, &["branch", "--list", "stabledge/*"])
}

#[test]
fn rebase_only_rewrites_paths_under_the_origin_root() {
    let base = if cfg!(windows) {
        r"C:\work\repo"
    } else {
        "/work/repo"
    };
    let overlay = WorktreeOverlay {
        parent_thread_id: "t".into(),
        origin_root: PathBuf::from(base),
        project_root: PathBuf::from(if cfg!(windows) {
            r"C:\wt\abc"
        } else {
            "/wt/abc"
        }),
        worktree_dir: PathBuf::from(if cfg!(windows) {
            r"C:\wt\abc"
        } else {
            "/wt/abc"
        }),
        repo_root: PathBuf::from(base),
        branch: "b".into(),
        base: "0".into(),
        session_thread_id: None,
    };
    let inside = PathBuf::from(base).join("src").join("main.rs");
    assert_eq!(
        rebase_into_worktree(&overlay, &inside),
        Some(overlay.project_root.join("src").join("main.rs"))
    );
    let sibling = PathBuf::from(format!("{base}-extra")).join("x.txt");
    assert_eq!(rebase_into_worktree(&overlay, &sibling), None);
    if cfg!(windows) {
        let upper = PathBuf::from(r"c:\WORK\Repo\a.txt");
        assert_eq!(
            rebase_into_worktree(&overlay, &upper),
            Some(overlay.project_root.join("a.txt"))
        );
    }

    let log = overlay.project_root.join(".stabledge").join("x.txt");
    assert_eq!(
        rebase_out_of_worktree(&overlay, &log),
        Some(PathBuf::from(base).join(".stabledge").join("x.txt"))
    );
    assert_eq!(rebase_out_of_worktree(&overlay, &inside), None);
}

#[test]
fn ordinary_thread_ids_have_no_overlay() {
    assert!(overlay("3f2a-thread").is_none());
    assert!(overlay(&format!("{SCOPE_PREFIX}missing")).is_none());
}

#[tokio::test]
async fn changes_land_on_the_branch_and_the_directory_is_removed() {
    if !git_available() {
        return;
    }
    let repo = tempdir().unwrap();
    let user_root = tempdir().unwrap();
    init_repo(repo.path());
    std::fs::write(repo.path().join("app.txt"), "uncommitted\n").unwrap();

    let created = create(user_root.path(), "thread-123", repo.path())
        .await
        .expect("create");
    assert!(created.dirty);
    let overlay = overlay(&created.scope_id).expect("registered");
    assert_eq!(
        std::fs::read_to_string(overlay.project_root.join("app.txt"))
            .unwrap()
            .trim_end(),
        "base",
        "worktree starts from HEAD, not the dirty main tree"
    );
    std::fs::write(overlay.project_root.join("new.txt"), "from agent\n").unwrap();

    let done = finish(user_root.path(), &created.scope_id, "agent: add new.txt")
        .await
        .expect("finish");
    assert!(done.changed);
    assert_eq!(done.commits, 1);
    assert!(done.diff_stat.contains("new.txt"));
    assert!(!overlay.worktree_dir.exists());
    assert!(super::overlay(&created.scope_id).is_none());
    assert!(branches(repo.path()).contains(&created.branch));
    assert_eq!(
        std::fs::read_to_string(repo.path().join("app.txt")).unwrap(),
        "uncommitted\n",
        "main working tree is untouched"
    );
    assert_eq!(
        git(
            repo.path(),
            &["show", &format!("{}:new.txt", created.branch)]
        ),
        "from agent"
    );
}

#[tokio::test]
async fn an_untouched_worktree_leaves_no_branch_behind() {
    if !git_available() {
        return;
    }
    let repo = tempdir().unwrap();
    let user_root = tempdir().unwrap();
    init_repo(repo.path());

    let created = create(user_root.path(), "thread-9", repo.path())
        .await
        .expect("create");
    assert!(!created.dirty);
    let done = finish(user_root.path(), &created.scope_id, "noop")
        .await
        .expect("finish");
    assert!(!done.changed);
    assert!(branches(repo.path()).is_empty());
    assert!(finish(user_root.path(), &created.scope_id, "again")
        .await
        .is_err());
}

#[tokio::test]
async fn project_in_a_repo_subdirectory_maps_to_the_same_subdirectory() {
    if !git_available() {
        return;
    }
    let repo = tempdir().unwrap();
    let user_root = tempdir().unwrap();
    init_repo(repo.path());
    let sub = repo.path().join("pkg");
    std::fs::create_dir(&sub).unwrap();
    std::fs::write(sub.join("lib.txt"), "lib\n").unwrap();
    git(repo.path(), &["add", "."]);
    git(repo.path(), &["commit", "-q", "-m", "pkg"]);

    let created = create(user_root.path(), "t", &sub).await.expect("create");
    let overlay = overlay(&created.scope_id).unwrap();
    assert!(overlay.project_root.join("lib.txt").is_file());
    finish(user_root.path(), &created.scope_id, "noop")
        .await
        .unwrap();
}

#[tokio::test]
async fn refuses_folders_that_are_not_repositories() {
    if !git_available() {
        return;
    }
    let plain = tempdir().unwrap();
    let user_root = tempdir().unwrap();
    let error = create(user_root.path(), "t", plain.path())
        .await
        .expect_err("not a repo");
    assert_eq!(error.code, ERROR_UNAVAILABLE);
    assert!(error.message.contains("启用版本管理"));
}

#[tokio::test]
async fn leftovers_are_committed_and_removed_on_recovery() {
    if !git_available() {
        return;
    }
    let repo = tempdir().unwrap();
    let user_root = tempdir().unwrap();
    init_repo(repo.path());
    let created = create(user_root.path(), "t", repo.path())
        .await
        .expect("create");
    let overlay = registry()
        .lock()
        .unwrap()
        .remove(&created.scope_id)
        .expect("registered");
    std::fs::write(overlay.project_root.join("half.txt"), "wip\n").unwrap();

    recover_leftovers(user_root.path()).await;

    assert!(!overlay.worktree_dir.exists());
    assert_eq!(
        git(
            repo.path(),
            &["show", &format!("{}:half.txt", created.branch)]
        ),
        "wip"
    );
    let leftovers: Vec<_> = std::fs::read_dir(worktrees_root(user_root.path()))
        .unwrap()
        .flatten()
        .collect();
    assert!(leftovers.is_empty());
}

#[tokio::test]
async fn session_worktree_is_keyed_by_the_real_thread_and_survives_restart() {
    if !git_available() {
        return;
    }
    let repo = tempdir().unwrap();
    let user_root = tempdir().unwrap();
    init_repo(repo.path());
    let thread = "thread-session-1";

    let (overlay, dirty) = create_session(user_root.path(), thread, repo.path(), None)
        .await
        .expect("create session");
    assert!(!dirty);
    assert!(session(thread).is_some());
    assert!(
        super::overlay(thread).is_some(),
        "execution follows the worktree"
    );
    assert!(
        subagent_overlay(thread).is_none(),
        "scope stays on the project"
    );
    assert_eq!(
        session_list(user_root.path())
            .iter()
            .map(|(id, _)| id.as_str())
            .collect::<Vec<_>>(),
        [thread]
    );
    assert_eq!(
        session_roots_within(&[repo.path().to_path_buf()]),
        vec![overlay.project_root.clone()]
    );
    std::fs::write(overlay.project_root.join("feature.txt"), "wip\n").unwrap();

    // 重启：登记表清空，记录文件还在。回收只管子代理，对话的工作树重新登记。
    sessions().lock().unwrap().remove(thread);
    hydrate_sessions(user_root.path());
    recover_leftovers(user_root.path()).await;
    assert!(overlay.worktree_dir.is_dir());
    assert!(session(thread).is_some());

    let done = finish_session(user_root.path(), thread, "fork: feature")
        .await
        .expect("finish");
    assert!(done.changed);
    assert!(session(thread).is_none());
    assert!(!overlay.worktree_dir.exists());
    assert_eq!(
        git(
            repo.path(),
            &["show", &format!("{}:feature.txt", overlay.branch)]
        ),
        "wip"
    );
    assert!(finish_session(user_root.path(), thread, "again")
        .await
        .is_err());
}

fn broken_session(user_root: &Path, thread: &str) -> WorktreeOverlay {
    // 目录在、但不是 git 工作树：收尾时 `git status` 失败。
    let dir = worktrees_root(user_root).join("broken0000ab");
    std::fs::create_dir_all(&dir).unwrap();
    WorktreeOverlay {
        parent_thread_id: thread.into(),
        origin_root: user_root.join("project"),
        project_root: dir.clone(),
        worktree_dir: dir,
        repo_root: user_root.join("project"),
        branch: "stabledge/broken".into(),
        base: "0".into(),
        session_thread_id: Some(thread.into()),
    }
}

#[tokio::test]
async fn a_failed_finish_keeps_the_thread_in_its_worktree() {
    if !git_available() {
        return;
    }
    let user_root = tempdir().unwrap();
    let thread = "thread-finish-fails";
    set_session_for_test(thread, Some(broken_session(user_root.path(), thread)));

    assert!(finish_session(user_root.path(), thread, "x").await.is_err());
    assert!(session(thread).is_some(), "用户可以重试，执行仍在工作树里");
    set_session_for_test(thread, None);
}

#[tokio::test]
async fn a_failed_discard_hands_the_record_to_startup_recovery() {
    if !git_available() {
        return;
    }
    let user_root = tempdir().unwrap();
    let thread = "thread-discard-fails";
    let overlay = broken_session(user_root.path(), thread);
    write_meta(user_root.path(), "broken0000ab", &overlay).unwrap();
    set_session_for_test(thread, Some(overlay));

    assert!(discard_session(user_root.path(), thread, "x")
        .await
        .is_err());
    assert!(session(thread).is_none());
    let records = read_records(user_root.path());
    assert_eq!(records.len(), 1);
    assert!(
        !is_live_session(&records[0].1),
        "对话已删除：下次启动按遗留回收，而不是重新登记"
    );
    hydrate_sessions(user_root.path());
    assert!(session(thread).is_none());
    assert!(
        discard_session(user_root.path(), "thread-never-in-worktree", "x")
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn sessions_written_by_the_old_note_bookkeeping_still_load() {
    if !git_available() {
        return;
    }
    let repo = tempdir().unwrap();
    let user_root = tempdir().unwrap();
    init_repo(repo.path());
    let thread = "thread-old-record";
    let (overlay, _) = create_session(user_root.path(), thread, repo.path(), None)
        .await
        .expect("create session");
    // 旧版在记录里多写一个 note_sent；读回时忽略它，对话照旧在工作树里。
    let id = overlay_id(&overlay);
    let mut old = serde_json::to_value(&*overlay).unwrap();
    old["note_sent"] = serde_json::Value::Bool(true);
    let meta = worktrees_root(user_root.path()).join(format!("{id}.{META_EXT}"));
    std::fs::write(&meta, old.to_string()).unwrap();

    sessions().lock().unwrap().remove(thread);
    hydrate_sessions(user_root.path());
    assert_eq!(session(thread).unwrap().branch, overlay.branch);
    finish_session(user_root.path(), thread, "done")
        .await
        .unwrap();
}

#[test]
fn hydrating_sessions_removes_the_old_exit_note_records() {
    // 启动与切换账号都走 hydrate_sessions：两条路径都要清掉旧记录。
    let user_root = tempdir().unwrap();
    let exits = worktrees_root(user_root.path()).join("exits");
    std::fs::create_dir_all(&exits).unwrap();
    std::fs::write(exits.join("thread-a.json"), r#"{"branch":"stabledge/a"}"#).unwrap();

    hydrate_sessions(user_root.path());
    assert!(
        !exits.exists(),
        "离开说明改由历史里的旧标记触发，记录不再需要"
    );
    hydrate_sessions(user_root.path());
}

#[tokio::test]
async fn forking_a_worktree_thread_starts_from_the_parent_branch() {
    if !git_available() {
        return;
    }
    let repo = tempdir().unwrap();
    let user_root = tempdir().unwrap();
    init_repo(repo.path());
    let (parent, _) = create_session(user_root.path(), "thread-parent-wt", repo.path(), None)
        .await
        .unwrap();
    std::fs::write(parent.project_root.join("feature.txt"), "wip\n").unwrap();

    let refused = create_session(
        user_root.path(),
        "thread-child-wt",
        repo.path(),
        Some(&parent),
    )
    .await
    .expect_err("父工作树有未提交改动");
    assert_eq!(refused.code, ERROR_UNAVAILABLE);
    assert!(session("thread-child-wt").is_none());

    git(&parent.worktree_dir, &["add", "-A"]);
    git(&parent.worktree_dir, &["commit", "-q", "-m", "feature"]);
    let (child, dirty) = create_session(
        user_root.path(),
        "thread-child-wt",
        repo.path(),
        Some(&parent),
    )
    .await
    .unwrap();
    assert!(!dirty);
    assert_eq!(
        child.base,
        git(&parent.worktree_dir, &["rev-parse", "HEAD"])
    );
    assert_eq!(
        std::fs::read_to_string(child.project_root.join("feature.txt"))
            .unwrap()
            .trim_end(),
        "wip"
    );
    assert!(
        create_session(user_root.path(), "thread-child-wt", repo.path(), None)
            .await
            .is_err()
    );

    discard_session(user_root.path(), "thread-child-wt", "")
        .await
        .unwrap();
    discard_session(user_root.path(), "thread-parent-wt", "")
        .await
        .unwrap();
}

fn insert_thread(user_root: &Path, id: &str) {
    let conn = crate::storage::db::open_user_db(user_root).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, workspace_uuid) \
         VALUES (?1, 'T', '{}', '1', NULL)",
        rusqlite::params![id],
    )
    .unwrap();
}

/// 结算路径（`finish` → `settle`）与启动回收（`recover_leftovers` → `settle`）都交接给父对话。
#[tokio::test]
async fn finish_and_recovery_hand_outside_edits_to_parent() {
    use crate::edit_cache::{list_changes, snapshot_before_write};
    if !git_available() {
        return;
    }
    let (repo, user_root, outside) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let parent = "thread-settle-parent";
    insert_thread(user_root.path(), parent);
    let write = |scope: &str, path: &Path, content: &str| {
        snapshot_before_write(user_root.path(), scope, path).unwrap();
        std::fs::write(path, content).unwrap();
    };

    let finished = create(user_root.path(), parent, repo.path()).await.unwrap();
    let wt = subagent_overlay(&finished.scope_id).unwrap();
    write(
        &finished.scope_id,
        &wt.project_root.join("app.txt"),
        "branch\n",
    );
    let a = outside.path().join("a.txt");
    write(&finished.scope_id, &a, "a\n");
    finish(user_root.path(), &finished.scope_id, "done")
        .await
        .unwrap();

    let crashed = create(user_root.path(), parent, repo.path()).await.unwrap();
    let b = outside.path().join("b.txt");
    write(&crashed.scope_id, &b, "b\n");
    registry().lock().unwrap().remove(&crashed.scope_id);
    recover_leftovers(user_root.path()).await;

    let mut got: Vec<_> = list_changes(user_root.path(), parent)
        .into_iter()
        .map(|c| c.path)
        .collect();
    got.sort();
    assert_eq!(got.len(), 2, "{got:?}");
    assert!(got[0].ends_with("a.txt") && got[1].ends_with("b.txt"));
    assert!(list_changes(user_root.path(), &finished.scope_id).is_empty());
    assert!(list_changes(user_root.path(), &crashed.scope_id).is_empty());
}

#[tokio::test]
async fn session_record_without_its_directory_is_cleaned_up_on_recovery() {
    if !git_available() {
        return;
    }
    let repo = tempdir().unwrap();
    let user_root = tempdir().unwrap();
    init_repo(repo.path());
    let thread = "thread-session-gone";
    let (overlay, _) = create_session(user_root.path(), thread, repo.path(), None)
        .await
        .expect("create session");
    sessions().lock().unwrap().remove(thread);
    ops::remove(&overlay.repo_root, &overlay.worktree_dir).await;

    hydrate_sessions(user_root.path());
    assert!(session(thread).is_none());
    recover_leftovers(user_root.path()).await;
    let leftovers: Vec<_> = std::fs::read_dir(worktrees_root(user_root.path()))
        .unwrap()
        .flatten()
        .collect();
    assert!(leftovers.is_empty());
}
