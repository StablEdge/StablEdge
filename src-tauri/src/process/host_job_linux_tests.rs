//! `host_job.rs` 在 Linux 上的用例：自立进程组、登记给看门进程、主动停掉时按组结束、
//! 不阻塞地发现它自己退出时按组结束。

use std::time::{Duration, Instant};

use super::*;

const BACKGROUND_PID_FILE: &str = "background.pid";
const STILL_ALIVE: &str = "子进程再起的进程还活着";
const EXIT_WAIT: Duration = Duration::from_secs(10);
const EXIT_POLL: Duration = Duration::from_millis(20);

fn sleeper() -> tokio::process::Command {
    let mut command = tokio::process::Command::new("sleep");
    command.arg("30").kill_on_drop(true);
    command
}

#[tokio::test]
async fn spawn_adopted_child_leads_its_own_group() {
    let mut child = spawn_adopted(&mut sleeper(), KIND_SHELL).expect("spawn");
    assert!(group_probe::pid_leads_group(child.id().expect("pid")));
    child.kill().await.expect("kill");
}

/// 对照：不经 `spawn_adopted` 的子进程留在测试程序的进程组里，上一条断言才有意义。
#[tokio::test]
async fn plain_spawn_stays_in_the_parent_group() {
    let mut child = sleeper().spawn().expect("spawn");
    assert!(!group_probe::pid_leads_group(child.id().expect("pid")));
    child.kill().await.expect("kill");
}

#[tokio::test]
async fn spawn_watched_child_leads_its_own_group() {
    let mut child = spawn_watched(&mut sleeper(), KIND_SIDECAR).expect("spawn");
    assert!(group_probe::pid_leads_group(child.id().expect("pid")));
    child.kill().await.expect("kill");
}

/// 进程由别处启动的那条路：启动前 `lead_own_group`，启动后 `watch_pid`。
#[tokio::test]
async fn lead_own_group_applies_to_a_command_spawned_elsewhere() {
    let mut command = sleeper();
    lead_own_group(&mut command);
    let mut child = command.spawn().expect("spawn");
    watch_pid(child.id(), KIND_MCP_SERVER);
    assert!(group_probe::pid_leads_group(child.id().expect("pid")));
    child.kill().await.expect("kill");
}

#[tokio::test]
async fn spawn_watched_reports_spawn_failure() {
    let mut command = tokio::process::Command::new("/nonexistent/stabledge-no-such-program");
    assert!(spawn_watched(&mut command, KIND_SIDECAR).is_err());
}

#[tokio::test]
async fn spawn_adopted_reports_spawn_failure() {
    let mut command = tokio::process::Command::new("/nonexistent/stabledge-no-such-program");
    assert!(spawn_adopted(&mut command, KIND_SHELL).is_err());
}

#[test]
fn probe_output_is_read_by_comparing_pid_and_group() {
    assert!(group_probe::output_shows_group_leader(
        "x\n[log] group-probe 41 41\n"
    ));
    assert!(!group_probe::output_shows_group_leader(
        "group-probe 41 7\n"
    ));
}

/// 主动停掉时连它再起的进程一起结束，不留到宿主退出。
#[tokio::test]
async fn kill_adopted_ends_what_the_child_started() {
    let dir = tempfile::tempdir().expect("tempdir");
    let pid_file = dir.path().join(BACKGROUND_PID_FILE);
    let mut command = group_probe::command_with_background_process(&pid_file);
    let mut child = spawn_adopted(&mut command, KIND_SHELL).expect("spawn");
    let background = group_probe::background_pid(&pid_file).await;
    kill_adopted(&mut child).await.expect("kill");
    assert!(
        group_probe::exits_soon(background).await,
        "子进程再起的进程还活着"
    );
}

/// 没自立进程组的子进程只结束它本人：它的组就是测试程序所在的组，按组结束会把测试程序带走。
#[tokio::test]
async fn kill_adopted_leaves_the_parent_group_alone() {
    let mut child = sleeper().spawn().expect("spawn");
    kill_adopted(&mut child).await.expect("kill");
    // 能走到这里，测试程序自己就没被结束；子进程已经被回收。
    assert!(child.id().is_none());
}

/// 照渠道连接器 `health()` 的用法反复不阻塞地看，直到它退出并被回收。
async fn poll_until_reaped(child: &mut tokio::process::Child) -> std::process::ExitStatus {
    let deadline = Instant::now() + EXIT_WAIT;
    loop {
        if let Some(status) = try_wait_adopted(child).expect("try_wait") {
            return status;
        }
        assert!(Instant::now() < deadline, "子进程一直没退出");
        tokio::time::sleep(EXIT_POLL).await;
    }
}

/// 它起完后台进程自己退了：不阻塞地发现时连后台进程一起结束，再回收它。
#[tokio::test]
async fn try_wait_adopted_ends_what_an_exited_child_started() {
    let dir = tempfile::tempdir().expect("tempdir");
    let pid_file = dir.path().join(BACKGROUND_PID_FILE);
    let mut command = group_probe::command_leaving_a_background_process(&pid_file);
    let mut child = spawn_adopted(&mut command, KIND_CHANNEL_CONNECTOR).expect("spawn");
    let background = group_probe::background_pid(&pid_file).await;
    let status = poll_until_reaped(&mut child).await;
    assert!(status.success(), "{status:?}");
    assert!(child.id().is_none(), "子进程没被回收");
    assert!(group_probe::exits_soon(background).await, "{STILL_ALIVE}");
}

/// 还在跑的子进程：答「没退出」，不回收、不动它组里的进程。
#[tokio::test]
async fn try_wait_adopted_leaves_a_running_child_alone() {
    let dir = tempfile::tempdir().expect("tempdir");
    let pid_file = dir.path().join(BACKGROUND_PID_FILE);
    let mut command = group_probe::command_with_background_process(&pid_file);
    command.kill_on_drop(true);
    let mut child = spawn_adopted(&mut command, KIND_CHANNEL_CONNECTOR).expect("spawn");
    let background = group_probe::background_pid(&pid_file).await;
    assert!(try_wait_adopted(&mut child).expect("try_wait").is_none());
    assert!(child.id().is_some(), "还在跑就被回收了");
    assert!(group_probe::still_running(background), "还在跑就动了它组里的进程");
    kill_adopted(&mut child).await.expect("kill");
    assert!(group_probe::exits_soon(background).await, "{STILL_ALIVE}");
}

/// 没自立进程组的子进程自己退了：只回收它本人，不按组结束（那个组是测试程序的）。
#[tokio::test]
async fn try_wait_adopted_leaves_the_parent_group_alone() {
    let mut command = tokio::process::Command::new("true");
    let mut child = command.spawn().expect("spawn");
    let status = poll_until_reaped(&mut child).await;
    // 能走到这里，测试程序自己就没被结束。
    assert!(status.success(), "{status:?}");
}
