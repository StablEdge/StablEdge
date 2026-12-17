//! 管理面板挂在 App 上：`/manage`、Ctrl+E（「/」菜单里正选着一项时直接定位到它）打开面板；
//! 面板按键的结果 → 宿主 `manage.list` / `skill.*` / `cli.*`（MCP 的在 `app_mcp.rs`）；
//! `manage_changed` 推送 → 「/」菜单的能力目录作废，面板开着就重拉。
//!
//! 按键时面板从 `overlay` 里拿出来改，调完宿主再放回去；调宿主的过程中别的浮层占了位置
//! （授权浮层、跳过去的别的面板）就不放回。
//!
//! 跳转入口（[`Jump`]）转调别的支暴露的函数（依赖 t1d / t1e 合入）：`Connect` → `/connect`，
//! `PluginManage` → `plugin_manage_open()`，`PluginInstall` → `plugin_install_open(path)`，
//! `Sync` → `sync_open()`，`Schedule` → `schedule_open()`，`SecretGroups` → `secret_groups_open()`。

#[path = "cli_install.rs"]
mod cli_install;

use crossterm::event::KeyEvent;
use serde_json::{json, Value};

use super::tabs::CONNECT_COMMAND;
use super::{command_visible, ARG_INSTALL, ARG_PLUGINS, COMMAND};
use super::{texts, Jump, ManageOverlay, ManagePanel, PanelAction, Tab, View};
use crate::app::{App, Overlay};
use crate::commands::{Command, Group};
use crate::i18n::{t, tf};
use crate::msg::RemoteError;
use crate::protocol::host_info::{CLI_LOGIN_SETUP, MANAGE_LIST, MCP_CONFIG};
use crate::protocol::manage::{actions, codes, kinds, methods, parse_items, Item};
use crate::protocol::manage::{PARAM_STEP, STEP_SETUP};
use crate::slash::{Pick, KIND_CLI, KIND_MCP};

const HOST_TOO_OLD_KEY: &str = "tui:manage.hostTooOld";
const USAGE_KEY: &str = "tui:manage.usage";
const DONE_KEY: &str = "tui:manage.done";
const DETAIL_TITLE_KEY: &str = "tui:manage.detail.title";
/// 参数名（`skill.*` / `cli.*` 认名字，`mcp.*` 认 server id，CLI 登录认条目 id）。
const PARAM_NAME: &str = "name";
pub(super) const PARAM_ENABLED: &str = "enabled";
pub(super) const PARAM_SERVER: &str = "server_id";
const PARAM_ENTRY: &str = "entry_id";

/// 命令表里的这一组（[`crate::commands::GROUPS`] 引用）：只在宿主有能力位 `manage.list` 时出现。
pub const GROUP: Group = Group {
    commands: &[Command {
        name: COMMAND,
        aliases: &[],
        args: "tui:manage.command.args",
        desc: "tui:manage.command.desc",
    }],
    aliases: &[],
    visible: command_visible,
    run: |app, _, args| app.manage_command(args),
};

impl App {
    /// 面板开着时拿到它（不取出来）。
    fn manage_panel(&mut self) -> Option<&mut ManagePanel> {
        match self.overlay.as_mut() {
            Some(Overlay::Manage(overlay)) => {
                let ManageOverlay::Panel(panel) = overlay.as_mut();
                Some(panel)
            }
            _ => None,
        }
    }

    /// `/manage [skills|mcp|cli|browser|more]`、`/manage plugins`、`/manage install <路径>`。
    pub(crate) fn manage_command(&mut self, args: &str) {
        let (head, rest) = args
            .split_once(char::is_whitespace)
            .map_or((args, ""), |(h, r)| (h, r.trim()));
        match head {
            "" => self.open_manage(Tab::default(), None),
            ARG_PLUGINS => self.plugin_manage_open(),
            ARG_INSTALL if rest.is_empty() => self.flash(t(USAGE_KEY)),
            ARG_INSTALL => self.plugin_install_open(rest),
            cli_install::ARG_CATALOG => self.cli_catalog_command(rest),
            _ => match Tab::parse(head) {
                Some(tab) => self.open_manage(tab, None),
                None => self.flash(t(USAGE_KEY)),
            },
        }
    }

    /// Ctrl+E：「/」菜单里正选着技能 / 插件 / MCP / CLI 中的一项就开它那一页并定位到它，否则开默认页。
    pub(crate) fn manage_shortcut(&mut self) {
        let caps = self.capabilities.clone().unwrap_or_default();
        let picked = match &self.overlay {
            Some(Overlay::Slash(menu)) => match menu.picks(&caps).get(menu.cursor) {
                Some(Pick::Cap(i)) => caps.get(*i),
                _ => None,
            },
            _ => None,
        };
        match picked.and_then(|cap| Some((Tab::of_kind(&cap.kind)?, cap.id.clone()))) {
            Some((tab, id)) => self.open_manage(tab, Some(&id)),
            None => self.open_manage(Tab::default(), None),
        }
    }

    /// 拉一次列表再开面板（盖掉别的浮层，如「/」菜单）。
    pub(crate) fn open_manage(&mut self, tab: Tab, focus: Option<&str>) {
        if !self.host.has(MANAGE_LIST) {
            return self.flash(t(HOST_TOO_OLD_KEY));
        }
        let items = match self.call(methods::MANAGE_LIST, json!({})) {
            Ok(v) => parse_items(&v),
            Err(e) => return self.fail(&e),
        };
        let mut panel = ManagePanel::new(tab, items, self.host.has(MCP_CONFIG));
        if let Some(wanted) = focus {
            panel.focus_id(wanted);
        }
        self.browser_enter(&mut panel);
        self.overlay = Some(Overlay::Manage(Box::new(ManageOverlay::Panel(panel))));
    }

    /// `manage_changed`：能力目录作废；面板开着、停在列表上就重拉（子视图里不打断）。
    pub(crate) fn on_manage_changed(&mut self) {
        self.capabilities = None;
        let listing = self
            .manage_panel()
            .is_some_and(|panel| matches!(panel.view, View::List));
        if !listing {
            return;
        }
        let Ok(reply) = self.call(methods::MANAGE_LIST, json!({})) else {
            return;
        };
        if let Some(panel) = self.manage_panel() {
            if matches!(panel.view, View::List) {
                panel.set_items(parse_items(&reply));
            }
        }
    }

    /// 粘贴归面板（落进正在填的那一栏）；面板开着就吞掉，返回 true。
    pub(crate) fn manage_paste(&mut self, text: &str) -> bool {
        let Some(panel) = self.manage_panel() else {
            return false;
        };
        panel.paste(text);
        true
    }

    /// 面板开着时的按键（已从 `overlay` 里取出）。
    pub(crate) fn manage_key(&mut self, mut overlay: Box<ManageOverlay>, key: KeyEvent) {
        let ManageOverlay::Panel(panel) = overlay.as_mut();
        let action = panel.key(key);
        if self.manage_act(panel, action) && self.overlay.is_none() {
            self.overlay = Some(Overlay::Manage(overlay));
        }
    }

    /// 按面板给的结果调宿主；返回面板要不要留着。
    fn manage_act(&mut self, panel: &mut ManagePanel, action: PanelAction) -> bool {
        match action {
            PanelAction::Stay => {}
            PanelAction::Close => return false,
            PanelAction::Refresh => self.manage_refresh(panel),
            PanelAction::Run { item, action } => self.manage_run(panel, &item, &action),
            PanelAction::NewMcp => self.mcp_new(panel),
            PanelAction::Jump(jump) => self.manage_jump(jump, ""),
            PanelAction::Install(path) => self.manage_jump(Jump::PluginInstall, &path),
            PanelAction::Confirmed(confirm) => self.mcp_confirmed(panel, confirm),
            PanelAction::ToolToggle {
                server,
                tool,
                enabled,
            } => self.mcp_tool_toggle(panel, &server, &tool, enabled),
            PanelAction::AcceptTools { server } => self.mcp_accept(panel, &server),
            PanelAction::SecretSet { server, key, value } => {
                self.mcp_secret_set(panel, &server, &key, &value);
            }
            PanelAction::SecretDelete { server, key } => {
                self.mcp_secret_delete(panel, &server, &key)
            }
            PanelAction::Save { server, config } => self.mcp_save(panel, server, config),
            PanelAction::ContinueLogin { id, name } => {
                panel.view = View::List;
                self.begin_auth(KIND_CLI, &id, &name);
            }
            PanelAction::Browser(action) => self.browser_act(panel, action),
        }
        // 换到「浏览器」页签（或在它上面回到列表）时拉一次内容。
        self.browser_enter(panel);
        true
    }

    /// 跳到别的支的面板（见模块文档）。对方开了自己的浮层，管理面板就不放回去。
    pub(crate) fn manage_jump(&mut self, jump: Jump, path: &str) {
        match jump {
            Jump::Connect => self.run_command(CONNECT_COMMAND),
            Jump::PluginManage => self.plugin_manage_open(),
            Jump::PluginInstall => self.plugin_install_open(path),
            Jump::Sync => self.sync_open(),
            Jump::Schedule => self.schedule_open(),
            Jump::SecretGroups => self.secret_groups_open(),
        }
    }

    /// 回到列表并重拉（子视图里可能改了东西）。拉不到就留着原来的。
    pub(super) fn manage_refresh(&mut self, panel: &mut ManagePanel) {
        panel.view = View::List;
        match self.call(methods::MANAGE_LIST, json!({})) {
            Ok(reply) => panel.set_items(parse_items(&reply)),
            Err(e) => self.flash(e.to_string()),
        }
    }

    /// 写操作的了结：成了提示一句、「/」菜单作废、重拉；没成在提示行说宿主给的原因。
    pub(super) fn manage_done(
        &mut self,
        panel: &mut ManagePanel,
        name: &str,
        reply: Result<Value, RemoteError>,
    ) {
        match reply {
            Ok(_) => {
                self.capabilities = None;
                self.manage_refresh(panel);
                self.flash(tf(DONE_KEY, &[("name", name)]));
            }
            Err(e) => self.flash(e.to_string()),
        }
    }

    /// 对一项做宿主给的动作。授权、登录开授权浮层（占了位置，面板就不放回）。
    fn manage_run(&mut self, panel: &mut ManagePanel, item: &Item, action: &str) {
        match (item.kind.as_str(), action) {
            (_, actions::ENABLE | actions::DISABLE) => {
                self.manage_toggle(panel, item, action == actions::ENABLE);
            }
            (kinds::MCP, actions::AUTH) => self.begin_auth(KIND_MCP, &item.id, &item.name),
            (kinds::MCP, _) => self.mcp_run(panel, item, action),
            (kinds::CLI, actions::LOGIN) => self.begin_auth(KIND_CLI, &item.id, &item.name),
            (kinds::CLI, actions::SETUP_LOGIN) => self.cli_setup(panel, item),
            (kinds::CLI, actions::REDETECT) => {
                let reply = self.call(methods::CLI_REDETECT, json!({ PARAM_NAME: item.id }));
                self.manage_done(panel, &item.name, reply);
            }
            (kinds::CLI, actions::DETAIL) => self.cli_detail(panel, item),
            _ => {}
        }
    }

    fn manage_toggle(&mut self, panel: &mut ManagePanel, item: &Item, enabled: bool) {
        let (method, param) = match item.kind.as_str() {
            kinds::SKILL => (methods::SKILL_SET_ENABLED, PARAM_NAME),
            kinds::MCP => (methods::MCP_SET_ENABLED, PARAM_SERVER),
            kinds::CLI => (methods::CLI_SET_ENABLED, PARAM_NAME),
            _ => return,
        };
        let reply = self.call(method, json!({ param: item.id, PARAM_ENABLED: enabled }));
        self.manage_done(panel, &item.name, reply);
    }

    /// CLI 详情：宿主现场探测一次（不落盘），结果显示成只读文字。
    fn cli_detail(&mut self, panel: &mut ManagePanel, item: &Item) {
        match self.call(methods::CLI_DETAIL, json!({ PARAM_NAME: item.id })) {
            Ok(reply) => {
                panel.view = View::Text {
                    title: tf(DETAIL_TITLE_KEY, &[("name", &item.name)]),
                    lines: texts::probe_lines(item, &reply),
                    scroll: 0,
                };
            }
            Err(e) => self.flash(e.to_string()),
        }
    }

    /// D3 先初始化再登录：宿主给出要用户自己在终端里跑的初始化命令，面板显示它，回车后再登录。
    /// 宿主不支持这一步、或这个条目没有初始化步骤时直接登录。
    fn cli_setup(&mut self, panel: &mut ManagePanel, item: &Item) {
        if self.host.has(CLI_LOGIN_SETUP) {
            let params = json!({ PARAM_ENTRY: item.id, PARAM_STEP: STEP_SETUP });
            match self.call(crate::protocol::methods::CLI_LOGIN_START, params) {
                Ok(reply) => {
                    if let Some(command_line) = crate::oauth::run_yourself(&reply) {
                        panel.view = View::Setup {
                            id: item.id.clone(),
                            name: item.name.clone(),
                            command_line,
                        };
                        return;
                    }
                }
                Err(e) if e.code == codes::CLI_SETUP_UNAVAILABLE => {}
                Err(e) => return self.flash(e.to_string()),
            }
        }
        self.begin_auth(KIND_CLI, &item.id, &item.name);
    }
}

#[cfg(test)]
#[path = "app_tests.rs"]
mod tests;
