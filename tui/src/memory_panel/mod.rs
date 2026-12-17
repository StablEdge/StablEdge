//! 记忆与规则（支8b）：`/memory` 长期记忆、`/memory thread` 本对话记忆、`/rules` 项目规则、
//! `/sandbox-net` 沙箱联网助手。共用一个浮层变体 `Overlay::Memory`，画法借 `/sync` 几块面板的
//! [`View`]（`ui::overlays::draw_view`）。
//!
//! 面板只管状态和按键：要拉的数据由 App 去调（[`app`]），要写的交 [`Request`]，规则全文交外部编辑器
//! （[`Action::EditRule`]）。宿主写成后推 `settings_changed` / `thread_memory_changed`，开着的面板重拉。
//! 记忆正文、规则全文只在内存里，不写日志、不派生 `Debug`。

mod app;
mod editor;
mod memory_list;
mod rules;
mod sandbox;
mod thread_list;

pub use memory_list::MemoryPanel;
pub use rules::RulesPanel;
pub use sandbox::SandboxPanel;
pub use thread_list::ThreadPanel;

use std::sync::atomic::{AtomicBool, Ordering};

use crossterm::event::KeyCode;
use serde_json::Value;

use crate::app::App;
use crate::commands::{Command, Group};
use crate::protocol::host_info::HostInfo;
use crate::protocol::memory::{capabilities, events, fields as f, sections};
use crate::sync_panels::form::{confirm_hints, form_hints, Form, FormStep, Pending, PendingStep};
use crate::sync_panels::{s, Request, Then, View};
use crate::theme::{Glyphs, Tone};

/// 长期记忆；带参数 [`THREAD_ARG`] 时是本对话记忆。
pub const MEMORY: &str = "memory";
/// 项目规则（`AGENTS.md`）。
pub const RULES: &str = "rules";
/// 沙箱联网助手。
pub const SANDBOX_NET: &str = "sandbox-net";
/// `/memory thread`：看当前对话的会话级记忆。
pub const THREAD_ARG: &str = "thread";
/// 三条命令在当前语言下的别名。
pub const MEMORY_ALIAS_KEY: &str = "tui:memory.command.alias";
pub const RULES_ALIAS_KEY: &str = "tui:rules.command.alias";
pub const SANDBOX_NET_ALIAS_KEY: &str = "tui:sandboxNet.command.alias";

/// 命令表没有 App 可问：连上（重连）时把宿主有没有这几项记在这里（同 `sync_panels::publish_available`）。
static MEMORY_AVAILABLE: AtomicBool = AtomicBool::new(false);
static RULES_AVAILABLE: AtomicBool = AtomicBool::new(false);
static SANDBOX_AVAILABLE: AtomicBool = AtomicBool::new(false);

/// 三条命令各自列不列：宿主必须明确列出能力（不报清单的老宿主没有这些方法）。
pub(crate) fn flags(host: &HostInfo) -> [bool; 3] {
    [
        host.lists(capabilities::MEMORY),
        host.lists(capabilities::PROJECT_RULES),
        host.lists(capabilities::SANDBOX_NETWORK),
    ]
}

/// 记下宿主报的能力（单测只测 [`flags`]：全局开关会串到并行跑的命令表测试里）。
pub fn publish_available(host: &HostInfo) {
    let [memory, rules, sandbox] = flags(host);
    MEMORY_AVAILABLE.store(memory, Ordering::Relaxed);
    RULES_AVAILABLE.store(rules, Ordering::Relaxed);
    SANDBOX_AVAILABLE.store(sandbox, Ordering::Relaxed);
}

/// 这三条命令现在列不列；不是这三条时 `None`。
fn command_visible(name: &str) -> Option<bool> {
    let flag = match name {
        MEMORY => &MEMORY_AVAILABLE,
        RULES => &RULES_AVAILABLE,
        SANDBOX_NET => &SANDBOX_AVAILABLE,
        _ => return None,
    };
    Some(flag.load(Ordering::Relaxed))
}

/// 命令表里的这一组（[`crate::commands::GROUPS`] 引用）。
#[rustfmt::skip]
pub const GROUP: Group = Group {
    commands: &[
        Command { name: MEMORY, aliases: &[], args: "tui:memory.command.args", desc: "tui:memory.command.desc" },
        Command { name: RULES, aliases: &[], args: "tui:rules.command.args", desc: "tui:rules.command.desc" },
        Command { name: SANDBOX_NET, aliases: &[], args: "", desc: "tui:sandboxNet.command.desc" },
    ],
    aliases: &[
        (MEMORY, MEMORY_ALIAS_KEY),
        (RULES, RULES_ALIAS_KEY),
        (SANDBOX_NET, SANDBOX_NET_ALIAS_KEY),
    ],
    visible: command_visible,
    run: App::memory_command,
};

pub enum MemoryOverlay {
    Memory(MemoryPanel),
    Thread(ThreadPanel),
    Rules(RulesPanel),
    Sandbox(SandboxPanel),
}

/// 要用外部编辑器改的那个规则文件。
pub struct RuleTarget {
    pub workspace_uuid: String,
    pub member_id: String,
    pub relative_path: String,
}

/// 面板按键的结果。
pub enum Action {
    Stay,
    Close,
    /// 重拉（换范围、搜索、F5）。
    Reload,
    /// 写一次（成功提示 `done` 并重拉）。
    Call(Request),
    /// 读出全文交外部编辑器，改了再带读取时的哈希写回。
    EditRule(RuleTarget),
    /// 只提示一句（已取好语言）。
    Flash(String),
}

impl MemoryOverlay {
    pub fn key(&mut self, code: KeyCode) -> Action {
        match self {
            Self::Memory(panel) => panel.key(code),
            Self::Thread(panel) => panel.key(code),
            Self::Rules(panel) => panel.key(code),
            Self::Sandbox(panel) => panel.key(code),
        }
    }

    /// 要拉的那一份数据：方法和参数。
    pub fn load(&self) -> (&'static str, Value) {
        match self {
            Self::Memory(panel) => panel.load(),
            Self::Thread(panel) => panel.load(),
            Self::Rules(panel) => panel.load(),
            Self::Sandbox(_) => sandbox::load(),
        }
    }

    /// 收下数据（`Err` 是给人看的出错说明）。
    pub fn fill(&mut self, result: Result<Value, String>) {
        match self {
            Self::Memory(panel) => panel.fill(result),
            Self::Thread(panel) => panel.fill(result),
            Self::Rules(panel) => panel.fill(result),
            Self::Sandbox(panel) => panel.fill(result),
        }
    }

    pub fn view(&self, g: &Glyphs) -> View {
        match self {
            Self::Memory(panel) => panel.view(g),
            Self::Thread(panel) => panel.view(g),
            Self::Rules(panel) => panel.view(g),
            Self::Sandbox(panel) => panel.view(g),
        }
    }

    /// 这条推送要不要让开着的面板重拉。
    pub fn wants(&self, name: &str, data: &Value) -> bool {
        match (self, name) {
            (Self::Thread(panel), events::THREAD_MEMORY_CHANGED) => {
                // 不带 `thread_id` 是落后补发：重拉。
                match data.get(f::THREAD_ID).and_then(Value::as_str) {
                    Some(id) => id == panel.thread_id,
                    None => true,
                }
            }
            (_, events::SETTINGS_CHANGED) => self.section() == Some(s(data, f::SECTION)),
            _ => false,
        }
    }

    /// 本面板对应的 `settings_changed.section`。
    fn section(&self) -> Option<&'static str> {
        match self {
            Self::Memory(_) => Some(sections::MEMORY),
            Self::Rules(_) => Some(sections::PROJECT_RULES),
            Self::Sandbox(_) => Some(sections::SANDBOX_NETWORK),
            Self::Thread(_) => None,
        }
    }
}

/// 确认 / 输入开着时的按键归属。
pub enum Modal<E> {
    /// 都没开：面板自己处理。
    Pass,
    /// 已处理完。
    Done(Action),
    /// 输入交上来了：正在改什么、填的值。
    Submit(E, String),
}

/// 确认开着先交确认，输入开着交输入（输入只有一步）。
pub fn modal_key<E>(
    confirm: &mut Option<Pending>,
    form: &mut Option<(Form, E)>,
    code: KeyCode,
) -> Modal<E> {
    if confirm.is_some() {
        return Modal::Done(match Pending::key(code) {
            PendingStep::Confirm => confirm
                .take()
                .map_or(Action::Stay, |pending| Action::Call(pending.request)),
            PendingStep::Cancel => {
                *confirm = None;
                Action::Stay
            }
            PendingStep::Stay => Action::Stay,
        });
    }
    let Some((input, _)) = form.as_mut() else {
        return Modal::Pass;
    };
    match input.key(code) {
        FormStep::Stay => Modal::Done(Action::Stay),
        FormStep::Cancel => {
            *form = None;
            Modal::Done(Action::Stay)
        }
        FormStep::Done(values) => match form.take() {
            Some((_, edit)) => Modal::Submit(edit, values.into_iter().next().unwrap_or_default()),
            None => Modal::Done(Action::Stay),
        },
    }
}

/// 确认 / 输入区（都没开时为空）。
pub fn modal_footer<E>(confirm: &Option<Pending>, form: &Option<(Form, E)>) -> Vec<(String, Tone)> {
    match (confirm, form) {
        (Some(pending), _) => pending.footer(),
        (None, Some((input, _))) => input.footer(),
        (None, None) => Vec::new(),
    }
}

/// 确认 / 输入开着时的按键说明。
pub fn modal_hints<E>(
    confirm: &Option<Pending>,
    form: &Option<(Form, E)>,
) -> Option<Vec<(String, String)>> {
    if confirm.is_some() {
        return Some(confirm_hints());
    }
    form.as_ref().map(|_| form_hints())
}

/// 一次写操作：成功提示 `done`（语言键）并重拉。
pub fn request(method: &'static str, params: Value, done: &'static str) -> Request {
    Request {
        method,
        params,
        done,
        then: Then::Reload,
    }
}

/// 按键说明：上下选择、本面板的几项、刷新和关闭。
pub fn list_hints(g: &Glyphs, keys: &[(&str, &str)]) -> Vec<(String, String)> {
    let mut out = vec![(g.arrows_ud.to_owned(), "tui:common.keys.select".to_owned())];
    out.extend(keys.iter().map(|(k, d)| ((*k).to_owned(), (*d).to_owned())));
    out.extend(crate::sync_panels::form::tail_hints());
    out
}

#[cfg(test)]
#[path = "memory_panel_tests.rs"]
mod tests;
