//! 看门进程：Linux 上「宿主一死就带走它启动的辅助进程」的实现。
//!
//! Linux 没有 Windows Job 那样「句柄一关、整棵树由系统结束」的东西。父死信号
//! （`PR_SET_PDEATHSIG`）只管直接子进程，管不到孙进程，而且认的是启动它的线程。所以
//! 宿主另起一个很小的进程（主程序带 [`HOST_WATCHDOG_ARG`] 再启动一次自己），两边用一对
//! 本机套接字连着：
//!
//! - 宿主每收编一个子进程，就把它的进程号和启动时刻发过来（[`client`]）；
//! - 宿主不管怎么死（崩溃、`kill -9`、正常退出），内核都会关掉它那一端，这边读到
//!   文件结束，就把登记过的进程按进程组结束（[`guard`]）。登记的是会话首进程时（终端里
//!   的 shell），连同会话里其他进程组一起结束：交互式 shell 的每个作业各有各的组。
//!
//! 管不到的：自己调 `setsid` / `setpgid` 脱离了进程组（或会话）的进程。这是 Linux 比
//! Windows 弱的一处，要补只能靠 cgroup。
//!
//! 看门进程不读配置、不碰用户数据、不建界面，`main.rs` 在做任何初始化之前就转进来。

mod client;
mod guard;
mod procfs;
mod sys;

pub(super) use client::register;

/// 主程序收到这个参数就只做看门进程，不启动应用。
pub const HOST_WATCHDOG_ARG: &str = "--host-watchdog";

/// 0 是「调用者自己所在的组」，1 是 init；交给 `kill` 的负数含义完全不同。这些号一律不收。
const MIN_REGISTRABLE_PID: i32 = 2;
const FIELD_SEPARATOR: char = ' ';
const LINE_END: char = '\n';

/// 宿主发给看门进程的一条登记。进程号会被系统复用，加上启动时刻才能认准一个进程。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Registration {
    pid: i32,
    start_time: u64,
}

impl Registration {
    /// 给一个还没被回收的进程生成登记；进程已经不在了返回 `None`。
    fn of_process(pid: u32) -> Option<Self> {
        let pid = i32::try_from(pid).ok()?;
        if pid < MIN_REGISTRABLE_PID {
            return None;
        }
        let start_time = procfs::start_time(pid)?;
        Some(Self { pid, start_time })
    }

    /// 这条登记指的进程还在：没被回收，进程号也没换人。
    fn is_current(&self) -> bool {
        procfs::start_time(self.pid) == Some(self.start_time)
    }

    fn encode(&self) -> String {
        format!("{}{FIELD_SEPARATOR}{}{LINE_END}", self.pid, self.start_time)
    }

    fn parse(line: &str) -> Option<Self> {
        let (pid, start_time) = line
            .trim_end_matches(LINE_END)
            .split_once(FIELD_SEPARATOR)?;
        let pid: i32 = pid.parse().ok()?;
        if pid < MIN_REGISTRABLE_PID {
            return None;
        }
        Some(Self {
            pid,
            start_time: start_time.parse().ok()?,
        })
    }
}

/// 宿主自己主动停一个子进程时用：立刻结束 `pid` 领着的整个进程组，不等宿主退出。
///
/// 只在 `pid` 确实是组长时动手；不是组长说明它没有自立进程组，那个组号是别人的。调用方要保证
/// `pid` 是自己还没回收的子进程，这样号不会已经换人。组里已经没人不算失败。
pub(super) fn kill_group_led_by(pid: u32) -> std::io::Result<()> {
    let pid = i32::try_from(pid).ok();
    let Some(pid) = pid.filter(|pid| *pid >= MIN_REGISTRABLE_PID) else {
        return Ok(());
    };
    if !sys::leads_own_group(pid) {
        return Ok(());
    }
    sys::kill_group(pid)
}

/// 看门进程的入口，返回进程退出码。只应由 `main.rs` 在收到 [`HOST_WATCHDOG_ARG`] 时调用。
pub fn run_host_watchdog() -> i32 {
    guard::run()
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_e2e;
#[cfg(test)]
mod tests_link;
#[cfg(test)]
mod tests_support;
