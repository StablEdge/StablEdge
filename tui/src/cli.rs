//! 命令行：解析参数（[`Cli::parse`]）和 `--help`（[`print_help`]，内容在命令契约
//! `headless::command_set`，和 Me 图形包的 `seme` 同一份）。

use crate::app_server::{PRINT_SCHEMA_ARG, SUBCOMMAND as APP_SERVER_SUBCOMMAND};
use crate::bridge::{log_bundle, STOP_HOST_ARG};
use crate::headless::{command_set, ACP_SUBCOMMAND, EXEC_SUBCOMMAND};
use crate::term::from_gui::{FROM_GUI_ARG, NEW_WINDOW_ARG};
use crate::term::mouse::NO_MOUSE_ARG;
use crate::term::wt_handoff::NO_WT_ARG;

pub(crate) const NO_SPAWN_ARG: &str = "--no-spawn";
/// 连上并登录后直接打开这条对话：`--thread <id>`（也认 `--thread=<id>`）。
pub(crate) const THREAD_ARG: &str = "--thread";
/// 删掉本渠道写给 Windows Terminal 的 profile（fragment 目录）。
pub(crate) const REMOVE_WT_PROFILE_ARG: &str = "--remove-wt-profile";
/// 0.4.7 起只认出来报错（[`Cli::EmbeddedRemoved`]），帮助里不列；0.4.8 删。
const EMBEDDED_ARG: &str = "--embedded";
pub(crate) const VERSION_ARG: &str = "--version";
pub(crate) const SELF_CHECK_ARG: &str = "--self-check";
pub(crate) const HELP_ARGS: [&str; 2] = ["--help", "-h"];
/// 只登录：进全屏登录页，登录成功即退出（退出码 0）。
pub(crate) const LOGIN_SUBCOMMAND: &str = "login";

/// 命令行解析结果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Cli {
    Version,
    Help,
    /// 给了已下线的 `--embedded`：报错退出，不探测宿主、不转 Windows Terminal。
    EmbeddedRemoved,
    /// 让在后台跑的纯终端宿主退出（`--stop-host`）。
    StopHost,
    /// 打日志包后退出（`--log-bundle [目录]`，没给目录为 `None`）。
    LogBundle(Option<std::path::PathBuf>),
    /// 在隔离的临时数据根里起宿主、连上桥做一次冒烟检查（`--self-check`）。
    SelfCheck,
    /// 删掉写给 Windows Terminal 的 profile 后退出（`--remove-wt-profile`）。
    RemoveWtProfile,
    /// GUI 壳的 stdio 转发器（`app-server [--no-spawn] [--print-schema]`，第一个参数）。
    AppServer {
        spawn: bool,
        print_schema: bool,
    },
    /// IDE 的 ACP 适配（`acp [--no-spawn]`，第一个参数）；stdout 只放 ACP 消息。
    Acp {
        spawn: bool,
    },
    /// 一次性命令行（`exec …`，第一个参数）；其余参数原样交给 `headless::exec`。
    Exec(Vec<String>),
    /// 只进登录页，登录成功就退出（`login`，ACP 的 terminal 登录方式用）。
    Login(Options),
    Run(Options),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Options {
    /// 连不上时允许起宿主（`--no-spawn` 关掉）。
    pub spawn: bool,
    /// 老式控制台里双击打开时不转 Windows Terminal（`--no-wt`）。
    pub no_wt: bool,
    /// 不开鼠标上报（`--no-mouse`）：滚轮不滚对话区，拖动直接选文字。
    pub no_mouse: bool,
    /// 图形版拉起（`--from-gui`）：隐含 `--no-spawn`，不进全屏，转到 WT 或新控制台后退出。
    pub from_gui: bool,
    /// 只在 `--from-gui` 时生效：新开一个 WT 窗口（`--new-window`）。
    pub new_window: bool,
    /// 连上并登录后直接打开的对话（`--thread <id>`）。
    pub thread: Option<String>,
}

impl Cli {
    pub fn parse<I, S>(args: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let args: Vec<String> = args.into_iter().map(|a| a.as_ref().to_owned()).collect();
        let has = |flag: &str| args.iter().any(|a| a == flag);
        // 子命令最先认：壳给的参数里带 `--version` 之类也不能往 stdout 写别的东西。
        match args.first().map(String::as_str) {
            Some(APP_SERVER_SUBCOMMAND) => {
                return Self::AppServer {
                    spawn: !has(NO_SPAWN_ARG),
                    print_schema: has(PRINT_SCHEMA_ARG),
                };
            }
            Some(ACP_SUBCOMMAND) => {
                return Self::Acp {
                    spawn: !has(NO_SPAWN_ARG),
                }
            }
            Some(EXEC_SUBCOMMAND) => return Self::Exec(args[1..].to_vec()),
            _ => {}
        }
        if has(VERSION_ARG) {
            return Self::Version;
        }
        if HELP_ARGS.iter().any(|flag| has(flag)) {
            return Self::Help;
        }
        if has(EMBEDDED_ARG) {
            return Self::EmbeddedRemoved;
        }
        if has(STOP_HOST_ARG) {
            return Self::StopHost;
        }
        if let Some(dir) = log_bundle::requested_dir(&args) {
            return Self::LogBundle(dir);
        }
        if has(SELF_CHECK_ARG) {
            return Self::SelfCheck;
        }
        if has(REMOVE_WT_PROFILE_ARG) {
            return Self::RemoveWtProfile;
        }
        let from_gui = has(FROM_GUI_ARG);
        let options = Options {
            spawn: !has(NO_SPAWN_ARG) && !from_gui,
            no_wt: has(NO_WT_ARG),
            no_mouse: has(NO_MOUSE_ARG),
            from_gui,
            new_window: has(NEW_WINDOW_ARG),
            thread: thread_arg(&args),
        };
        if args.first().map(String::as_str) == Some(LOGIN_SUBCOMMAND) {
            return Self::Login(options);
        }
        Self::Run(options)
    }
}

/// `--thread <id>` / `--thread=<id>` 的值；没给、给空或后面紧跟着另一个开关时为 `None`。
fn thread_arg(args: &[String]) -> Option<String> {
    let inline = format!("{THREAD_ARG}=");
    args.iter()
        .enumerate()
        .find_map(|(i, arg)| {
            if arg == THREAD_ARG {
                return Some(args.get(i + 1).filter(|v| !v.starts_with('-')).cloned());
            }
            arg.strip_prefix(&inline).map(|v| Some(v.to_owned()))
        })
        .flatten()
        .filter(|id| !id.is_empty())
}

/// 打印 `--help`：命令名照 `headless::program::display`（Me 是 `seme`，和图形包的帮助一字不差）。
pub fn print_help() {
    let program = crate::headless::program::display(crate::headless::Package::Terminal);
    command_set::print_help(&program);
}
