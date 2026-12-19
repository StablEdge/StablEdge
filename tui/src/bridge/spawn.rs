//! 拉起独立宿主：找宿主程序、判种类、拼命令、隐藏地起它，并留着 `Child` 看它是不是一起来就退了。
//!
//! 找宿主的顺序（对齐稿 v2 第 6 节、9.2）：`STABLEDGE_TUI_HOST`（没设时见 `gui_install::host_env`）>
//! 同目录的纯终端宿主 `stabledge-host` > 同目录的图形版 `agent-desktop`（Me 是 `stabledge-me`）。
//! 认哪些纯终端宿主名、能不能退到图形版按平台取（[`HostSearch`]）：Linux 只找纯终端宿主、从不拉图形版，名字列表在 `host_names_linux.rs`（Linux 线维护），
//! 拉起方式见 `spawn_linux.rs`（`setsid`，不套私有总线）。
//! - 纯终端宿主（[`HostKind::Headless`]）本身没有窗口：不带 `--headless`；它和本客户端在同一个包里，
//!   npm 启动器设的安装来源照传。
//! - 图形版（[`HostKind::Gui`]）照旧带 `--headless`，不传安装来源。
//!
//! 创建标志统一走 [`crate::no_window`]：隐藏、不依附控制台、新进程组，先试脱离 job。
//! 别的平台专属的候选位置和拉起方式由各平台分支以新文件补，不改这里的判断。
//! 判断逻辑都是纯函数，单测在任何平台都跑。

use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};

// 退出码和「没能脱离 job」的标记与宿主共用 `storage-locator::host_runtime` 的同一组常量。
use stabledge_storage_locator::{
    BRIDGE_FILE_ENV, E2E_DATA_DIR_ENV, HOST_EXIT_LOCKED, HOST_EXIT_SANDBOX_UNREGISTERED,
    HOST_EXIT_SCHEMA_NEWER, NO_BREAKAWAY_ENV, NO_BREAKAWAY_VALUE, SELF_CHECK_HOST_ARG,
};

use crate::i18n::t;

/// 指定宿主可执行文件。
const HOST_EXE_ENV: &str = "STABLEDGE_TUI_HOST";
/// 纯终端宿主（方案 C：不链 tauri、WebView2、GTK）。
pub(crate) const HEADLESS_HOST_NAME: &str = if cfg!(windows) {
    "stabledge-host.exe"
} else {
    "stabledge-host"
};
/// 图形版主程序（文件名按形态取自 [`crate::flavor`]，Me 是 `stabledge-me`）。
use crate::flavor::GUI_HOST_NAME;
const HEADLESS_ARG: &str = "--headless";

const SCHEMA_NEWER_KEY: &str = "tui:host.schemaNewer";
/// 纯终端宿主的沙箱目录没登记齐（[`HOST_EXIT_SANDBOX_UNREGISTERED`]）：重试没用，要重装。
const SANDBOX_UNREGISTERED_KEY: &str = "tui:host.sandboxUnregistered";
/// 参数 `code`：退出码，被信号结束时是 [`NO_EXIT_CODE`]。
const EXITED_EARLY_KEY: &str = "tui:host.exitedEarly";
const NO_EXIT_CODE: &str = "?";

/// 宿主是哪一种，决定怎么拉起。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum HostKind {
    /// 纯终端宿主 `stabledge-host`。
    Headless,
    /// 图形版主程序，用 `--headless` 起。
    Gui,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct HostExe {
    pub path: PathBuf,
    pub kind: HostKind,
}

/// 找宿主的平台口子：同目录里认哪些纯终端宿主名（按顺序），都没有时能不能退到图形版。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct HostSearch {
    pub terminal_hosts: Vec<String>,
    pub allow_gui_fallback: bool,
}

/// Linux 装成包时是 `<LINUX_PACKAGE>-host`，开发构建再加 `stabledge-host`；由 Linux 线维护。
#[cfg(target_os = "linux")]
#[path = "host_names_linux.rs"]
mod host_names;

#[cfg(not(target_os = "linux"))]
mod host_names {
    pub(super) fn terminal_host_names() -> Vec<String> {
        vec![super::HEADLESS_HOST_NAME.to_owned()]
    }
}

/// 本平台的找法。Linux 只找纯终端宿主、从不拉图形版（和 Linux 会话 12-16 对齐，不要改成可配）。
pub(crate) fn host_search() -> HostSearch {
    HostSearch {
        terminal_hosts: host_names::terminal_host_names(),
        allow_gui_fallback: cfg!(not(target_os = "linux")),
    }
}

/// 提示里报给用户的纯终端宿主名：找法里排第一的那个，去掉 `.exe`（`cli.flavorMismatch` 用）。
pub(crate) fn terminal_host_display_name() -> String {
    display_name_in(&host_search())
}

fn display_name_in(search: &HostSearch) -> String {
    let first = search
        .terminal_hosts
        .first()
        .map_or(HEADLESS_HOST_NAME, String::as_str);
    Path::new(first)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(first)
        .to_owned()
}

/// 按文件名判种类：在纯终端宿主名单里的（Windows 不分大小写）是纯终端宿主，其余按图形版。
pub(crate) fn kind_in(search: &HostSearch, path: &Path) -> HostKind {
    let headless = path
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| {
            search.terminal_hosts.iter().any(|host| {
                if cfg!(windows) {
                    name.eq_ignore_ascii_case(host)
                } else {
                    name == host
                }
            })
        });
    if headless {
        HostKind::Headless
    } else {
        HostKind::Gui
    }
}

/// 选宿主（本平台的 [`host_search`]）。
pub(crate) fn choose(
    env: Option<PathBuf>,
    dir: Option<&Path>,
    exists: impl Fn(&Path) -> bool,
) -> Option<HostExe> {
    let env = crate::gui_install::host_env(env);
    choose_in(&host_search(), env, dir, exists)
}

/// 选宿主（纯函数）。`env` 是 `STABLEDGE_TUI_HOST` 的值，给了就用、不查存在（拉起失败时再报）；
/// 否则在本程序所在目录 `dir` 里按顺序取第一个存在的：纯终端宿主名单，允许时再看图形版。
pub(crate) fn choose_in(
    search: &HostSearch,
    env: Option<PathBuf>,
    dir: Option<&Path>,
    exists: impl Fn(&Path) -> bool,
) -> Option<HostExe> {
    if let Some(path) = env.filter(|path| !path.as_os_str().is_empty()) {
        let kind = kind_in(search, &path);
        return Some(HostExe { path, kind });
    }
    let dir = dir?;
    let gui = search
        .allow_gui_fallback
        .then_some((GUI_HOST_NAME, HostKind::Gui));
    search
        .terminal_hosts
        .iter()
        .map(|name| (name.as_str(), HostKind::Headless))
        .chain(gui)
        .map(|(name, kind)| HostExe {
            path: dir.join(name),
            kind,
        })
        .find(|candidate| exists(&candidate.path))
}

/// 本机可以拉起的宿主程序。
pub(crate) fn host_exe() -> Option<HostExe> {
    let me = std::env::current_exe().ok();
    choose(
        std::env::var_os(HOST_EXE_ENV).map(PathBuf::from),
        me.as_deref().and_then(Path::parent),
        |path| path.exists(),
    )
}

/// 不看装好的图形版、只按 `STABLEDGE_TUI_HOST` 和本程序同目录找的宿主（`--self-check` 先用它：
/// 验的是包里自带的宿主；图形包里的命令行小程序同目录没有宿主，才退回 [`host_exe`]）。
pub(crate) fn bundled_host_exe() -> Option<HostExe> {
    let me = std::env::current_exe().ok();
    choose_in(
        &host_search(),
        std::env::var_os(HOST_EXE_ENV).map(PathBuf::from),
        me.as_deref().and_then(Path::parent),
        |path| path.exists(),
    )
}

/// 拉起宿主时按种类补的参数和环境（还没设 stdio 和创建标志）。
fn configure_host(exe: &HostExe, command: &mut Command) {
    if exe.kind == HostKind::Gui {
        // 拉起的是安装包装的图形版：不把 npm 启动器给本进程设的安装来源传下去，
        // 否则它会误认成 npm 版、关掉自己的应用内更新。
        command
            .env_remove(crate::update::INSTALL_SOURCE_ENV)
            .arg(HEADLESS_ARG);
    }
}

/// `--self-check` 拉起自检宿主的命令（已隐藏窗口、不脱离 job，还没设 stdio；对齐稿 v2 一.3）：
/// 两种宿主都只带 `[--tui-self-check, <隔离根>]`，图形版也不带 `--headless`（它的 main 只看第一个
/// 参数）；宿主只认参数，所以去掉可能继承下来的桥文件、e2e 覆盖。安装来源照平常拉起的规矩传。
/// 不脱离 job：客户端被结束时自检宿主跟着走。
/// 别的平台要给图形版套运行环境时，按 [`HostKind`] 在这里和平常拉起一起改。
pub(crate) fn self_check_command(exe: &HostExe, root: &Path) -> Command {
    let mut command = Command::new(&exe.path);
    if exe.kind == HostKind::Gui {
        command.env_remove(crate::update::INSTALL_SOURCE_ENV);
    }
    command
        .env_remove(BRIDGE_FILE_ENV)
        .env_remove(E2E_DATA_DIR_ENV)
        .arg(SELF_CHECK_HOST_ARG)
        .arg(root);
    crate::no_window::apply_std(&mut command, false);
    command
}

/// 拉起宿主（见 [`spawn_detached`]）。
#[cfg(not(target_os = "linux"))]
pub(super) fn spawn(exe: &HostExe, progress: &impl Fn(&str)) -> Result<Child, String> {
    spawn_detached(&exe.path, |command| configure_host(exe, command), progress)
}

/// 拉起宿主：`setsid <宿主>`（见 `spawn_linux.rs`），其余同别的平台。
#[cfg(target_os = "linux")]
pub(super) fn spawn(exe: &HostExe, progress: &impl Fn(&str)) -> Result<Child, String> {
    linux::ensure_setsid()?;
    let configure = |command: &mut Command| {
        linux::wrap(command, &exe.path);
        configure_host(exe, command);
    };
    spawn_detached(Path::new(linux::SETSID), configure, progress)
}

/// 拉起后台进程 `program`（宿主，或 GUI 壳转发器指定的程序），`configure` 补参数和环境；
/// stdio 全接空，隐藏并脱离本终端；
/// 不等它就绪（调用方接着轮询桥文件，顺带看 `Child` 退没退）。
/// 先带「脱离 job」，被拒就去掉再起一次（见 [`crate::no_window`]），并在启动进展里提示一句
/// ：这样起的宿主会随 SSH 断开一起被结束。退回时还给子进程设 [`NO_BREAKAWAY_ENV`]，
/// 宿主启动时据此在自己的日志里写 warn（客户端没有日志文件）。
pub(crate) fn spawn_detached(
    program: &Path,
    configure: impl Fn(&mut Command),
    progress: &impl Fn(&str),
) -> Result<Child, String> {
    let launch = |breakaway: bool| {
        let mut command = Command::new(program);
        configure(&mut command);
        crate::no_window::apply_std(&mut command, breakaway);
        if !breakaway {
            mark_no_breakaway(&mut command);
        }
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
    };
    let child = match launch(true) {
        Err(error) if crate::no_window::breakaway_denied(&error) => {
            progress(&t(BREAKAWAY_DENIED_KEY));
            launch(false)
        }
        other => other,
    };
    child.map_err(|error| t!("tui:cli.spawnFailed", error = error))
}

/// 找宿主、删掉还是刚才那一份的旧桥文件、拉起。
pub(crate) fn spawn_host(
    path: &Path,
    snapshot: Option<&[u8]>,
    progress: &impl Fn(&str),
) -> Result<Child, String> {
    let exe = host_exe().ok_or_else(|| t("tui:cli.noHost"))?;
    progress(&t("tui:cli.startingHeadless"));
    super::remove_if_unchanged(path, snapshot);
    spawn(&exe, progress)
}

/// 不许脱离 job 时的提示。
const BREAKAWAY_DENIED_KEY: &str = "tui:host.breakawayDenied";
/// 给退回后的那次拉起打标记（[`NO_BREAKAWAY_ENV`]，宿主启动时据此写 warn）。
pub(super) fn mark_no_breakaway(command: &mut Command) {
    command.env(NO_BREAKAWAY_ENV, NO_BREAKAWAY_VALUE);
}

/// 拉起的宿主在桥起来之前退了，接下来怎么办。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EarlyExit {
    /// 还在跑；或者正常退出了（图形版发现已有实例，把参数交给它后退出码 0）：接着等桥。
    KeepWaiting,
    /// 另一个宿主拿着宿主锁（[`HOST_EXIT_LOCKED`]）：照「有宿主在跑、桥连不上」处理，再短等一下桥。
    Locked,
    /// 不用再等了，给用户看这句话。
    Stop(String),
}

/// 退出状态 → 怎么办（纯函数）。外层 `None` 是还没退，内层 `None` 是被信号结束、没有退出码。
pub(crate) fn classify_exit(exit: Option<Option<i32>>) -> EarlyExit {
    match exit {
        None | Some(Some(0)) => EarlyExit::KeepWaiting,
        Some(Some(HOST_EXIT_LOCKED)) => EarlyExit::Locked,
        Some(Some(HOST_EXIT_SCHEMA_NEWER)) => EarlyExit::Stop(t(SCHEMA_NEWER_KEY)),
        Some(Some(HOST_EXIT_SANDBOX_UNREGISTERED)) => EarlyExit::Stop(t(SANDBOX_UNREGISTERED_KEY)),
        Some(code) => {
            let code = code.map_or_else(|| NO_EXIT_CODE.to_owned(), |c| c.to_string());
            EarlyExit::Stop(t!(EXITED_EARLY_KEY, code = code))
        }
    }
}

fn status_code(status: Option<ExitStatus>) -> Option<Option<i32>> {
    status.map(|status| status.code())
}

/// 看一眼自己拉起的宿主（没拉起过就是 [`EarlyExit::KeepWaiting`]）。查不了状态时当它还在跑。
pub fn poll_spawned(child: &mut Option<Child>) -> EarlyExit {
    let Some(child) = child.as_mut() else {
        return EarlyExit::KeepWaiting;
    };
    classify_exit(status_code(child.try_wait().ok().flatten()))
}

#[cfg(target_os = "linux")]
#[path = "spawn_linux.rs"]
mod linux;

#[cfg(test)]
#[path = "spawn_tests.rs"]
mod tests;
