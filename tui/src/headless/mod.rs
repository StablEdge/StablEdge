//! 无界面前端（Q-316 ACP 适配、Q-318 `stabledge exec`，对齐稿 `ACP与命令行对齐稿.md` v1.1）。
//!
//! ```text
//! IDE ──ACP v1 / stdio──┐                       ┌── 宿主（stabledge-host 或图形版）
//!                       ├─ acp / exec ─ 共用层 ─TCP 127.0.0.1 + 桥文件令牌─┘
//! 脚本 / 别的 Agent ─命令行─┘
//! ```
//!
//! 共用层：[`connect`]（复用 GUI 壳转发器的找宿主、拉起锁和带令牌握手，不经转发器）、[`client`]（桥行客户端）、
//! [`stream`]（按 `stream_id` 分轮）、[`turn`]（单轮归约器）、[`threads`]（目录 → 对话）、[`codes`]（结果分类）。
//! 两个前端：[`exec`]（一次性命令行）和 [`acp`]（IDE 的 Agent Client Protocol）。
//!
//! 这条路径上不链全屏界面；stdout 只放各自的输出（exec 的结果、ACP 消息），说明和日志一律走 stderr。
//! 令牌只在 [`connect`] 里用，不出这个进程。

pub mod acp;
pub(crate) mod client;
pub(crate) mod codes;
pub mod command_set;
pub(crate) mod connect;
pub mod exec;
pub mod forward;
pub mod path_env;
pub mod program;
pub mod runtime_registry;
pub(crate) mod stream;
pub(crate) mod threads;
pub(crate) mod turn;
pub mod version_info;

pub use connect::gui_launcher;

use crate::i18n::t;

/// 纯终端包和图形包的入口子命令（两种包同名）。
pub const ACP_SUBCOMMAND: &str = "acp";
pub const EXEC_SUBCOMMAND: &str = "exec";

/// 两个前端可选的会话模式（`turn.send.mode`；不给 team / focus），第一个是缺省。
pub const MODES: [&str; 5] = ["agent_lite", "agent_complex", "chat", "plan", "task"];
pub const DEFAULT_MODE: &str = MODES[0];

/// 图形包小程序不带参数（或 `--help`）时的帮助。
pub fn print_cli_help(program: &str) {
    println!(
        "{}",
        t!(
            "tui:cli.usage",
            usage = format!("{program} <{ACP_SUBCOMMAND}|{EXEC_SUBCOMMAND}>")
        )
    );
    println!("  {}", t("tui:headless.about"));
    println!("  {ACP_SUBCOMMAND}  {}", t("tui:cli.acp"));
    println!("  {EXEC_SUBCOMMAND}  {}", t("tui:cli.exec"));
    println!(
        "  {program} {EXEC_SUBCOMMAND} --help  {}",
        t("tui:headless.execHelp")
    );
}

/// 哪种包：决定不带参数时的行为和 ACP 的登录方式（对齐稿 §1、§3 `authMethods`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Package {
    /// 纯终端包的 `stabledge-tui`：有全屏登录页（`stabledge-tui login`）。
    Terminal,
    /// 图形包的小程序 `stabledge`：没有全屏界面，登录要去图形版。
    Gui,
}
