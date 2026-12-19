//! 工作区 terminal session：常驻、可观测、可关闭的 shell。
//!
//! 详见 manager 模块文档与计划「Terminal Session Shell」。`shell_execute` 的 `mode="persistent"`
//! 与前端 / agent 的 read/wait/write/kill 都收敛到 [`TerminalSessionManager`]，
//! 由 Security Gateway（agent）与 Tauri command（前端 / 用户）共享同一个 `Arc`。

mod agent_grants;
mod backend;
mod backend_local;
mod backend_ssh;
mod bootstrap;
mod chunk;
mod cmd_tracking;
mod command_marker;
pub mod constants;
mod cwd;
pub mod default_shell_core;
pub(crate) mod git_env;
pub mod history;
mod logs;
mod manager;
pub(crate) mod outcome;
mod output;
mod session;
pub mod settings;
mod shell_integration;
mod types;
#[cfg(target_os = "macos")]
mod zsh_integration;

pub use manager::{CreateParams, RemoteTerminalTarget, TerminalSessionManager};
pub use types::{
    TerminalChunk, TerminalKind, TerminalOwner, TerminalReadResult, TerminalSessionInfo,
    TerminalShellKind, TerminalStatus, TerminalWaitResult, TerminalWaitUntil,
};

/// 测试用 resource 根：非 Windows 默认 shell 是 Bash，要在其下读到
/// `terminal/bash-integration.sh`（mac 分支，保护清单 §36）；Windows 用临时目录即可。
#[cfg(test)]
pub(crate) fn test_resource_dir(root: &std::path::Path) -> std::path::PathBuf {
    if cfg!(windows) {
        root.to_path_buf()
    } else {
        std::path::PathBuf::from("resources")
    }
}

#[cfg(test)]
mod agent_grant_tests;
#[cfg(all(test, unix))]
mod bash_command_done_tests;
#[cfg(test)]
mod bash_history_session_tests;
#[cfg(all(test, target_os = "windows"))]
mod cd_guard_session_tests;
#[cfg(all(test, target_os = "windows"))]
mod cmd_session_tests;
#[cfg(all(test, target_os = "windows"))]
mod cmd_startup_session_tests;
#[cfg(all(test, target_os = "windows"))]
mod history_preload_tests;
#[cfg(all(test, target_os = "windows"))]
mod persistent_session_tests;
#[cfg(all(test, target_os = "windows"))]
mod wait_failure_session_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{AccountScope, AccountScopeSnapshot};
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use std::time::Duration;

    fn manager(root: &Path) -> TerminalSessionManager {
        TerminalSessionManager::new(
            super::test_resource_dir(root),
            scope("user-a", root.to_path_buf()),
        )
    }

    fn scope(user_id: &str, user_root: PathBuf) -> Arc<AccountScope> {
        Arc::new(AccountScope::new(AccountScopeSnapshot {
            tenant_id: "tenant".into(),
            user_id: user_id.into(),
            user_hash: format!("hash-{user_id}"),
            user_root,
            ..Default::default()
        }))
    }

    fn echo_command(text: &str) -> String {
        // powershell 与 bash 都识别 `echo`，输出该文本一行。
        format!("echo {text}")
    }

    #[tokio::test]
    async fn create_persistent_session_streams_output() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = manager(dir.path());
        let info = mgr
            .create(CreateParams {
                owner: TerminalOwner::Agent,
                kind: TerminalKind::Local,
                shell: TerminalShellKind::default_for_platform(),
                shell_command_line: None,
                command: echo_command("stabledge_marker"),
                cwd: dir.path().to_path_buf(),
                remote: None,
            })
            .await
            .expect("create session");
        assert_eq!(info.owner, TerminalOwner::Agent);
        assert_eq!(info.status, TerminalStatus::Running);
        mgr.bind_agent_thread(&info.shell_id, "thread-a")
            .await
            .expect("bind creator thread");
        mgr.ensure_agent_thread_access(&info.shell_id, Some("thread-a"))
            .await
            .expect("creator thread may access its terminal");
        assert!(mgr
            .ensure_agent_thread_access(&info.shell_id, Some("thread-b"))
            .await
            .is_err());
        assert!(mgr
            .ensure_agent_thread_access(&info.shell_id, None)
            .await
            .is_err());

        let res = mgr
            .wait(&info.shell_id, 10, Some("stabledge_marker"), 0)
            .await
            .expect("wait");
        assert!(
            res.matched || res.output_delta.contains("stabledge_marker"),
            "expected marker in output, got {:?}",
            res.output_delta
        );

        // 日志文件落在工作区 .stabledge/.cache/terminal_log 下。
        assert!(info.log_path.contains("terminal_log"));

        // 必须收尾：持久 shell 不会自己退出，PTY 读取的 blocking task 就一直卡在
        // read 上，tokio runtime drop 会等它而永久挂起（ConPTY 下 read 返回 EOF，
        // 所以只有类 Unix 平台会挂）。
        mgr.kill(&info.shell_id, TerminalOwner::Agent)
            .await
            .expect("kill");
    }

    #[tokio::test]
    async fn agent_cannot_mutate_user_session() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = manager(dir.path());
        let info = mgr
            .create(CreateParams {
                owner: TerminalOwner::User,
                kind: TerminalKind::Local,
                shell: TerminalShellKind::default_for_platform(),
                shell_command_line: None,
                command: echo_command("hi"),
                cwd: dir.path().to_path_buf(),
                remote: None,
            })
            .await
            .expect("create user session");

        let write_err = mgr
            .write(&info.shell_id, "whoami", TerminalOwner::Agent)
            .await;
        assert!(write_err.is_err(), "agent must not write user session");

        let kill_err = mgr.kill(&info.shell_id, TerminalOwner::Agent).await;
        assert!(kill_err.is_err(), "agent must not kill user session");

        // 用户自己可以关闭。
        mgr.kill(&info.shell_id, TerminalOwner::User)
            .await
            .expect("user kills own session");
    }

    #[tokio::test]
    async fn kill_marks_session_terminated() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = manager(dir.path());
        let info = mgr
            .create(CreateParams {
                owner: TerminalOwner::Agent,
                kind: TerminalKind::Local,
                shell: TerminalShellKind::default_for_platform(),
                shell_command_line: None,
                command: echo_command("loop"),
                cwd: dir.path().to_path_buf(),
                remote: None,
            })
            .await
            .expect("create");
        mgr.kill(&info.shell_id, TerminalOwner::Agent)
            .await
            .expect("kill");
        // 等待 monitor 写回终止状态。
        let res = mgr.wait(&info.shell_id, 10, None, u64::MAX).await.unwrap();
        // wait 在终止后必 completed。
        tokio::time::sleep(Duration::from_millis(50)).await;
        let read = mgr.read(&info.shell_id).await.unwrap();
        assert!(
            read.status.is_terminal() || res.completed,
            "session should be terminal after kill, got {:?}",
            read.status
        );
    }

    /// shell 不响应 SIGHUP（启动阶段丢信号同理）时，kill 必须升级为 SIGKILL，
    /// 否则进程残留，PTY 读取任务卡住，runtime drop 永久挂起。
    #[cfg(unix)]
    #[tokio::test]
    async fn kill_escalates_when_shell_ignores_sighup() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = manager(dir.path());
        let info = mgr
            .create(CreateParams {
                owner: TerminalOwner::Agent,
                kind: TerminalKind::Local,
                shell: TerminalShellKind::default_for_platform(),
                shell_command_line: None,
                command: "trap '' HUP; echo hup_ignored".into(),
                cwd: dir.path().to_path_buf(),
                remote: None,
            })
            .await
            .expect("create");
        let pid = info.process_id.expect("local shell has pid") as libc::pid_t;
        let _ = mgr
            .wait(&info.shell_id, 10, Some("hup_ignored"), 0)
            .await
            .expect("wait");

        mgr.kill(&info.shell_id, TerminalOwner::Agent)
            .await
            .expect("kill");

        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while unsafe { libc::kill(pid, 0) } == 0 && std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_ne!(
            unsafe { libc::kill(pid, 0) },
            0,
            "shell ignoring SIGHUP must be killed"
        );
    }

    #[tokio::test]
    async fn wait_pattern_only_matches_output_after_cursor() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = manager(dir.path());
        let info = mgr
            .create(CreateParams {
                owner: TerminalOwner::Agent,
                kind: TerminalKind::Local,
                shell: TerminalShellKind::default_for_platform(),
                shell_command_line: None,
                command: echo_command("old_marker"),
                cwd: dir.path().to_path_buf(),
                remote: None,
            })
            .await
            .expect("create");

        let first = mgr
            .wait(&info.shell_id, 10, Some("old_marker"), 0)
            .await
            .expect("first wait");
        assert!(first.matched || first.output_delta.contains("old_marker"));

        // 旧输出后面还会接着重绘提示符（含命令行本身），等静默了再取 cursor。
        let settled_cursor = agent_grant_tests::settled_cursor(&mgr, &info.shell_id).await;

        let second = mgr
            .wait(&info.shell_id, 1, Some("old_marker"), settled_cursor)
            .await
            .expect("second wait");
        assert!(
            !second.matched,
            "pattern from old output must not match after cursor"
        );

        mgr.kill(&info.shell_id, TerminalOwner::Agent)
            .await
            .expect("kill");
    }

    #[tokio::test]
    async fn read_unknown_session_errors() {
        let mgr = manager(tempfile::tempdir().unwrap().path());
        assert!(mgr.read("does-not-exist").await.is_err());
    }

    #[tokio::test]
    async fn read_chunk_returns_incremental_base64_bytes() {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        let dir = tempfile::tempdir().unwrap();
        let mgr = manager(dir.path());
        let info = mgr
            .create(CreateParams {
                owner: TerminalOwner::Agent,
                kind: TerminalKind::Local,
                shell: TerminalShellKind::default_for_platform(),
                shell_command_line: None,
                command: echo_command("chunk_marker"),
                cwd: dir.path().to_path_buf(),
                remote: None,
            })
            .await
            .expect("create");

        // 等输出落入缓冲，再等到静默：标记后面还会接着来换行和提示符，不等的话两次读之间会多出字节。
        let _ = mgr
            .wait(&info.shell_id, 10, Some("chunk_marker"), 0)
            .await
            .expect("wait");
        agent_grant_tests::settled_cursor(&mgr, &info.shell_id).await;

        let first = mgr
            .read_chunk(&info.shell_id, 0)
            .await
            .expect("read chunk from 0");
        let decoded =
            String::from_utf8_lossy(&STANDARD.decode(first.data_base64.as_bytes()).expect("b64"))
                .to_string();
        assert!(decoded.contains("chunk_marker"), "got {decoded:?}");
        assert!(!first.truncated);

        // 从最新 cursor 起的增量应为空（无新输出）。
        let second = mgr
            .read_chunk(&info.shell_id, first.cursor)
            .await
            .expect("read chunk from cursor");
        assert!(second.data_base64.is_empty());
        assert_eq!(second.cursor, first.cursor);

        mgr.kill(&info.shell_id, TerminalOwner::Agent)
            .await
            .expect("kill");
    }

    #[tokio::test]
    async fn resize_unknown_session_errors() {
        let mgr = manager(tempfile::tempdir().unwrap().path());
        assert!(mgr.resize("does-not-exist", 24, 80).await.is_err());
    }

    #[tokio::test]
    async fn scope_change_hides_old_sessions_and_teardown_clears_them() {
        let dir = tempfile::tempdir().unwrap();
        let account_scope = scope("user-a", dir.path().join("a"));
        let mgr =
            TerminalSessionManager::new(super::test_resource_dir(dir.path()), Arc::clone(&account_scope));
        let info = mgr
            .create(CreateParams {
                owner: TerminalOwner::Agent,
                kind: TerminalKind::Local,
                shell: TerminalShellKind::default_for_platform(),
                shell_command_line: None,
                command: echo_command("scope_marker"),
                cwd: dir.path().to_path_buf(),
                remote: None,
            })
            .await
            .expect("create session in first scope");

        account_scope.replace(AccountScopeSnapshot {
            tenant_id: "tenant".into(),
            user_id: "user-b".into(),
            user_hash: "hash-user-b".into(),
            user_root: dir.path().join("b"),
            ..Default::default()
        });

        assert!(
            mgr.read(&info.shell_id).await.is_err(),
            "old scope session must not be reusable"
        );
        assert!(mgr.list().await.is_empty());
        mgr.kill_all().await;
        assert!(mgr.list().await.is_empty());
    }
}
