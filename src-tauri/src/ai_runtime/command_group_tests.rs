//! `command.rs` 在 Linux 上和进程组有关的用例：安装步骤自立进程组；取消、判定卡死时连它再起的
//! 进程一起结束（uv、hf 这类命令自己还会起进程，只结束它本人会留下一串）。

use std::sync::Arc;
use std::time::Duration;

use tokio::process::Command;
use tokio::sync::{watch, Mutex};

use super::super::progress::{InstallLog, StallWatch, LOG_TAIL_LINES};
use super::{run_command, STALLED_PREFIX};
use crate::process::host_job::group_probe;

const LOG_FILE: &str = "install.log";
const BACKGROUND_PID_FILE: &str = "background.pid";
/// 一个永远不存在的目录：盯着它必然判定卡死。
const NEVER_GROWS_DIR: &str = "never-grows";
const RUN_LIMIT: Duration = Duration::from_secs(20);
/// 判定卡死前留给脚本起后台进程、写出进程号的时间。
const STALL_IDLE: Duration = Duration::from_millis(400);
const STALL_POLL: Duration = Duration::from_millis(20);

fn log_handle(dir: &tempfile::TempDir) -> Arc<Mutex<InstallLog>> {
    Arc::new(Mutex::new(InstallLog::new(dir.path().join(LOG_FILE))))
}

/// 安装步骤的子进程要自立进程组，宿主崩溃时它再起的进程才会被一起带走。
#[tokio::test]
async fn command_runs_in_its_own_process_group() {
    let dir = tempfile::tempdir().unwrap();
    let log = log_handle(&dir);
    let (_tx, mut cancel) = watch::channel(false);
    let mut command = Command::new("sh");
    command.args(["-c", group_probe::SCRIPT]);
    run_command("probe", &mut command, &mut cancel, &log, None)
        .await
        .expect("命令应成功");
    let tail = log.lock().await.tail(LOG_TAIL_LINES);
    assert!(group_probe::output_shows_group_leader(&tail.join("\n")));
}

#[tokio::test]
async fn cancel_also_ends_what_the_command_started() {
    let dir = tempfile::tempdir().unwrap();
    let log = log_handle(&dir);
    let pid_file = dir.path().join(BACKGROUND_PID_FILE);
    let (tx, mut cancel) = watch::channel(false);
    let mut command = group_probe::command_with_background_process(&pid_file);
    let run = tokio::time::timeout(
        RUN_LIMIT,
        run_command("uv_sync", &mut command, &mut cancel, &log, None),
    );
    // 等后台进程起来了再取消，取消的才是「已经起了别的进程」的那种情形。
    let cancel_once_started = async {
        let background = group_probe::background_pid(&pid_file).await;
        let _ = tx.send(true);
        background
    };
    let (result, background) = tokio::join!(run, cancel_once_started);
    let outcome = result.expect("取消必须及时生效");
    assert_eq!(outcome, Err("AI_RUNTIME_JOB_CANCELLED".to_owned()));
    assert!(
        group_probe::exits_soon(background).await,
        "取消后命令再起的进程还活着"
    );
}

#[tokio::test]
async fn stall_also_ends_what_the_command_started() {
    let dir = tempfile::tempdir().unwrap();
    let log = log_handle(&dir);
    let pid_file = dir.path().join(BACKGROUND_PID_FILE);
    let (_tx, mut cancel) = watch::channel(false);
    let mut command = group_probe::command_with_background_process(&pid_file);
    let stall = StallWatch::new(
        vec![dir.path().join(NEVER_GROWS_DIR)],
        STALL_IDLE,
        STALL_POLL,
    );
    let error = tokio::time::timeout(
        RUN_LIMIT,
        run_command("hf_download", &mut command, &mut cancel, &log, Some(stall)),
    )
    .await
    .expect("看门狗必须在超时前介入")
    .expect_err("停滞应报错而不是成功");
    assert!(error.starts_with(STALLED_PREFIX), "得到 {error}");
    let background = group_probe::background_pid(&pid_file).await;
    assert!(
        group_probe::exits_soon(background).await,
        "判定卡死后命令再起的进程还活着"
    );
}
