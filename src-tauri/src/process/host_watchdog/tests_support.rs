//! 看门进程测试共用的小工具。

use std::io::{BufRead, BufReader};
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use super::{sys, Registration};

pub(super) const KIND: &str = "test";
pub(super) const WAIT_LIMIT: Duration = Duration::from_secs(10);
/// 误杀如果发生，会在登记后很快出现；等这么久再断言「还活着」。
pub(super) const SURVIVE_OBSERVE: Duration = Duration::from_millis(500);
const LONG_SLEEP_SECS: &str = "300";
const POLL: Duration = Duration::from_millis(10);
const OWN_GROUP: i32 = 0;
const ZOMBIE_STATE: &str = "Z";
const SETSID_FAILED: i32 = -1;
/// sh 起一个后台 sleep、报出它的进程号，然后自己留着不退。
const SHELL_STAYS: &str = "sleep 300 >/dev/null 2>&1 & echo $!; wait";
/// 同上，但 sh 报完就退出，只留下后台的 sleep。
const SHELL_LEAVES: &str = "sleep 300 >/dev/null 2>&1 & echo $!";
/// 终端里的 shell 用 bash：开了作业控制（`set -m`）后，后台作业有自己的进程组。
const JOB_CONTROL_SHELL: &str = "bash";
const JOB_CONTROL_ON: &str = "set -m; ";
/// `stat` 里程序名之后依次是状态、父进程号、进程组号。
const STATE_INDEX_AFTER_NAME: usize = 0;
const GROUP_INDEX_AFTER_NAME: usize = 2;

unsafe extern "C" {
    fn setsid() -> i32;
}

/// 另立一个会话，自己当首进程。在子进程里、exec 之前调用。
fn become_session_leader() -> std::io::Result<()> {
    // SAFETY: 无参数；异步信号安全，不分配内存。
    if unsafe { setsid() } == SETSID_FAILED {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

/// 长命子进程，和测试进程在同一个进程组。
pub(super) fn sleeper() -> Command {
    let mut command = Command::new("sleep");
    command
        .arg(LONG_SLEEP_SECS)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

/// 让子进程自立进程组，和宿主里收编的子进程一样。
pub(super) fn grouped(mut command: Command) -> Command {
    command.process_group(OWN_GROUP);
    command
}

pub(super) fn shell_with_background(shell_stays: bool) -> Command {
    let script = if shell_stays {
        SHELL_STAYS
    } else {
        SHELL_LEAVES
    };
    let mut command = Command::new("sh");
    command
        .args(["-c", script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    command
}

/// 照终端的样子：shell 自己是会话首进程，后台作业在另一个进程组里。
pub(super) fn session_shell_with_job(shell_stays: bool) -> Command {
    let script = if shell_stays {
        SHELL_STAYS
    } else {
        SHELL_LEAVES
    };
    let mut command = Command::new(JOB_CONTROL_SHELL);
    command
        .args(["-c", &format!("{JOB_CONTROL_ON}{script}")])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // SAFETY: fork 之后、exec 之前只做一次 `setsid`，见 [`become_session_leader`]。
    unsafe { command.pre_exec(become_session_leader) };
    command
}

fn stat_field(pid: i32, index_after_name: usize) -> Option<String> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let (_, after_name) = stat.rsplit_once(')')?;
    after_name
        .split_ascii_whitespace()
        .nth(index_after_name)
        .map(str::to_owned)
}

pub(super) fn group_of(pid: i32) -> Option<i32> {
    stat_field(pid, GROUP_INDEX_AFTER_NAME)?.parse().ok()
}

/// 读出 [`shell_with_background`] 报的后台进程号。
pub(super) fn read_background_pid(shell: &mut Child) -> i32 {
    let stdout = shell.stdout.take().expect("piped stdout");
    let mut line = String::new();
    BufReader::new(stdout).read_line(&mut line).expect("read");
    line.trim().parse().expect("background pid")
}

pub(super) fn pid_of(child: &Child) -> i32 {
    i32::try_from(child.id()).expect("pid fits")
}

pub(super) fn registration_of(child: &Child) -> Registration {
    Registration::of_process(child.id()).expect("child not reaped yet")
}

pub(super) fn is_zombie(pid: i32) -> bool {
    stat_field(pid, STATE_INDEX_AFTER_NAME).as_deref() == Some(ZOMBIE_STATE)
}

/// 进程已经结束：号空出来了，或者只剩一个等人回收的壳。
pub(super) fn gone(pid: i32) -> bool {
    !sys::pid_in_use(pid) || is_zombie(pid)
}

pub(super) fn wait_until(mut done: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + WAIT_LIMIT;
    loop {
        if done() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(POLL);
    }
}

pub(super) fn wait_gone(pid: i32) -> bool {
    wait_until(|| gone(pid))
}

pub(super) fn wait_exit(child: &mut Child) -> bool {
    wait_until(|| matches!(child.try_wait(), Ok(Some(_))))
}

pub(super) fn kill_and_reap(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

/// 测试中途失败时也不留下 `sleep 300`：离开作用域时把还活着的进程结束掉。
pub(super) struct Cleanup(pub(super) Vec<i32>);

impl Drop for Cleanup {
    fn drop(&mut self) {
        for pid in &self.0 {
            if !gone(*pid) {
                let _ = Command::new("kill")
                    .args(["-9", &pid.to_string()])
                    .stderr(Stdio::null())
                    .status();
            }
        }
    }
}
