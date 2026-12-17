//! 纯终端数据找回与重置当前账号（方案 C 支5b）：`/recover` 把本机旧账号目录里的对话、Skill、任务
//! 合并回当前账号（N16），`/reset-data` 删掉当前账号在本机的数据（N17）。两块共用一个浮层变体
//! `Overlay::AccountData`，画法借 `/sync` 那套（[`crate::sync_panels::View`]）。
//!
//! 业务全在宿主（`data_recovery.*`、`account.reset_data.*`，同图形版「设置 › 数据找回 / 重置」）：
//! 面板只管状态和按键，要调宿主的用 [`Call`] 交给 App（[`app`]），调完把结果交回面板（`accept` /
//! `fail`），面板要接着调（批准完执行、计划过期重拉）就再给一个 [`Call`]。写操作都要二次确认：
//! 找回在计划页再按一次确认键才批准并执行；重置要照着输入确认短语（当前账号名）。

mod app;
mod recover;
mod recover_view;
mod reset;

pub use recover::RecoverPanel;
pub use reset::ResetPanel;

use std::sync::atomic::{AtomicBool, Ordering};

use crossterm::event::KeyCode;
use serde_json::Value;

use crate::app::App;
use crate::commands::{Command, Group};
use crate::msg::RemoteError;
use crate::protocol::host_info::{HostInfo, ACCOUNT_RESET_DATA, DATA_RECOVERY};
use crate::sync_panels::View;
use crate::theme::Glyphs;

pub const RECOVER_COMMAND: &str = "recover";
pub const RESET_COMMAND: &str = "reset-data";
/// 两条命令在当前语言下的别名（如中文界面的 `/数据找回`）。
pub const RECOVER_ALIAS_KEY: &str = "tui:dataRecovery.command.alias";
pub const RESET_ALIAS_KEY: &str = "tui:resetData.command.alias";

/// 命令表里的这一组（[`crate::commands::GROUPS`] 引用）。
#[rustfmt::skip]
pub const GROUP: Group = Group {
    commands: &[
        Command { name: RECOVER_COMMAND, aliases: &[], args: "", desc: "tui:dataRecovery.command.desc" },
        Command { name: RESET_COMMAND, aliases: &[], args: "", desc: "tui:resetData.command.desc" },
    ],
    aliases: &[(RECOVER_COMMAND, RECOVER_ALIAS_KEY), (RESET_COMMAND, RESET_ALIAS_KEY)],
    visible: command_visible,
    run: App::account_data_command,
};

/// 命令表没有 App 可问：连上（重连）时把宿主有没有这两块记在这里（同 `git_panel::publish_available`）。
static RECOVER_ON: AtomicBool = AtomicBool::new(false);
static RESET_ON: AtomicBool = AtomicBool::new(false);

/// 两条命令各自列不列：宿主明确列出能力才算有（老宿主没有这些方法；图形版不列重置）。
fn flags(host: &HostInfo) -> [bool; 2] {
    [host.lists(DATA_RECOVERY), host.lists(ACCOUNT_RESET_DATA)]
}

/// 记下宿主报的能力（`apply_hello` 调；单测只测 [`flags`]）。
pub fn publish_available(host: &HostInfo) {
    let [recover, reset] = flags(host);
    RECOVER_ON.store(recover, Ordering::Relaxed);
    RESET_ON.store(reset, Ordering::Relaxed);
}

/// 这条命令现在列不列；不是本组的命令时 `None`。
pub fn command_visible(name: &str) -> Option<bool> {
    match name {
        RECOVER_COMMAND => Some(RECOVER_ON.load(Ordering::Relaxed)),
        RESET_COMMAND => Some(RESET_ON.load(Ordering::Relaxed)),
        _ => None,
    }
}

pub enum AccountDataOverlay {
    Recover(Box<RecoverPanel>),
    Reset(Box<ResetPanel>),
}

/// 调一次宿主。
#[derive(Clone, Debug, PartialEq)]
pub struct Call {
    pub method: &'static str,
    pub params: Value,
}

/// 面板按键的结果。
pub enum Action {
    Stay,
    Close,
    Call(Call),
}

/// 一次调用成功之后：接着调、提示一句、或什么都不做。
pub enum After {
    Nothing,
    Call(Call),
    Notice(String),
}

impl AccountDataOverlay {
    /// 打开时、F5 时先调的那一下（找回：扫描来源；重置：预览计划）。
    pub fn reload(&mut self) -> Call {
        match self {
            Self::Recover(panel) => panel.reload(),
            Self::Reset(panel) => panel.reload(),
        }
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
        match self {
            Self::Recover(panel) => panel.key(code),
            Self::Reset(panel) => panel.key(code),
        }
    }

    pub fn accept(&mut self, method: &str, result: &Value) -> After {
        match self {
            Self::Recover(panel) => panel.accept(method, result),
            Self::Reset(panel) => panel.accept(method, result),
        }
    }

    /// 调用失败：出错说明写在面板顶上；要重拉（计划过期）时给出那一下。
    pub fn fail(&mut self, error: &RemoteError) -> Option<Call> {
        match self {
            Self::Recover(panel) => panel.fail(error),
            Self::Reset(panel) => panel.fail(error),
        }
    }

    pub fn view(&self, g: &Glyphs) -> View {
        match self {
            Self::Recover(panel) => panel.view(g),
            Self::Reset(panel) => panel.view(g),
        }
    }
}

/// 应答里的计数，没有当 0。
pub fn count(value: &Value, key: &str) -> String {
    value[key].as_u64().unwrap_or_default().to_string()
}

#[cfg(test)]
#[path = "account_data_tests.rs"]
mod tests;
