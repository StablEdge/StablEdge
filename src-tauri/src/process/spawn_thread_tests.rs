use std::future::Future;
use std::io;
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::mpsc::Sender;
use std::thread::{self, ThreadId};
use std::time::Duration;

use tokio::process::{Child, Command};
use tokio::runtime::Handle;

use super::linux::{submit, Job, SPAWN_THREAD_NAME};
use super::{spawn_tokio, spawn_tokio_blocking, SpawnThreadError};

const PR_SET_PDEATHSIG: i32 = 1;
const SIGKILL: i32 = 9;
const LONG_SLEEP_SECS: &str = "300";
/// 误杀发生在线程退出后的几毫秒内；多等一会儿再断言「还活着」。
const SURVIVE_OBSERVE: Duration = Duration::from_millis(500);
const WAIT_LIMIT: Duration = Duration::from_secs(10);
/// 专用线程被堵住时，异步调用应当一直挂起；等这么久还没结果就算挂起。
const PENDING_OBSERVE: Duration = Duration::from_millis(100);
/// 无人接收的子进程如果没被结束，会在这么多秒后留下标记文件。
const UNCLAIMED_MARK_DELAY_SECS: u64 = 1;
const MARKER_OBSERVE: Duration = Duration::from_millis(300);

unsafe extern "C" {
    fn prctl(option: i32, ...) -> i32;
}

/// 父死即被 SIGKILL 的长命子进程，和 bubblewrap `--die-with-parent` 的做法一样。
fn sleeper_dying_with_parent() -> Command {
    let mut cmd = Command::new("sleep");
    cmd.arg(LONG_SLEEP_SECS)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    // SAFETY: fork 之后只做 prctl 这一个系统调用，不分配内存，不碰锁。
    unsafe {
        cmd.pre_exec(|| {
            if prctl(PR_SET_PDEATHSIG, SIGKILL as std::ffi::c_ulong) != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    cmd
}

fn thread_error(error: &io::Error) -> Option<SpawnThreadError> {
    error.get_ref()?.downcast_ref::<SpawnThreadError>().copied()
}

/// 当前执行任务的线程是谁。任务按提交顺序执行，可用来确认前一个任务之后线程还在。
fn spawn_thread_identity() -> (ThreadId, Option<String>) {
    identity_of(submit)
}

pub(super) fn identity_of(
    submit: impl FnOnce(Job) -> Result<(), SpawnThreadError>,
) -> (ThreadId, Option<String>) {
    let (reply, identity) = std::sync::mpsc::sync_channel(1);
    submit(Box::new(move || {
        let current = thread::current();
        let _ = reply.send((current.id(), current.name().map(str::to_owned)));
    }))
    .expect("submit");
    identity.recv_timeout(WAIT_LIMIT).expect("identity job ran")
}

/// 没被结束的话，过一会儿会留下标记文件的子进程。
fn marker_writer(dir: &Path) -> (Command, PathBuf) {
    let marker = dir.join("survived");
    let mut cmd = Command::new("sh");
    cmd.arg("-c")
        .arg(format!(
            "sleep {UNCLAIMED_MARK_DELAY_SECS}; touch '{}'",
            marker.display()
        ))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    (cmd, marker)
}

/// 堵住专用线程，直到往返回的发送端发一次（或发送端被丢弃）。
fn block_spawn_thread() -> Sender<()> {
    let (release, gate) = std::sync::mpsc::channel::<()>();
    submit(Box::new(move || {
        let _ = gate.recv_timeout(WAIT_LIMIT);
    }))
    .expect("submit");
    release
}

/// 启动请求已经排进专用线程、还没有结果的调用。
async fn queued_call(cmd: Command) -> Pin<Box<impl Future<Output = io::Result<Child>>>> {
    let mut pending = Box::pin(spawn_tokio(cmd));
    assert!(
        tokio::time::timeout(PENDING_OBSERVE, &mut pending)
            .await
            .is_err(),
        "专用线程被堵住时调用不应完成"
    );
    pending
}

async fn assert_marker_never_appears(marker: &Path, when: &str) {
    tokio::time::sleep(Duration::from_secs(UNCLAIMED_MARK_DELAY_SECS) + SURVIVE_OBSERVE).await;
    assert!(!marker.exists(), "{when}，子进程仍在运行");
}

async fn assert_alive_then_kill(mut child: Child) {
    tokio::time::sleep(SURVIVE_OBSERVE).await;
    assert!(
        child.try_wait().expect("try_wait").is_none(),
        "请求线程退出后子进程被误杀"
    );
    child.kill().await.expect("kill");
}

#[tokio::test(flavor = "multi_thread")]
async fn blocking_entry_child_survives_exit_of_the_requesting_thread() {
    let runtime = Handle::current();
    let child = thread::spawn(move || {
        let _context = runtime.enter();
        spawn_tokio_blocking(sleeper_dying_with_parent())
    })
    .join()
    .expect("requesting thread")
    .expect("spawn");

    assert_alive_then_kill(child).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn async_entry_child_survives_exit_of_the_requesting_thread() {
    let runtime = Handle::current();
    let child = thread::spawn(move || runtime.block_on(spawn_tokio(sleeper_dying_with_parent())))
        .join()
        .expect("requesting thread")
        .expect("spawn");

    assert_alive_then_kill(child).await;
}

/// 插件 Worker 的启动就是这条路：同步函数，跑在运行时的阻塞线程池上。那里拿得到运行时句柄。
#[tokio::test(flavor = "multi_thread")]
async fn blocking_entry_works_on_the_runtime_blocking_pool() {
    let child = tokio::task::spawn_blocking(|| spawn_tokio_blocking(sleeper_dying_with_parent()))
        .await
        .expect("blocking task")
        .expect("spawn");

    assert_alive_then_kill(child).await;
}

/// 对照：同样的命令不经专用线程，请求线程一退出就被结束。这条不成立，上一条就没有意义。
#[tokio::test(flavor = "multi_thread")]
async fn direct_spawn_dies_with_the_requesting_thread() {
    let runtime = Handle::current();
    let mut child = thread::spawn(move || {
        let _context = runtime.enter();
        sleeper_dying_with_parent().spawn()
    })
    .join()
    .expect("requesting thread")
    .expect("spawn");

    let status = tokio::time::timeout(WAIT_LIMIT, child.wait())
        .await
        .expect("请求线程退出后子进程应被父死信号结束")
        .expect("wait");
    assert_eq!(status.signal(), Some(SIGKILL));
}

#[tokio::test]
async fn spawned_child_is_usable_on_the_caller() {
    let mut cmd = Command::new("sh");
    cmd.args(["-c", "echo hello; exit 7"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let child = spawn_tokio(cmd).await.expect("spawn");

    let output = tokio::time::timeout(WAIT_LIMIT, child.wait_with_output())
        .await
        .expect("child exits")
        .expect("output");
    assert_eq!(output.stdout, b"hello\n");
    assert_eq!(output.status.code(), Some(7));
}

#[tokio::test]
async fn spawn_failure_is_reported_as_the_original_error() {
    let cmd = Command::new("/nonexistent/stabledge-spawn-thread-test");
    let error = spawn_tokio(cmd).await.expect_err("missing program");
    assert_eq!(error.kind(), io::ErrorKind::NotFound);
    assert_eq!(thread_error(&error), None);
}

#[test]
fn refuses_outside_a_runtime_before_starting_anything() {
    let dir = tempfile::tempdir().expect("tempdir");
    let marker = dir.path().join("started");
    let mut cmd = Command::new("touch");
    cmd.arg(&marker);

    let error = spawn_tokio_blocking(cmd).expect_err("no runtime");
    assert_eq!(thread_error(&error), Some(SpawnThreadError::NoRuntime));
    thread::sleep(MARKER_OBSERVE);
    assert!(!marker.exists(), "不在运行时里也把子进程启动了");
}

#[tokio::test(flavor = "multi_thread")]
async fn panicking_job_does_not_take_the_thread_down() {
    let mut earlier = spawn_tokio(sleeper_dying_with_parent())
        .await
        .expect("spawn");
    let before = spawn_thread_identity();
    submit(Box::new(|| panic!("测试：任务故意 panic"))).expect("submit");
    let after = spawn_thread_identity();

    assert_eq!(before, after);
    assert_eq!(after.1.as_deref(), Some(SPAWN_THREAD_NAME));
    tokio::time::sleep(SURVIVE_OBSERVE).await;
    assert!(
        earlier.try_wait().expect("try_wait").is_none(),
        "任务 panic 后，之前启动的子进程被误杀"
    );
    earlier.kill().await.expect("kill");
}

/// 异步调用在排队时被取消：子进程照样会被启动，但没人拿得到它，必须当场结束。
#[tokio::test(flavor = "multi_thread")]
async fn child_of_a_cancelled_call_is_killed() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (cmd, marker) = marker_writer(dir.path());

    let release = block_spawn_thread();
    let pending = queued_call(cmd).await;
    drop(pending);
    release.send(()).expect("release");

    assert_marker_never_appears(&marker, "调用在排队时被取消后").await;
}

/// 结果已经送进通道、调用方还没来取就被取消（超时，或 `select!` 的另一支先到）：同样没人
/// 拿得到这个子进程，由通道丢弃结果时结束。
#[tokio::test(flavor = "multi_thread")]
async fn child_of_a_call_cancelled_after_the_result_was_sent_is_killed() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (cmd, marker) = marker_writer(dir.path());

    let release = block_spawn_thread();
    let pending = queued_call(cmd).await;
    release.send(()).expect("release");
    // 任务按提交顺序执行：这一问有了回答，前面的启动就已经做完、结果也送出去了。这期间
    // 没有再轮询过那次调用，结果还在通道里。
    spawn_thread_identity();
    drop(pending);

    assert_marker_never_appears(&marker, "结果送达后调用被取消").await;
}
