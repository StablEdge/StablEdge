//! `WatchedChild`：退出码什么时候交出去、交几次；`PlatformController` 被丢掉时补交。
//! 起的都是 `/bin/sh`，不经启动器；收退出码的一方换成记在本线程的账上。

use std::cell::RefCell;
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;

use super::super::PlatformController;
use super::WatchedChild;

const SHELL: &str = "/bin/sh";
const SHELL_COMMAND_FLAG: &str = "-c";
/// 自己以启动器自身失败的那个退出码退出。
const EXITS_AS_LAUNCHER_FAILURE: &str = "exit 125";
const LAUNCHER_FAILED_EXIT_CODE: i32 = 125;
/// 一直不退出，等人来结束。`exec` 是为了让结束信号落在 `sleep` 上，不留下没人管的进程。
const STAYS: &str = "exec sleep 30";
const POLL_ATTEMPTS: u32 = 500;
const POLL_DELAY: Duration = Duration::from_millis(10);
/// `/proc/<pid>/stat` 里「已经结束、还没被收走」的状态字母。
const STATE_ZOMBIE: char = 'Z';

thread_local! {
    /// 本线程收到的退出码。`#[tokio::test]` 默认是单线程运行时，一个用例一条线程，互不相干。
    static SEEN: RefCell<Vec<Option<i32>>> = const { RefCell::new(Vec::new()) };
}

fn record(code: Option<i32>) {
    SEEN.with(|seen| seen.borrow_mut().push(code));
}

fn seen() -> Vec<Option<i32>> {
    SEEN.with(|seen| seen.borrow().clone())
}

fn start(script: &str) -> (WatchedChild, u32) {
    let child = Command::new(SHELL)
        .args([SHELL_COMMAND_FLAG, script])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn sh");
    let pid = child.id().expect("pid");
    (WatchedChild::new(child, record), pid)
}

/// 只拿着子进程的控制器：没有临时目录，也没套整组上限。
fn controller(child: WatchedChild) -> PlatformController {
    PlatformController {
        child,
        temp: None,
        _group: None,
    }
}

/// 等进程结束（成了还没被收走的僵尸，或者已经被收走），不经 `try_wait`：那会把退出码交出去。
async fn until_ended(pid: u32) {
    for _ in 0..POLL_ATTEMPTS {
        let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else {
            return;
        };
        // 第二栏是括号里的程序名，状态字母在最后一个右括号后面。
        let state = stat.rsplit(')').next().unwrap_or("").trim_start();
        if state.starts_with(STATE_ZOMBIE) {
            return;
        }
        tokio::time::sleep(POLL_DELAY).await;
    }
    panic!("the child did not end");
}

#[tokio::test]
async fn exit_code_is_handed_over_once_however_often_it_is_asked() {
    let (mut child, pid) = start(EXITS_AS_LAUNCHER_FAILURE);
    until_ended(pid).await;
    assert!(seen().is_empty(), "没人问之前不交");

    for _ in 0..3 {
        assert!(child.try_wait().expect("try_wait").is_some());
    }
    assert_eq!(seen(), vec![Some(LAUNCHER_FAILED_EXIT_CODE)]);
}

#[tokio::test]
async fn running_child_hands_over_nothing_and_a_killed_one_has_no_code() {
    let (mut child, _pid) = start(STAYS);
    assert!(child.try_wait().expect("try_wait").is_none());
    assert!(seen().is_empty());

    child.start_kill().expect("kill");
    child.wait().await.expect("wait");
    assert!(child.try_wait().expect("try_wait").is_some());
    assert_eq!(seen(), vec![None]);
}

#[tokio::test]
async fn dropping_the_controller_hands_over_the_code_of_a_child_that_exited_on_its_own() {
    let (child, pid) = start(EXITS_AS_LAUNCHER_FAILURE);
    until_ended(pid).await;
    drop(controller(child));
    assert_eq!(seen(), vec![Some(LAUNCHER_FAILED_EXIT_CODE)]);
}

#[tokio::test]
async fn dropping_the_controller_of_a_running_child_ends_it_and_hands_over_nothing() {
    let (child, pid) = start(STAYS);
    drop(controller(child));
    assert!(seen().is_empty());
    until_ended(pid).await;
}
