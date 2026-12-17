//! 真实 Windows CMD 常驻会话：Agent 写进去的命令带回真实退出码（Q-44 B，见 `cmd_tracking`）。
//!
//! 每条都走 `write(Agent)` + `wait_until(CommandDone)`，与 sidecar 的 terminal write / wait 同路径。

use super::*;
use crate::state::{AccountScope, AccountScopeSnapshot};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

const DONE: TerminalWaitUntil = TerminalWaitUntil::CommandDone;
const AGENT: TerminalOwner = TerminalOwner::Agent;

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
    cwd: &Path,
    owner: TerminalOwner,
    command: &str,
) -> String {
    mgr.create(CreateParams {
        owner,
        kind: TerminalKind::Local,
        shell: TerminalShellKind::Cmd,
        shell_command_line: None,
        command: command.into(),
        cwd: cwd.to_path_buf(),
        remote: None,
    })
    .await
    .expect("create cmd")
    .shell_id
}

/// 写一行（或多行）并等到命令跑完；返回 agent 看到的新输出与退出码。
async fn run(mgr: &TerminalSessionManager, id: &str, input: &str) -> (String, Option<i32>) {
    let from = mgr.read(id).await.unwrap().cursor;
    mgr.write(id, input, AGENT).await.unwrap();
    finish(mgr, id, from, input).await
}

async fn finish(
    mgr: &TerminalSessionManager,
    id: &str,
    from: u64,
    what: &str,
) -> (String, Option<i32>) {
    let res = mgr.wait_until(id, 30, None, from, DONE).await.unwrap();
    assert!(res.command_done_supported);
    assert!(res.command_done, "{what}: {:?}", res.output_delta);
    let out = res.output_delta;
    assert!(!out.contains("%__SE_"), "tokens leak: {out:?}");
    assert!(!out.contains("& call"), "suffix expansion leaks: {out:?}");
    assert!(!out.contains("633;"), "marker leaks: {out:?}");
    let done = mgr.finished_command(id).await.expect("finished");
    assert_eq!(done.code, res.command_exit_code, "{what}");
    (out, res.command_exit_code)
}

#[tokio::test]
async fn agent_cmd_reports_the_real_exit_code_of_each_command() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let id = create(&mgr, dir.path(), AGENT, "cmd /c exit 3").await;
    let (_, code) = finish(&mgr, &id, 0, "initial").await;
    assert_eq!(code, Some(3));

    // 上一行的码在下一行解析时的 %errorlevel% 里还在；本行 echo 自己算成功。
    let (out, code) = run(&mgr, &id, "echo prev=%errorlevel%\n").await;
    assert!(out.contains("prev=3"), "{out:?}");
    assert_eq!(code, Some(0));

    let (out, code) = run(&mgr, &id, "nosuchcmd_zz\n").await;
    assert!(out.contains("nosuchcmd_zz"), "{out:?}");
    assert_eq!(code, Some(9009));
    // `^` 拆开标记：只有真实输出里才会出现完整的 AND_RAN（回显里是 AND_^RAN）。
    let (out, code) = run(&mgr, &id, "cmd /c exit 4 && echo AND_^RAN\n").await;
    assert!(!out.contains("AND_RAN"), "{out:?}");
    assert_eq!(code, Some(4));
    // `||` 后面的 echo 不改 ERRORLEVEL：CMD 自己的口径就是 5。
    let (out, code) = run(&mgr, &id, "cmd /c exit 5 || echo OR_^RAN\n").await;
    assert!(out.contains("OR_RAN"), "{out:?}");
    assert_eq!(code, Some(5));
    assert_eq!(run(&mgr, &id, "echo a | findstr zzz\n").await.1, Some(1));
    assert_eq!(run(&mgr, &id, "cd nope_dir_zz\n").await.1, Some(1));
    assert_eq!(
        run(&mgr, &id, "if 1==1 echo x & cmd /c exit 8\n").await.1,
        Some(8)
    );
    let _ = mgr.kill(&id, AGENT).await;
}

#[tokio::test]
async fn agent_cmd_keeps_percent_quotes_and_redirection_intact() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let id = create(&mgr, dir.path(), AGENT, "").await;
    let (out, code) = run(&mgr, &id, "echo 10^0%\n").await;
    assert!(out.contains("100%"), "{out:?}");
    assert_eq!(code, Some(0));
    let (out, _) = run(&mgr, &id, "echo \"q & x\" %PATHEXT:~0,4%\n").await;
    assert!(out.contains("\"q & x\" .COM"), "{out:?}");
    run(&mgr, &id, "set X=foo\n").await;
    let (out, _) = run(&mgr, &id, "echo [%X%]\n").await;
    assert!(
        out.contains("[foo]"),
        "no trailing space from the suffix: {out:?}"
    );
    run(&mgr, &id, "echo hi>out.txt\n").await;
    let written = std::fs::read_to_string(dir.path().join("out.txt")).unwrap();
    assert_eq!(written, "hi\r\n");
    // 引号没配对：不接后缀，回到提示符兜底，码读不到。
    let (_, code) = run(&mgr, &id, "echo \"odd\n").await;
    assert_eq!(code, None, "never guess 0");
    let _ = mgr.kill(&id, AGENT).await;
}

#[tokio::test]
async fn agent_cmd_multi_line_blocks_and_fallbacks() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let id = create(&mgr, dir.path(), AGENT, "").await;
    let (out, code) = run(&mgr, &id, "cmd /c exit 2\necho SEC^OND\n").await;
    assert!(out.contains("SECOND"), "waited for the last line: {out:?}");
    assert_eq!(code, Some(0));
    assert_eq!(
        run(&mgr, &id, "if 1==1 (\ncmd /c exit 6\n)\n").await.1,
        Some(6)
    );
    assert_eq!(run(&mgr, &id, "echo one ^\ntwo\n").await.1, Some(0));
    // 后缀跑不到的几种：都靠回到提示符判跑完，码报不出来。
    assert_eq!(run(&mgr, &id, "if 1==2 echo no\n").await.1, None);
    assert_eq!(run(&mgr, &id, "rem nothing\n").await.1, None);
    let (out, code) = run(&mgr, &id, "for %i in (a b) do @echo F%i\n").await;
    assert!(out.contains("Fa") && out.contains("Fb"), "{out:?}");
    assert_eq!(code, None);
    // 括号包起来的 for 只出一个结束标记。
    assert_eq!(
        run(&mgr, &id, "(for %i in (a b) do @echo F%i)\n").await.1,
        Some(0)
    );
    let _ = mgr.kill(&id, AGENT).await;
}

#[tokio::test]
async fn agent_cmd_waits_for_running_and_interactive_commands() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let id = create(&mgr, dir.path(), AGENT, "").await;
    let from = mgr.read(&id).await.unwrap().cursor;
    mgr.write(&id, "ping -n 3 127.0.0.1 >nul\n", AGENT)
        .await
        .unwrap();
    let early = mgr.wait_until(&id, 1, None, from, DONE).await.unwrap();
    assert!(!early.command_done, "{:?}", early.output_delta);
    assert_eq!(finish(&mgr, &id, from, "ping").await.1, Some(0));

    // set /p 等输入时写进去的是回答，原样发、不当新命令。
    let from = mgr.read(&id).await.unwrap().cursor;
    mgr.write(&id, "set /p ANS=Name? \n", AGENT).await.unwrap();
    let asking = mgr.wait_until(&id, 2, None, from, DONE).await.unwrap();
    assert!(!asking.command_done, "{:?}", asking.output_delta);
    mgr.write(&id, "bob\n", AGENT).await.unwrap();
    assert_eq!(finish(&mgr, &id, from, "set /p").await.1, Some(0));
    let (out, _) = run(&mgr, &id, "echo got %ANS%\n").await;
    assert!(out.contains("got bob"), "{out:?}");

    // 用户在卡片里按 Ctrl+C 打断：命令照样回到提示符，带回被打断程序的码；Ctrl+C 连后缀里
    // 记码那步也打掉时码报不出来。两种都行，就是不能是上一条命令留下的 0。
    let from = mgr.read(&id).await.unwrap().cursor;
    mgr.write(&id, "ping -n 30 127.0.0.1 >nul\n", AGENT)
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(1500)).await;
    mgr.write(&id, "\x03", TerminalOwner::User).await.unwrap();
    let (_, code) = finish(&mgr, &id, from, "ctrl+c").await;
    assert_ne!(code, Some(0));
    assert_eq!(run(&mgr, &id, "echo after\n").await.1, Some(0));

    // 显式 exit：shell 进程自己退出，码是进程码。
    mgr.write(&id, "exit /b 7\n", AGENT).await.unwrap();
    let gone = mgr.wait_until(&id, 30, None, 0, DONE).await.unwrap();
    assert!(gone.completed);
    assert_eq!(gone.exit_code, Some(7));
}

#[tokio::test]
async fn user_cmd_is_left_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let user = TerminalOwner::User;
    let id = create(&mgr, dir.path(), user, "").await;
    tokio::time::sleep(Duration::from_millis(700)).await;
    // 用当前的后缀记号：Agent 会话里它会展开，用户会话没注入就原样。
    let token = format!("[{}]", super::cmd_tracking::DONE_TOKEN);
    mgr.write(&id, &format!("echo {token}\r"), user)
        .await
        .unwrap();
    let res = mgr.wait(&id, 1, None, 0).await.unwrap();
    assert!(!res.command_done_supported);
    // 读原始字节：agent 文本会剔掉记号。没注入环境变量，CMD 原样出现两次（回显 + 输出）。
    use base64::Engine as _;
    let mut raw = String::new();
    for _ in 0..25 {
        let chunk = mgr.read_chunk(&id, 0).await.unwrap();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(chunk.data_base64)
            .unwrap();
        raw = String::from_utf8_lossy(&bytes).into_owned();
        if raw.matches(&token).count() >= 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    assert_eq!(raw.matches(&token).count(), 2, "{raw:?}");
    assert!(!raw.contains("633;"), "{raw:?}");
    let _ = mgr.kill(&id, user).await;
}
