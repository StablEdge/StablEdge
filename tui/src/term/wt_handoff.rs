//! 在老式控制台窗口里双击打开 stabledge-tui 时，改用 Windows Terminal 重新打开自己
//! （参数照旧），本进程退出。判定是纯函数 [`decide`]；转启动失败就留在当前窗口走兼容显示。
//!
//! 「双击启动」= 本进程自己新开的控制台：控制台上只挂着本进程一个（`GetConsoleProcessList`）。
//! 从 cmd / PowerShell 里敲命令启动时控制台上还有 shell，不转。
//!
//! wt.exe 按三级找（[`wt_candidates`]）：先找系统已装的，再找随包带的便携版
//! （[`bundled_wt`]，系统 build 号够 [`BUNDLED_WT_MIN_BUILD`] 才用），都没有就不转，走兼容显示。
//!
//! 起 WT 前先写好标签页的 profile（[`super::wt_profile::ensure`]），参数由 [`wt_args`] 统一组装；
//! 图形版拉起终端版（`--from-gui`，见 [`super::from_gui`]）也走这两处。

// 非 Windows 上从不转，下面的纯函数只有单测用到。
#![cfg_attr(not(windows), allow(dead_code))]

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// 关掉自动转 Windows Terminal。
pub const NO_WT_ARG: &str = "--no-wt";
/// 已经转过一次的标记，带在新进程的参数里（wt 新开的标签页不一定继承调用方的环境变量，
/// 参数一定带得过去），防止来回转。
pub const HANDOFF_ARG: &str = "--wt-handoff";
/// 同一个标记的环境变量版（wt 继承调用方环境时也能认出来）。
pub const HANDOFF_ENV: &str = "STABLEDGE_TUI_WT_HANDOFF";
#[cfg(windows)]
const HANDOFF_ENV_VALUE: &str = "1";
const WT_EXE: &str = "wt.exe";
#[cfg(windows)]
const LOCAL_APP_DATA_ENV: &str = "LOCALAPPDATA";
#[cfg(windows)]
const PATH_ENV: &str = "PATH";
/// `%LOCALAPPDATA%\Microsoft\WindowsApps`：应用执行别名 wt.exe 所在目录。
const WINDOWS_APPS: [&str; 2] = ["Microsoft", "WindowsApps"];
/// 随包带的 Windows Terminal 官方便携版所在子目录，相对于 stabledge-tui.exe 所在目录，
/// 拼成 `<exe 所在目录>\wt\wt.exe`。
///
/// - 安装包里 `stabledge-tui.exe` 和宿主放在同一个安装根目录；
/// - 纯终端 zip 里它在 zip 根目录；
/// - 两种情况下 `wt\` 都和它平级。
///
/// 子目录名要和桌面打包脚本保持一致；路径只在这里写一处，要改只改这个常量。
pub const BUNDLED_WT_DIR: &str = "wt";
/// Windows Terminal 便携版要求的最低系统版本（Win10 2004）。
/// 只限制便携版，系统已装的 wt 不受这个限制。
pub const BUNDLED_WT_MIN_BUILD: u32 = 19041;
/// 自己新开的控制台上只有本进程。
const OWN_CONSOLE_PROCESSES: u32 = 1;
/// `wt [-w <窗口>] new-tab [--profile <名>] --title <标题> -d <起始目录> <命令行…>`。
const WT_WINDOW: &str = "-w";
const WT_NEW_TAB: &str = "new-tab";
const WT_PROFILE: &str = "--profile";
const WT_TITLE: &str = "--title";
const WT_START_DIR: &str = "-d";
/// `-w new`：新开一个 WT 窗口；`-w last`：放进最近用的窗口（没有 WT 窗口时新开一个）。
const WT_WINDOW_NEW: &str = "new";
const WT_WINDOW_LAST: &str = "last";
const WT_WINDOW_CURRENT: &str = "0";
/// wt 命令行里分号是子命令分隔符，参数里的分号要写成 `\;`。
const WT_SEPARATOR: char = ';';
const WT_SEPARATOR_ESCAPED: &str = "\\;";

/// 判定要用的各项输入。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HandoffInput {
    /// 判为老式控制台。
    pub legacy: bool,
    /// 控制台上挂着几个进程；`None` 表示查不到。
    pub console_processes: Option<u32>,
    /// 已经转过一次（参数或环境变量带了标记）。
    pub already: bool,
    /// 用户给了 `--no-wt`。
    pub no_wt: bool,
}

/// 不转的原因（便于单测核对判定顺序）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stay {
    AlreadyHandedOff,
    Disabled,
    NotLegacy,
    NotDoubleClicked,
    NoWindowsTerminal,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Handoff {
    Stay(Stay),
    /// 用这个 wt.exe 重新打开自己。
    Relaunch(PathBuf),
}

/// 判定（纯函数）。`find_wt` 只在前面的条件都满足时才调用（找 wt.exe 要碰文件系统）。
pub fn decide(input: HandoffInput, find_wt: impl FnOnce() -> Option<PathBuf>) -> Handoff {
    if input.already {
        return Handoff::Stay(Stay::AlreadyHandedOff);
    }
    if input.no_wt {
        return Handoff::Stay(Stay::Disabled);
    }
    if !input.legacy {
        return Handoff::Stay(Stay::NotLegacy);
    }
    if input.console_processes != Some(OWN_CONSOLE_PROCESSES) {
        return Handoff::Stay(Stay::NotDoubleClicked);
    }
    match find_wt() {
        Some(wt) => Handoff::Relaunch(wt),
        None => Handoff::Stay(Stay::NoWindowsTerminal),
    }
}

/// 参数或环境变量里有没有「已经转过」的标记。
pub fn already_handed_off<S: AsRef<OsStr>>(args: &[S], env_marker: Option<&OsStr>) -> bool {
    env_marker.is_some() || args.iter().any(|a| a.as_ref() == HANDOFF_ARG)
}

/// 找 wt.exe 的候选位置（纯函数），按顺序排好：
/// 1. 系统已装的（[`system_wt_candidates`]）；
/// 2. 随包便携版（[`bundled_wt`]），只有 build 号够闸门时才追加在最后。
///
/// `exe_dir` 是 stabledge-tui.exe 所在目录，`build` 是 Windows build 号；取不到都传 `None`。
pub fn wt_candidates(
    local_app_data: Option<&OsStr>,
    path: Option<&OsStr>,
    exe_dir: Option<&Path>,
    build: Option<u32>,
) -> Vec<PathBuf> {
    let mut out = system_wt_candidates(local_app_data, path);
    out.extend(bundled_wt(exe_dir, build));
    out
}

/// 系统已装的 wt.exe：先 `%LOCALAPPDATA%\Microsoft\WindowsApps`，再 PATH 里每一项。
pub fn system_wt_candidates(local_app_data: Option<&OsStr>, path: Option<&OsStr>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(base) = local_app_data {
        let dir = WINDOWS_APPS
            .iter()
            .fold(PathBuf::from(base), |dir, part| dir.join(part));
        out.push(dir.join(WT_EXE));
    }
    if let Some(path) = path {
        out.extend(std::env::split_paths(path).map(|dir| dir.join(WT_EXE)));
    }
    out
}

/// 随包便携版的位置：`<exe 所在目录>\wt\wt.exe`。build 号低于 [`BUNDLED_WT_MIN_BUILD`]
/// 或取不到（`None`，保守处理）时不用便携版；不知道 exe 在哪也不用。
pub fn bundled_wt(exe_dir: Option<&Path>, build: Option<u32>) -> Option<PathBuf> {
    let supported = build.is_some_and(|build| build >= BUNDLED_WT_MIN_BUILD);
    if !supported {
        return None;
    }
    exe_dir.map(|dir| dir.join(BUNDLED_WT_DIR).join(WT_EXE))
}

/// 新标签页放进哪个 WT 窗口。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WtWindow {
    /// `-w new`：新开一个窗口。
    New,
    /// `-w last`：最近用的窗口里新开标签页。
    Last,
    /// `-w 0`：发起者所在的窗口（终端版里 `/window`、Ctrl+N）。
    Current,
}

impl WtWindow {
    fn arg(self) -> &'static str {
        match self {
            Self::New => WT_WINDOW_NEW,
            Self::Last => WT_WINDOW_LAST,
            Self::Current => WT_WINDOW_CURRENT,
        }
    }
}

/// 一个 WT 新标签页的样子。
#[derive(Clone, Copy, Debug)]
pub struct WtTab<'a> {
    /// `None`：不带 `-w`，由 WT 自己的设置决定（双击转交沿用这个）。
    pub window: Option<WtWindow>,
    /// fragment 写好了才带 `--profile`（[`super::wt_profile::ensure`]）。
    pub profile: Option<&'a str>,
    pub title: &'a str,
    pub cwd: &'a Path,
    pub exe: &'a Path,
}

/// 交给 wt.exe 的参数（纯函数）：
/// `[-w <窗口>] new-tab [--profile <名>] --title <标题> -d <起始目录> <本程序> <参数…> --wt-handoff`。
pub fn wt_args<S: AsRef<OsStr>>(tab: &WtTab<'_>, args: &[S]) -> Vec<OsString> {
    let mut out = Vec::new();
    if let Some(window) = tab.window {
        out.extend([OsString::from(WT_WINDOW), OsString::from(window.arg())]);
    }
    out.push(OsString::from(WT_NEW_TAB));
    if let Some(profile) = tab.profile {
        out.extend([OsString::from(WT_PROFILE), escape(OsStr::new(profile))]);
    }
    out.extend([
        OsString::from(WT_TITLE),
        escape(OsStr::new(tab.title)),
        OsString::from(WT_START_DIR),
        escape(tab.cwd.as_os_str()),
        escape(tab.exe.as_os_str()),
    ]);
    out.extend(args.iter().map(|a| escape(a.as_ref())));
    out.push(OsString::from(HANDOFF_ARG));
    out
}

/// 参数里的 `;` 转义成 `\;`；不是合法 Unicode 的参数原样交出去。
fn escape(arg: &OsStr) -> OsString {
    match arg.to_str() {
        Some(text) if text.contains(WT_SEPARATOR) => {
            OsString::from(text.replace(WT_SEPARATOR, WT_SEPARATOR_ESCAPED))
        }
        _ => arg.to_owned(),
    }
}

/// 应用执行别名（WindowsApps 里的 wt.exe）是个特殊的重解析点，`Path::exists` 跟着链接读
/// 会失败，所以只看链接本身在不在。随包便携版是普通文件，这样判断也一样准。
#[cfg(windows)]
fn present(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}

/// 按 [`wt_candidates`] 的顺序找第一个在的 wt.exe。
#[cfg(windows)]
pub fn find_wt() -> Option<PathBuf> {
    let local = std::env::var_os(LOCAL_APP_DATA_ENV);
    let path = std::env::var_os(PATH_ENV);
    let exe = std::env::current_exe().ok();
    let exe_dir = exe.as_deref().and_then(Path::parent);
    let build = super::win_probe::build_number();
    wt_candidates(local.as_deref(), path.as_deref(), exe_dir, build)
        .into_iter()
        .find(|p| present(p))
}

/// 该转就用 wt.exe 重新打开自己；返回 true 表示新进程已经起来，调用方应立即退出。
/// 转不了或起不来都返回 false，留在当前窗口。
#[cfg(windows)]
pub fn try_handoff(no_wt: bool, legacy: bool) -> bool {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let input = HandoffInput {
        legacy,
        console_processes: super::win_probe::console_process_count(),
        already: already_handed_off(&args, std::env::var_os(HANDOFF_ENV).as_deref()),
        no_wt,
    };
    let Handoff::Relaunch(wt) = decide(input, find_wt) else {
        return false;
    };
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let cwd = std::env::current_dir()
        .ok()
        .or_else(|| exe.parent().map(Path::to_path_buf))
        .unwrap_or_default();
    let tab = WtTab {
        window: None,
        profile: super::wt_profile::ensure(&exe),
        title: super::wt_profile::channel(),
        cwd: &cwd,
        exe: &exe,
    };
    match spawn_wt(&wt, &tab, &args) {
        Ok(()) => true,
        Err(error) => {
            super::launch_log::write(&format!(
                "wt handoff: start {} failed: {error}",
                wt.display()
            ));
            false
        }
    }
}

/// 用 wt.exe 开新标签页跑 `tab.exe <args…> --wt-handoff`；不等它、不留句柄。
/// 双击转交和 `--from-gui` 共用。
#[cfg(windows)]
pub fn spawn_wt<S: AsRef<OsStr>>(wt: &Path, tab: &WtTab<'_>, args: &[S]) -> std::io::Result<()> {
    use std::process::{Command, Stdio};

    Command::new(wt)
        .args(wt_args(tab, args))
        .env(HANDOFF_ENV, HANDOFF_ENV_VALUE)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(drop)
}

/// 非 Windows：没有老式控制台，也没有 wt，从不转。
#[cfg(not(windows))]
pub fn try_handoff(_no_wt: bool, _legacy: bool) -> bool {
    false
}

#[cfg(test)]
#[path = "wt_handoff_tests.rs"]
mod tests;
