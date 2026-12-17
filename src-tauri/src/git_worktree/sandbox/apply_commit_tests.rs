//! `integration_apply(commit=true)`：提交失败时回滚写入、回滚失败时回退登记「本对话改动」、正常提交不受影响。
//! 钩子与 `index.lock` 都在临时仓库里现做，不进仓库。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tempfile::tempdir;

use super::apply_commit::fault;
use super::tests::{git, git_available, init_repo, overlay_dir};
use super::*;

const THREAD: &str = "t1";
const MODIFIED: &str = "app.txt";
const CREATED: &str = "sub/dir/new.txt";
const DELETED: &str = "package.json";
const HOOK_REJECT: &str = "#!/bin/sh\necho rejected by test hook >&2\nexit 1\n";

/// 一个分支里修改、新建（带新目录）、删除各一个文件，合进集成分支。
///
/// 断言比对的是 LF 字节：本机全局 core.autocrlf=true 时 `cat-file --filters` 会按工作区形态
/// 给出 CRLF，所以先在临时仓库（槽位工作树共享这份配置）里固定关掉换行转换。
async fn integrate(u: &Path, r: &Path) {
    git(r, &["config", "core.autocrlf", "false"]);
    branch_create(u, THREAD, r, "a", None, false, None)
        .await
        .unwrap();
    let got = match acquire(u, THREAD, r, Some("a"), None, Duration::ZERO)
        .await
        .unwrap()
    {
        AcquireOutcome::Acquired(acquired) => acquired,
        AcquireOutcome::Queued(queued) => panic!("unexpected queue: {queued:?}"),
    };
    let dir = overlay_dir(&got.scope_id);
    std::fs::write(dir.join(MODIFIED), "from a\n").unwrap();
    std::fs::create_dir_all(dir.join(CREATED).parent().unwrap()).unwrap();
    std::fs::write(dir.join(CREATED), "new\n").unwrap();
    std::fs::remove_file(dir.join(DELETED)).unwrap();
    release(u, &got.scope_id, true, "work").await.unwrap();
    branch_merge(u, THREAD, None, "a", "").await.unwrap();
}

/// 工作区里除 `.git` 外每个文件的字节内容（含目录本身，空目录也算）。
fn tree_bytes(root: &Path) -> BTreeMap<PathBuf, Option<Vec<u8>>> {
    let mut out = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).unwrap().flatten() {
            let path = entry.path();
            if entry.file_name() == ".git" {
                continue;
            }
            let rel = path.strip_prefix(root).unwrap().to_path_buf();
            if path.is_dir() {
                out.insert(rel, None);
                stack.push(path);
            } else {
                out.insert(rel, Some(std::fs::read(&path).unwrap()));
            }
        }
    }
    out
}

fn install_reject_hook(r: &Path) {
    let hook = r.join(".git").join("hooks").join("pre-commit");
    std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
    std::fs::write(&hook, HOOK_REJECT).unwrap();
    // 机器上全局配置了 core.hooksPath 时 .git/hooks 不生效：仓库内显式指回来。
    let hooks_dir = hook.parent().unwrap().to_string_lossy().replace('\\', "/");
    git(r, &["config", "core.hooksPath", &hooks_dir]);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
}

fn commit_options() -> ApplyOptions {
    ApplyOptions {
        commit: true,
        ..Default::default()
    }
}

/// 工作区、暂存区、HEAD 都回到应用前；「本对话改动」里没有东西。
fn assert_untouched(u: &Path, r: &Path, before: &BTreeMap<PathBuf, Option<Vec<u8>>>, head: &str) {
    assert_eq!(&tree_bytes(r), before);
    assert!(git(r, &["status", "--porcelain", "--untracked-files=all"]).is_empty());
    assert_eq!(git(r, &["rev-parse", "HEAD"]), head);
    assert!(crate::edit_cache::list_changes(u, THREAD).is_empty());
    assert!(crate::edit_cache::list_batches(u, THREAD).is_empty());
}

/// 回滚后集成分支仍待应用：去掉故障源再应用就能正常提交。
async fn apply_commits(u: &Path, r: &Path) {
    let ApplyOutcome::Applied {
        committed, commit, ..
    } = apply(u, THREAD, commit_options()).await.unwrap()
    else {
        panic!("expected applied");
    };
    assert!(committed);
    assert_eq!(git(r, &["rev-parse", "HEAD"]), commit.unwrap());
    assert!(git(r, &["status", "--porcelain", "--untracked-files=all"]).is_empty());
    assert_eq!(std::fs::read(r.join(MODIFIED)).unwrap(), b"from a\n");
    assert_eq!(std::fs::read(r.join(CREATED)).unwrap(), b"new\n");
    assert!(!r.join(DELETED).exists());
    assert!(crate::edit_cache::list_changes(u, THREAD).is_empty());
}

#[tokio::test]
async fn commit_hook_rejection_rolls_back_created_modified_and_deleted_files() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());
    integrate(u, r).await;
    install_reject_hook(r);
    let (before, head) = (tree_bytes(r), git(r, &["rev-parse", "HEAD"]));

    let error = apply(u, THREAD, commit_options()).await.unwrap_err();
    assert_eq!(error.code, ERROR_APPLY_COMMIT_ROLLED_BACK);
    assert!(error.message.contains("已回滚"), "{}", error.message);
    assert!(
        error.message.contains("rejected by test hook"),
        "{}",
        error.message
    );
    assert_untouched(u, r, &before, &head);
    assert!(!r.join("sub").exists(), "新建的上级目录一并删掉");

    std::fs::remove_file(r.join(".git").join("hooks").join("pre-commit")).unwrap();
    apply_commits(u, r).await;
}

#[tokio::test]
async fn held_index_lock_rolls_back_the_written_files() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());
    integrate(u, r).await;
    let (before, head) = (tree_bytes(r), git(r, &["rev-parse", "HEAD"]));
    let lock = r.join(".git").join("index.lock");
    std::fs::write(&lock, b"").unwrap();

    let error = apply(u, THREAD, commit_options()).await.unwrap_err();
    std::fs::remove_file(&lock).unwrap();
    assert_eq!(error.code, ERROR_APPLY_COMMIT_ROLLED_BACK);
    assert!(error.message.contains("index.lock"), "{}", error.message);
    assert_untouched(u, r, &before, &head);
}

#[tokio::test]
async fn failed_rollback_falls_back_to_undoable_edit_batch() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());
    integrate(u, r).await;
    install_reject_hook(r);
    let (before, head) = (tree_bytes(r), git(r, &["rev-parse", "HEAD"]));
    fault::fail_next_rollback(Path::new(&git(r, &["rev-parse", "--show-toplevel"])));

    let error = apply(u, THREAD, commit_options()).await.unwrap_err();
    assert_eq!(error.code, ERROR_APPLY_ROLLBACK_FAILED);
    assert!(error.message.contains("本对话改动"), "{}", error.message);
    assert_eq!(std::fs::read(r.join(MODIFIED)).unwrap(), b"from a\n");
    assert!(git(r, &["diff", "--cached", "--name-only"]).is_empty());
    assert_eq!(crate::edit_cache::list_changes(u, THREAD).len(), 3);
    let batches = crate::edit_cache::list_batches(u, THREAD);
    assert_eq!(batches.len(), 1);

    let undone = crate::edit_cache::undo_batch(u, THREAD, &batches[0].id, None, |_| true);
    assert_eq!(undone.restored, 3);
    assert!(undone.failed.is_empty());
    assert_eq!(git(r, &["rev-parse", "HEAD"]), head);
    assert!(git(r, &["status", "--porcelain", "--untracked-files=all"]).is_empty());
    for (path, content) in &before {
        if let Some(bytes) = content {
            assert_eq!(&std::fs::read(r.join(path)).unwrap(), bytes, "{path:?}");
        }
    }
}

#[tokio::test]
async fn successful_commit_apply_is_unchanged() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());
    integrate(u, r).await;
    let head = git(r, &["rev-parse", "HEAD"]);

    apply_commits(u, r).await;
    assert_eq!(git(r, &["rev-parse", "HEAD~1"]), head);
    assert_eq!(git(r, &["log", "-1", "--format=%an"]), "Owner");
}
