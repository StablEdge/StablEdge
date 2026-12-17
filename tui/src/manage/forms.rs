//! 管理面板的子视图按键：二次确认、只读文字、工具列表、专用密钥、D3 初始化、插件包路径
//! （MCP 字段表单在 `mcp_form.rs`，「浏览器」页签在 `browser.rs`）。返回的 [`PanelAction`] 由 `App` 去调宿主。

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use zeroize::Zeroizing;

use super::{ctrl, Confirm, ManagePanel, PanelAction, View};
use crate::protocol::manage::Secret;

/// 一页滚几行（只读文字）。
const TEXT_PAGE: usize = 10;

/// 单行输入：打字、退格、Ctrl+U 清空；返回 true 表示收下了。
pub(super) fn edit(input: &mut String, key: &KeyEvent) -> bool {
    match key.code {
        KeyCode::Char('u') if ctrl(key) => input.clear(),
        KeyCode::Char(c)
            if !key
                .modifiers
                .intersects(KeyModifiers::CONTROL | KeyModifiers::ALT) =>
        {
            input.push(c);
        }
        KeyCode::Backspace => {
            input.pop();
        }
        _ => return false,
    }
    true
}

pub(super) fn yes(key: &KeyEvent) -> bool {
    matches!(key.code, KeyCode::Enter | KeyCode::Char('y' | 'Y'))
}

/// 一台 MCP 服务器的专用密钥：选一条按回车填值（只显示圆点），D 删除（再确认一次）。
pub struct SecretsView {
    pub server: String,
    pub name: String,
    pub secrets: Vec<Secret>,
    pub cursor: usize,
    /// 正在填的值（填完就交给宿主、清掉）。
    pub input: Option<Zeroizing<String>>,
    pub confirm_delete: bool,
}

impl SecretsView {
    pub fn new(server: String, name: String, secrets: Vec<Secret>) -> Self {
        Self {
            server,
            name,
            secrets,
            cursor: 0,
            input: None,
            confirm_delete: false,
        }
    }

    fn key_at(&self) -> Option<String> {
        self.secrets.get(self.cursor).map(|s| s.key.clone())
    }

    fn input_key(&mut self, key: &KeyEvent) -> Option<PanelAction> {
        let input = self.input.as_mut()?;
        match key.code {
            KeyCode::Esc => self.input = None,
            KeyCode::Enter if !input.is_empty() => {
                let value = self.input.take()?;
                return Some(PanelAction::SecretSet {
                    server: self.server.clone(),
                    key: self.key_at()?,
                    value,
                });
            }
            _ => {
                edit(input, key);
            }
        }
        None
    }

    fn key(&mut self, key: &KeyEvent) -> Option<PanelAction> {
        if self.input.is_some() {
            return self.input_key(key);
        }
        if std::mem::take(&mut self.confirm_delete) {
            return yes(key)
                .then(|| self.key_at())
                .flatten()
                .map(|k| PanelAction::SecretDelete {
                    server: self.server.clone(),
                    key: k,
                });
        }
        let last = self.secrets.len().saturating_sub(1);
        match key.code {
            KeyCode::Esc => return Some(PanelAction::Refresh),
            KeyCode::Up => self.cursor = self.cursor.saturating_sub(1),
            KeyCode::Down => self.cursor = (self.cursor + 1).min(last),
            KeyCode::Enter if !self.secrets.is_empty() => {
                self.input = Some(Zeroizing::new(String::new()));
            }
            KeyCode::Delete | KeyCode::Char('d' | 'D') => {
                self.confirm_delete = self.secrets.get(self.cursor).is_some_and(|s| s.set);
            }
            _ => {}
        }
        None
    }

    /// 粘贴进正在填的值（只留可见字符）。
    fn paste(&mut self, text: &str) -> bool {
        match self.input.as_mut() {
            Some(input) => {
                input.extend(text.chars().filter(|c| !c.is_control()));
                true
            }
            None => false,
        }
    }
}

impl ManagePanel {
    /// 不在列表上时的按键。Esc 回列表时多半返回 `Refresh`（子视图里可能改了东西）。
    pub(super) fn view_key(&mut self, key: KeyEvent) -> PanelAction {
        let back = matches!(key.code, KeyCode::Esc);
        let action = match &mut self.view {
            View::List => None,
            View::Confirm(confirm) => {
                let confirm = confirm.clone();
                self.view = View::List;
                yes(&key).then_some(PanelAction::Confirmed(confirm))
            }
            View::Text { lines, scroll, .. } => {
                let max = lines.len().saturating_sub(1);
                match key.code {
                    KeyCode::Up => *scroll = scroll.saturating_sub(1),
                    KeyCode::Down => *scroll = (*scroll + 1).min(max),
                    KeyCode::PageUp => *scroll = scroll.saturating_sub(TEXT_PAGE),
                    KeyCode::PageDown => *scroll = (*scroll + TEXT_PAGE).min(max),
                    KeyCode::Esc | KeyCode::Enter => self.view = View::List,
                    _ => {}
                }
                None
            }
            View::Tools {
                server,
                tools,
                cursor,
                ..
            } => match key.code {
                KeyCode::Esc => Some(PanelAction::Refresh),
                KeyCode::Up => {
                    *cursor = cursor.saturating_sub(1);
                    None
                }
                KeyCode::Down => {
                    *cursor = (*cursor + 1).min(tools.len().saturating_sub(1));
                    None
                }
                KeyCode::Char(' ') | KeyCode::Enter => {
                    tools.get(*cursor).map(|tool| PanelAction::ToolToggle {
                        server: server.clone(),
                        tool: tool.name.clone(),
                        enabled: !tool.enabled,
                    })
                }
                KeyCode::Char('a' | 'A') if tools.iter().any(|t| t.pending) => {
                    Some(PanelAction::AcceptTools {
                        server: server.clone(),
                    })
                }
                _ => None,
            },
            View::Secrets(view) => view.key(&key),
            View::Form(form) => form.key(&key),
            View::Browser(view) => Some(view.key(&key)),
            View::Setup { id, name, .. } => match key.code {
                KeyCode::Enter => Some(PanelAction::ContinueLogin {
                    id: id.clone(),
                    name: name.clone(),
                }),
                _ => None,
            },
            View::InstallPath(path) => match key.code {
                KeyCode::Enter if !path.trim().is_empty() => {
                    Some(PanelAction::Install(path.trim().to_owned()))
                }
                _ => {
                    edit(path, &key);
                    None
                }
            },
        };
        // 初始化、填路径这两步 Esc 直接回列表（没改东西，不用重拉）；路径交出去了也回列表。
        let leave = back && matches!(self.view, View::Setup { .. } | View::InstallPath(_));
        if leave || matches!(action, Some(PanelAction::Install(_))) {
            self.view = View::List;
        }
        action.unwrap_or(PanelAction::Stay)
    }

    /// 粘贴：落进正在填的那一栏（路径、表单、密钥值）；返回是否收下。
    pub fn paste(&mut self, text: &str) -> bool {
        match &mut self.view {
            View::InstallPath(path) => {
                path.extend(text.chars().filter(|c| !c.is_control()));
                true
            }
            View::Form(form) => form.paste(text),
            View::Secrets(view) => view.paste(text),
            View::Browser(view) => view.paste(text),
            _ => false,
        }
    }
}

/// 一条密钥的显示名（宿主没给名字时用键名）。
pub fn secret_label(secret: &Secret) -> &str {
    if secret.name.is_empty() {
        &secret.key
    } else {
        &secret.name
    }
}

/// 确认框要显示的名字（信任时另有指纹和命令）。
pub fn confirm_name(confirm: &Confirm) -> &str {
    match confirm {
        Confirm::Delete { name, .. } | Confirm::Trust { name, .. } => name,
    }
}
