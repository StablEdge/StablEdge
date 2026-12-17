//! `/sandbox-net`：沙箱联网助手（同图形版 Agent 设置页「沙箱联网」）。只看状态、安装 / 修复 / 移除，
//! 不管域名白名单。每个操作都先在面板里确认，宿主再要 `confirm: true`（系统还可能弹提权确认）。
//! 本平台不支持时只显示不支持，不给操作。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::{list_hints, request, Action};
use crate::i18n::t;
use crate::protocol::memory::{fields as f, methods as m, values as v};
use crate::sync_panels::form::{confirm_hints, error_banner, Pending, PendingStep};
use crate::sync_panels::{Row, View};
use crate::theme::{Glyphs, Tone};

pub fn load() -> (&'static str, Value) {
    (m::SANDBOX_NETWORK_STATUS, json!({}))
}

pub struct SandboxPanel {
    /// 宿主回的状态（还没拉到为 `None`）。
    pub status: Option<Value>,
    pub confirm: Option<Pending>,
    pub error: Option<String>,
}

/// 一个操作的按键、线上取值和三句话（确认、做完、按键说明）的语言键。
struct Op {
    key: char,
    /// 按键说明里的键名。
    label: &'static str,
    action: &'static str,
    confirm: &'static str,
    done: &'static str,
    hint: &'static str,
}

const INSTALL: Op = Op {
    key: 'i',
    label: "I",
    action: v::ACTION_INSTALL,
    confirm: "tui:sandboxNet.confirm.install",
    done: "tui:sandboxNet.done.install",
    hint: "tui:sandboxNet.hint.install",
};
const REPAIR: Op = Op {
    key: 'r',
    label: "R",
    action: v::ACTION_REPAIR,
    confirm: "tui:sandboxNet.confirm.repair",
    done: "tui:sandboxNet.done.repair",
    hint: "tui:sandboxNet.hint.repair",
};
const REMOVE: Op = Op {
    key: 'x',
    label: "X",
    action: v::ACTION_REMOVE,
    confirm: "tui:sandboxNet.confirm.remove",
    done: "tui:sandboxNet.done.remove",
    hint: "tui:sandboxNet.hint.remove",
};

impl SandboxPanel {
    pub fn new() -> Self {
        Self {
            status: None,
            confirm: None,
            error: None,
        }
    }

    pub fn fill(&mut self, result: Result<Value, String>) {
        match result {
            Ok(value) => {
                self.error = None;
                self.status = Some(value);
            }
            Err(error) => self.error = Some(error),
        }
    }

    fn flag(&self, key: &str) -> bool {
        self.status
            .as_ref()
            .is_some_and(|status| status[key].as_bool() == Some(true))
    }

    /// 现在能做的操作：不支持、开发模式（要手动配置）时没有；装了能修复、移除，没装能安装。
    fn ops(&self) -> Vec<Op> {
        if self.status.is_none() || !self.flag(f::SUPPORTED) || self.flag(f::DEVELOPMENT_MODE) {
            return Vec::new();
        }
        if self.flag(f::INSTALLED) {
            vec![REPAIR, REMOVE]
        } else {
            vec![INSTALL]
        }
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
        if self.confirm.is_some() {
            return match Pending::key(code) {
                PendingStep::Confirm => self
                    .confirm
                    .take()
                    .map_or(Action::Stay, |pending| Action::Call(pending.request)),
                PendingStep::Cancel => {
                    self.confirm = None;
                    Action::Stay
                }
                PendingStep::Stay => Action::Stay,
            };
        }
        match code {
            KeyCode::Esc | KeyCode::Char('q') => return Action::Close,
            KeyCode::F(5) => return Action::Reload,
            _ => {}
        }
        if let Some(op) = self
            .ops()
            .into_iter()
            .find(|op| code == KeyCode::Char(op.key))
        {
            let params = json!({ f::ACTION: op.action, f::CONFIRM: true });
            self.confirm = Some(Pending {
                text: t(op.confirm),
                request: request(m::SANDBOX_NETWORK_CONFIGURE, params, op.done),
            });
        }
        Action::Stay
    }

    /// 状态一句：好了 / 版本过旧要修复 / 装了但不正常 / 没装。
    fn state(&self) -> (String, Tone) {
        let (key, tone) = if self.flag(f::HEALTHY) {
            ("tui:sandboxNet.state.ready", Tone::Success)
        } else if self.flag(f::OUTDATED) {
            ("tui:sandboxNet.state.outdated", Tone::Warning)
        } else if self.flag(f::INSTALLED) {
            ("tui:sandboxNet.state.broken", Tone::Danger)
        } else {
            ("tui:sandboxNet.state.missing", Tone::Warning)
        };
        (t(key), tone)
    }

    pub fn view(&self, g: &Glyphs) -> View {
        let mut rows = Vec::new();
        let mut banner = error_banner(&self.error);
        if self.status.is_some() {
            if !self.flag(f::SUPPORTED) {
                banner = banner.or(Some((t("tui:sandboxNet.unsupported"), Tone::Muted)));
            } else if self.flag(f::DEVELOPMENT_MODE) {
                rows.push(Row::item(t("tui:sandboxNet.helper"), "", Tone::Strong));
                banner = banner.or(Some((t("tui:sandboxNet.devMode"), Tone::Warning)));
            } else {
                let (state, tone) = self.state();
                rows.push(Row::item(t("tui:sandboxNet.helper"), state, tone));
            }
        }
        View {
            title: t("tui:sandboxNet.title"),
            tabs: Vec::new(),
            banner,
            rows,
            cursor: None,
            empty: String::new(),
            footer: self
                .confirm
                .as_ref()
                .map(Pending::footer)
                .unwrap_or_default(),
            hints: self.hints(g),
        }
    }

    fn hints(&self, g: &Glyphs) -> Vec<(String, String)> {
        if self.confirm.is_some() {
            return confirm_hints();
        }
        let keys: Vec<(&str, &str)> = self.ops().iter().map(|op| (op.label, op.hint)).collect();
        list_hints(g, &keys)
    }
}

impl Default for SandboxPanel {
    fn default() -> Self {
        Self::new()
    }
}
