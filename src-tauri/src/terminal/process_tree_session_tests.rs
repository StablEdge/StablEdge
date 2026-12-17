//! 常驻会话整树结束实跑（仅 Windows）：kill / 回收 / 宿主退出时 shell 派生的进程一并结束。
//!
//! 两种 owner 都整树结束（用户 11-06 01:00 拍板，见 `ends_process_tree_on_close`）。

use super::ends_process_tree_on_close;
use crate::process::tree_test_support::{ProbeExe, PROBE_PING_COUNT};
use crate::state::{AccountScope, AccountScopeSnapshot};
use crate::terminal::{
    CreateParams, TerminalKind, TerminalOwner, TerminalSessionManager, TerminalShellKind,
};
use std::path::Path;
use std::sync::Arc;

const PING_TARGET: &str = "127.0.0.1";
const AGENT_THREAD: &str = "thread-tree";

/// 用户根与会话 cwd 同用用例的临时目录：User 会话启动时会打开 `user_root/user.db` 预载历史。
fn manager(root: &Path) -> TerminalSessionManager {
    TerminalSessionManager::new(
        root.to_path_buf(),
        Arc::new(AccountScope::new(AccountScopeSnapshot {
            tenant_id: "tenant".into(),
            user_id: "u".into(),
            user_hash: "hash-u".into(),
            user_root: root.to_path_buf(),
            ..Default::default()
        })),
    )
}

/// 前台跑 ping 孙进程（shell 是子进程）。
fn foreground(probe: &ProbeExe) -> String {
    format!(
        "& '{}' -n {PROBE_PING_COUNT} {PING_TARGET}",
        probe.path.display()
    )
}

/// 用 Start-Process 起后台进程（例如从终端打开的 dev server / 编辑器）。
fn detached(probe: &ProbeExe) -> String {
    format!(
        "Start-Process -FilePath '{}' -ArgumentList '-n','{PROBE_PING_COUNT}','{PING_TARGET}' -WindowStyle Hidden",
        probe.path.display()
    )
}

/// 会话日志落在 cwd 下，用临时目录（随用例结束删除）。
async fn create(
    mgr: &TerminalSessionManager,
    dir: &tempfile::TempDir,
    owner: TerminalOwner,
    command: String,
) -> String {
    mgr.create(CreateParams {
        owner,
        kind: TerminalKind::Local,
        shell: TerminalShellKind::PowerShell,
        shell_command_line: None,
        command,
        cwd: dir.path().to_path_buf(),
        remote: None,
    })
    .await
    .expect("create")
    .shell_id
}

#[test]
fn both_owners_end_the_process_tree() {
    assert!(ends_process_tree_on_close(TerminalOwner::Agent));
    assert!(ends_process_tree_on_close(TerminalOwner::User));
}

#[tokio::test]
async fn agent_session_kill_terminates_grandchild() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mgr = manager(dir.path());
    let probe = ProbeExe::new("agent-kill");
    let id = create(&mgr, &dir, TerminalOwner::Agent, foreground(&probe)).await;
    let grandchild = probe.wait_spawned().await;
    mgr.kill(&id, TerminalOwner::Agent).await.expect("kill");
    grandchild.assert_gone();
}

#[tokio::test]
async fn user_session_kill_terminates_start_process_child() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mgr = manager(dir.path());
    let probe = ProbeExe::new("user-kill");
    let id = create(&mgr, &dir, TerminalOwner::User, detached(&probe)).await;
    let detached = probe.wait_spawned().await;
    mgr.kill(&id, TerminalOwner::User).await.expect("kill");
    detached.assert_gone();
}

#[tokio::test]
async fn kill_agent_thread_terminates_grandchild() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mgr = manager(dir.path());
    let probe = ProbeExe::new("thread-kill");
    let id = create(&mgr, &dir, TerminalOwner::Agent, foreground(&probe)).await;
    mgr.bind_agent_thread(&id, AGENT_THREAD)
        .await
        .expect("bind");
    let grandchild = probe.wait_spawned().await;
    assert_eq!(mgr.kill_agent_thread(AGENT_THREAD).await, 1);
    grandchild.assert_gone();
}

/// 宿主退出与账号切换都走 `kill_all`：两种 owner 的会话都整树结束。
#[tokio::test]
async fn kill_all_terminates_trees_of_both_owners() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mgr = manager(dir.path());
    let agent_probe = ProbeExe::new("all-agent");
    let user_probe = ProbeExe::new("all-user");
    create(&mgr, &dir, TerminalOwner::Agent, foreground(&agent_probe)).await;
    create(&mgr, &dir, TerminalOwner::User, detached(&user_probe)).await;
    let agent_child = agent_probe.wait_spawned().await;
    let user_child = user_probe.wait_spawned().await;
    mgr.kill_all().await;
    agent_child.assert_gone();
    user_child.assert_gone();
}
