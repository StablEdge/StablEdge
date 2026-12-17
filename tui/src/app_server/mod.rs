//! GUI 壳的 stdio 转发器（Q-300，GUI 壳协议 v1 = 桥协议 1.8.0，文档 `docs/GUI壳协议.md`）。
//!
//! 壳从 stdin 写请求、从 stdout 读应答和推送，一行一个 JSON；转发器找到或拉起宿主、填上桥文件里的
//! 令牌握手，之后逐行原样转发。两个入口共用 [`run_stdio`]：
//! - 纯终端版 `stabledge-tui app-server`：[`Launcher::FindHost`]（`stabledge-host` 优先）；
//! - 图形版 `agent-desktop --app-server`：[`Launcher::Program`]（自己的路径加 `--autostart`，进托盘、
//!   不弹主窗口）；在建 Tauri、初始化日志之前分走。
//!
//! stdout 上只有协议帧；这条路径上不得有 `println!`，日志一律走 stderr（[`relay`] 的单测钉住）。

use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::bridge::{bridge_file_path, remove_if_unchanged, spawn_detached, spawn_host};

pub mod codes;
mod console;
mod host;
mod relay;
#[cfg(test)]
mod test_support;

pub(crate) use host::{BridgeHost, LaunchResult, Timing};
/// 无界面的 acp / exec（[`crate::headless`]）复用同一套找宿主、拉起锁和带令牌握手。
pub(crate) use relay::{handshake, Handshake};

/// 纯终端客户端的子命令。
pub const SUBCOMMAND: &str = "app-server";
/// 图形版的入口参数（`main.rs` 认第一个参数）。
pub const GUI_ARG: &str = "--app-server";
/// 打印嵌入的 JSON Schema 后退出（两个入口都认）。
pub const PRINT_SCHEMA_ARG: &str = "--print-schema";
/// 壳协议 v1 的 JSON Schema（规划生成，`docs/app-shell/schema/`）。
pub const SCHEMA: &str = include_str!("../../../docs/app-shell/schema/app-shell-v1.schema.json");
/// 转发器自己的进展提示（「正在启动…」之类）进日志时的前缀。
const PROGRESS_PREFIX: &str = "[app-server]";

/// 连不上宿主时怎么拉起。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Launcher {
    /// 不拉起，连不上就以 `EXIT_HOST_UNAVAILABLE` 退出（`--no-spawn`）。
    Never,
    /// 照终端客户端的找法拉起宿主（`STABLEDGE_TUI_HOST` > `stabledge-host` > 图形版）。
    FindHost,
    /// 拉起指定程序（图形版入口：自己 + `--autostart`）。
    Program { path: PathBuf, args: Vec<OsString> },
}

impl Launcher {
    /// 拉起一次：隐藏窗口、脱离本进程的 job，stdio 全接空（同终端客户端拉宿主）。
    fn launch(&self, bridge: &Path, snapshot: Option<&[u8]>) -> LaunchResult {
        let child = match self {
            Self::Never => return Ok(None),
            Self::FindHost => spawn_host(bridge, snapshot, &eprintln_progress)?,
            Self::Program { path, args } => {
                remove_if_unchanged(bridge, snapshot);
                let configure = |command: &mut Command| {
                    command.args(args);
                };
                spawn_detached(path, configure, &eprintln_progress)?
            }
        };
        Ok(Some(child))
    }
}

fn eprintln_progress(text: &str) {
    let _ = writeln!(std::io::stderr(), "{PROGRESS_PREFIX} {text}");
}

/// 跑转发器，返回进程退出码（[`codes`] 的 `EXIT_*`）。
pub fn run_stdio(launcher: Launcher) -> i32 {
    if !console::piped() {
        console::explain_not_piped();
        return codes::EXIT_NOT_PIPED;
    }
    let spawn = launcher != Launcher::Never;
    let launch = spawn.then(|| launch_fn(launcher));
    let mut host = BridgeHost::new(bridge_file_path(), launch, Timing::REAL);
    relay::run(
        &mut host,
        std::io::stdin(),
        &mut std::io::stdout().lock(),
        &mut std::io::stderr(),
    )
}

pub(crate) fn launch_fn(launcher: Launcher) -> impl FnMut(&Path, Option<&[u8]>) -> LaunchResult {
    move |bridge, snapshot| launcher.launch(bridge, snapshot)
}

/// `--print-schema`：把嵌入的 schema 写到 stdout，返回退出码（写不出去为 1）。
pub fn print_schema() -> i32 {
    let mut out = std::io::stdout().lock();
    match out.write_all(SCHEMA.as_bytes()).and_then(|()| out.flush()) {
        Ok(()) => codes::EXIT_OK,
        Err(_) => PRINT_SCHEMA_FAILED,
    }
}

/// `--print-schema` 写不出去时的退出码。
const PRINT_SCHEMA_FAILED: i32 = 1;
