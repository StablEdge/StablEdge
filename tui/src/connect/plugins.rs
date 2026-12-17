//! 插件管理面板：已装插件列表，启用 / 停用 / 卸载（卸载前确认，可选连数据一起删），
//! 输入本机 `.seplugin` 包路径去安装（转到 [`super::install`]）。
//!
//! 启用撞上顶栏分区冲突时，`App` 把面板切到「替换确认」，确认后带 `replace_conflicts` 重调。

use crossterm::event::{KeyCode, KeyEvent};
use serde_json::Value;

use super::{edit, flag, step, text, visible};
use crate::protocol::connect::{params, PLUGIN_ENABLED};

/// 已装插件的一项（`plugin.list` 的 `plugins[]`）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PluginItem {
    pub id: String,
    pub name: String,
    pub version: String,
    pub status: String,
    pub builtin: bool,
    pub removable: bool,
}

impl PluginItem {
    /// 没有 `plugin_id` 的项当坏数据丢掉。
    pub fn parse(v: &Value) -> Option<Self> {
        let id = text(v, params::PLUGIN_ID);
        if id.is_empty() {
            return None;
        }
        let name = match text(v, "name") {
            name if name.is_empty() => id.clone(),
            name => name,
        };
        Some(Self {
            id,
            name,
            version: text(v, "version"),
            status: text(v, "status"),
            builtin: flag(v, "builtin"),
            removable: flag(v, "removable"),
        })
    }

    pub fn enabled(&self) -> bool {
        self.status == PLUGIN_ENABLED
    }
}

/// `plugin.list` 的应答 → 列表。
pub fn parse_list(v: &Value) -> Vec<PluginItem> {
    v.get("plugins")
        .and_then(Value::as_array)
        .map(|rows| rows.iter().filter_map(PluginItem::parse).collect())
        .unwrap_or_default()
}

/// 等用户确认的事。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Confirm {
    /// 卸载；`purge` 为真时连凭据和数据一起删（默认留着）。
    Uninstall { id: String, purge: bool },
    /// 启用时顶栏分区被占：替换掉占着的插件。
    Replace { id: String },
}

/// 按键的结果，由 `App` 去调宿主。
#[derive(Debug, PartialEq, Eq)]
pub enum PluginAction {
    Stay,
    Close,
    Enable {
        id: String,
        replace: bool,
    },
    Disable(String),
    Uninstall {
        id: String,
        purge: bool,
    },
    /// 预览这个本机包（转到安装面板）。
    Preview(String),
}

#[derive(Default)]
pub struct PluginManage {
    pub items: Vec<PluginItem>,
    pub cursor: usize,
    pub confirm: Option<Confirm>,
    /// 正在输入的包路径（按 `a` 打开）。
    pub path: Option<String>,
}

impl PluginManage {
    pub fn new(items: Vec<PluginItem>) -> Self {
        Self {
            items,
            ..Self::default()
        }
    }

    pub fn current(&self) -> Option<&PluginItem> {
        self.items.get(self.cursor)
    }

    /// 宿主回的一项：替换同 id 的那项；回 `null`（已经不在了）就从列表里去掉。
    pub fn apply_item(&mut self, id: &str, v: &Value) {
        match PluginItem::parse(v) {
            Some(item) => match self.items.iter_mut().find(|i| i.id == item.id) {
                Some(slot) => *slot = item,
                None => self.items.push(item),
            },
            None => self.items.retain(|i| i.id != id),
        }
        self.clamp();
    }

    /// 光标收回列表里；确认中的那项不在了就取消确认。
    fn clamp(&mut self) {
        self.cursor = self.cursor.min(self.items.len().saturating_sub(1));
        let gone = match &self.confirm {
            Some(Confirm::Uninstall { id, .. } | Confirm::Replace { id }) => {
                !self.items.iter().any(|i| &i.id == id)
            }
            None => false,
        };
        if gone {
            self.confirm = None;
        }
    }

    /// 粘贴只进路径输入行；没开输入行时吞掉，不漏到主输入框。
    pub fn paste(&mut self, pasted: &str) {
        if let Some(path) = &mut self.path {
            path.extend(visible(pasted.trim()));
        }
    }

    pub fn key(&mut self, key: KeyEvent) -> PluginAction {
        if let Some(path) = &mut self.path {
            return match key.code {
                KeyCode::Esc => {
                    self.path = None;
                    PluginAction::Stay
                }
                KeyCode::Enter if !path.trim().is_empty() => {
                    let path = path.trim().to_owned();
                    self.path = None;
                    PluginAction::Preview(path)
                }
                _ => {
                    edit(path, &key);
                    PluginAction::Stay
                }
            };
        }
        if let Some(confirm) = self.confirm.take() {
            return self.confirm_key(confirm, key.code);
        }
        match key.code {
            KeyCode::Esc => return PluginAction::Close,
            KeyCode::Up | KeyCode::Down => step(&mut self.cursor, key.code, self.items.len()),
            KeyCode::Enter | KeyCode::Char(' ') => {
                if let Some(item) = self.current() {
                    return if item.enabled() {
                        PluginAction::Disable(item.id.clone())
                    } else {
                        PluginAction::Enable {
                            id: item.id.clone(),
                            replace: false,
                        }
                    };
                }
            }
            KeyCode::Delete | KeyCode::Char('d' | 'D') => {
                if let Some(item) = self.current().filter(|i| i.removable) {
                    self.confirm = Some(Confirm::Uninstall {
                        id: item.id.clone(),
                        purge: false,
                    });
                }
            }
            KeyCode::Char('a' | 'A') => self.path = Some(String::new()),
            _ => {}
        }
        PluginAction::Stay
    }

    /// 确认中：Enter / Y 照办；卸载确认里 P 切换「连数据一起删」；别的键一律取消。
    fn confirm_key(&mut self, confirm: Confirm, code: KeyCode) -> PluginAction {
        let yes = matches!(code, KeyCode::Enter | KeyCode::Char('y' | 'Y'));
        match confirm {
            Confirm::Uninstall { id, purge } if yes => PluginAction::Uninstall { id, purge },
            Confirm::Uninstall { id, purge } if matches!(code, KeyCode::Char('p' | 'P')) => {
                self.confirm = Some(Confirm::Uninstall { id, purge: !purge });
                PluginAction::Stay
            }
            Confirm::Replace { id } if yes => PluginAction::Enable { id, replace: true },
            _ => PluginAction::Stay,
        }
    }
}
