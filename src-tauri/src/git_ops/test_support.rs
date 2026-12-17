//! 真实仓库测试的公共夹具：远端用本地 bare 仓库模拟，克隆时关掉 autocrlf。

use std::path::{Path, PathBuf};

use tempfile::TempDir;

pub(super) fn git_available() -> bool {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("--version");
    crate::process::no_window::apply_std(&mut cmd);
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

/// 运行 git 并要求成功，返回去掉首尾空白的 stdout。
pub(super) fn git(root: &Path, args: &[&str]) -> String {
    let out = git_raw(root, args);
    assert!(
        out.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

pub(super) fn git_raw(root: &Path, args: &[&str]) -> std::process::Output {
    let mut command = std::process::Command::new("git");
    command.current_dir(root).args(args);
    crate::process::no_window::apply_std(&mut command);
    command.output().expect("run git")
}

pub(super) fn identity(root: &Path, name: &str) {
    git(root, &["config", "user.name", name]);
    git(
        root,
        &["config", "user.email", &format!("{name}@example.invalid")],
    );
}

pub(super) fn commit_file(root: &Path, file: &str, content: &str, message: &str) {
    std::fs::write(root.join(file), content).unwrap();
    git(root, &["add", "--", file]);
    git(root, &["commit", "-m", message]);
}

pub(super) fn clone(parent: &Path, url: &str, name: &str) -> PathBuf {
    git(parent, &["clone", "-c", "core.autocrlf=false", url, name]);
    parent.join(name)
}

pub(super) fn bare(parent: &Path, name: &str) -> PathBuf {
    let path = parent.join(name);
    std::fs::create_dir(&path).unwrap();
    git(&path, &["init", "--bare"]);
    git(&path, &["symbolic-ref", "HEAD", "refs/heads/main"]);
    path
}

/// 远端 + 两个克隆：`other` 往远端推新提交，`mine` 是被测仓库（已跟踪 `origin/main`）。
pub(super) struct Fixture {
    pub dir: TempDir,
    pub remote: PathBuf,
    pub other: PathBuf,
    pub mine: PathBuf,
}

impl Fixture {
    pub fn allowed(&self) -> Vec<PathBuf> {
        vec![self.mine.clone()]
    }
}

pub(super) fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let remote = bare(dir.path(), "remote.git");
    let url = remote.to_string_lossy().to_string();
    let other = clone(dir.path(), &url, "other");
    identity(&other, "other");
    git(&other, &["checkout", "-b", "main"]);
    commit_file(&other, "app.txt", "base\n", "base");
    git(&other, &["push", "-u", "origin", "main"]);
    let mine = clone(dir.path(), &url, "mine");
    identity(&mine, "mine");
    Fixture {
        dir,
        remote,
        other,
        mine,
    }
}

pub(super) fn abs(root: &Path, rel: &str) -> String {
    root.join(rel).to_string_lossy().into_owned()
}

/// 写一个总是失败的钩子（输出 `marker` 后退出 1）。
pub(super) fn failing_hook(root: &Path, hook: &str, marker: &str) {
    let dir = root.join(".git").join("hooks");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(hook);
    std::fs::write(&path, format!("#!/bin/sh\necho \"{marker}\" >&2\nexit 1\n")).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
}
