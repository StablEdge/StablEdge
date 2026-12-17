//! 真实 Windows CMD 常驻会话的启动：输出可读、起始目录是工作区（含中文路径与 `\\?\` 前缀）、
//! 初始化命令不外露。从 `mod.rs` 的内联测试原样迁出。

use super::*;
use crate::state::{AccountScope, AccountScopeSnapshot};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

fn manager(root: &Path) -> TerminalSessionManager {
    TerminalSessionManager::new(
        root.to_path_buf(),
        Arc::new(AccountScope::new(AccountScopeSnapshot {
            tenant_id: "tenant".into(),
            user_id: "user-a".into(),
            user_hash: "hash-user-a".into(),
            user_root: root.to_path_buf(),
            ..Default::default()
        })),
    )
}

fn echo_command(text: &str) -> String {
    format!("echo {text}")
}

#[tokio::test]
async fn create_cmd_session_streams_output() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let info = mgr
        .create(CreateParams {
            owner: TerminalOwner::User,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::Cmd,
            shell_command_line: None,
            command: echo_command("cmd_marker"),
            cwd: dir.path().to_path_buf(),
            remote: None,
        })
        .await
        .expect("create cmd session");
    assert_eq!(info.shell, TerminalShellKind::Cmd);

    let mut cursor = 0;
    let mut found = false;
    for _ in 0..5 {
        let res = mgr
            .wait(&info.shell_id, 10, Some("cmd_marker"), cursor)
            .await
            .expect("wait cmd output");
        found = res.matched || res.output_delta.contains("cmd_marker");
        cursor = res.cursor;
        if found || res.completed {
            break;
        }
    }
    if !found {
        let read = mgr.read(&info.shell_id).await.expect("read cmd output");
        found = read.output.contains("cmd_marker");
    }
    assert!(found, "expected cmd marker in output");

    mgr.kill(&info.shell_id, TerminalOwner::User)
        .await
        .expect("kill cmd session");
}

#[tokio::test]
async fn create_cmd_session_starts_in_workspace_cwd() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let info = mgr
        .create(CreateParams {
            owner: TerminalOwner::User,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::Cmd,
            shell_command_line: None,
            command: String::new(),
            cwd: dir.path().to_path_buf(),
            remote: None,
        })
        .await
        .expect("create cmd session");

    tokio::time::sleep(Duration::from_millis(700)).await;
    let startup = mgr.read(&info.shell_id).await.expect("read cmd startup");
    let startup_lower = startup.output.to_ascii_lowercase();
    assert!(
        !startup_lower.contains("chcp 65001") && !startup_lower.contains("cd /d"),
        "CMD initialization must not leak into visible output: {}",
        startup.output
    );
    mgr.write(&info.shell_id, "echo %CD%\r\n", TerminalOwner::User)
        .await
        .expect("write cd probe");

    let mut found = false;
    for _ in 0..8 {
        tokio::time::sleep(Duration::from_millis(200)).await;
        let read = mgr.read(&info.shell_id).await.expect("read cmd cwd");
        let normalized = read.output.replace('/', "\\");
        if normalized.contains(dir.path().to_string_lossy().as_ref()) {
            found = true;
            break;
        }
    }
    assert!(found, "expected cmd cwd to match workspace, got output");

    mgr.kill(&info.shell_id, TerminalOwner::User)
        .await
        .expect("kill cmd session");
}

#[tokio::test]
async fn create_cmd_session_unicode_cwd_with_saved_command_line() {
    let dir = tempfile::tempdir().unwrap();
    let unicode = dir.path().join("日常工作");
    std::fs::create_dir_all(&unicode).unwrap();
    let mgr = manager(dir.path());
    let info = mgr
        .create(CreateParams {
            owner: TerminalOwner::User,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::Cmd,
            shell_command_line: Some(r#"cmd.exe /Q /D /K "chcp 65001 > nul""#.into()),
            command: String::new(),
            cwd: unicode.clone(),
            remote: None,
        })
        .await
        .expect("create cmd session");

    tokio::time::sleep(Duration::from_millis(700)).await;
    mgr.write(&info.shell_id, "echo %CD%\r\n", TerminalOwner::User)
        .await
        .expect("write cd probe");

    let mut found = false;
    for _ in 0..10 {
        tokio::time::sleep(Duration::from_millis(200)).await;
        let read = mgr.read(&info.shell_id).await.expect("read cmd cwd");
        let normalized = read.output.replace('/', "\\");
        if normalized.contains("日常工作") {
            found = true;
            break;
        }
    }
    assert!(
        found,
        "expected cmd cwd to match unicode workspace, got output"
    );

    mgr.kill(&info.shell_id, TerminalOwner::User)
        .await
        .expect("kill cmd session");
}

#[tokio::test]
async fn create_cmd_session_unicode_cwd_with_extended_path_prefix() {
    let dir = tempfile::tempdir().unwrap();
    let unicode = dir.path().join("日常工作").join("崇远");
    std::fs::create_dir_all(&unicode).unwrap();
    let canonical = unicode.canonicalize().unwrap();
    assert!(
        canonical.to_string_lossy().contains("日常工作"),
        "expected unicode path"
    );

    let mgr = manager(dir.path());
    let info = mgr
        .create(CreateParams {
            owner: TerminalOwner::User,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::Cmd,
            shell_command_line: Some(r#"cmd.exe /Q /D /K "chcp 65001 > nul""#.into()),
            command: String::new(),
            cwd: canonical,
            remote: None,
        })
        .await
        .expect("create cmd session");

    tokio::time::sleep(Duration::from_millis(700)).await;
    mgr.write(&info.shell_id, "echo %CD%\r\n", TerminalOwner::User)
        .await
        .expect("write cd probe");

    let mut found = false;
    for _ in 0..10 {
        tokio::time::sleep(Duration::from_millis(200)).await;
        let read = mgr.read(&info.shell_id).await.expect("read cmd cwd");
        if read.output.contains("日常工作") {
            found = true;
            break;
        }
    }
    assert!(
        found,
        "expected cmd cwd to match nested unicode workspace, got output"
    );

    mgr.kill(&info.shell_id, TerminalOwner::User)
        .await
        .expect("kill cmd session");
}
