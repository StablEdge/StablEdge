//! Me 图形包的 `seme` 把要终端界面的用法转交本机终端版（W11，Me 终端版对齐稿 §7.1 第 2 条）。
//!
//! 图形包里不带终端界面（Q-296）。不带参数、`--thread`、`--stop-host`、`--self-check` 这类用法
//! （[`command_set::Route::Forward`]）由图形包去 [`runtime_registry`] 找本机装的 `stabledge-tui`，
//! 把参数原样交给它：继承当前控制台，等它退出，把退出码带回来。npm 来源的带上安装来源，
//! 它的提示和更新办法照 npm 的说；zip 来源的去掉这个变量。
//!
//! 等子进程时本进程不理 Ctrl+C / Ctrl+Break：同一控制台里两个进程都会收到，由终端版自己处理，
//! 本进程要是先退了，命令行提示符会在终端版还开着的时候冒出来。

use std::path::Path;
use std::process::Command;

use super::command_set::{self, Route};
use super::runtime_registry::{self, Runtime, Source};
use crate::update::{INSTALL_SOURCE_ENV, NPM_SOURCE};

/// 终端版被信号结束、拿不到退出码时（只在非 Windows 上会有）。
const EXIT_NO_CODE: i32 = 1;

/// 图形包要不要转交这组参数（不含程序名）。
pub fn wanted(args: &[String]) -> bool {
    command_set::route(args) == Route::Forward
}

/// 找本机终端版并把参数交给它，返回它的退出码；没装（或起不来）返回 `None`，
/// 调用方打印帮助和安装提示。`gui_version` 是图形包自己的版本，版本相同的终端版优先。
pub fn forward(args: &[String], gui_version: &str) -> Option<i32> {
    let registry = runtime_registry::default_path()?;
    let runtimes = runtime_registry::load(&registry);
    let runtime = runtime_registry::choose(&runtimes, Some(gui_version), Path::exists)?;
    let _ignore = interrupts::Ignored::new();
    let status = command_for(&runtime, args).status().ok()?;
    Some(status.code().unwrap_or(EXIT_NO_CODE))
}

/// 前台子进程：stdio 继承当前控制台，不带任何创建标志（要用户看得到、能按键）。
fn command_for(runtime: &Runtime, args: &[String]) -> Command {
    let mut command = Command::new(&runtime.path);
    command.args(args);
    match runtime.source {
        Source::Npm => {
            command.env(INSTALL_SOURCE_ENV, NPM_SOURCE);
        }
        Source::Zip => {
            command.env_remove(INSTALL_SOURCE_ENV);
        }
    }
    command
}

#[cfg(windows)]
mod interrupts {
    use windows_sys::Win32::System::Console::{
        SetConsoleCtrlHandler, CTRL_BREAK_EVENT, CTRL_C_EVENT,
    };

    /// 活着时本进程吞掉 Ctrl+C / Ctrl+Break（别的控制台事件照常）；drop 时撤掉。
    /// 用处理函数而不是 `SetConsoleCtrlHandler(None, 1)`：后者会被子进程继承，终端版就收不到 Ctrl+C 了。
    pub(super) struct Ignored {
        added: bool,
    }

    impl Ignored {
        pub(super) fn new() -> Self {
            // SAFETY: 传的是本模块里签名匹配的 `extern "system"` 函数，进程生命周期内一直有效。
            let added = unsafe { SetConsoleCtrlHandler(Some(swallow), 1) } != 0;
            Self { added }
        }
    }

    impl Drop for Ignored {
        fn drop(&mut self) {
            if self.added {
                // SAFETY: 撤掉 new 里加上的同一个处理函数。
                unsafe { SetConsoleCtrlHandler(Some(swallow), 0) };
            }
        }
    }

    unsafe extern "system" fn swallow(ctrl_type: u32) -> i32 {
        i32::from(matches!(ctrl_type, CTRL_C_EVENT | CTRL_BREAK_EVENT))
    }
}

#[cfg(not(windows))]
mod interrupts {
    /// 只有 Windows 会转交（登记文件只在 Windows 上有），这里什么也不做。
    pub(super) struct Ignored;

    impl Ignored {
        pub(super) fn new() -> Self {
            Self
        }
    }
}

#[cfg(test)]
#[path = "forward_tests.rs"]
mod tests;
