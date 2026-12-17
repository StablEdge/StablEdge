//! 后台 wait 的「出错立即唤醒」真跑回归（Windows）：命令中途报错但进程不退出时，带
//! `wake_on_failure` 的 wait 不必等满超时；不带时行为不变。标记用字符串拼接生成，只可能出现在真实输出里。

use super::*;
use crate::state::{AccountScope, AccountScopeSnapshot};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

const UNTIL_DONE: TerminalWaitUntil = TerminalWaitUntil::CommandDone;
/// 测试命令里的长睡眠：唤醒必须远早于它。
const QUICK: Duration = Duration::from_secs(15);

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

async fn create(
    mgr: &TerminalSessionManager,
    dir: &Path,
    shell: TerminalShellKind,
    command: &str,
) -> String {
    mgr.create(CreateParams {
        owner: TerminalOwner::Agent,
        kind: TerminalKind::Local,
        shell,
        shell_command_line: None,
        command: command.into(),
        cwd: dir.to_path_buf(),
        remote: None,
    })
    .await
    .expect("create")
    .shell_id
}

#[tokio::test]
async fn strong_marker_wakes_a_long_running_powershell_command() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let command = "Write-Output ('npm'+' ERR! code ELIFECYCLE'); Start-Sleep 60";
    let id = create(&mgr, dir.path(), TerminalShellKind::PowerShell, command).await;

    // 不带 wake_on_failure：行为不变，到点仍在跑。
    let plain = mgr.wait_until(&id, 4, None, 0, UNTIL_DONE).await.unwrap();
    assert!(!plain.command_done, "{:?}", plain.output_delta);
    assert_eq!(plain.failure_line, None);

    let started = Instant::now();
    let woken = mgr
        .wait_watching(&id, 50, None, 0, UNTIL_DONE, true)
        .await
        .unwrap();
    assert!(started.elapsed() < QUICK, "waited {:?}", started.elapsed());
    assert_eq!(
        woken.failure_line.as_deref(),
        Some("npm ERR! code ELIFECYCLE")
    );
    assert!(!woken.command_done && !woken.completed);
    assert_eq!(
        woken.status,
        TerminalStatus::Running,
        "the process is left alone"
    );

    // 游标前移后同一批错误不再唤醒。
    let again = mgr
        .wait_watching(&id, 3, None, woken.cursor, UNTIL_DONE, true)
        .await
        .unwrap();
    assert_eq!(again.failure_line, None, "{:?}", again.output_delta);
    let _ = mgr.kill(&id, TerminalOwner::Agent).await;
}

#[tokio::test]
async fn weak_markers_need_three_lines_in_a_real_session() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let two = "1..2 | ForEach-Object { Write-Output ('err'+'or: retry ' + $_) }; Start-Sleep 60";
    let id = create(&mgr, dir.path(), TerminalShellKind::PowerShell, two).await;
    let quiet = mgr
        .wait_watching(&id, 5, None, 0, UNTIL_DONE, true)
        .await
        .unwrap();
    assert_eq!(quiet.failure_line, None, "{:?}", quiet.output_delta);
    assert!(quiet.output_delta.contains("error: retry 2"));
    let _ = mgr.kill(&id, TerminalOwner::Agent).await;

    let three = "1..3 | ForEach-Object { Write-Output ('err'+'or: retry ' + $_) }; Start-Sleep 60";
    let id = create(&mgr, dir.path(), TerminalShellKind::PowerShell, three).await;
    let started = Instant::now();
    let woken = mgr
        .wait_watching(&id, 50, None, 0, UNTIL_DONE, true)
        .await
        .unwrap();
    assert!(started.elapsed() < QUICK, "waited {:?}", started.elapsed());
    assert_eq!(woken.failure_line.as_deref(), Some("error: retry 1"));
    let _ = mgr.kill(&id, TerminalOwner::Agent).await;
}

#[tokio::test]
async fn pattern_wait_on_cmd_is_woken_by_failure() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let command = "set M=Build FAILED.& call echo %M%& ping -n 60 127.0.0.1 >nul";
    let id = create(&mgr, dir.path(), TerminalShellKind::Cmd, command).await;
    let started = Instant::now();
    let woken = mgr
        .wait_watching(&id, 50, Some("NEVER_PRINTED"), 0, UNTIL_DONE, true)
        .await
        .unwrap();
    assert!(
        started.elapsed() < QUICK,
        "waited {:?}: {:?}",
        started.elapsed(),
        woken.output_delta
    );
    assert!(!woken.matched);
    assert_eq!(
        woken.failure_line.as_deref(),
        Some("Build FAILED."),
        "{:?}",
        woken.output_delta
    );
    let _ = mgr.kill(&id, TerminalOwner::Agent).await;
}

#[tokio::test]
async fn echoed_command_text_does_not_wake() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let id = create(&mgr, dir.path(), TerminalShellKind::PowerShell, "'READY'").await;
    let first = mgr.wait_until(&id, 30, None, 0, UNTIL_DONE).await.unwrap();
    assert!(first.command_done);
    let from = first.cursor;
    // 命令文本里有强标记（注释里），真实输出里没有失败：回显不算。
    let input = "Start-Sleep 2; Write-Output ('DO'+'NE') # npm ERR! only in the echo\n";
    mgr.write(&id, input, TerminalOwner::Agent).await.unwrap();
    let done = mgr
        .wait_watching(&id, 30, None, from, UNTIL_DONE, true)
        .await
        .unwrap();
    assert_eq!(done.failure_line, None, "{:?}", done.output_delta);
    assert!(done.command_done, "{:?}", done.output_delta);
    let _ = mgr.kill(&id, TerminalOwner::Agent).await;
}
