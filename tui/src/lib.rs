//! StablEdge 终端客户端（库）。可执行文件 `stabledge-tui` 是本 crate 的 `src/bin/client.rs`
//! （feature `client-bin`），不链宿主库，所有包都用它。
//!
//! 它不是另一个 Agent：账号、凭据、安全确认、沙箱都在 StablEdge 宿主里，这里只是把图形窗口
//! 换成终端。宿主从哪来，按顺序：
//! 1. 已经有宿主在跑（图形版或无窗口）：直接连，同一个账号、同一份对话；
//! 2. 本机有独立的宿主程序（同目录的 `stabledge-host` 或图形版，或设了 `STABLEDGE_TUI_HOST`）：
//!    拉起它（图形版用 `--headless`），客户端退出后它留在后台；
//! 3. 都没有：报错退出（[`HostPlan::NoHost`]）。0.4.7 起不再有本进程内嵌的宿主。
//!
//! 例外：同一个应用在跑但连不上桥（旧版图形版，见 `host_probe`）时不起宿主：再起会被单实例插件直接结束进程。这时只短暂等一下桥，等不到就显示说明页。
//!
//! 界面是 ratatui 全屏（备用屏），只用跨平台库（crossterm），平台差异都加了门控。所有给用户看的
//! 文字走语言键（[`i18n`]，约定见 `docs/tui/终端版多语言约定.md`）。

// mac 分支（保护清单 §66）：mac 上 Rust 1.95 的 clippy 新报 collapsible_match / unnecessary_sort_by，
// 共用代码不改写（match 守卫会改变落空分支的走向），只在 macOS 上放过这两条，Windows 照旧。
#![cfg_attr(
    target_os = "macos",
    allow(clippy::collapsible_match, clippy::unnecessary_sort_by)
)]

// G4：`host-i18n` 只给宿主 crate 开（语言包只嵌宿主用到的键）。纯终端客户端必须全量，
// 万一 feature 被统一到客户端的编译里，直接编不过，不出一个被裁过的客户端。
#[cfg(all(feature = "client-bin", feature = "host-i18n"))]
compile_error!(concat!(
    "host-i18n must never be enabled together with client-bin: ",
    "the terminal client embeds the full bundles"
));
// 同理：`cli-bin` 的小程序只嵌它自己的键，不能和全量的客户端、宿主的裁剪混在一次编译里。
#[cfg(all(
    feature = "cli-bin",
    any(feature = "client-bin", feature = "host-i18n")
))]
compile_error!(concat!(
    "cli-bin must be built on its own: ",
    "it embeds only the keys listed in cli-i18n-keys.json"
));

// 放在最前：`t!` 宏要先定义，后面的模块才能直接用。宿主也用它渲染桥的文案。
#[macro_use]
pub mod i18n;

// 只有团队版才有的几块（StablEdge Me 不编，me-strip [strip]）：账号服务、派发白名单、内容合规告知、
// 跟随登录态、登录页、通知中心、改密。别处经登记点 `team_gate` 用它们。
mod account_cmds;
mod account_data;
#[cfg(not(feature = "me"))]
mod account_services;
#[cfg(not(feature = "me"))]
mod allowlist_panel;
mod app;
pub mod app_server;
#[cfg(not(feature = "me"))]
mod audit_notice;
#[cfg(not(feature = "me"))]
mod auth_sync;
mod bridge;
mod cli;
mod clock;
mod commands;
mod confirm_cards;
mod connect;
mod credential_store;
mod doc;
mod editor;
pub mod external_editor;
mod flavor;
mod focus;
mod folders;
mod forge;
mod git_panel;
/// 本机装的 Me 图形版（注册表；宿主选择和 `--version` 用）。
mod gui_install;
mod handshake;
mod harness;
/// 无界面前端：`acp`（IDE 的 Agent Client Protocol）和 `exec`（一次性命令行）。
pub mod headless;
mod hitl;
mod host_probe;
// 同事消息：只有团队版有（Me 导出时整目录剥掉）。
#[cfg(not(feature = "me"))]
mod inbox;
mod issues_panel;
#[cfg(not(feature = "me"))]
mod login;
#[cfg(not(feature = "me"))]
mod login_fields;
mod manage;
#[cfg(feature = "me")]
mod me_models;
mod memory_panel;
mod mobile;
mod mode;
mod models;
mod msg;
mod no_window;
#[cfg(not(feature = "me"))]
mod notices;
mod oauth;
mod os_notify;
#[cfg(not(feature = "me"))]
mod password_change;
mod plan;
mod pricing;
mod projects;
mod prompts;
mod protocol;
mod questions_panel;
mod reconnect;
mod secret_cards;
mod self_check;
mod settings_edit;
mod slash;
mod startup;
mod storage;
mod summary;
mod sync;
mod sync_panels;
mod taskmode;
// 办公室与团队：只有团队版（Me 导出时整目录剥掉；共用入口在 team_gate）。
#[cfg(not(feature = "me"))]
mod team;
mod team_gate;
mod term;
mod text;
mod theme;
mod threads_manage;
mod transcript;
mod turn_denial;
mod turn_extras;
mod ui;
mod update;
mod version;
mod workers;

use std::io::IsTerminal;
use std::sync::{mpsc, OnceLock};

use crate::term::console_kind::{self, Console};
use crate::term::from_gui;
use crate::term::mouse;
use crate::term::wt_handoff;
use crate::{host_probe::HostState, i18n::t};

pub use bridge::{log_bundle, stop_host, stop_host_help, Fallback, STOP_HOST_ARG};
pub(crate) use cli::NO_SPAWN_ARG;
pub use cli::{print_help, Cli, Options};
pub use self_check::{self_check, SELF_CHECK_TIMEOUT};
/// 子进程在终端前台跑时（CLI 终端类登录）怎么处理 Ctrl+C：宿主在进 TUI 之前注入（见 `term::suspend`）。
pub use term::suspend::{set_ctrl_c_guard, CtrlCGuard};
pub use term::wt_profile::set_channel;
pub use update::{INSTALL_SOURCE_ENV, NPM_INSTALL_COMMAND, NPM_UPDATE_COMMAND};
pub use version::set_app_version;

/// `--remove-wt-profile`：删掉写给 Windows Terminal 的 profile 目录；返回进程退出码
/// （0 删掉了或本来就没有，1 删不掉）。
pub fn remove_wt_profile() -> i32 {
    match term::wt_profile::remove() {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("{error}");
            1
        }
    }
}

/// 宿主从哪来（见模块文档）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostPlan {
    /// 连已有的；连不上按 [`Fallback`] 处理（`Fail`、`Spawn`，旧版图形版在跑时 `Occupied`）。
    External(Fallback),
    /// 没有宿主在跑，也找不到能拉起的宿主程序：调用方报错退出。
    NoHost,
}

/// 按「本机 StablEdge 什么状态、有没有独立宿主程序」决定宿主来源。
///
/// `--from-gui`（图形版拉起）：不碰宿主，转到 WT 新标签页或新控制台后直接结束进程，
/// 退出码见 `term::from_gui`。
///
/// 先看控制台：在老式控制台里双击打开、找得到 wt（系统已装的或随包便携版）时，
/// 改用 wt 重新打开自己（参数照旧）并在这里直接退出进程，不碰宿主；转不了就留在当前窗口走兼容显示。
/// 留下来了再探测宿主（`host_probe`：在跑的、版本谈不拢的、旧版图形版占着单实例的、没有的）。
/// 可执行文件在解析完参数、起宿主之前调它，所以放在这里。
pub fn plan_host(options: Options) -> HostPlan {
    if options.from_gui {
        std::process::exit(from_gui::launch(options.new_window));
    }
    if wt_handoff::try_handoff(options.no_wt, console().is_legacy()) {
        std::process::exit(0);
    }
    decide(
        &options,
        host_probe::probe(),
        bridge::external_host_available(),
    )
}

/// 控制台类型只探测一次：`plan_host` 用它决定要不要转 Windows Terminal，`run` 用它定渲染档。
fn console() -> Console {
    static CONSOLE: OnceLock<Console> = OnceLock::new();
    *CONSOLE.get_or_init(console_kind::detect)
}

fn decide(options: &Options, host: HostState, external: bool) -> HostPlan {
    match host {
        // 版本谈不拢的也只连不起：它在跑，再起宿主只会撞单实例；升级提示由 connect 报。
        HostState::Ready | HostState::Incompatible => return HostPlan::External(Fallback::Fail),
        // 旧版图形版占着单实例锁：起任何宿主都会被单实例插件 exit(0)，不管参数都只等、只说明。
        HostState::OldGui => return HostPlan::External(Fallback::Occupied),
        HostState::Absent => {}
    }
    if !options.spawn {
        return HostPlan::External(Fallback::Fail);
    }
    if external {
        return HostPlan::External(Fallback::Spawn);
    }
    HostPlan::NoHost
}

/// 打印版本。版本号由可执行文件所在的宿主 crate 传入（与安装包同一个版本），
/// 不用本库自己的 crate 版本。
pub fn print_version(version: &str) {
    println!("{}", version_line(version));
}

fn version_line(version: &str) -> String {
    format!("stabledge-tui {version}")
}

/// 跑客户端直到用户退出；返回进程退出码。`fallback` 来自 [`plan_host`] 的 [`HostPlan::External`]。
pub fn run(fallback: Fallback) -> i32 {
    if !std::io::stdout().is_terminal() || !std::io::stdin().is_terminal() {
        eprintln!("{}", t("tui:cli.needsTerminal"));
        return 2;
    }
    // 宿主只把宿主来源传进来；鼠标开关、要打开的对话这里按同一份命令行再解析一次
    // （转 WT 时参数照旧带过去）。
    let cli = Cli::parse(std::env::args().skip(1));
    let with_mouse = mouse_wanted(&cli);
    let login_only = matches!(cli, Cli::Login(_));
    let thread = match cli {
        Cli::Run(options) => options.thread,
        _ => None,
    };
    let term = match term::enter(with_mouse) {
        Ok(term) => term,
        Err(error) => {
            term::restore();
            eprintln!("{}", t!("tui:cli.enterFailed", error = error));
            return 1;
        }
    };
    // 界面线程 panic 时先把终端还原，否则错误信息落在全屏缓冲里看不见、终端也卡在原始模式。
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        term::restore();
        previous(info);
    }));
    let (tx, rx) = mpsc::channel();
    term::spawn_input(tx.clone());
    let theme = theme::Theme::detect().with_console(console());
    let mut app = app::App::new(Some(term), theme, (tx, rx), fallback);
    app.mouse = mouse::is_on();
    app.startup_thread = thread;
    app.login_only = login_only;
    app.run();
    let connected = app.bridge.is_some();
    let signed_in = matches!(app.screen, app::Screen::Chat);
    app.shutdown();
    if login_only {
        return if signed_in { 0 } else { 1 };
    }
    if !connected {
        return 0;
    }
    println!("{}", bridge::bye_text(app.host_headless));
    0
}

/// 要不要开鼠标上报：没加 `--no-mouse`、不是老式控制台（原因见 `term::mouse`）。
fn mouse_wanted(cli: &Cli) -> bool {
    let no_mouse = matches!(cli, Cli::Run(options) | Cli::Login(options) if options.no_mouse);
    mouse::wanted(no_mouse, console().is_legacy())
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
