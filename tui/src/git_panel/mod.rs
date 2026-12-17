//! 纯终端 git 面板（方案 C 支10a）：`/git` 看改动、切分支、提交、推送、拉取、合并、远端与分支工作树；
//! `/branches` 看本对话的子代理分支（补丁、合并、丢弃、应用）和把研究子代理的报告存进项目。
//! 两块共用一个浮层变体 `Overlay::Git`，画法借 `/sync` 那套（[`crate::sync_panels::View`]）。
//!
//! 业务全在宿主（`git.*`、`subagent.*`，同图形版同名命令）：面板只管状态和按键，要拉的数据用 [`Load`]、
//! 要写的用 [`Call`] 交给 App 去调（[`app`]），调完把结果交回面板。破坏性操作先在面板里确认，再带
//! `confirm: true` 发；宿主回「目录里有对话 / 子代理在跑」（`GIT_OPS_WORKSPACE_ACTIVE`）时把占用列给
//! 用户，确认后带 `confirmed: true` 重发。宿主推 `git.repo_changed` / `subagent.branches_changed` 时重拉。

mod app;
mod branches;
mod branches_view;
mod params;
mod repo;
mod repo_keys;
mod repo_rows;
mod repo_view;

pub use branches::BranchesPanel;
pub use repo::{GitPanel, GitSetup};

use std::sync::atomic::{AtomicBool, Ordering};

use crossterm::event::KeyCode;
use serde_json::Value;

use crate::app::App;
use crate::commands::{Command, Group};
use crate::i18n::t;
use crate::protocol::host_info::{HostInfo, GIT_WRITE, SUBAGENT_BRANCHES};
use crate::sync_panels::View;
use crate::theme::{Glyphs, Tone};

pub const GIT_COMMAND: &str = "git";
pub const BRANCHES_COMMAND: &str = "branches";
/// 两条命令在当前语言下的别名（如中文界面的 `/版本管理`）。
pub const GIT_ALIAS_KEY: &str = "tui:git.command.alias";
pub const BRANCHES_ALIAS_KEY: &str = "tui:subagentBranches.command.alias";

/// 命令表里的这一组（[`crate::commands::GROUPS`] 引用）。
#[rustfmt::skip]
pub const GROUP: Group = Group {
    commands: &[
        Command { name: GIT_COMMAND, aliases: &[], args: "", desc: "tui:git.command.desc" },
        Command { name: BRANCHES_COMMAND, aliases: &[], args: "", desc: "tui:subagentBranches.command.desc" },
    ],
    aliases: &[(GIT_COMMAND, GIT_ALIAS_KEY), (BRANCHES_COMMAND, BRANCHES_ALIAS_KEY)],
    visible: command_visible,
    run: App::git_command,
};

/// 命令表没有 App 可问：连上（重连）时把宿主有没有这两块记在这里（同 `sync_panels::publish_available`）。
static GIT_ON: AtomicBool = AtomicBool::new(false);
static BRANCHES_ON: AtomicBool = AtomicBool::new(false);

/// 两条命令各自列不列：宿主明确列出能力才算有（老宿主没有这些方法）。
fn flags(host: &HostInfo) -> [bool; 2] {
    [host.lists(GIT_WRITE), host.lists(SUBAGENT_BRANCHES)]
}

/// 记下宿主报的能力（`apply_hello` 调；单测只测 [`flags`]）。
pub fn publish_available(host: &HostInfo) {
    let [git, branches] = flags(host);
    GIT_ON.store(git, Ordering::Relaxed);
    BRANCHES_ON.store(branches, Ordering::Relaxed);
}

/// 这条命令现在列不列；不是本组的命令时 `None`。
pub fn command_visible(name: &str) -> Option<bool> {
    match name {
        GIT_COMMAND => Some(GIT_ON.load(Ordering::Relaxed)),
        BRANCHES_COMMAND => Some(BRANCHES_ON.load(Ordering::Relaxed)),
        _ => None,
    }
}

pub enum GitOverlay {
    Repo(Box<GitPanel>),
    Branches(Box<BranchesPanel>),
}

/// 一份数据落在哪。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slot {
    Status,
    Branches,
    Worktrees,
    SubagentBranches,
}

/// 拉一份数据。
pub struct Load {
    pub method: &'static str,
    pub params: Value,
    pub slot: Slot,
}

/// 写操作成功后怎么收尾。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Then {
    /// 提示，重拉。
    Reload,
    /// 起草的提交说明填回输入框，不重拉。
    Suggest,
    /// 标记已解决：还有冲突标记的文件要再确认一次（带 `force`）。
    Resolve,
    /// 「让 Agent 处理」：背景拼成消息放进对话输入框，关掉面板。
    Compose,
    /// 子代理分支的补丁：在面板里看。
    Diff,
}

/// 调一次宿主。
#[derive(Clone)]
pub struct Call {
    pub method: &'static str,
    pub params: Value,
    /// 成功时的提示（语言键）；面板给了别的话就用那句。
    pub done: &'static str,
    pub then: Then,
}

/// 面板按键的结果。
pub enum Action {
    Stay,
    Close,
    Reload,
    Call(Call),
}

/// 待确认的一次调用：Enter / y 照发（参数里已带 `confirm` / `confirmed`），Esc / n 作罢。
pub struct Pending {
    pub text: String,
    pub call: Call,
}

impl Pending {
    /// 按键落在确认上：`Some(Action)` 是确认有了结果，`None` 是还等着。
    pub fn key(slot: &mut Option<Pending>, code: KeyCode) -> Option<Action> {
        let pending = slot.take()?;
        match code {
            KeyCode::Enter | KeyCode::Char('y' | 'Y') => Some(Action::Call(pending.call)),
            KeyCode::Esc | KeyCode::Char('n' | 'N') => Some(Action::Stay),
            _ => {
                *slot = Some(pending);
                Some(Action::Stay)
            }
        }
    }

    pub fn footer(&self) -> Vec<(String, Tone)> {
        vec![
            (self.text.clone(), Tone::Warning),
            (t("tui:syncPanels.confirmHint"), Tone::Subtle),
        ]
    }
}

impl GitOverlay {
    pub fn key(&mut self, code: KeyCode) -> Action {
        match self {
            Self::Repo(panel) => panel.key(code),
            Self::Branches(panel) => panel.key(code),
        }
    }

    pub fn loads(&mut self) -> Vec<Load> {
        match self {
            Self::Repo(panel) => panel.loads(),
            Self::Branches(panel) => panel.loads(),
        }
    }

    pub fn fill(&mut self, slot: Slot, result: Result<Value, String>) {
        match self {
            Self::Repo(panel) => panel.fill(slot, result),
            Self::Branches(panel) => panel.fill(result),
        }
    }

    /// 写操作成功了：按 `then` 收尾；返回要换掉默认提示的那句话。
    pub fn accept(&mut self, method: &str, then: Then, result: &Value) -> Option<String> {
        match self {
            Self::Repo(panel) => panel.accept(method, then, result),
            Self::Branches(panel) => panel.accept(method, then, result),
        }
    }

    /// 宿主说目录里有对话 / 子代理在跑：列出来问一句，确认后带 `confirmed: true` 重发。
    pub fn occupied(&mut self, call: Call, units: &Value) {
        if let Self::Repo(panel) = self {
            panel.pending = Some(params::occupied(call, units));
        }
    }

    /// 这条推送和面板看的东西有关（要重拉）。
    pub fn watches(&self, event: &str, data: &Value) -> bool {
        use crate::protocol::git::{events, fields};
        let text = |key: &str| data.get(key).and_then(Value::as_str).unwrap_or_default();
        match (self, event) {
            (Self::Repo(panel), events::REPO_CHANGED) => {
                params::same_root(panel.root(), text(fields::ROOT))
            }
            (Self::Branches(panel), events::BRANCHES_CHANGED) => {
                panel.thread_id == text(fields::THREAD_ID)
            }
            _ => false,
        }
    }

    pub fn view(&self, g: &Glyphs) -> View {
        match self {
            Self::Repo(panel) => panel.view(g),
            Self::Branches(panel) => panel.view(g),
        }
    }
}

#[cfg(test)]
#[path = "git_panel_tests.rs"]
mod tests;
