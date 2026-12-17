//! 终端版拉起的后台进程（独立宿主 `stabledge-host`、图形版的 `agent-desktop --headless`）统一从这里设创建标志。
//!
//! 后台进程必须隐藏：不弹出黑框，也不挂在终端版的控制台上。`CREATE_NO_WINDOW` 会给子进程
//! 一个隐藏的新控制台，子进程不依附终端版的控制台，关掉终端窗口它也不会跟着退出；
//! debug 宿主是控制台程序，没有这个标志就会弹出一个可见的控制台窗口。
//! `CREATE_NEW_PROCESS_GROUP` 让它不在本进程组里，Ctrl+C 中止一轮时不会把宿主一起打掉。
//!
//! 宿主要比客户端活得久，还要先试 `CREATE_BREAKAWAY_FROM_JOB`：Windows OpenSSH 把会话里的进程
//! 放进一个 job，断开时整个 job 被杀（对齐稿 v2 9.3）。job 不许脱离时 `CreateProcess` 返回
//! `ERROR_ACCESS_DENIED`，调用方见 [`breakaway_denied`] 就去掉这个标志重来一次。
//! 非 Windows 平台什么都不做（脱离方式在各自平台分支上补）。

/// 子进程用隐藏的新控制台，不依附调用方的控制台。
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// 子进程自成一个进程组，收不到终端版这边的 Ctrl+C。
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
/// 子进程不留在调用方所在的 job 里（job 没设 `JOB_OBJECT_LIMIT_BREAKAWAY_OK` 时会被拒）。
#[cfg(windows)]
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
/// 拉起后台进程时一定设的创建标志。
#[cfg(windows)]
const BACKGROUND_FLAGS: u32 = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP;
/// job 不许脱离时 `CreateProcess` 的错误码（`ERROR_ACCESS_DENIED`）。
#[cfg(windows)]
const ACCESS_DENIED: i32 = 5;

/// 创建标志：后台标志，`breakaway` 时再加脱离 job。
#[cfg(windows)]
fn creation_flags(breakaway: bool) -> u32 {
    if breakaway {
        BACKGROUND_FLAGS | CREATE_BREAKAWAY_FROM_JOB
    } else {
        BACKGROUND_FLAGS
    }
}

/// 给 `std::process::Command` 设后台进程的创建标志（Windows 上隐藏、脱离进程组，`breakaway` 时再脱离 job）。
pub fn apply_std(command: &mut std::process::Command, breakaway: bool) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(creation_flags(breakaway));
    }
    let _ = (command, breakaway);
}

/// 这次拉起失败是不是因为 job 不许脱离：是的话去掉 `CREATE_BREAKAWAY_FROM_JOB` 再试一次。
pub fn breakaway_denied(error: &std::io::Error) -> bool {
    #[cfg(windows)]
    {
        error.raw_os_error() == Some(ACCESS_DENIED)
    }
    #[cfg(not(windows))]
    {
        let _ = error;
        false
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn background_flags_hide_and_split_group() {
        assert_eq!(BACKGROUND_FLAGS, 0x0800_0000 | 0x0000_0200);
    }

    #[test]
    fn breakaway_is_added_only_when_asked() {
        assert_eq!(creation_flags(false), BACKGROUND_FLAGS);
        assert_eq!(creation_flags(true), BACKGROUND_FLAGS | 0x0100_0000);
    }

    #[test]
    fn only_access_denied_retries_without_breakaway() {
        assert!(breakaway_denied(&std::io::Error::from_raw_os_error(5)));
        // 找不到文件（2）不是 job 的问题，重来也没用。
        assert!(!breakaway_denied(&std::io::Error::from_raw_os_error(2)));
    }
}
