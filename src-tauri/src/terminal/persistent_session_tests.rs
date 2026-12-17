//! 真实 Windows PowerShell 常驻会话的交互回归：首条命令之后仍能继续 write 执行，
//! wait 的 pattern 不被命令回显提前命中，agent 读到的文本不含集成标记。
//!
//! 标记用字符串拼接（`'PI'+'NG'`）生成，保证只可能出现在真实输出里。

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
            user_id: "u".into(),
            user_hash: "hash-u".into(),
            user_root: root.to_path_buf(),
            ..Default::default()
        })),
    )
}

async fn settled_cursor(mgr: &TerminalSessionManager, shell_id: &str) -> u64 {
    let mut cursor = mgr.read(shell_id).await.unwrap().cursor;
    loop {
        tokio::time::sleep(Duration::from_millis(400)).await;
        let next = mgr.read(shell_id).await.unwrap().cursor;
        if next == cursor {
            return cursor;
        }
        cursor = next;
    }
}

#[tokio::test]
async fn powershell_session_keeps_accepting_commands_after_the_first() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let info = mgr
        .create(CreateParams {
            owner: TerminalOwner::Agent,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::PowerShell,
            shell_command_line: None,
            command: "Write-Output ('RE'+'ADY')".into(),
            cwd: dir.path().to_path_buf(),
            remote: None,
        })
        .await
        .expect("create");
    let id = info.shell_id.as_str();

    assert!(mgr.wait(id, 20, Some("READY"), 0).await.unwrap().matched);
    let cursor = settled_cursor(&mgr, id).await;
    let startup = mgr.read(id).await.unwrap().output;
    assert!(
        !startup.contains(">>"),
        "stuck in continuation prompt: {startup:?}"
    );
    assert!(
        !startup.contains("633;"),
        "integration markers leaked: {startup:?}"
    );

    for marker in [("PI", "NG"), ("PO", "NG")] {
        let from = settled_cursor(&mgr, id).await.max(cursor);
        let command = format!("Write-Output ('{}'+'{}')\n", marker.0, marker.1);
        mgr.write(id, &command, TerminalOwner::Agent).await.unwrap();
        let expected = format!("{}{}", marker.0, marker.1);
        let res = mgr.wait(id, 15, Some(&expected), from).await.unwrap();
        assert!(res.matched, "write not executed: {:?}", res.output_delta);
    }

    let from = settled_cursor(&mgr, id).await;
    mgr.write(
        id,
        "Start-Sleep 3; Write-Output 'ECHO_DONE'\n",
        TerminalOwner::Agent,
    )
    .await
    .unwrap();
    let early = mgr.wait(id, 1, Some("ECHO_DONE"), from).await.unwrap();
    assert!(
        !early.matched,
        "pattern matched the echo: {:?}",
        early.output_delta
    );
    let done = mgr.wait(id, 15, Some("ECHO_DONE"), from).await.unwrap();
    assert!(done.matched, "real output missed: {:?}", done.output_delta);

    let _ = mgr.kill(id, TerminalOwner::Agent).await;
}

#[tokio::test]
async fn waits_return_at_once_when_the_command_is_already_back_at_the_prompt() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let info = mgr
        .create(CreateParams {
            owner: TerminalOwner::Agent,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::PowerShell,
            shell_command_line: None,
            command: "'QU'+'ICK'".into(),
            cwd: dir.path().to_path_buf(),
            remote: None,
        })
        .await
        .expect("create");
    let id = info.shell_id.as_str();
    let first = mgr
        .wait_until(id, 30, None, 0, TerminalWaitUntil::CommandDone)
        .await
        .unwrap();
    assert!(first.command_done, "command: {:?}", first.output_delta);

    // 结束标记已被读走后再等：正则式 pattern 永远不会命中，旧逻辑会耗满超时。
    let from = settled_cursor(&mgr, id).await;
    let started = std::time::Instant::now();
    let by_pattern = mgr.wait(id, 20, Some("QUICK|error"), from).await.unwrap();
    assert!(!by_pattern.matched);
    assert!(by_pattern.command_done);
    assert_eq!(by_pattern.command_exit_code, Some(0));
    let by_done = mgr
        .wait_until(id, 20, None, from, TerminalWaitUntil::CommandDone)
        .await
        .unwrap();
    assert!(by_done.command_done);
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "waited {:?} on an idle shell",
        started.elapsed()
    );
    let _ = mgr.kill(id, TerminalOwner::Agent).await;
}

#[tokio::test]
async fn wait_until_command_done_follows_each_command_in_a_persistent_shell() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let create = |shell, command: &str| CreateParams {
        owner: TerminalOwner::Agent,
        kind: TerminalKind::Local,
        shell,
        shell_command_line: None,
        command: command.into(),
        cwd: dir.path().to_path_buf(),
        remote: None,
    };
    let until_done = TerminalWaitUntil::CommandDone;
    let info = mgr
        .create(create(
            TerminalShellKind::PowerShell,
            "Start-Sleep 2; 'FIR'+'ST'",
        ))
        .await
        .expect("create");
    let id = info.shell_id.as_str();

    let first = mgr.wait_until(id, 30, None, 0, until_done).await.unwrap();
    assert!(
        first.command_done,
        "first command: {:?}",
        first.output_delta
    );
    assert!(first.output_delta.contains("FIRST"));
    assert_eq!(first.command_exit_code, Some(0));
    assert!(!first.completed, "the shell itself keeps running");

    let from = settled_cursor(&mgr, id).await;
    mgr.write(
        id,
        "Start-Sleep 3; Get-Item missing_file_x\n",
        TerminalOwner::Agent,
    )
    .await
    .unwrap();
    let early = mgr.wait_until(id, 1, None, from, until_done).await.unwrap();
    assert!(
        !early.command_done,
        "done before the sleep: {:?}",
        early.output_delta
    );
    let failed = mgr
        .wait_until(id, 30, None, from, until_done)
        .await
        .unwrap();
    assert!(
        failed.command_done,
        "second command: {:?}",
        failed.output_delta
    );
    assert_eq!(failed.command_exit_code, Some(1));
    let _ = mgr.kill(id, TerminalOwner::Agent).await;

    // 用户自己开的 CMD 不接后缀，仍报不支持、只能靠 pattern（Agent 的 CMD 见 cmd_session_tests）。
    let user_cmd = CreateParams {
        owner: TerminalOwner::User,
        ..create(TerminalShellKind::Cmd, "ping -n 30 127.0.0.1")
    };
    let cmd = mgr.create(user_cmd).await.expect("create cmd");
    let unsupported = mgr
        .wait_until(&cmd.shell_id, 30, None, 0, until_done)
        .await
        .unwrap();
    assert!(!unsupported.command_done_supported);
    assert!(!unsupported.command_done);
    let by_pattern = mgr
        .wait_until(&cmd.shell_id, 30, Some("127.0.0.1"), 0, until_done)
        .await
        .unwrap();
    assert!(by_pattern.matched, "pattern: {:?}", by_pattern.output_delta);
    let _ = mgr.kill(&cmd.shell_id, TerminalOwner::User).await;
}

#[tokio::test]
async fn agent_powershell_session_handles_utf8_files_and_native_output() {
    let dir = tempfile::Builder::new().prefix("编码_").tempdir().unwrap();
    std::fs::write(dir.path().join("nobom.txt"), "无BOM内容".as_bytes()).unwrap();
    let mgr = manager(dir.path());
    let info = mgr
        .create(CreateParams {
            owner: TerminalOwner::Agent,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::PowerShell,
            shell_command_line: None,
            command: "Get-Content nobom.txt".into(),
            cwd: dir.path().to_path_buf(),
            remote: None,
        })
        .await
        .expect("create");
    let id = info.shell_id.as_str();

    let read = mgr.wait(id, 20, Some("无BOM内容"), 0).await.unwrap();
    assert!(read.matched, "utf-8 file garbled: {:?}", read.output_delta);

    let from = settled_cursor(&mgr, id).await;
    mgr.write(
        id,
        "$captured = cmd /c \"echo 原生输出\"; 'cap' + 'tured:' + $captured\n",
        TerminalOwner::Agent,
    )
    .await
    .unwrap();
    let native = mgr
        .wait(id, 15, Some("captured:原生输出"), from)
        .await
        .unwrap();
    assert!(
        native.matched,
        "native output garbled: {:?}",
        native.output_delta
    );

    let _ = mgr.kill(id, TerminalOwner::Agent).await;
}

#[tokio::test]
async fn idle_reclaim_waits_for_the_real_command_to_finish() {
    use super::constants::AGENT_IDLE_TIMEOUT_SECS;
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let info = mgr
        .create(CreateParams {
            owner: TerminalOwner::Agent,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::PowerShell,
            shell_command_line: None,
            command: "Start-Sleep 3; 'DO'+'NE'".into(),
            cwd: dir.path().to_path_buf(),
            remote: None,
        })
        .await
        .expect("create");
    let id = info.shell_id.as_str();
    mgr.bind_agent_thread(id, "thread-idle").await.unwrap();
    let idle_after = Duration::from_secs(AGENT_IDLE_TIMEOUT_SECS);
    let past_timeout = || tokio::time::Instant::now() + idle_after + Duration::from_secs(1);

    // 命令还在跑：即使按时钟早已超时也不回收。
    let running = mgr.reclaim_idle_agent_sessions(past_timeout(), idle_after);
    assert_eq!(running.await, 0);

    let done = mgr
        .wait_until(id, 30, None, 0, TerminalWaitUntil::CommandDone)
        .await
        .unwrap();
    assert!(done.command_done, "command: {:?}", done.output_delta);
    let idle = mgr.reclaim_idle_agent_sessions(past_timeout(), idle_after);
    assert_eq!(idle.await, 1, "back at the prompt, so it is idle");
    assert!(
        mgr.read(id).await.is_err(),
        "reclaimed session leaves the registry"
    );
}
