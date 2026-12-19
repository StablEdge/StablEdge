//! 图形版拉起终端版：`stabledge-tui.exe --from-gui [--thread <id>] [--new-window]`。
//!
//! 图形版的宿主命令用隐藏窗口（`CREATE_NO_WINDOW`）起本程序、不留句柄。这个进程没有可见窗口，
//! 所以不进全屏、不往屏幕打印，只负责把终端版开到用户看得见的地方，然后马上退出：
//! - 找得到 Windows Terminal（与双击转交同一套查找，[`wt_handoff::find_wt`]）：先写好标签页的
//!   profile（[`super::wt_profile::ensure`]），再
//!   `wt -w <new|last> new-tab [--profile …] --title … -d <用户主目录> <本程序> <参数…> --wt-handoff`；
//!   `--new-window` 时 `-w new`（新开一个 WT 窗口），否则 `-w last`（最近的窗口里开新标签页，
//!   没有 WT 窗口时 WT 会新开一个）；
//! - 找不到（或 wt 起不来）：用 `CREATE_NEW_CONSOLE` 在新的控制台窗口里重开本程序，忽略 `--new-window`。
//!
//! 重开时的参数（[`relaunch_args`]）：去掉 `--from-gui`、`--new-window`，补上 `--no-spawn`
//! （图形版就是宿主，终端版只连它，绝不自己再起一个），其余（`--thread <id>` 等）原样带上；
//! `--wt-handoff` 由 [`wt_handoff::wt_args`] 只在走 WT 时加。
//!
//! 终端版里的 `/window`、Ctrl+N（[`open_another`]）走同一套：带 `--no-spawn` 连同一个宿主，
//! 在 WT 里（有 `WT_SESSION`）用 `-w 0` 在当前窗口加标签页，否则开新控制台。
//!
//! 退出码见 [`LAUNCHED`]、[`LAUNCH_FAILED`]；失败原因写进 [`super::launch_log`]。
//! 非 Windows 平台直接返回 `LAUNCH_UNSUPPORTED`（3，只在非 Windows 上编进来）。

#![cfg_attr(not(windows), allow(dead_code))]

use std::ffi::{OsStr, OsString};
use std::path::Path;
// mac 分支（保护清单 §66）：PathBuf 与 wt_handoff 模块名只在 Windows 分支用，非 Windows 上 lint:tui 报 unused。
#[cfg(windows)]
use std::path::PathBuf;

#[cfg(windows)]
use super::wt_handoff;
use super::wt_handoff::{WtWindow, HANDOFF_ARG};

/// 由图形版拉起（隐含 `--no-spawn`，不进全屏，转到 WT 或新控制台后退出）。
pub const FROM_GUI_ARG: &str = "--from-gui";
/// 只在 `--from-gui` 时有用：新开一个 WT 窗口而不是在最近的窗口里加标签页。
pub const NEW_WINDOW_ARG: &str = "--new-window";
/// 终端版已经在 WT 标签页或新控制台里起来了。
pub const LAUNCHED: i32 = 0;
/// 起不来（取不到本程序路径、WT 和新控制台都起不来），原因见日志。
pub const LAUNCH_FAILED: i32 = 1;
/// 当前平台不支持（只做了 Windows）。
#[cfg(not(windows))]
pub const LAUNCH_UNSUPPORTED: i32 = 3;
/// WT 标签页和新控制台的起始目录：用户主目录。
#[cfg(windows)]
const HOME_ENV: &str = "USERPROFILE";

/// `--new-window` → `-w new`，否则 `-w last`。
pub fn window(new_window: bool) -> WtWindow {
    if new_window {
        WtWindow::New
    } else {
        WtWindow::Last
    }
}

/// 重开自己时的参数（纯函数）：去掉 `--from-gui`、`--new-window`、`--wt-handoff`，
/// 没有 `--no-spawn` 就补上，其余按原顺序保留。
pub fn relaunch_args<S: AsRef<OsStr>>(args: &[S]) -> Vec<OsString> {
    let dropped = [FROM_GUI_ARG, NEW_WINDOW_ARG, HANDOFF_ARG];
    let mut out: Vec<OsString> = args
        .iter()
        .map(|a| a.as_ref())
        .filter(|a| !dropped.iter().any(|d| a == d))
        .map(OsStr::to_os_string)
        .collect();
    if !out.iter().any(|a| a == crate::NO_SPAWN_ARG) {
        out.push(OsString::from(crate::NO_SPAWN_ARG));
    }
    out
}

/// 命令行里的一个参数按 `CommandLineToArgvW` 的规则加引号（纯函数）：不含空白和引号的原样；
/// 否则整体加引号，引号前的反斜杠加倍再转义引号，结尾的反斜杠加倍。
pub fn quote_arg(arg: &str) -> String {
    let plain = !arg.is_empty() && !arg.contains([' ', '\t', '\n', '\u{b}', '"']);
    if plain {
        return arg.to_owned();
    }
    let mut out = String::from('"');
    let mut backslashes = 0;
    for ch in arg.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                out.push_str(&"\\".repeat(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.push_str(&"\\".repeat(backslashes));
                out.push(ch);
                backslashes = 0;
            }
        }
    }
    out.push_str(&"\\".repeat(backslashes * 2));
    out.push('"');
    out
}

/// 完整命令行（纯函数）：`<exe> <参数…>`，每项按 [`quote_arg`] 处理。
pub fn command_line<S: AsRef<OsStr>>(exe: &Path, args: &[S]) -> String {
    std::iter::once(exe.as_os_str())
        .chain(args.iter().map(AsRef::as_ref))
        .map(|a| quote_arg(&a.to_string_lossy()))
        .collect::<Vec<_>>()
        .join(" ")
}

/// 起始目录：用户主目录，取不到就用本程序所在目录。
#[cfg(windows)]
fn start_dir(exe: &Path) -> PathBuf {
    std::env::var_os(HOME_ENV)
        .map(PathBuf::from)
        .or_else(|| exe.parent().map(Path::to_path_buf))
        .unwrap_or_default()
}

/// `--from-gui` 的全部动作；返回进程退出码。
#[cfg(windows)]
pub fn launch(new_window: bool) -> i32 {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    match open(Some(window(new_window)), &relaunch_args(&args), "from-gui") {
        Ok(()) => LAUNCHED,
        Err(_) => LAUNCH_FAILED,
    }
}

/// 非 Windows：还没做（Linux / macOS 以后在别的分支补）。
#[cfg(not(windows))]
pub fn launch(_new_window: bool) -> i32 {
    LAUNCH_UNSUPPORTED
}

/// 终端版里的 `/window`、Ctrl+N：再开一个终端版，连同一个宿主（`--no-spawn`），进去是新对话。
/// 在 WT 里就在当前窗口加标签页（`-w 0`），否则开一个新控制台；失败原因进日志。
#[cfg(windows)]
pub fn open_another() -> Result<(), String> {
    let args = [OsString::from(crate::NO_SPAWN_ARG)];
    let in_wt = std::env::var_os(super::console_kind::WT_SESSION_ENV).is_some();
    open(in_wt.then_some(WtWindow::Current), &args, "window")
}

/// 非 Windows：还没做，调用方提示「这个平台还不支持」。
#[cfg(not(windows))]
pub fn open_another() -> Result<(), String> {
    Err(String::new())
}

/// 起一个终端版：`window` 给了且找得到 WT 就开 WT 标签页，不行再开新控制台。`who` 只用于日志。
#[cfg(windows)]
fn open(window: Option<WtWindow>, args: &[OsString], who: &str) -> Result<(), String> {
    let log = |text: String| {
        super::launch_log::write(&format!("{who}: {text}"));
        text
    };
    let exe = std::env::current_exe().map_err(|e| log(format!("current_exe failed: {e}")))?;
    let cwd = start_dir(&exe);
    if let Some(wt) = window.and_then(|_| wt_handoff::find_wt()) {
        let tab = wt_handoff::WtTab {
            window,
            profile: super::wt_profile::ensure(&exe),
            title: super::wt_profile::channel(),
            cwd: &cwd,
            exe: &exe,
        };
        match wt_handoff::spawn_wt(&wt, &tab, args) {
            Ok(()) => return Ok(()),
            Err(error) => {
                let wt = wt.display();
                log(format!(
                    "start {wt} failed: {error}; falling back to a new console"
                ));
            }
        }
    }
    spawn_new_console(&exe, args, &cwd).map_err(|e| log(format!("new console failed: {e}")))
}

/// 在新的可见控制台窗口里起 `exe <args…>`，不继承句柄、不等它、马上关掉进程句柄。
///
/// 不用 `std::process::Command`：它总是带 `STARTF_USESTDHANDLES` 把本进程的标准句柄交给子进程，
/// 而本进程挂在图形版给的隐藏控制台上，子进程的输入输出会落到那个看不见的控制台里。
/// 这里不设该标志，新控制台自己给子进程配标准句柄。
#[cfg(windows)]
fn spawn_new_console<S: AsRef<OsStr>>(exe: &Path, args: &[S], cwd: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        CreateProcessW, CREATE_NEW_CONSOLE, PROCESS_INFORMATION, STARTUPINFOW,
    };

    let wide = |s: &OsStr| {
        s.encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<u16>>()
    };
    let mut line = wide(OsStr::new(&command_line(exe, args)));
    let app = wide(exe.as_os_str());
    let dir = wide(cwd.as_os_str());
    let startup = STARTUPINFOW {
        cb: std::mem::size_of::<STARTUPINFOW>() as u32,
        ..Default::default()
    };
    let mut info = PROCESS_INFORMATION::default();
    // SAFETY: 字符串都以 0 结尾且活到调用结束；命令行缓冲可写；结构体按要求初始化。
    let ok = unsafe {
        CreateProcessW(
            app.as_ptr(),
            line.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            CREATE_NEW_CONSOLE,
            std::ptr::null(),
            dir.as_ptr(),
            &startup,
            &mut info,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: 两个句柄来自刚成功的 CreateProcessW，只关一次。
    unsafe {
        CloseHandle(info.hProcess);
        CloseHandle(info.hThread);
    }
    Ok(())
}

#[cfg(test)]
#[path = "from_gui_tests.rs"]
mod tests;
