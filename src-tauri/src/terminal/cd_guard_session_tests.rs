//! 真跑 PowerShell 常驻会话的「Agent 的 cd 失败就停本行」回归（Q-47，Windows）：停的是这一行，
//! 不是会话——之后的新命令照常执行并拿到自己的码；用户终端不受影响。标记用字符串拼接生成。

use super::*;
use crate::state::{AccountScope, AccountScopeSnapshot};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

const UNTIL_DONE: TerminalWaitUntil = TerminalWaitUntil::CommandDone;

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

async fn create(mgr: &TerminalSessionManager, dir: &Path, owner: TerminalOwner) -> String {
    let info = mgr
        .create(CreateParams {
            owner,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::PowerShell,
            shell_command_line: None,
            command: "Write-Output ('RE'+'ADY')".into(),
            cwd: dir.to_path_buf(),
            remote: None,
        })
        .await
        .expect("create");
    let first = mgr
        .wait_until(&info.shell_id, 30, None, 0, UNTIL_DONE)
        .await
        .unwrap();
    assert!(first.command_done, "startup: {:?}", first.output_delta);
    info.shell_id
}

/// 发一行命令并等它跑完：返回（这条命令的输出，会话记下的结束信息）。用户会话走 PSReadLine，
/// 回车按 xterm 的 `\r` 发；agent 会话按整行 `\n`。
async fn run_line(
    mgr: &TerminalSessionManager,
    id: &str,
    owner: TerminalOwner,
    line: &str,
) -> (String, outcome::FinishedCommand) {
    let from = settled_cursor(mgr, id).await;
    let enter = if owner == TerminalOwner::User {
        '\r'
    } else {
        '\n'
    };
    mgr.write(id, &format!("{line}{enter}"), owner)
        .await
        .unwrap();
    let res = mgr
        .wait_until(id, 30, None, from, UNTIL_DONE)
        .await
        .unwrap();
    assert!(res.command_done, "{line}: {:?}", res.output_delta);
    let done = mgr.finished_command(id).await.expect("finished");
    assert_eq!(done.code, res.command_exit_code, "{line}");
    (res.output_delta, done)
}

#[tokio::test]
async fn failed_cd_stops_only_that_line_and_the_session_keeps_going() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("sub")).unwrap();
    let mgr = manager(dir.path());
    let agent = TerminalOwner::Agent;
    let id = create(&mgr, dir.path(), agent).await;

    let (out, done) = run_line(
        &mgr,
        &id,
        agent,
        "cd nope_dir_x; Write-Output ('AFTER'+'_CD')",
    )
    .await;
    assert!(!out.contains("AFTER_CD"), "{out:?}");
    assert_eq!((done.code, done.cd_stopped), (Some(1), true), "{out:?}");
    let outcome = outcome::ShellOutcome::from_read(TerminalStatus::Running, None, Some(done));
    assert_eq!(outcome.hint, Some(outcome::ShellEndHint::CdFailed));

    // 会话没关：新命令照常执行，拿到自己的码，不再带 cd 标注。
    let (_, native) = run_line(&mgr, &id, agent, "cmd /c exit 3").await;
    assert_eq!((native.code, native.cd_stopped), (Some(3), false));
    let (out, ok) = run_line(
        &mgr,
        &id,
        agent,
        "cd sub; Write-Output ((Split-Path -Leaf $PWD)+'_OK')",
    )
    .await;
    assert!(out.contains("sub_OK"), "{out:?}");
    assert_eq!((ok.code, ok.cd_stopped), (Some(0), false));
    let (_, cmdlet) = run_line(&mgr, &id, agent, "Get-Item missing_file_x").await;
    assert_eq!((cmdlet.code, cmdlet.cd_stopped), (Some(1), false));

    // 显式 -ErrorAction Continue：照写执行，后续语句跑了，不标 cd。
    let line = "cd nope_dir_x -ErrorAction Continue; Write-Output ('AFTER'+'_CONT')";
    let (out, cont) = run_line(&mgr, &id, agent, line).await;
    assert!(out.contains("AFTER_CONT"), "{out:?}");
    assert!(!cont.cd_stopped);
    let line = "cd nope_dir_x -ErrorAction Continue; cmd /c exit 4";
    let (_, cont_native) = run_line(&mgr, &id, agent, line).await;
    assert_eq!((cont_native.code, cont_native.cd_stopped), (Some(4), false));
    let _ = mgr.kill(&id, agent).await;
}

#[tokio::test]
async fn user_terminal_keeps_default_cd_behaviour() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let user = TerminalOwner::User;
    let id = create(&mgr, dir.path(), user).await;
    let (out, done) = run_line(
        &mgr,
        &id,
        user,
        "cd nope_dir_x; Write-Output ('AFTER'+'_USER')",
    )
    .await;
    assert!(out.contains("AFTER_USER"), "{out:?}");
    assert_eq!((done.code, done.cd_stopped), (Some(0), false));
    let _ = mgr.kill(&id, user).await;
}
