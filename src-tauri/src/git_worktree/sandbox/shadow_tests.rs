//! 5c 影子仓库：非 git 项目里两个可写子代理并行改同一个文件的不同部分，合并后应用回项目，
//! 项目目录里不出现 git 文件；排除规则、快照复用、`commit=true` 拒绝、项目删除后的回收。

use std::path::{Path, PathBuf};
use std::time::Duration;

use tempfile::tempdir;

use super::maintain::gc_at;
use super::shadow::{SHADOW_DIR, SNAPSHOT_REF};
use super::shadow_flow::ERROR_NOT_A_GIT_REPO;
use super::tests::{git, git_available, overlay_dir};
use super::*;

const ORIGINAL: &str = "1\n2\n3\n4\n5\n6\n7\n";

/// 非 git 项目：源码、依赖目录、用户要排除的目录，外加一个超过大小上限的文件。
fn init_project(root: &Path) {
    std::fs::write(root.join("app.txt"), ORIGINAL).unwrap();
    std::fs::write(root.join("notes.txt"), "user\n").unwrap();
    std::fs::write(root.join(".gitignore"), "*.log\n").unwrap();
    std::fs::write(root.join("debug.log"), "noise\n").unwrap();
    for dir in ["node_modules/pkg", "secret"] {
        std::fs::create_dir_all(root.join(dir)).unwrap();
    }
    std::fs::write(root.join("node_modules/pkg/index.js"), "x\n").unwrap();
    std::fs::write(root.join("secret/key.txt"), "k\n").unwrap();
    let big = std::fs::File::create(root.join("big.bin")).unwrap();
    big.set_len(MAX_FILE_BYTES + 1).unwrap();
}

/// 测试目录意外落在某个 git 仓库里（例如用户把主目录做成了仓库）时没法测非 git 项目。
async fn non_git(dir: &Path) -> bool {
    super::super::ops::toplevel(dir).await.unwrap().is_none()
}

fn shadow_dir(user_root: &Path) -> PathBuf {
    let root = sandboxes_root(user_root);
    std::fs::read_dir(&root)
        .unwrap()
        .flatten()
        .map(|entry| entry.path().join(SHADOW_DIR))
        .find(|dir| dir.is_dir())
        .expect("shadow repository created")
}

async fn work(user_root: &Path, project: &Path, branch: &str, file: &str, content: &str) {
    let got = match acquire(user_root, "t1", project, Some(branch), None, Duration::ZERO)
        .await
        .unwrap()
    {
        AcquireOutcome::Acquired(acquired) => acquired,
        AcquireOutcome::Queued(queued) => panic!("unexpected queue: {queued:?}"),
    };
    std::fs::write(overlay_dir(&got.scope_id).join(file), content).unwrap();
    release(user_root, &got.scope_id, true, "work")
        .await
        .unwrap();
}

fn read(dir: &Path, file: &str) -> String {
    std::fs::read_to_string(dir.join(file))
        .unwrap()
        .replace("\r\n", "\n")
}

#[tokio::test]
async fn parallel_branches_merge_and_apply_back_without_git_files() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    init_project(project.path());
    let (u, p) = (user_root.path(), project.path());
    let rules = vec!["secret/".to_string(), " ".to_string()];

    let a = branch_create(u, "t1", p, "a", None, false, Some(&rules))
        .await
        .unwrap();
    let snapshot = a.shadow.clone().expect("shadow snapshot");
    assert!(snapshot.first);
    assert_eq!(snapshot.skipped_large, vec!["big.bin".to_string()]);
    let shadow = shadow_dir(u);
    let tracked = git(&shadow, &["ls-tree", "-r", "--name-only", &a.base_commit]);
    let tracked: Vec<&str> = tracked.lines().collect();
    assert_eq!(tracked, vec![".gitignore", "app.txt", "notes.txt"]);
    let b = branch_create(u, "t1", p, "b", None, false, None)
        .await
        .unwrap();
    // 项目没变：沿用同一个快照，用户规则保留。
    assert_eq!(b.base_commit, a.base_commit);
    assert!(!b.shadow.unwrap().first);
    let listed = branch_list(u, "t1").await.unwrap();
    assert!(listed.branches.iter().all(|view| view.shadow));

    work(u, p, "a", "app.txt", "1 from a\n2\n3\n4\n5\n6\n7\n").await;
    work(u, p, "b", "app.txt", "1\n2\n3\n4\n5\n6\n7 from b\n").await;
    // 子代理干活期间用户改了别的文件：应用前快照合进集成分支，不被覆盖。
    std::fs::write(p.join("notes.txt"), "user edited\n").unwrap();
    for name in ["a", "b"] {
        let merged = branch_merge(u, "t1", Some(p), name, "").await.unwrap();
        assert!(
            matches!(merged, BranchMergeOutcome::Merged { .. }),
            "{merged:?}"
        );
    }

    let applied = apply(u, "t1", ApplyOptions::default()).await.unwrap();
    let ApplyOutcome::Applied {
        files,
        batch_id,
        shadow: true,
        committed: false,
        ..
    } = applied
    else {
        panic!("unexpected outcome: {applied:?}");
    };
    assert_eq!(files, vec!["app.txt".to_string()]);
    assert!(batch_id.is_some());
    assert_eq!(read(p, "app.txt"), "1 from a\n2\n3\n4\n5\n6\n7 from b\n");
    assert_eq!(read(p, "notes.txt"), "user edited\n");
    assert!(!p.join(".git").exists());
    assert!(p.join("big.bin").exists() && p.join("node_modules/pkg/index.js").exists());
    // 用户看得到的项目目录下只有原来的文件。
    let mut names: Vec<String> = std::fs::read_dir(p)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    let expected = [
        ".gitignore",
        "app.txt",
        "big.bin",
        "debug.log",
        "node_modules",
        "notes.txt",
        "secret",
    ];
    assert_eq!(names, expected);
}

#[tokio::test]
async fn shadow_rejects_explicit_base_and_commit() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    std::fs::write(project.path().join("app.txt"), ORIGINAL).unwrap();
    let (u, p) = (user_root.path(), project.path());
    let based = branch_create(u, "t1", p, "x", Some("main"), false, None)
        .await
        .unwrap_err();
    assert_eq!(based.code, super::super::ERROR_UNAVAILABLE);

    branch_create(u, "t1", p, "a", None, false, None)
        .await
        .unwrap();
    work(u, p, "a", "app.txt", "changed\n").await;
    branch_merge(u, "t1", Some(p), "a", "").await.unwrap();
    let options = ApplyOptions {
        commit: true,
        ..ApplyOptions::default()
    };
    let refused = apply(u, "t1", options).await.unwrap_err();
    assert_eq!(refused.code, ERROR_NOT_A_GIT_REPO);
    assert_eq!(read(p, "app.txt"), ORIGINAL);
}

#[tokio::test]
async fn snapshot_follows_user_edits_and_new_exclusions() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    init_project(project.path());
    let (u, p) = (user_root.path(), project.path());
    let first = branch_create(u, "t1", p, "a", None, false, None)
        .await
        .unwrap();
    let shadow = shadow_dir(u);
    std::fs::write(p.join("app.txt"), "edited\n").unwrap();
    let rules = vec!["notes.txt".to_string()];
    let second = branch_create(u, "t1", p, "b", None, false, Some(&rules))
        .await
        .unwrap();
    assert_ne!(second.base_commit, first.base_commit);
    let blob = format!("{}:app.txt", second.base_commit);
    assert_eq!(git(&shadow, &["show", &blob]), "edited");
    // 新加的规则把已在快照里的文件移出去，项目里的文件不动。
    let tracked = git(
        &shadow,
        &["ls-tree", "-r", "--name-only", &second.base_commit],
    );
    assert!(!tracked.lines().any(|line| line == "notes.txt"));
    assert!(p.join("notes.txt").exists());
    assert_eq!(
        git(&shadow, &["rev-parse", SNAPSHOT_REF]),
        second.base_commit
    );
}

#[tokio::test]
async fn gc_keeps_shadow_of_deleted_project_until_manual_clean() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    std::fs::write(project.path().join("app.txt"), ORIGINAL).unwrap();
    let u = user_root.path();
    branch_create(u, "t1", project.path(), "a", None, false, None)
        .await
        .unwrap();
    let shadow = shadow_dir(u);
    let policy = super::gc_policy::SandboxGcPolicy::default();
    let kept = gc_at(u, now_ms(), &policy).await.unwrap();
    assert_eq!(kept.removed, 0);
    assert!(shadow.is_dir());

    let project_path = project.path().to_path_buf();
    drop(project);
    assert!(!project_path.exists());
    // 项目没了，gc（启动 / 每日 / 保存回收设置）也不删影子仓库。
    let swept = gc_at(u, now_ms(), &policy).await.unwrap();
    assert_eq!(swept.removed, 0);
    assert!(shadow.is_dir());
    // 对话的分支记录还在：仍有人在用，不算可回收。
    assert!(super::shadow_orphans::scan(u)
        .await
        .unwrap()
        .items
        .is_empty());

    // 对话删掉（分支记录清掉）之后才是候选；手动清理才删。
    with_db(u, |conn| conn.execute("DELETE FROM subagent_branch", [])).unwrap();
    let found = super::shadow_orphans::scan(u).await.unwrap();
    assert_eq!((found.gone_count, found.failed_count), (1, 0));
    assert!(shadow.is_dir());
    let cleaned = super::shadow_orphans::clean(u).await.unwrap();
    assert_eq!((cleaned.removed, cleaned.failed), (1, 0));
    assert_eq!(cleaned.freed_bytes, found.gone_bytes);
    assert!(!shadow.exists());
}
