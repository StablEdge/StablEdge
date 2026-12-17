//! 支 7b 的三块面板：`/issues` 待办（列表、详情、回写、执行权限、派出记录、审计待上传数）、
//! `/questions` 等你回答的问题（[`crate::questions_panel`]）、`/allowlist` 派发白名单
//! （[`crate::allowlist_panel`]）。共用 `sync_panels` 的浮层、画法和收发（`SyncOverlay::Issues`）。
//!
//! `/allowlist` 只有团队版有（StablEdge Me 不编，me-strip [strip]）；详情里的「同事任务」（`colleague`）
//! 也只有团队版有，别的文件经这里的 [`colleague_actions`] 等几个入口取，Me 档给空实现（`IssuesPanel::collab`
//! 也固定为假）。
//!
//! 面板只管状态和按键：要拉的用 `Load` 交给 App，要写的用 `Request`；破坏性操作先确认、参数带
//! `confirm: true`。宿主推 `issues_changed` / `questions_changed` / `dispatch_allowlist_changed`，
//! 面板开着且没在输入或确认时重拉（[`app`]）。

mod app;
#[cfg(not(feature = "me"))]
mod colleague;
mod detail;
mod detail_rows;
mod edit;
mod list;
pub mod prompt;

#[cfg(not(feature = "me"))]
use colleague::{
    actions as colleague_actions, colleague_params, menu_footer as colleague_menu_footer,
};
pub use list::IssuesPanel;

use std::sync::atomic::{AtomicBool, Ordering};

use crossterm::event::KeyCode;
use serde_json::Value;

#[cfg(not(feature = "me"))]
use crate::allowlist_panel::AllowlistPanel;
use crate::msg::RemoteError;
use crate::protocol::host_info::{HostInfo, DISPATCH_ALLOWLIST, ISSUES_MANAGE, QUESTIONS_MANAGE};
use crate::protocol::issues::events;
use crate::questions_panel::QuestionsPanel;
use crate::sync_panels::{Action, Load, Slot, SyncOverlay, View};
use crate::theme::{Glyphs, Tone};

/// 一行里几段之间的分隔。
pub const SEP: &str = " · ";

/// 命令表没有 App 可问：连上（重连）时把宿主有没有这几块记在这里（同 `sync_panels::publish_available`）。
static ISSUES_AVAILABLE: AtomicBool = AtomicBool::new(false);
static QUESTIONS_AVAILABLE: AtomicBool = AtomicBool::new(false);
static ALLOWLIST_AVAILABLE: AtomicBool = AtomicBool::new(false);

/// 三条命令各自列不列。
pub fn flags(host: &HostInfo) -> [bool; 3] {
    [
        host.has(ISSUES_MANAGE),
        host.has(QUESTIONS_MANAGE),
        host.has(DISPATCH_ALLOWLIST),
    ]
}

/// 记下宿主报的能力（单测只测 [`flags`]：全局开关会串到并行跑的命令表测试里）。
pub fn publish_available(host: &HostInfo) {
    let [issues, questions, allowlist] = flags(host);
    ISSUES_AVAILABLE.store(issues, Ordering::Relaxed);
    QUESTIONS_AVAILABLE.store(questions, Ordering::Relaxed);
    ALLOWLIST_AVAILABLE.store(allowlist, Ordering::Relaxed);
}

pub fn issues_available() -> bool {
    ISSUES_AVAILABLE.load(Ordering::Relaxed)
}
pub fn questions_available() -> bool {
    QUESTIONS_AVAILABLE.load(Ordering::Relaxed)
}
#[cfg(not(feature = "me"))]
pub fn allowlist_available() -> bool {
    ALLOWLIST_AVAILABLE.load(Ordering::Relaxed)
}

/// 本族的三种推送。
pub fn is_push(name: &str) -> bool {
    matches!(
        name,
        events::ISSUES_CHANGED | events::QUESTIONS_CHANGED | events::DISPATCH_ALLOWLIST_CHANGED
    )
}

pub enum IssuesOverlay {
    /// 任务面板比另两块大得多，装箱免得整个枚举跟着变大（clippy large_enum_variant）。
    Issues(Box<IssuesPanel>),
    Questions(QuestionsPanel),
    #[cfg(not(feature = "me"))]
    Allowlist(AllowlistPanel),
}

impl IssuesOverlay {
    pub fn key(&mut self, code: KeyCode) -> Action {
        match self {
            Self::Issues(panel) => panel.key(code),
            Self::Questions(panel) => panel.key(code),
            #[cfg(not(feature = "me"))]
            Self::Allowlist(panel) => panel.key(code),
        }
    }

    pub fn loads(&mut self) -> Vec<Load> {
        match self {
            Self::Issues(panel) => panel.loads(),
            Self::Questions(panel) => panel.loads(),
            #[cfg(not(feature = "me"))]
            Self::Allowlist(panel) => panel.loads(),
        }
    }

    pub fn fill(&mut self, slot: Slot, result: Result<Value, String>) {
        match self {
            Self::Issues(panel) => panel.fill(slot, result),
            Self::Questions(panel) => panel.fill(result),
            #[cfg(not(feature = "me"))]
            Self::Allowlist(panel) => panel.fill(result),
        }
    }

    /// 写成功：白名单拿回写后的名单先填上（随后照常重拉，即回读）；其余不换提示。
    pub fn accept(&mut self, result: &Value) -> Option<String> {
        #[cfg(not(feature = "me"))]
        if let Self::Allowlist(panel) = self {
            panel.fill(Ok(result.clone()));
        }
        #[cfg(feature = "me")]
        let _ = result;
        None
    }

    /// 写失败：要重拉再提示的错误（问题版本对不上）给出那句话，其余 `None` 照原样提示。
    pub fn reject(&self, error: &RemoteError) -> Option<String> {
        match self {
            Self::Questions(_) => crate::questions_panel::conflict_text(error),
            Self::Issues(_) => None,
            #[cfg(not(feature = "me"))]
            Self::Allowlist(_) => None,
        }
    }

    /// 这条推送要不要重拉这块面板（输入、确认开着时不打断）。
    pub fn listens(&self, name: &str, data: &Value) -> bool {
        match self {
            Self::Issues(panel) => name == events::ISSUES_CHANGED && panel.wants(data),
            Self::Questions(panel) => name == events::QUESTIONS_CHANGED && panel.prompt.is_none(),
            #[cfg(not(feature = "me"))]
            Self::Allowlist(panel) => {
                name == events::DISPATCH_ALLOWLIST_CHANGED && panel.prompt.is_none()
            }
        }
    }

    pub fn view(&self, g: &Glyphs) -> View {
        match self {
            Self::Issues(panel) => panel.view(g),
            Self::Questions(panel) => panel.view(g),
            #[cfg(not(feature = "me"))]
            Self::Allowlist(panel) => panel.view(g),
        }
    }
}

impl SyncOverlay {
    /// 写失败时面板要不要先重拉、换一句提示（只有本族的面板会给）。
    pub fn reject(&self, error: &RemoteError) -> Option<String> {
        match self {
            Self::Issues(panel) => panel.reject(error),
            #[cfg(not(feature = "me"))]
            Self::Notices(panel) => panel.reject(error),
            _ => None,
        }
    }

    /// 本族推送到了：开着的是不是要重拉的那块。
    pub fn listens(&self, name: &str, data: &Value) -> bool {
        match self {
            Self::Issues(panel) => panel.listens(name, data),
            _ => false,
        }
    }
}

/// Me 档：没有同事任务，详情里不给操作。
#[cfg(feature = "me")]
fn colleague_actions(_issue: &Value) -> Vec<&'static str> {
    Vec::new()
}

/// Me 档：同事任务菜单打不开，没有底边。
#[cfg(feature = "me")]
fn colleague_menu_footer(_menu: &[&'static str]) -> Vec<(String, Tone)> {
    Vec::new()
}

/// Me 档：同事任务菜单打不开，按键不会走到这里。
#[cfg(feature = "me")]
impl IssuesPanel {
    fn menu_key(&mut self, _menu: Vec<&'static str>, _code: KeyCode) -> Action {
        Action::Stay
    }
}

/// 出错说明，没有就用 `fallback`（面板顶上的说明行）。
pub fn banner(error: &Option<String>, fallback: Option<String>) -> Option<(String, Tone)> {
    match error {
        Some(text) => Some((text.clone(), Tone::Danger)),
        None => fallback.map(|text| (text, Tone::Muted)),
    }
}

/// 列表态底边：上下选、各面板自己的键，再加 F5 / Esc。
pub fn list_hints(g: &Glyphs, keys: &[(&str, &str)]) -> Vec<(String, String)> {
    let mut out = vec![(g.arrows_ud.to_owned(), "tui:common.keys.select".to_owned())];
    out.extend(prompt::pairs(keys));
    out.extend(crate::sync_panels::form::tail_hints());
    out
}

#[cfg(test)]
#[path = "issues_panel_tests.rs"]
mod tests;
