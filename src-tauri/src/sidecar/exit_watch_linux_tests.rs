//! `exit_watch.rs` 在 Linux 上的用例：sidecar 自立进程组，强杀、看守析构、它自己退出，
//! 三种情形都要连它再起的进程一起结束。

use std::path::Path;
use std::sync::atomic::AtomicU32;
use std::sync::Arc;
use std::time::Duration;

use tokio::process::Command;
use tokio::sync::RwLock;

use super::{ExitWatch, Holders, UnpackDir};
use crate::process::host_job::{self, group_probe};

/// 和 `exit_watch_tests.rs` 里的代际号错开。
const GENERATION: u64 = 41_011;
const BACKGROUND_PID_FILE: &str = "background.pid";
const STILL_ALIVE: &str = "sidecar 再起的进程还活着";
const EXIT_WAIT: Duration = Duration::from_secs(10);

/// 照 `manager.rs` 的起法（`spawn_watched`）起 `command`，交给看守。
fn watch_command(mut command: Command) -> ExitWatch {
    command.kill_on_drop(true);
    let child = host_job::spawn_watched(&mut command, host_job::KIND_SIDECAR).expect("spawn");
    let holders = Holders {
        generation: Arc::new(RwLock::new(Some(GENERATION))),
        pid: Arc::new(AtomicU32::new(child.id().expect("pid"))),
        on_crash: None,
    };
    ExitWatch::spawn(child, GENERATION, holders, UnpackDir::none())
}

/// 起一个会再起后台进程、然后一直等着的子进程。返回看守和后台进程的进程号。
async fn watch_with_background(dir: &Path) -> (ExitWatch, u32) {
    let pid_file = dir.join(BACKGROUND_PID_FILE);
    let watch = watch_command(group_probe::command_with_background_process(&pid_file));
    (watch, group_probe::background_pid(&pid_file).await)
}

#[tokio::test]
async fn kill_ends_what_the_sidecar_started() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (watch, background) = watch_with_background(dir.path()).await;
    watch.kill().await;
    assert!(group_probe::exits_soon(background).await, "{STILL_ALIVE}");
}

#[tokio::test]
async fn dropping_the_watch_ends_what_the_sidecar_started() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (watch, background) = watch_with_background(dir.path()).await;
    drop(watch);
    assert!(group_probe::exits_soon(background).await, "{STILL_ALIVE}");
}

/// 没人杀它，它起完后台进程自己退了（优雅停止、崩溃都走这一支）：后台进程不该留到宿主退出。
#[tokio::test]
async fn exiting_on_its_own_ends_what_the_sidecar_started() {
    let dir = tempfile::tempdir().expect("tempdir");
    let pid_file = dir.path().join(BACKGROUND_PID_FILE);
    let command = group_probe::command_leaving_a_background_process(&pid_file);
    let mut watch = watch_command(command);
    assert!(watch.wait_exit(EXIT_WAIT).await, "看守没等到它自己退出");
    let background = group_probe::background_pid(&pid_file).await;
    assert!(group_probe::exits_soon(background).await, "{STILL_ALIVE}");
}
