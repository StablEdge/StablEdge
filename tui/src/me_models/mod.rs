//! `/models`：StablEdge Me 的模型配置（对齐稿 v1 W4b，和图形版模型页逐项对齐）。只有 Me 编进来，
//! 宿主列了能力 `me.models` 才列出命令。
//!
//! 一个浮层 `Overlay::MeModels`，里面是一叠页：服务商列表（[`providers`]）→ 添加服务商（选预设、
//! 填地址和 Key，[`pick`]）→ 选模型（[`select`]）；服务商详情（地址、Key 池、来源信任、模型，[`detail`]）
//! → 模型详情（[`model`]）。画法借 `/sync` 那套 [`View`]。
//!
//! 配置一律经宿主 `me.config.request` 代调核心（同一份白名单），Key 明文只走 `me.key.set`（[`core`]）。
//! 供应商、接口类型、模型字段都从核心读，不写任何供应商名。Key 明文只在输入框和这一次调用里，
//! 交出后清零，这里的类型都不派生 `Debug`。

mod app;
mod ask;
mod core;
mod detail;
mod detail_ops;
mod discovery;
mod model;
mod naming;
mod pick;
mod providers;
mod select;
mod wire;

use std::sync::atomic::{AtomicBool, Ordering};

use crossterm::event::KeyCode;
use serde_json::Value;

use self::core::Host;
use crate::app::App;
use crate::commands::{Command, Group};
use crate::protocol::host_info::HostInfo;
use crate::sync_panels::View;
use crate::theme::Glyphs;

pub use self::app::is_push;

/// 命令名。
pub const MODELS: &str = "models";

/// 命令表没有 App 可问：连上（重连）时把宿主有没有模型配置记在这里（同 `memory_panel::publish_available`）。
static AVAILABLE: AtomicBool = AtomicBool::new(false);

/// 宿主明确列了能力才算有（团队版宿主不列）。
pub(crate) fn available(host: &HostInfo) -> bool {
    host.lists(wire::CAPABILITY)
}

pub fn publish_available(host: &HostInfo) {
    AVAILABLE.store(available(host), Ordering::Relaxed);
}

fn command_visible(name: &str) -> Option<bool> {
    (name == MODELS).then(|| AVAILABLE.load(Ordering::Relaxed))
}

/// 命令表里的这一组（[`crate::commands::GROUPS`] 引用）。
#[rustfmt::skip]
pub const GROUP: Group = Group {
    commands: &[
        Command { name: MODELS, aliases: &[], args: "", desc: "tui:meModels.command.desc" },
    ],
    aliases: &[(MODELS, "tui:meModels.command.alias")],
    visible: command_visible,
    run: App::me_models_command,
};

/// 一页。
pub enum Page {
    Providers(Box<providers::ProvidersPage>),
    Pick(Box<pick::PickPage>),
    Select(Box<select::SelectPage>),
    Detail(Box<detail::DetailPage>),
    Model(Box<model::ModelPage>),
}

/// 按完一个键之后去哪。
#[derive(Default)]
pub enum Nav {
    #[default]
    Stay,
    /// 重读这一页（F5、写完）。
    Reload,
    /// 回上一页（上一页重读）。
    Back,
    /// 回服务商列表（重读）。
    Root,
    Close,
    Open(Page),
}

/// 一个键的结果：去哪、提示什么（已取好语言）。
#[derive(Default)]
pub struct Step {
    pub nav: Nav,
    pub flash: Option<String>,
}

impl Step {
    pub fn flash(text: String) -> Self {
        Self {
            nav: Nav::Stay,
            flash: Some(text),
        }
    }
    pub fn go(nav: Nav) -> Self {
        Self { nav, flash: None }
    }
    pub fn then(nav: Nav, text: String) -> Self {
        Self {
            nav,
            flash: Some(text),
        }
    }
}

impl Page {
    fn load(&mut self, host: &mut dyn Host) {
        match self {
            Self::Providers(page) => page.load(host),
            Self::Pick(page) => page.load(host),
            Self::Select(_) => {}
            Self::Detail(page) => page.load(host),
            Self::Model(page) => page.load(host),
        }
    }

    fn key(&mut self, code: KeyCode, host: &mut dyn Host) -> Step {
        match self {
            Self::Providers(page) => page.key(code, host),
            Self::Pick(page) => page.key(code, host),
            Self::Select(page) => page.key(code, host),
            Self::Detail(page) => page.key(code, host),
            Self::Model(page) => page.key(code, host),
        }
    }

    fn view(&self, g: &Glyphs) -> View {
        match self {
            Self::Providers(page) => page.view(g),
            Self::Pick(page) => page.view(g),
            Self::Select(page) => page.view(g),
            Self::Detail(page) => page.view(g),
            Self::Model(page) => page.view(g),
        }
    }
}

/// 浮层：一叠页，最底下永远是服务商列表。
pub struct MeModels {
    stack: Vec<Page>,
    /// 首次启动还没有服务商：核心就绪后直接进「添加服务商」（只进一次）。
    wizard: bool,
}

impl MeModels {
    pub fn new(wizard: bool) -> Self {
        Self {
            stack: vec![Page::Providers(Box::default())],
            wizard,
        }
    }

    /// 打开或核心状态变了时：重读最上面一页；首次启动且没有服务商就进添加。
    pub fn load(&mut self, host: &mut dyn Host) {
        if let Some(page) = self.stack.last_mut() {
            page.load(host);
        }
        self.maybe_wizard(host);
    }

    /// 首次启动：核心就绪、读到列表后判一次（之后用户删光了也不再自动进）。
    fn maybe_wizard(&mut self, host: &mut dyn Host) {
        let empty = match self.stack.as_slice() {
            [Page::Providers(root)] if self.wizard && root.ready() => root.ready_and_empty(),
            _ => return,
        };
        self.wizard = false;
        if empty {
            self.push(providers::open_pick(), host);
        }
    }

    /// 首次启动进了添加页。
    pub fn wizard_shown(&self) -> bool {
        self.stack.len() > 1
    }

    /// 判出来了（核心已就绪）；没判出来的等核心就绪的推送。
    pub fn decided(&self) -> bool {
        matches!(self.stack.first(), Some(Page::Providers(root)) if root.ready())
    }

    fn push(&mut self, mut page: Page, host: &mut dyn Host) {
        page.load(host);
        self.stack.push(page);
    }

    /// 一个键；回 `false` 是关掉浮层。提示交给 App。
    pub fn key(&mut self, code: KeyCode, host: &mut dyn Host) -> (bool, Option<String>) {
        let Some(page) = self.stack.last_mut() else {
            return (false, None);
        };
        let Step { nav, flash } = page.key(code, host);
        let open = match nav {
            Nav::Stay => true,
            Nav::Reload => {
                self.load(host);
                true
            }
            Nav::Close => false,
            Nav::Open(page) => {
                self.push(page, host);
                true
            }
            // 列表那一页回上一页就是关浮层。
            Nav::Back if self.stack.len() <= 1 => false,
            Nav::Back => {
                self.stack.pop();
                self.load(host);
                true
            }
            Nav::Root => {
                self.stack.truncate(1);
                self.load(host);
                true
            }
        };
        (open, flash)
    }

    pub fn view(&self, g: &Glyphs) -> View {
        match self.stack.last() {
            Some(page) => page.view(g),
            None => providers::ProvidersPage::new().view(g),
        }
    }

    /// 宿主推了核心状态：记到列表页上；正看着列表就重读。
    pub fn core_status(&mut self, status: &Value, host: &mut dyn Host) {
        if let Some(Page::Providers(root)) = self.stack.first_mut() {
            root.set_status(status.clone());
        }
        if self.stack.len() == 1 {
            self.load(host);
        }
    }
}

#[cfg(test)]
#[path = "me_models_tests.rs"]
mod tests;
