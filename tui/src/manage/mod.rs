//! 能力管理面板（方案 C t1c，`/manage`、Ctrl+E）：技能、插件、MCP、CLI、浏览器（宿主支持时）五个页签加一个「更多」页签。
//!
//! 入口看宿主能力位 `manage.list`（[`publish_available`]）：没有时命令、Ctrl+E、帮助里的这一行都不出现。
//! 列表和每项能做的动作都来自宿主 `manage.list`（动作由宿主按状态算好），客户端只显示有的。
//! 写操作走 `skill.*` / `mcp.*` / `cli.*`，调宿主的接线在 `app.rs` / `app_mcp.rs`，子视图的按键在
//! `forms.rs`。别的支的面板只放跳转入口（[`Jump`]），由 `app.rs` 转调对方暴露的 `App::*_open()`。

use std::sync::atomic::{AtomicBool, Ordering};

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::Value;
use zeroize::Zeroizing;

use crate::protocol::host_info::HostInfo;
use crate::protocol::manage::{actions, Item, Tool};

mod app;
mod app_mcp;
pub mod browser;
mod forms;
mod mcp_form;
mod tabs;
mod texts;
pub use app::GROUP;
pub use forms::{confirm_name, secret_label, SecretsView};
pub use mcp_form::{join_args, McpForm, FIELDS, F_TRANSPORT};
pub use tabs::{Jump, Row, Tab, TABS};

/// 命令名（`commands::COMMANDS` 里同名一项）。
pub const COMMAND: &str = "manage";
/// `/manage plugins`、`/manage install <路径>`：转调插件那一支的面板。
pub const ARG_PLUGINS: &str = "plugins";
pub const ARG_INSTALL: &str = "install";

/// 命令表 / 帮助 / 「/」浮层读的能力位（它们拿不到 `App`）；只由 `App` 收到 `hello` 时写。
static AVAILABLE: AtomicBool = AtomicBool::new(false);

pub fn available() -> bool {
    AVAILABLE.load(Ordering::Relaxed)
}

pub fn publish_available(host: &HostInfo) {
    AVAILABLE.store(
        host.has(crate::protocol::host_info::MANAGE_LIST),
        Ordering::Relaxed,
    );
}

/// 命令表里 `/manage` 现在显不显示；别的命令返回 `None`（不归这里管）。
pub fn command_visible(name: &str) -> Option<bool> {
    (name == COMMAND).then(available)
}

/// 二次确认。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Confirm {
    Delete {
        id: String,
        name: String,
    },
    /// 信任时把当时看到的指纹带回去，宿主那边变了会拒。
    Trust {
        id: String,
        name: String,
        fingerprint: String,
        /// 启动命令（本机进程）或地址（远程）。
        command: String,
        /// 宿主给的风险提示。
        dangers: Vec<String>,
    },
}

/// `Overlay::Manage` 里装的：本支的浮层都放这里（现在只有管理面板）。
pub enum ManageOverlay {
    Panel(ManagePanel),
}

/// 面板当前显示什么。
pub enum View {
    List,
    Confirm(Confirm),
    /// 只读的几行字（测试结果、日志、CLI 详情）。
    Text {
        title: String,
        lines: Vec<String>,
        scroll: usize,
    },
    Tools {
        server: String,
        name: String,
        tools: Vec<Tool>,
        cursor: usize,
    },
    Secrets(SecretsView),
    Form(Box<McpForm>),
    /// D3：先在自己的终端里跑初始化命令，回车后再登录。
    Setup {
        id: String,
        name: String,
        command_line: String,
    },
    /// 安装插件：填包的路径。
    InstallPath(String),
    Browser(Box<browser::BrowserView>),
}

pub struct ManagePanel {
    pub tab: Tab,
    pub items: Vec<Item>,
    pub cursor: usize,
    /// 光标所在项上选中的第几个动作。
    pub action: usize,
    pub view: View,
    /// 宿主有 `mcp.config`（能新建、编辑、删 MCP 服务器，配专用密钥）。
    pub can_config: bool,
}

/// 面板按键的结果，由 `App` 去调宿主。
pub enum PanelAction {
    Stay,
    Close,
    Refresh,
    /// 对一项做宿主给的某个动作。
    Run {
        item: Item,
        action: String,
    },
    NewMcp,
    Jump(Jump),
    Install(String),
    Confirmed(Confirm),
    ToolToggle {
        server: String,
        tool: String,
        enabled: bool,
    },
    AcceptTools {
        server: String,
    },
    SecretSet {
        server: String,
        key: String,
        value: Zeroizing<String>,
    },
    SecretDelete {
        server: String,
        key: String,
    },
    /// 保存表单（`server` 为 `None` 是新建）。
    Save {
        server: Option<String>,
        config: Value,
    },
    /// D3：初始化跑完了，接着登录。
    ContinueLogin {
        id: String,
        name: String,
    },
    Browser(browser::BrowserAction),
}

impl ManagePanel {
    pub fn new(tab: Tab, items: Vec<Item>, can_config: bool) -> Self {
        Self {
            tab,
            items,
            cursor: 0,
            action: 0,
            view: View::List,
            can_config,
        }
    }

    /// 当前页签的各行：跳转入口、新建、各项。
    pub fn rows(&self) -> Vec<Row> {
        let mut rows: Vec<Row> = match self.tab {
            Tab::Plugins => tabs::PLUGIN_JUMPS.into_iter().map(Row::Jump).collect(),
            Tab::More => tabs::MORE_JUMPS
                .into_iter()
                .filter(|j| j.shown())
                .map(Row::Jump)
                .collect(),
            Tab::Mcp if self.can_config => vec![Row::NewMcp],
            _ => Vec::new(),
        };
        if let Some(kind) = self.tab.kind() {
            rows.extend(
                self.items
                    .iter()
                    .enumerate()
                    .filter(|(_, item)| item.kind == kind)
                    .map(|(i, _)| Row::Item(i)),
            );
        }
        rows
    }

    /// 每个页签有几项（页签上的数字）。
    pub fn count(&self, tab: Tab) -> usize {
        tab.kind().map_or(0, |kind| {
            self.items.iter().filter(|item| item.kind == kind).count()
        })
    }

    pub fn row(&self) -> Option<Row> {
        self.rows().get(self.cursor).copied()
    }

    /// 光标所在的项（不在项上时 `None`）。
    pub fn item(&self) -> Option<&Item> {
        match self.row()? {
            Row::Item(i) => self.items.get(i),
            _ => None,
        }
    }

    /// 换了列表（重拉、别处改了）：光标跟着原来那一项走，再收回到范围里。
    pub fn set_items(&mut self, items: Vec<Item>) {
        let keep = self.item().map(|item| item.id.clone());
        let action = self.action;
        self.items = items;
        if let Some(id) = keep {
            if self.focus_id(&id) {
                self.action = action;
            }
        }
        self.cursor = self.cursor.min(self.rows().len().saturating_sub(1));
        let actions = self.item().map_or(0, |item| item.actions.len());
        self.action = self.action.min(actions.saturating_sub(1));
    }

    /// 光标挪到这一项（认 id，也认名字：「/」菜单里 MCP 条目的 id 是名字）。
    pub fn focus_id(&mut self, wanted: &str) -> bool {
        let found = self.rows().iter().position(|row| match row {
            Row::Item(i) => self
                .items
                .get(*i)
                .is_some_and(|item| item.id == wanted || item.name == wanted),
            _ => false,
        });
        if let Some(index) = found {
            self.cursor = index;
            self.action = 0;
        }
        found.is_some()
    }

    pub fn key(&mut self, key: KeyEvent) -> PanelAction {
        match self.view {
            View::List => self.list_key(key),
            _ => self.view_key(key),
        }
    }

    fn list_key(&mut self, key: KeyEvent) -> PanelAction {
        let last = self.rows().len().saturating_sub(1);
        let actions = self.item().map_or(0, |item| item.actions.len());
        match key.code {
            KeyCode::Esc => return PanelAction::Close,
            KeyCode::Tab | KeyCode::BackTab => {
                self.tab = self.tab.step(key.code == KeyCode::Tab);
                self.cursor = 0;
                self.action = 0;
            }
            KeyCode::Up => {
                self.cursor = self.cursor.saturating_sub(1);
                self.action = 0;
            }
            KeyCode::Down => {
                self.cursor = (self.cursor + 1).min(last);
                self.action = 0;
            }
            KeyCode::Left => self.action = self.action.saturating_sub(1),
            KeyCode::Right => self.action = (self.action + 1).min(actions.saturating_sub(1)),
            KeyCode::Char('r' | 'R') if !ctrl(&key) => return PanelAction::Refresh,
            KeyCode::Char('n' | 'N') if self.tab == Tab::Mcp && self.can_config => {
                return PanelAction::NewMcp;
            }
            // 空格：启用 / 停用（有这个动作时），不用先挪到动作上。
            KeyCode::Char(' ') => return self.toggle(),
            KeyCode::Enter => return self.enter(),
            _ => {}
        }
        PanelAction::Stay
    }

    fn toggle(&mut self) -> PanelAction {
        let found = self.item().and_then(|item| {
            [actions::ENABLE, actions::DISABLE]
                .into_iter()
                .find(|a| item.has(a))
        });
        match found {
            Some(action) => self.run(action),
            None => PanelAction::Stay,
        }
    }

    fn enter(&mut self) -> PanelAction {
        let read_only = self.item().is_some_and(|item| item.actions.is_empty());
        match self.row() {
            None => PanelAction::Stay,
            Some(Row::NewMcp) => PanelAction::NewMcp,
            Some(Row::Jump(Jump::PluginInstall)) => {
                self.view = View::InstallPath(String::new());
                PanelAction::Stay
            }
            Some(Row::Jump(jump)) => PanelAction::Jump(jump),
            // 插件项只读：回车去插件那一支的管理面板。
            Some(Row::Item(_)) if read_only && self.tab == Tab::Plugins => {
                PanelAction::Jump(Jump::PluginManage)
            }
            Some(Row::Item(_)) if read_only => PanelAction::Stay,
            Some(Row::Item(_)) => {
                let action = self
                    .item()
                    .and_then(|item| item.actions.get(self.action))
                    .cloned()
                    .unwrap_or_default();
                self.run(&action)
            }
        }
    }

    /// 对光标所在项做 `action`：删除先确认，其余交给 `App`（信任要先取指纹，也在那边）。
    fn run(&mut self, action: &str) -> PanelAction {
        let Some(item) = self.item().cloned() else {
            return PanelAction::Stay;
        };
        if action == actions::DELETE {
            self.view = View::Confirm(Confirm::Delete {
                id: item.id,
                name: item.name,
            });
            return PanelAction::Stay;
        }
        PanelAction::Run {
            item,
            action: action.to_owned(),
        }
    }
}

fn ctrl(key: &KeyEvent) -> bool {
    key.modifiers.contains(KeyModifiers::CONTROL)
}

#[cfg(test)]
mod tests;
