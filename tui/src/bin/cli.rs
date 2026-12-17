//! `se`：图形包里的命令行小程序（Q-316/318，feature `cli-bin`，控制台程序）。
//!
//! 命令名按形态定（团队版 `se`，用户 12-16 定），程序本身不写死：帮助和 `--version` 里的名字按 argv[0] 取
//! （[`program`]）。旧名 `stabledge` 在 0.4.7、0.4.8 作别名保留（同一个 exe 的第二份），用它启动时往 stderr
//! 提示改名，`acp` 和 `__path` 不提示。
//!
//! 只有无界面的两个前端：`se acp`（IDE 的 Agent Client Protocol）和 `se exec …`（一次性
//! 命令行），没有全屏界面；不带参数时打印帮助。宿主是图形主程序（`--autostart`，已在跑就直接连）：
//! Windows 为 `<安装目录>\agent-desktop.exe`（小程序在 `<安装目录>\bin`），Linux 为同目录的
//! `stabledge-desktop`（Q-321 甲）。另有不进帮助的 `__path add|remove <目录>`，给 Windows 安装器改用户 PATH。
//!
//! Me 在 Windows 上（图形包和终端版可以同时装，两个 `seme` 都在 PATH 里，Me 终端版对齐稿 §7.1）：
//! 帮助改用终端版那张命令表（`command_set`），全屏、`--thread`、`--stop-host` 这类用法转交本机的终端版
//! （`forward`），没装就打印帮助加一行安装提示；`--version` 第二行起说清用的是哪个（`version_info`）。
//! 团队版和 Linux 照旧（Linux 上 Me 的终端包和图形包互斥）。
//!
//! 编译：`cargo build --release --manifest-path tui/Cargo.toml --features cli-bin --bin stabledge`

use stabledge_tui_client::app_server::Launcher;
use stabledge_tui_client::headless::{
    self, command_set, forward, path_env, program, version_info, Package, ACP_SUBCOMMAND,
    EXEC_SUBCOMMAND,
};
use stabledge_tui_client::i18n::tf;
use stabledge_tui_client::{self as tui, NPM_INSTALL_COMMAND};

const NO_SPAWN_ARG: &str = "--no-spawn";
const VERSION_ARG: &str = "--version";
const HELP_ARGS: [&str; 2] = ["--help", "-h"];
/// 不认识的子命令（同 exec 的参数错误）。
const EXIT_USAGE: i32 = 2;
/// 要转交却没装终端版（同纯终端客户端「没有可用宿主」：运行环境不满足）。
const EXIT_NO_TERMINAL: i32 = 2;
/// 没装终端版时的安装提示。
const TERMINAL_MISSING_KEY: &str = "tui:cli.terminalMissing";
/// 安装提示里 npm 命令的参数名。
const COMMAND_PARAM: &str = "command";
/// 两个 `seme` 可以同时装的地方：转交、改用终端版的命令表、`--version` 多几行。
const SHARED_COMMAND: bool = cfg!(all(feature = "me", windows));
/// 应用版本：出包时用环境变量 `STABLEDGE_APP_VERSION` 传入 tauri.conf 的 version。
const APP_VERSION: &str = match option_env!("STABLEDGE_APP_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};

fn main() {
    tui::set_app_version(APP_VERSION);
    let args: Vec<String> = std::env::args().skip(1).collect();
    let rest = args.get(1..).unwrap_or_default();
    let name = program::invoked();
    let subcommand = args.first().map(String::as_str);
    if !matches!(subcommand, Some(ACP_SUBCOMMAND | path_env::SUBCOMMAND)) {
        program::warn_if_legacy(&name);
    }
    let code = match subcommand {
        Some(ACP_SUBCOMMAND) => {
            let launcher = if rest.iter().any(|arg| arg == NO_SPAWN_ARG) {
                Launcher::Never
            } else {
                headless::gui_launcher()
            };
            headless::acp::run(launcher, Package::Gui)
        }
        Some(EXEC_SUBCOMMAND) => headless::exec::run(rest, headless::gui_launcher(), Package::Gui),
        Some(path_env::SUBCOMMAND) => path_env::run(rest),
        Some(VERSION_ARG) => {
            println!("{name} {APP_VERSION}");
            version_info::print_extra(version_info::Own::Gui, APP_VERSION);
            0
        }
        _ if SHARED_COMMAND => shared_command(&args, &program::display(Package::Gui)),
        None => {
            headless::print_cli_help(&name);
            0
        }
        Some(arg) if HELP_ARGS.contains(&arg) => {
            headless::print_cli_help(&name);
            0
        }
        Some(_) => {
            headless::print_cli_help(&name);
            EXIT_USAGE
        }
    };
    std::process::exit(code);
}

/// Me、Windows：`acp`、`exec`、`__path`、`--version` 以外的用法。帮助自己打；其余转交终端版，
/// 没装就打印帮助加安装提示（不带参数时退出码 0，带了要转交的参数时 [`EXIT_NO_TERMINAL`]）。
fn shared_command(args: &[String], name: &str) -> i32 {
    if !forward::wanted(args) {
        command_set::print_help(name);
        return 0;
    }
    if let Some(code) = forward::forward(args, APP_VERSION) {
        return code;
    }
    command_set::print_help(name);
    println!();
    println!(
        "{}",
        tf(
            TERMINAL_MISSING_KEY,
            &[(COMMAND_PARAM, NPM_INSTALL_COMMAND)]
        )
    );
    if args.is_empty() {
        0
    } else {
        EXIT_NO_TERMINAL
    }
}
