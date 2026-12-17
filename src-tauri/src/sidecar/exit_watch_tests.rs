//! 进程看守：退出清理、崩溃回调、心跳判定卡死后强杀。从 `exit_watch.rs` 拆出（行数门禁）。

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tokio::process::Command;
use tokio::sync::RwLock;

use super::{CrashHook, ExitWatch, Holders, UnpackDir};

const GENERATION: u64 = 41_001;
const EXIT_WAIT: Duration = Duration::from_secs(10);

fn quick_exit() -> Command {
    if cfg!(windows) {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "exit", "3"]);
        cmd
    } else {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "exit 3"]);
        cmd
    }
}

fn long_running() -> Command {
    if cfg!(windows) {
        // 直接起 ping，不经 cmd：kill 只结束直接子进程，经 cmd 会留下孤儿 ping。
        let mut cmd = Command::new("ping");
        cmd.args(["-n", "60", "127.0.0.1"]);
        cmd
    } else {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "sleep 60"]);
        cmd
    }
}

fn spawn(cmd: Command, holder_value: Option<u64>) -> (ExitWatch, Holders, u32) {
    spawn_with_hook(cmd, holder_value, None)
}

fn spawn_with_hook(
    mut cmd: Command,
    holder_value: Option<u64>,
    on_crash: Option<CrashHook>,
) -> (ExitWatch, Holders, u32) {
    let child = cmd
        .stdout(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .expect("spawn test child");
    let pid = child.id().expect("child pid");
    let holders = Holders {
        generation: Arc::new(RwLock::new(holder_value)),
        pid: Arc::new(AtomicU32::new(pid)),
        on_crash: None,
    };
    let watch = ExitWatch::spawn(
        child,
        GENERATION,
        Holders {
            generation: holders.generation.clone(),
            pid: holders.pid.clone(),
            on_crash,
        },
        UnpackDir::none(),
    );
    (watch, holders, pid)
}

/// 自己退出（崩溃 / 被外部结束）：代际、PID 立刻清掉。
#[tokio::test]
async fn unexpected_exit_releases_generation_and_pid() {
    let (mut watch, holders, _) = spawn(quick_exit(), Some(GENERATION));
    assert!(watch.wait_exit(EXIT_WAIT).await, "child should exit");
    assert_eq!(*holders.generation.read().await, None);
    assert_eq!(holders.pid.load(Ordering::Relaxed), 0);
}

/// holder 已换成新进程的值：旧进程退出不能把新值清掉。
#[tokio::test]
async fn exit_leaves_a_newer_process_alone() {
    let newer = GENERATION + 1;
    let (mut watch, holders, _) = spawn(quick_exit(), Some(newer));
    holders.pid.store(4242, Ordering::Relaxed);
    assert!(watch.wait_exit(EXIT_WAIT).await);
    assert_eq!(*holders.generation.read().await, Some(newer));
    assert_eq!(holders.pid.load(Ordering::Relaxed), 4242);
}

fn recording_hook() -> (CrashHook, Arc<std::sync::Mutex<Vec<u64>>>) {
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = seen.clone();
    let hook: CrashHook = Arc::new(move |generation| sink.lock().unwrap().push(generation));
    (hook, seen)
}

async fn wait_called(seen: &std::sync::Mutex<Vec<u64>>) {
    let deadline = tokio::time::Instant::now() + EXIT_WAIT;
    while seen.lock().unwrap().is_empty() {
        assert!(tokio::time::Instant::now() < deadline, "hook not called");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// 自己退出才触发崩溃回调，且在代际已清之后。
#[tokio::test]
async fn unexpected_exit_calls_crash_hook_once() {
    let (hook, seen) = recording_hook();
    let (mut watch, holders, _) = spawn_with_hook(quick_exit(), Some(GENERATION), Some(hook));
    assert!(watch.wait_exit(EXIT_WAIT).await);
    wait_called(&seen).await;
    assert_eq!(*seen.lock().unwrap(), vec![GENERATION]);
    assert_eq!(*holders.generation.read().await, None);
}

/// 心跳判定卡死：杀掉还在跑的子进程，按崩溃调回调。
#[tokio::test]
async fn hung_child_is_killed_and_reported_as_crash() {
    let (hook, seen) = recording_hook();
    let (mut watch, holders, _) = spawn_with_hook(long_running(), Some(GENERATION), Some(hook));
    (watch.hung_hook())();
    assert!(watch.wait_exit(EXIT_WAIT).await, "hung child killed");
    wait_called(&seen).await;
    assert_eq!(*seen.lock().unwrap(), vec![GENERATION]);
    assert_eq!(holders.pid.load(Ordering::Relaxed), 0);
}

/// 宿主请它退出（`expect_exit`）或强杀，都不算崩溃。
#[tokio::test]
async fn expected_exit_and_kill_skip_crash_hook() {
    let (hook, seen) = recording_hook();
    let (mut watch, _, _) = spawn_with_hook(quick_exit(), Some(GENERATION), Some(hook.clone()));
    watch.expect_exit();
    assert!(watch.wait_exit(EXIT_WAIT).await);
    let (killed, _, _) = spawn_with_hook(long_running(), Some(GENERATION), Some(hook));
    killed.kill().await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(seen.lock().unwrap().is_empty());
}

#[tokio::test]
async fn kill_ends_a_running_child_and_releases() {
    let (mut watch, holders, _) = spawn(long_running(), Some(GENERATION));
    assert!(
        !watch.wait_exit(Duration::from_millis(200)).await,
        "still running"
    );
    watch.kill().await;
    assert_eq!(*holders.generation.read().await, None);
    assert_eq!(holders.pid.load(Ordering::Relaxed), 0);
}

/// 看守被丢弃（manager 析构）也会结束子进程并清理。
#[tokio::test]
async fn dropping_the_watch_kills_the_child() {
    let (watch, holders, _) = spawn(long_running(), Some(GENERATION));
    drop(watch);
    let deadline = tokio::time::Instant::now() + EXIT_WAIT;
    while holders.pid.load(Ordering::Relaxed) != 0 {
        assert!(tokio::time::Instant::now() < deadline, "child not killed");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(*holders.generation.read().await, None);
}
