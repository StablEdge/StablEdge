//! `stabledge-tui --stop-host`：让在后台跑的纯终端宿主自己收尾退出（对齐稿 v2 第 4 节）。
//!
//! 照常连桥、用桥文件里的令牌握手，再发 `host.shutdown`：宿主回了话（或者收到就断开）以后，
//! 最多等 [`STOP_WAIT`] 看它退干净。不发信号、不按进程名结束任何东西。
//! - 没有能连的宿主：报「没有在运行的宿主」，退出码 0。
//! - 图形版宿主回 `TUI_BRIDGE_UNSUPPORTED`：它有托盘，告诉用户从托盘菜单退出。
//! - 更老的宿主不认这个方法（`TUI_BRIDGE_UNKNOWN_METHOD`）：提示先升级。
//!
//! 等退出：Windows 上在发请求之前按桥文件里的 `pid` 打开进程句柄，等句柄变为已触发（不怕 PID 被复用）；
//! 拿不到句柄（老宿主的桥文件没有 `pid`）或别的平台，就等到桥连不上为止。
//! 然后在同一个时限里再等宿主锁放开：宿主先关桥、收尾完才放锁（0.4.6-2 实测 1～2 秒），
//! 不等锁就报「已停止」的话，这期间打开 TUI 会把还拿着锁的宿主当成别的实例，停在说明页上。

use std::time::{Duration, Instant};

use serde_json::json;

use super::{bridge_file_path, read_bridge_file, try_bridge, OnceError};
use crate::handshake::Failure;
use crate::i18n::t;
use crate::protocol::{codes, methods};

/// 命令行参数。
pub const STOP_HOST_ARG: &str = "--stop-host";
/// 发出 `host.shutdown` 后最多等多久。
const STOP_WAIT: Duration = Duration::from_secs(15);
const STOP_POLL_INTERVAL: Duration = Duration::from_millis(300);
/// 等 `host.shutdown` 的应答最多多久（宿主应该马上回话再开始收尾）。
const REPLY_TIMEOUT: Duration = Duration::from_secs(5);
/// 桥文件里没有 `pid` 时文案里的占位。
const UNKNOWN_PID: &str = "?";

pub const EXIT_STOPPED: i32 = 0;
/// 等满还没退、宿主不支持、请求失败。
pub const EXIT_STILL_RUNNING: i32 = 1;

/// 帮助里 `--stop-host` 那一行的说明（按当前语言）。
pub fn stop_host_help() -> String {
    t!("tui:cli.stopHost", seconds = STOP_WAIT.as_secs())
}

/// 退出界面后的告别语（纯函数）：纯终端宿主（hello 报 `headless=true`）还在后台，提一句怎么让它退；
/// 其余（图形版宿主、老宿主没报）照旧说图形版里能看到同样的对话。不看 `hello.embedded`：
/// 老版本的内嵌宿主活在别的终端进程里，本客户端退出时它并不跟着退。
pub fn bye_text(headless: Option<bool>) -> String {
    if headless == Some(true) {
        t!("tui:cli.byeHeadless", flag = STOP_HOST_ARG)
    } else {
        t("tui:cli.byeExternal")
    }
}

/// `host.shutdown` 的结果 → 接下来怎么办（纯函数，单测覆盖）。
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Reply {
    /// 宿主答应了（或者收到请求就断开了）：等它退。
    Accepted,
    /// 失败，给用户看这句话。
    Refused(String),
}

pub(super) fn classify(result: Result<(), OnceError>) -> Reply {
    match result {
        Ok(()) | Err(OnceError::Closed) => Reply::Accepted,
        Err(OnceError::Remote(error)) if error.code == codes::UNSUPPORTED => {
            Reply::Refused(t("tui:cli.stopGuiHost"))
        }
        Err(OnceError::Remote(error)) if error.code == codes::UNKNOWN_METHOD => {
            Reply::Refused(t!("tui:cli.stopUnsupported", flag = STOP_HOST_ARG))
        }
        Err(OnceError::Remote(error)) => {
            Reply::Refused(t!("tui:cli.stopRequestFailed", error = error))
        }
        Err(OnceError::Io(error)) => Reply::Refused(t!("tui:cli.stopRequestFailed", error = error)),
    }
}

/// 执行 `--stop-host`，返回退出码。结果打一行到标准输出（失败打到标准错误）。
pub fn stop_host() -> i32 {
    let pid = read_bridge_file(&bridge_file_path()).and_then(|file| file.pid);
    let mut bridge = match try_bridge() {
        Ok((bridge, _hello)) => bridge,
        Err(Failure::Incompatible(hint)) => {
            eprintln!("{hint}");
            return EXIT_STILL_RUNNING;
        }
        Err(Failure::Retry(_)) => {
            println!("{}", t("tui:cli.noRunningHost"));
            return EXIT_STOPPED;
        }
    };
    // 先拿住进程再发请求：它退了以后 PID 可能马上被别的进程用上。
    let process = pid.and_then(exit_watch::open);
    let result = bridge
        .call_once(methods::HOST_SHUTDOWN, json!({}), REPLY_TIMEOUT)
        .map(|_| ());
    if let Reply::Refused(message) = classify(result) {
        eprintln!("{message}");
        return EXIT_STILL_RUNNING;
    }
    drop(bridge);
    let deadline = Instant::now() + STOP_WAIT;
    let exited = match process {
        Some(process) => exit_watch::wait(process, STOP_WAIT),
        None => wait_until(deadline, || try_bridge().is_err()),
    };
    let gone = exited && wait_until(deadline, || !crate::host_probe::host_lock_held());
    if gone {
        println!("{}", t("tui:cli.hostStopped"));
        return EXIT_STOPPED;
    }
    let pid = pid.map_or_else(|| UNKNOWN_PID.to_owned(), |pid| pid.to_string());
    eprintln!(
        "{}",
        t!(
            "tui:cli.stopTimeout",
            pid = pid,
            seconds = STOP_WAIT.as_secs(),
            flag = STOP_HOST_ARG
        )
    );
    EXIT_STILL_RUNNING
}

/// 每隔 [`STOP_POLL_INTERVAL`] 看一次 `done`，到 `deadline` 为止；返回是否等到了。先看一次再睡。
fn wait_until(deadline: Instant, mut done: impl FnMut() -> bool) -> bool {
    loop {
        if done() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(STOP_POLL_INTERVAL);
    }
}

#[cfg(windows)]
mod exit_watch {
    use std::time::Duration;

    use windows_sys::Win32::Foundation::{CloseHandle, FALSE, HANDLE, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
    };

    /// 只要能等它退出的权限；打不开（进程已经没了、权限不够）就是 `None`。
    pub fn open(pid: u32) -> Option<HANDLE> {
        // SAFETY: 只传值参数；返回的句柄由 `wait` 关掉。
        let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, FALSE, pid) };
        (!handle.is_null()).then_some(handle)
    }

    /// 等进程退出，最多 `timeout`；返回是否已退出。句柄在这里关掉。
    pub fn wait(handle: HANDLE, timeout: Duration) -> bool {
        let millis = u32::try_from(timeout.as_millis()).unwrap_or(u32::MAX);
        // SAFETY: `handle` 是 `open` 刚拿到的有效句柄，等完只关这一次。
        unsafe {
            let result = WaitForSingleObject(handle, millis);
            CloseHandle(handle);
            result == WAIT_OBJECT_0
        }
    }
}

/// 别的平台没有进程句柄可等：一律退回「等到桥连不上」。
#[cfg(not(windows))]
mod exit_watch {
    use std::time::Duration;

    pub enum Never {}

    pub fn open(_pid: u32) -> Option<Never> {
        None
    }

    pub fn wait(never: Never, _timeout: Duration) -> bool {
        match never {}
    }
}

#[cfg(test)]
#[path = "stop_tests.rs"]
mod tests;
