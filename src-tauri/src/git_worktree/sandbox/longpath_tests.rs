//! 沙箱 git 命令统一带 `core.longpaths`：沙箱根在用户数据目录深处，Windows 上容易超过 MAX_PATH。

use super::super::ops::{with_domain_config, LONG_PATHS_CONFIG};

#[test]
fn every_domain_git_command_starts_with_long_paths_config() {
    let args = ["worktree", "add", "--detach", "D:/sandbox/0", "HEAD"];
    let full = with_domain_config(&args);
    assert_eq!(&full[..LONG_PATHS_CONFIG.len()], LONG_PATHS_CONFIG);
    assert_eq!(&full[LONG_PATHS_CONFIG.len()..], args);
    assert_eq!(LONG_PATHS_CONFIG, ["-c", "core.longpaths=true"]);
}

#[cfg(windows)]
mod windows {
    use tempfile::tempdir;

    use super::super::git::add_detached;
    use super::super::tests::{git, git_available};

    /// Win32 的 MAX_PATH。
    const MAX_PATH: usize = 260;
    const SEGMENT_LEN: usize = 40;
    const SEGMENTS: usize = 3;
    /// 模拟沙箱根目录那种很深的父目录。
    const SANDBOX_DIR_LEN: usize = 120;

    #[tokio::test]
    async fn detached_sandbox_checks_out_paths_beyond_max_path() {
        if !git_available() {
            return;
        }
        let (repo, pool) = (tempdir().unwrap(), tempdir().unwrap());
        git(repo.path(), &["init", "-q"]);
        git(repo.path(), &["config", "user.name", "Owner"]);
        git(
            repo.path(),
            &["config", "user.email", "owner@example.invalid"],
        );
        let nested: Vec<String> = (0..SEGMENTS)
            .map(|i| format!("{i}{}", "d".repeat(SEGMENT_LEN)))
            .collect();
        let relative = nested.join("/") + "/.gitattributes";
        let file = repo.path().join(&relative);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "* text=auto\n").unwrap();
        git(repo.path(), &["add", "."]);
        git(repo.path(), &["commit", "-q", "-m", "base"]);

        let dir = pool.path().join("s".repeat(SANDBOX_DIR_LEN));
        let checked_out = dir.join(&relative);
        assert!(checked_out.as_os_str().len() > MAX_PATH);

        add_detached(repo.path(), &dir, "HEAD").await.unwrap();
        assert!(checked_out.is_file());
    }
}
