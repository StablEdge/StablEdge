//! M7 回归（macOS / Linux 真实 Bash PTY）：常驻会话的 `wait(until=command_done)` 只在
//! 顶层命令真正跑完时返回——启动时的工作目录切换、首个提示符、嵌套 shell / 管道 /
//! 子 shell / 脚本里的子命令都不能提前给出「命令已结束」。
//!
//! 修复前宿主往 PTY 写 `cd "<cwd>"\n<命令>\n`，`cd` 这一行自己的结束标记在 0.01s 内到达，
//! 长命令（cargo test、门禁脚本）还在跑 wait 就返回了。

use super::*;
use crate::state::{AccountScope, AccountScopeSnapshot};
use futures_util::FutureExt;
use std::future::Future;
use std::panic::AssertUnwindSafe;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// 单个测试主体的上限：bash 会话卡住时测试失败，而不是让整个 `cargo test` 挂住。
const BODY_TIMEOUT: Duration = Duration::from_secs(90);

fn manager() -> TerminalSessionManager {
    // 必须是绝对路径：bash 以 tempdir 为工作目录启动，相对的 `--rcfile resources/…`
    // 会找不到集成脚本，结束标记永远不来。
    TerminalSessionManager::new(
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources"),
        Arc::new(AccountScope::new(AccountScopeSnapshot {
            tenant_id: "tenant".into(),
            user_id: "u".into(),
            user_hash: "hash-u".into(),
            user_root: PathBuf::from("."),
            ..Default::default()
        })),
    )
}

fn bash(command: &str, cwd: &std::path::Path) -> CreateParams {
    CreateParams {
        owner: TerminalOwner::Agent,
        kind: TerminalKind::Local,
        shell: TerminalShellKind::Bash,
        shell_command_line: None,
        command: command.into(),
        cwd: cwd.to_path_buf(),
        remote: None,
    }
}

const UNTIL_DONE: TerminalWaitUntil = TerminalWaitUntil::CommandDone;

/// 跑测试主体，无论成功、断言失败还是超时都先 kill 会话再上报结果：
/// 存活的 bash 会让 PTY 读线程阻塞，tokio 运行时退出时整个测试进程卡死。
async fn guarded(mgr: &TerminalSessionManager, id: &str, body: impl Future<Output = ()>) {
    let outcome = tokio::time::timeout(BODY_TIMEOUT, AssertUnwindSafe(body).catch_unwind()).await;
    let _ = mgr.kill(id, TerminalOwner::Agent).await;
    match outcome {
        Ok(Ok(())) => {}
        Ok(Err(panic)) => std::panic::resume_unwind(panic),
        Err(_) => panic!("bash session {id} did not finish within {BODY_TIMEOUT:?}"),
    }
}

#[tokio::test]
async fn bash_create_with_long_command_is_not_done_until_it_finishes() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager();
    // 输出用拼接生成，保证只可能来自真实执行而不是回显。
    let info = mgr
        .create(bash("sleep 3; pwd; echo LONG_''DONE", dir.path()))
        .await
        .expect("create");
    let id = info.shell_id.as_str();
    guarded(&mgr, id, async {
        let early = mgr.wait_until(id, 1, None, 0, UNTIL_DONE).await.unwrap();
        assert!(early.command_done_supported);
        assert!(
            !early.command_done,
            "done while `sleep 3` still running: {:?}",
            early.output_delta
        );

        let done = mgr.wait_until(id, 30, None, 0, UNTIL_DONE).await.unwrap();
        assert!(done.command_done, "never finished: {:?}", done.output_delta);
        assert!(done.output_delta.contains("LONG_DONE"));
        assert_eq!(done.command_exit_code, Some(0));
        // 工作目录由集成脚本静默切换，不再出现可见的 `cd` 命令。
        let canonical = std::fs::canonicalize(dir.path()).unwrap();
        let file_name = canonical.file_name().unwrap().to_string_lossy().to_string();
        assert!(
            done.output_delta.contains(&file_name),
            "pwd not in cwd: {:?}",
            done.output_delta
        );
        assert!(!done.output_delta.contains("cd \""));
    })
    .await;
}

#[tokio::test]
async fn nested_shells_pipes_and_script_subcommands_do_not_end_the_command_early() {
    let dir = tempfile::tempdir().unwrap();
    // 模拟 run_gates.sh：循环里起 sh -c / bash -c / 交互 bash -i / 管道 / 子 shell，
    // 且子进程继承了 PROMPT_COMMAND 文本。
    let gate = dir.path().join("run_gates.sh");
    std::fs::write(
        &gate,
        "for i in 1 2 3; do sh -c 'echo step $i; sleep 0.5'; bash -c 'true'; done\n\
         bash -i -c 'echo nested' 2>/dev/null\n\
         echo a | cat | (cd / && bash -c 'echo sub')\n\
         PROMPT_COMMAND=__stabledge_prompt_command bash -c 'eval \"$PROMPT_COMMAND\" 2>/dev/null; true'\n",
    )
    .unwrap();
    let mgr = manager();
    let info = mgr
        .create(bash(
            "sh run_gates.sh; bash run_gates.sh; echo GATE_''DONE",
            dir.path(),
        ))
        .await
        .expect("create");
    let id = info.shell_id.as_str();
    guarded(&mgr, id, async {
        let started = Instant::now();
        let done = mgr.wait_until(id, 30, None, 0, UNTIL_DONE).await.unwrap();
        assert!(done.command_done, "never finished: {:?}", done.output_delta);
        assert!(
            done.output_delta.contains("GATE_DONE"),
            "returned before the gate script finished ({:?}): {:?}",
            started.elapsed(),
            done.output_delta
        );
        assert!(started.elapsed() >= Duration::from_secs(2));

        // 同一会话里 write 一条新长命令：之前的结束标记不能代表它。
        let from = done.cursor;
        mgr.write(id, "sleep 2; echo SECOND_''DONE\n", TerminalOwner::Agent)
            .await
            .unwrap();
        let early = mgr.wait_until(id, 1, None, from, UNTIL_DONE).await.unwrap();
        assert!(!early.command_done, "early: {:?}", early.output_delta);
        let second = mgr
            .wait_until(id, 30, None, from, UNTIL_DONE)
            .await
            .unwrap();
        assert!(second.command_done && second.output_delta.contains("SECOND_DONE"));
    })
    .await;
}

#[tokio::test]
async fn repeated_commands_still_report_done_under_ignoredups() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager();
    let info = mgr
        .create(bash("export HISTCONTROL=ignoreboth; echo same", dir.path()))
        .await
        .expect("create");
    let id = info.shell_id.as_str();
    guarded(&mgr, id, async {
        let first = mgr.wait_until(id, 15, None, 0, UNTIL_DONE).await.unwrap();
        assert!(first.command_done, "first: {:?}", first.output_delta);
        for input in ["echo same\n", "echo same\n", " echo hidden\n", "false\n"] {
            let from = mgr.read(id).await.unwrap().cursor;
            mgr.write(id, input, TerminalOwner::Agent).await.unwrap();
            let started = Instant::now();
            let res = mgr
                .wait_until(id, 15, None, from, UNTIL_DONE)
                .await
                .unwrap();
            assert!(
                res.command_done && started.elapsed() < Duration::from_secs(10),
                "{input:?} never reported done: {:?}",
                res.output_delta
            );
            let expected = if input.starts_with("false") { 1 } else { 0 };
            assert_eq!(res.command_exit_code, Some(expected), "{input:?}");
        }
    })
    .await;
}
