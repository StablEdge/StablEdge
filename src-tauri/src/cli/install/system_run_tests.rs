//! `system_run.rs` 的用例：退出码和输出、授权上限、安装上限、等待中途被丢弃。只在 unix 上编。

use super::*;
use std::sync::atomic::{AtomicBool, Ordering};

const SHELL: &str = "sh";
const SHELL_COMMAND_FLAG: &str = "-c";
/// 授权上限很短、安装上限够长：到点时看的是「有没有输出」和「结束得了吗」。
const QUICK_AUTH: Limits = Limits {
    auth: Duration::from_millis(500),
    install: Duration::from_secs(30),
};
/// 两个上限都很短：用来走到「还在装」。
const QUICK_INSTALL: Limits = Limits {
    auth: Duration::from_millis(500),
    install: Duration::from_secs(1),
};
const MARKER_WAIT: Duration = Duration::from_secs(15);
const MARKER_POLL: Duration = Duration::from_millis(100);

fn shell(script: &str) -> Command {
    let mut cmd = Command::new(SHELL);
    cmd.arg(SHELL_COMMAND_FLAG).arg(script);
    cmd
}

fn refuse(_child: &mut Child) -> std::io::Result<()> {
    Err(std::io::ErrorKind::PermissionDenied.into())
}

/// 记下有没有被调用过的「结束」动作。
fn recording(called: &AtomicBool) -> impl Fn(&mut Child) -> std::io::Result<()> + '_ {
    move |child: &mut Child| {
        called.store(true, Ordering::SeqCst);
        child.start_kill()
    }
}

#[tokio::test]
async fn exit_code_and_merged_output_come_back() {
    let cmd = shell("echo out; echo err >&2; exit 3");
    let out = run_with(cmd, QUICK_AUTH, refuse).await.expect("ran");
    assert_eq!(out.exit_code, 3);
    assert!(out.stdout.contains("out") && out.stdout.contains("err"));
    assert!(out.stderr.is_empty());
}

#[tokio::test]
async fn only_the_tail_of_long_output_is_kept() {
    let script = "i=0; while [ $i -lt 3000 ]; do echo 0123456789; i=$((i+1)); done; echo END";
    let out = run_with(shell(script), QUICK_AUTH, refuse)
        .await
        .expect("ran");
    assert_eq!(out.stdout.len(), CLI_INSTALL_OUTPUT_MAX_BYTES);
    assert!(out.stdout.ends_with("END\n"), "{:?}", out.stdout.len());
}

#[tokio::test]
async fn silent_child_past_the_auth_limit_is_stopped() {
    let called = AtomicBool::new(false);
    let started = Instant::now();
    let result = run_with(shell("sleep 20"), QUICK_AUTH, recording(&called)).await;
    assert_eq!(
        result,
        Err(RunError::NotAuthorized(QUICK_AUTH.auth.as_secs()))
    );
    assert!(called.load(Ordering::SeqCst));
    assert!(started.elapsed() < QUICK_AUTH.install);
}

/// 安装器已经有输出：过了授权上限也不结束它，照常等到它退出。
#[tokio::test]
async fn child_with_output_is_never_stopped() {
    let called = AtomicBool::new(false);
    let cmd = shell("echo working; sleep 2; echo done");
    let out = run_with(cmd, QUICK_AUTH, recording(&called))
        .await
        .expect("ran");
    assert_eq!((out.exit_code, out.stdout.as_str()), (0, "working\ndone\n"));
    assert!(!called.load(Ordering::SeqCst));
}

/// 没有输出但结束不了（已经是管理员身份的进程）：也是在装，照常等到它退出。
#[tokio::test]
async fn refused_stop_means_it_is_already_installing() {
    let out = run_with(shell("sleep 2; echo done"), QUICK_AUTH, refuse)
        .await
        .expect("ran");
    assert_eq!((out.exit_code, out.stdout.as_str()), (0, "done\n"));
}

/// 到了安装上限还在装：返回「还在装」，进程不被结束，之后照样能把活干完、把输出写完。
#[tokio::test]
async fn still_running_at_the_install_limit_is_left_alone() {
    let dir = tempfile::tempdir().expect("dir");
    let marker = dir.path().join("finished");
    let script = format!("echo working; sleep 3; echo ok > '{}'", marker.display());
    let called = AtomicBool::new(false);
    let result = run_with(shell(&script), QUICK_INSTALL, recording(&called)).await;
    assert_eq!(
        result,
        Err(RunError::StillRunning(QUICK_INSTALL.install.as_secs()))
    );
    assert!(!called.load(Ordering::SeqCst));
    let deadline = Instant::now() + MARKER_WAIT;
    while !marker.exists() && Instant::now() < deadline {
        tokio::time::sleep(MARKER_POLL).await;
    }
    assert!(marker.exists(), "the installer must be left running");
}

/// 等待中途被丢弃：还停在密码框的结束掉，已经在装的不动。
#[tokio::test]
async fn dropping_the_wait_only_stops_a_pending_prompt() {
    let long = Limits {
        auth: Duration::from_secs(30),
        install: Duration::from_secs(60),
    };
    for (script, stopped) in [("sleep 20", true), ("echo working; sleep 3", false)] {
        let called = AtomicBool::new(false);
        let wait = run_with(shell(script), long, recording(&called));
        assert!(timeout(QUICK_AUTH.auth, wait).await.is_err());
        assert_eq!(called.load(Ordering::SeqCst), stopped, "{script}");
    }
}
