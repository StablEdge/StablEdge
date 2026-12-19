//! `launcher_linux.rs` 和 `child_linux.rs` 的用例。用 `sh` 顶替浏览器，不需要装任何浏览器。

use super::*;
use crate::process::host_job::group_probe;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::time::Duration;

/// 等子进程退出、等管道读到结尾的上限。
const EXIT_GUARD: Duration = Duration::from_secs(10);
const SHELL: &str = "sh";
const RUN_SCRIPT: &str = "-c";
/// `sh -c <脚本> <名字> <$1>` 里的名字，只出现在 shell 自己的报错里。
const SCRIPT_NAME: &str = "launcher-probe";
const EXPECTED_EXIT: u32 = 7;
const EXIT_SCRIPT: &str = "exit 7";
const LONG_SLEEP_SCRIPT: &str = "exec sleep 30";
/// 把 3 号读到的原样写到 4 号：浏览器那一侧的两个描述符摆对了才转得起来。
const ECHO_SCRIPT: &str = "exec cat <&3 >&4";
const ECHO_PAYLOAD: &[u8] = b"{\"id\":1}\0";
/// 再起一个后台进程，把它的进程号写进 `$1`，然后一直等着它。
const BACKGROUND_SCRIPT: &str = r#"sleep 30 & echo $! > "$1"; wait"#;
const BACKGROUND_PID_FILE: &str = "background.pid";
/// 起一个后台进程后自己马上退出。后台进程和它同组，手里也有 3 号、4 号。Chrome 官方包的启动
/// 脚本在换成浏览器本体之前起的两个 `cat` 就是这样握着管道的。
const LEAVE_HELPER_SCRIPT: &str = "sleep 30 & exit 7";
/// shell 自己有没有拿到 `$1` 号描述符：没拿到退出码是 0，拿到了是 1。
const FD_ABSENT_SCRIPT: &str = r#"test ! -e "/proc/$$/fd/$1""#;
const FD_ABSENT: u32 = 0;
const FD_PRESENT: i32 = 1;
const NO_SUCH_PROGRAM: &str = "/nonexistent/stabledge-no-such-program";

fn shell() -> PathBuf {
    PathBuf::from(SHELL)
}

/// 这里的用例不关心登记成哪一类，一律按后台浏览器登记，也不额外设环境变量（盖住 `super::*`
/// 带进来的同名函数）。
fn spawn_with_pipes(exe: &Path, args: &[String], stderr: Option<File>) -> io::Result<SpawnedEdge> {
    super::spawn_with_pipes(exe, args, stderr, host_job::KIND_AGENT_BROWSER, &[])
}

/// 用户看得见的专用 Chrome 单独一类，两种后台模式同一类。
#[test]
fn only_the_visible_browser_is_watched_under_its_own_kind() {
    assert_eq!(watch_kind(EdgeMode::Visible), host_job::KIND_SHARED_BROWSER);
    for mode in [EdgeMode::Headless, EdgeMode::WindowedOffscreen] {
        assert_eq!(watch_kind(mode), host_job::KIND_AGENT_BROWSER);
    }
    assert_ne!(host_job::KIND_SHARED_BROWSER, host_job::KIND_AGENT_BROWSER);
}

fn script(body: &str) -> Vec<String> {
    vec![RUN_SCRIPT.to_string(), body.to_string()]
}

fn script_with_arg(body: &str, arg: &str) -> Vec<String> {
    let mut args = script(body);
    args.extend([SCRIPT_NAME.to_string(), arg.to_string()]);
    args
}

/// 一个不带「执行时关闭」标记的描述符：照常启动的子进程会拿到它。
fn inheritable_fd() -> OwnedFd {
    let file = tempfile::tempfile().expect("tempfile");
    // SAFETY: 参数是一个开着的描述符；`dup` 出来的新描述符不带「执行时关闭」标记。
    let copy = unsafe { libc::dup(file.as_raw_fd()) };
    assert!(copy >= 0, "dup: {}", io::Error::last_os_error());
    // SAFETY: 内核刚返回的新描述符，没有别的所有者。
    unsafe { OwnedFd::from_raw_fd(copy) }
}

/// 宿主读端要在限时内读到结尾。
async fn expect_eof(mut from_child: File) {
    let eof = tokio::task::spawn_blocking(move || {
        let mut buf = [0u8; 16];
        from_child.read(&mut buf)
    });
    let read = tokio::time::timeout(EXIT_GUARD, eof)
        .await
        .expect("read must not hang after the child exited")
        .expect("join");
    assert_eq!(read.expect("read"), 0, "expected EOF");
}

/// 进程退出后两件事必须同时成立：退出信号置位、宿主读端读到结尾。后者证明浏览器那一侧的
/// 描述符没有残留在宿主里，否则浏览器崩溃时读线程会一直挂着。
#[tokio::test]
async fn child_exit_is_observed_on_both_the_handle_and_the_pipe() {
    let spawned = spawn_with_pipes(&shell(), &script(EXIT_SCRIPT), None).expect("spawn");
    assert_eq!(
        spawned.child.wait_exit(EXIT_GUARD).await,
        Some(EXPECTED_EXIT)
    );
    assert!(*spawned.child.exit_signal().borrow());
    assert!(!spawned.child.is_running());
    expect_eof(spawned.from_browser).await;
}

/// 组长自己退出了、它起的进程还握着 4 号：没人去结束那个进程的话，宿主读端要等它 30 秒后
/// 自己退出才读得到结尾。回收组长之前按组收尾的那一步（`Managed::poll`）管的就是这种情形；
/// 这条同时说明组长退出后、被回收前，按它的进程号还找得到这个组。
#[tokio::test]
async fn a_helper_left_behind_does_not_keep_the_pipe_open() {
    let spawned = spawn_with_pipes(&shell(), &script(LEAVE_HELPER_SCRIPT), None).expect("spawn");
    assert_eq!(
        spawned.child.wait_exit(EXIT_GUARD).await,
        Some(EXPECTED_EXIT)
    );
    expect_eof(spawned.from_browser).await;
}

#[tokio::test]
async fn the_two_pipes_arrive_as_fd_3_and_fd_4() {
    let spawned = spawn_with_pipes(&shell(), &script(ECHO_SCRIPT), None).expect("spawn");
    let (mut to_child, mut from_child) = (spawned.to_browser, spawned.from_browser);
    let echoed = tokio::task::spawn_blocking(move || {
        to_child.write_all(ECHO_PAYLOAD)?;
        // 关掉写端，`cat` 读到结尾退出，这边才读得到结尾。
        drop(to_child);
        let mut echoed = Vec::new();
        from_child.read_to_end(&mut echoed)?;
        io::Result::Ok(echoed)
    });
    let echoed = tokio::time::timeout(EXIT_GUARD, echoed)
        .await
        .expect("echo must finish")
        .expect("join")
        .expect("pipe io");
    assert_eq!(echoed, ECHO_PAYLOAD);
    assert_eq!(spawned.child.wait_exit(EXIT_GUARD).await, Some(0));
}

/// 额外设的环境变量要到得了子进程：脚本把它的值从 4 号写回来。
#[tokio::test]
async fn the_extra_environment_reaches_the_child() {
    const NAME: &str = "STABLEDGE_LAUNCHER_PROBE";
    const VALUE: &str = "/tmp/stabledge probe/Crash Reports";
    const ENV_SCRIPT: &str = r#"printf %s "$STABLEDGE_LAUNCHER_PROBE" >&4"#;
    let env = [(NAME, PathBuf::from(VALUE))];
    let kind = host_job::KIND_AGENT_BROWSER;
    let spawned =
        super::spawn_with_pipes(&shell(), &script(ENV_SCRIPT), None, kind, &env).expect("spawn");
    let mut from_child = spawned.from_browser;
    let read = tokio::task::spawn_blocking(move || {
        let mut text = String::new();
        from_child.read_to_string(&mut text).map(|_| text)
    });
    let text = tokio::time::timeout(EXIT_GUARD, read)
        .await
        .expect("read must finish")
        .expect("join")
        .expect("pipe io");
    assert_eq!(text, VALUE);
    assert_eq!(spawned.child.wait_exit(EXIT_GUARD).await, Some(0));
}

#[tokio::test]
async fn no_other_descriptor_reaches_the_child() {
    let leaked = inheritable_fd();
    let number = leaked.as_raw_fd().to_string();
    let args = script_with_arg(FD_ABSENT_SCRIPT, &number);
    let spawned = spawn_with_pipes(&shell(), &args, None).expect("spawn");
    assert_eq!(spawned.child.wait_exit(EXIT_GUARD).await, Some(FD_ABSENT));
}

/// 对照：不经本模块、照常启动的子进程拿得到这个描述符，上一条断言才有意义。
#[test]
fn a_plain_spawn_does_pass_the_descriptor() {
    let leaked = inheritable_fd();
    let number = leaked.as_raw_fd().to_string();
    let status = Command::new(SHELL)
        .args(script_with_arg(FD_ABSENT_SCRIPT, &number))
        .status()
        .expect("spawn");
    assert_eq!(status.code(), Some(FD_PRESENT));
}

#[tokio::test]
async fn the_child_leads_its_own_group() {
    let spawned = spawn_with_pipes(&shell(), &script(LONG_SLEEP_SCRIPT), None).expect("spawn");
    assert!(group_probe::pid_leads_group(spawned.child.pid()));
    spawned.child.kill(EXIT_GUARD).await;
}

#[tokio::test]
async fn kill_terminates_a_running_child() {
    let spawned = spawn_with_pipes(&shell(), &script(LONG_SLEEP_SCRIPT), None).expect("spawn");
    assert!(spawned.child.is_running());
    spawned.child.kill(EXIT_GUARD).await;
    assert!(spawned.child.try_exit_code().is_some());
    assert!(*spawned.child.exit_signal().borrow());
    // 已经回收过了，再来一次什么都不做，也不会按旧进程号发信号。
    spawned.child.kill(EXIT_GUARD).await;
}

/// 浏览器自己起的进程（这里是后台的 `sleep`）要跟着一起结束。
#[tokio::test]
async fn kill_takes_what_the_child_started() {
    let dir = tempfile::tempdir().expect("tempdir");
    let pid_file = dir.path().join(BACKGROUND_PID_FILE);
    let args = script_with_arg(BACKGROUND_SCRIPT, &pid_file.to_string_lossy());
    let spawned = spawn_with_pipes(&shell(), &args, None).expect("spawn");
    let background = group_probe::background_pid(&pid_file).await;
    spawned.child.kill(EXIT_GUARD).await;
    assert!(
        group_probe::exits_soon(background).await,
        "子进程再起的进程还活着"
    );
}

/// 丢弃句柄等于结束进程：一个对话的浏览器不能在会话对象没了以后还留着。
#[tokio::test]
async fn dropping_the_handle_ends_the_group() {
    let dir = tempfile::tempdir().expect("tempdir");
    let pid_file = dir.path().join(BACKGROUND_PID_FILE);
    let args = script_with_arg(BACKGROUND_SCRIPT, &pid_file.to_string_lossy());
    let spawned = spawn_with_pipes(&shell(), &args, None).expect("spawn");
    let leader = spawned.child.pid();
    let background = group_probe::background_pid(&pid_file).await;
    drop(spawned);
    assert!(group_probe::exits_soon(background).await);
    assert!(group_probe::exits_soon(leader).await);
}

/// 程序不存在要当场报错，不能当成「起来了」：摆描述符的那一步不能弄坏标准库报错用的通道。
#[test]
fn a_missing_program_is_reported_as_a_spawn_failure() {
    let result = spawn_with_pipes(&PathBuf::from(NO_SUCH_PROGRAM), &[], None);
    let error = result.err().expect("spawn must fail");
    assert_eq!(error.kind(), io::ErrorKind::NotFound);
}

#[tokio::test]
async fn stderr_goes_to_the_given_file() {
    const STDERR_SCRIPT: &str = "echo boom >&2";
    const STDERR_TEXT: &str = "boom\n";
    let mut log = tempfile::tempfile().expect("tempfile");
    let for_child = log.try_clone().expect("clone");
    let spawned =
        spawn_with_pipes(&shell(), &script(STDERR_SCRIPT), Some(for_child)).expect("spawn");
    assert_eq!(spawned.child.wait_exit(EXIT_GUARD).await, Some(0));
    let mut text = String::new();
    std::io::Seek::rewind(&mut log).expect("rewind");
    log.read_to_string(&mut text).expect("read log");
    assert_eq!(text, STDERR_TEXT);
}

/// 内核不认「只标记」时子进程里传回来的只有一个错误号，报给人看的话里要直接说内核太旧。
#[test]
fn a_kernel_too_old_for_the_marking_call_is_said_in_plain_words() {
    for errno in [libc::ENOSYS, libc::EINVAL] {
        let explained = explain_spawn_error(io::Error::from_raw_os_error(errno));
        assert_eq!(explained.kind(), io::ErrorKind::Unsupported);
        let text = explained.to_string();
        assert!(text.contains(MIN_KERNEL), "names the kernel needed: {text}");
    }
}

#[test]
fn other_spawn_errors_are_passed_through_untouched() {
    let error = explain_spawn_error(io::Error::from_raw_os_error(libc::ENOENT));
    assert_eq!(error.raw_os_error(), Some(libc::ENOENT));
}

/// 进程没了却拿不到退出状态时报的是占位值，给人看的说明靠这个判断把它换成「未知」。
#[test]
fn only_the_placeholder_counts_as_an_unknown_exit_code() {
    use super::super::child::is_unknown_exit_code;
    assert!(is_unknown_exit_code(u32::MAX));
    assert!(!is_unknown_exit_code(EXPECTED_EXIT));
    assert!(!is_unknown_exit_code(0));
}
