//! 插件管理与安装面板的接线：面板按键的结果 → 宿主 `plugin.*`。
//!
//! 对外两个入口：[`App::plugin_manage_open`]（`/connect plugins`，t1c 的 `/manage plugins` 也转到这里）
//! 和 [`App::plugin_install_open`]（`/connect install <路径>`，t1c 的 `/manage install <路径>` 转到这里）。
//! 宿主没列出对应能力时只提示，不开面板。

use crossterm::event::KeyEvent;
use serde_json::{json, Value};

use super::install::{InstallAction, PluginInstall, Preview};
use super::plugins::{self, Confirm, PluginAction, PluginManage};
use super::{text, ConnectOverlay};
use crate::app::App;
use crate::i18n::{t, tf};
use crate::protocol::connect::{caps, codes, methods, params};

/// 宿主不支持（老宿主、没列出能力）。
pub(super) const UNSUPPORTED: &str = "tui:connect.unsupported";
const ENABLED: &str = "tui:plugin.manage.enabledDone";
const DISABLED: &str = "tui:plugin.manage.disabledDone";
const UNINSTALLED: &str = "tui:plugin.manage.uninstalled";
const INSTALLED: &str = "tui:plugin.manage.installed";
const BAD_PREVIEW: &str = "tui:plugin.manage.badPreview";
const INSTALL_USAGE: &str = "tui:plugin.manage.installUsage";

impl App {
    /// 打开插件管理：先拉一次 `plugin.list`。
    pub fn plugin_manage_open(&mut self) {
        if !self.host.lists(caps::PLUGIN_MANAGE) {
            return self.flash(t(UNSUPPORTED));
        }
        match self.call(methods::PLUGIN_LIST, json!({})) {
            Ok(list) => {
                let panel = PluginManage::new(plugins::parse_list(&list));
                self.set_connect(ConnectOverlay::Plugins(panel));
            }
            Err(error) => self.flash(error.to_string()),
        }
    }

    /// 安装本机包：先预览，预览成功才开安装面板。路径两头的引号（拖进终端时常带）去掉。
    pub fn plugin_install_open(&mut self, path: &str) {
        let path = path.trim().trim_matches(&['"', '\''][..]).trim();
        if path.is_empty() {
            return self.flash(t(INSTALL_USAGE));
        }
        if let Some(panel) = self.preview_package(path) {
            self.set_connect(ConnectOverlay::Install(panel));
        }
    }

    /// `plugin.install.preview`；失败已提示。
    fn preview_package(&mut self, path: &str) -> Option<PluginInstall> {
        if !self.host.lists(caps::PLUGIN_INSTALL) {
            self.flash(t(UNSUPPORTED));
            return None;
        }
        let params = json!({ params::PACKAGE_PATH: path });
        match self.call(methods::PLUGIN_INSTALL_PREVIEW, params) {
            Ok(v) => {
                let panel = Preview::parse(&v).map(|p| PluginInstall::new(path.to_owned(), p));
                if panel.is_none() {
                    self.flash(t(BAD_PREVIEW));
                }
                panel
            }
            Err(error) => {
                self.flash(error.to_string());
                None
            }
        }
    }

    /// 插件管理开着时的按键（面板已从 `overlay` 里取出，留着就放回去）。
    pub(super) fn plugin_manage_key(&mut self, mut panel: PluginManage, key: KeyEvent) {
        match panel.key(key) {
            PluginAction::Stay => {}
            PluginAction::Close => return,
            PluginAction::Enable { id, replace } => self.enable_plugin(&mut panel, &id, replace),
            PluginAction::Disable(id) => {
                let name = name_of(&panel, &id);
                let result = self.call(methods::PLUGIN_DISABLE, json!({ params::PLUGIN_ID: id }));
                self.after_toggle(&mut panel, &id, result, tf(DISABLED, &[("name", &name)]));
            }
            PluginAction::Uninstall { id, purge } => {
                let name = name_of(&panel, &id);
                let params = json!({
                    params::PLUGIN_ID: id,
                    params::PURGE_DATA: purge,
                    params::CONFIRM: true,
                });
                match self.call(methods::PLUGIN_UNINSTALL, params) {
                    Ok(_) => {
                        panel.apply_item(&id, &Value::Null);
                        self.flash(tf(UNINSTALLED, &[("name", &name)]));
                    }
                    Err(error) => self.flash(error.to_string()),
                }
            }
            PluginAction::Preview(path) => {
                if let Some(install) = self.preview_package(&path) {
                    return self.set_connect(ConnectOverlay::Install(install));
                }
            }
        }
        self.set_connect(ConnectOverlay::Plugins(panel));
    }

    /// 启用；顶栏分区被占（且这次不是确认替换后重调）时转去问要不要替换。
    fn enable_plugin(&mut self, panel: &mut PluginManage, id: &str, replace: bool) {
        let name = name_of(panel, id);
        let params = json!({ params::PLUGIN_ID: id, params::REPLACE_CONFLICTS: replace });
        match self.call(methods::PLUGIN_ENABLE, params) {
            Err(error) if error.code == codes::PLUGIN_TOPBAR_CONFLICT && !replace => {
                panel.confirm = Some(Confirm::Replace { id: id.to_owned() });
            }
            result => self.after_toggle(panel, id, result, tf(ENABLED, &[("name", &name)])),
        }
    }

    fn after_toggle(
        &mut self,
        panel: &mut PluginManage,
        id: &str,
        result: Result<Value, crate::msg::RemoteError>,
        done: String,
    ) {
        match result {
            Ok(item) => {
                panel.apply_item(id, &item);
                self.flash(done);
            }
            Err(error) => self.flash(error.to_string()),
        }
    }

    /// 安装面板开着时的按键。预览过期或包变了：按同一路径重新预览，让用户按新的再确认。
    pub(super) fn plugin_install_key(&mut self, mut panel: PluginInstall, key: KeyEvent) {
        match panel.key(key.code) {
            InstallAction::Stay => {}
            InstallAction::Close => return,
            InstallAction::Install => match self.call(methods::PLUGIN_INSTALL, panel.params()) {
                Ok(item) => {
                    let name = match text(&item, "name") {
                        name if name.is_empty() => panel.preview.name.clone(),
                        name => name,
                    };
                    self.overlay = None;
                    self.plugin_manage_open();
                    return self.flash(tf(INSTALLED, &[("name", &name)]));
                }
                Err(error) if error.code == codes::MANAGE_STALE => {
                    let Some(fresh) = self.preview_package(&panel.path) else {
                        return;
                    };
                    panel = fresh;
                    panel.error = Some(error.to_string());
                }
                Err(error) => panel.error = Some(error.to_string()),
            },
        }
        self.set_connect(ConnectOverlay::Install(panel));
    }
}

fn name_of(panel: &PluginManage, id: &str) -> String {
    panel
        .items
        .iter()
        .find(|item| item.id == id)
        .map_or_else(|| id.to_owned(), |item| item.name.clone())
}
