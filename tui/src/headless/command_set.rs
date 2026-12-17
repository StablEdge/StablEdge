//! 终端版命令契约（W11，Me 终端版对齐稿 §7.1 第 1 条）：全部用法一张表。
//!
//! 纯终端客户端 `stabledge-tui` 的 `--help` 从这里打印；Me 图形包里的 `seme.exe` 也从这里打印，帮助一字不差。
//! 图形包里没有终端界面（Q-296），每条用法标了 [`Route`]：`exec`、`acp`、`--version`、`--help` 图形包自己做，
//! 其余（不带参数的全屏、`--thread`、`--stop-host`、`--self-check` 等）转交本机装的终端版
//! （`runtime_registry`）。命令名由调用方传入，这里不解析 argv[0]。

use crate::app_server::{PRINT_SCHEMA_ARG, SUBCOMMAND as APP_SERVER_SUBCOMMAND};
use crate::bridge::{log_bundle, stop_host_help, STOP_HOST_ARG};
use crate::cli::{
    HELP_ARGS, LOGIN_SUBCOMMAND, NO_SPAWN_ARG, REMOVE_WT_PROFILE_ARG, SELF_CHECK_ARG, THREAD_ARG,
    VERSION_ARG,
};
use crate::i18n::t;
use crate::term::mouse::NO_MOUSE_ARG;
use crate::term::wt_handoff::NO_WT_ARG;

use super::{path_env, ACP_SUBCOMMAND, EXEC_SUBCOMMAND};

/// `--help` 里 `--thread` 后面的占位。
const THREAD_VALUE_HINT: &str = "<thread-id>";
/// `--help` 里 `--log-bundle` 后面的占位。
const LOG_BUNDLE_VALUE_HINT: &str = "[dir]";
/// 帮助末尾的按键说明。
const CTRL_L: &str = "Ctrl+L";

/// 图形包的 `seme` 收到这条用法时怎么办。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    /// 图形包自己做（无界面的两个前端、版本、帮助）。
    Local,
    /// 要终端界面或纯终端宿主：转交本机终端版，没装就打印帮助加安装提示。
    Forward,
}

/// 一条用法：帮助里的写法、说明、图形包怎么办。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub usage: String,
    pub help: String,
    pub route: Route,
}

fn entry(usage: impl Into<String>, help: String, route: Route) -> Entry {
    Entry {
        usage: usage.into(),
        help,
        route,
    }
}

fn thread_usage() -> String {
    format!("{THREAD_ARG} {THREAD_VALUE_HINT}")
}

/// 帮助里的全部用法，按显示顺序。
pub fn entries() -> Vec<Entry> {
    use Route::{Forward, Local};
    let bundle = format!("{} {LOG_BUNDLE_VALUE_HINT}", log_bundle::LOG_BUNDLE_ARG);
    let app_server = format!("{APP_SERVER_SUBCOMMAND} [{NO_SPAWN_ARG}] [{PRINT_SCHEMA_ARG}]");
    vec![
        entry(NO_SPAWN_ARG, t("tui:cli.noSpawn"), Forward),
        entry(thread_usage(), t("tui:cli.thread"), Forward),
        entry(NO_WT_ARG, t("tui:render.helpNoWt"), Forward),
        entry(NO_MOUSE_ARG, t("tui:cli.noMouse"), Forward),
        entry(SELF_CHECK_ARG, t("tui:cli.selfCheck"), Forward),
        entry(STOP_HOST_ARG, stop_host_help(), Forward),
        entry(bundle, log_bundle::help(), Forward),
        entry(REMOVE_WT_PROFILE_ARG, t("tui:cli.removeWtProfile"), Forward),
        entry(app_server, t("tui:cli.appServer"), Forward),
        entry(ACP_SUBCOMMAND, t("tui:cli.acp"), Local),
        entry(EXEC_SUBCOMMAND, t("tui:cli.exec"), Local),
        entry(LOGIN_SUBCOMMAND, t("tui:cli.login"), Forward),
        entry(VERSION_ARG, t("tui:cli.version"), Local),
    ]
}

/// 帮助第一行的用法：`<命令> [--no-spawn] [--thread <thread-id>]`。
pub fn usage(program: &str) -> String {
    format!("{program} [{NO_SPAWN_ARG}] [{}]", thread_usage())
}

/// 整段帮助（不带结尾换行）。
pub fn help_text(program: &str) -> String {
    let mut lines = vec![
        t!("tui:cli.usage", usage = usage(program)),
        format!("  {}", t("tui:cli.about")),
    ];
    lines.extend(
        entries()
            .into_iter()
            .map(|entry| format!("  {}  {}", entry.usage, entry.help)),
    );
    lines.push(format!("  {CTRL_L}  {}", t("tui:render.helpCtrlL")));
    // 调试用的环境变量只在 debug 构建里说明，发行构建不对外提。
    if cfg!(debug_assertions) {
        lines.push(format!("  [debug] {}", t("tui:cli.debugEnv")));
    }
    lines.join("\n")
}

/// 打印 `--help`。
pub fn print_help(program: &str) {
    println!("{}", help_text(program));
}

/// 图形包的 `seme` 拿到这组参数（不含程序名）该自己做还是转交：只看第一个参数，
/// 不带参数是全屏，转交。`__path` 是安装器用的隐藏子命令，图形包自己做。
pub fn route(args: &[String]) -> Route {
    match args.first().map(String::as_str) {
        Some(ACP_SUBCOMMAND | EXEC_SUBCOMMAND | VERSION_ARG | path_env::SUBCOMMAND) => Route::Local,
        Some(arg) if HELP_ARGS.contains(&arg) => Route::Local,
        _ => Route::Forward,
    }
}

#[cfg(test)]
#[path = "command_set_tests.rs"]
mod tests;
