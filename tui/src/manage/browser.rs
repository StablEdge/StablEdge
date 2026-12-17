//! `/manage` 的「浏览器」页签（纯终端支6b，对齐稿 §2.3）：密码保管箱（列表、新增、编辑、删除，
//! 用户自己的和 Agent 自有的分开）和 Agent 浏览器设置（登录方式单选、清空记住的站点选择）。
//!
//! 宿主明确列了 `browser.vault` 或 `agent_browser.settings` 才有这个页签（[`available`]）。
//! 列表从来不带密码；新增、编辑的密码只在 [`CredentialForm`] 的 `Zeroizing` 缓冲里（掩码显示、
//! 不进输入历史和草稿），编辑时不回显旧密码、要求重新输入（同图形版）。浏览器多身份不做（同 Q-262）。
//! 调宿主的接线在 `app_browser.rs`，画法在 `ui/overlays/manage_browser_view.rs`。

use std::sync::atomic::{AtomicBool, Ordering};

use crossterm::event::{KeyCode, KeyEvent};

use super::forms::yes;
use super::PanelAction;
use crate::protocol::browser::{caps, owners, AgentSettings, Credential, LOGIN_MODES};
use crate::protocol::host_info::HostInfo;

#[path = "browser_form.rs"]
mod form;
use form::FormKey;
pub use form::{CredentialForm, FIELD_DOMAIN, FIELD_PASSWORD, FIELD_USERNAME};

#[path = "app_browser.rs"]
mod app_browser;

/// 页签条拿不到 `App`：连上（重连）时把宿主有没有这两项记在这里。
static AVAILABLE: AtomicBool = AtomicBool::new(false);

pub fn publish_available(host: &HostInfo) {
    let shown = host.lists(caps::VAULT) || host.lists(caps::AGENT_SETTINGS);
    AVAILABLE.store(shown, Ordering::Relaxed);
}

/// 「浏览器」页签现在显不显示。
pub fn available() -> bool {
    AVAILABLE.load(Ordering::Relaxed)
}

/// 保管箱里看谁的账号。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Owner {
    /// 用户自己保存的网站账号。
    #[default]
    User,
    /// Agent 自有账号。
    Agent,
}

impl Owner {
    pub fn wire(self) -> &'static str {
        match self {
            Self::User => owners::USER,
            Self::Agent => owners::AGENT,
        }
    }

    pub fn other(self) -> Self {
        match self {
            Self::User => Self::Agent,
            Self::Agent => Self::User,
        }
    }
}

/// 页签里一块内容的状态。
pub enum Section<T> {
    /// 宿主没列这项能力：这一块不显示内容，只说一句。
    Unsupported,
    /// 拉失败了（宿主给的原因）。
    Failed(String),
    Ready(T),
}

impl<T> Section<T> {
    pub fn ready(&self) -> Option<&T> {
        match self {
            Self::Ready(value) => Some(value),
            _ => None,
        }
    }
}

/// 页签里能选中的一行。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BrowserRow {
    /// 保管箱 `items` 的下标。
    Credential(usize),
    /// 「新增账号」。
    Add,
    /// 登录方式的一个取值（[`LOGIN_MODES`]）。
    Mode(&'static str),
    /// 清空记住的站点选择（有记住的才有这一行）。
    Clear,
}

/// 页签里现在在做什么。
pub enum Sub {
    List,
    Form(Box<CredentialForm>),
    /// 删除保管箱这一项前问一句（`items` 下标）。
    ConfirmDelete(usize),
    ConfirmClear,
}

pub struct BrowserView {
    pub owner: Owner,
    pub vault: Section<Vec<Credential>>,
    pub settings: Section<AgentSettings>,
    pub cursor: usize,
    pub sub: Sub,
}

/// 按键的结果，由 `App` 去调宿主（见 `app_browser.rs`）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BrowserAction {
    /// 换页签（true 往后）。
    Tab(bool),
    /// 重拉（换了归属也走这里）。
    Reload,
    /// 保存正在填的表单（表单留在视图里，宿主拒了就在表单下面说原因）。
    Save,
    /// 删除保管箱里这一项（已确认）。
    Delete(String),
    SetMode(&'static str),
    /// 清空记住的站点选择（已确认）。
    ClearChoices,
}

impl Default for BrowserView {
    fn default() -> Self {
        Self {
            owner: Owner::default(),
            vault: Section::Unsupported,
            settings: Section::Unsupported,
            cursor: 0,
            sub: Sub::List,
        }
    }
}

impl BrowserView {
    pub fn rows(&self) -> Vec<BrowserRow> {
        let mut rows = Vec::new();
        if let Some(items) = self.vault.ready() {
            rows.extend((0..items.len()).map(BrowserRow::Credential));
            rows.push(BrowserRow::Add);
        }
        if let Some(settings) = self.settings.ready() {
            rows.extend(LOGIN_MODES.into_iter().map(BrowserRow::Mode));
            if settings.remembered_sites > 0 {
                rows.push(BrowserRow::Clear);
            }
        }
        rows
    }

    pub fn row(&self) -> Option<BrowserRow> {
        self.rows().get(self.cursor).copied()
    }

    pub fn credential(&self, index: usize) -> Option<&Credential> {
        self.vault.ready()?.get(index)
    }

    /// 内容换了：光标收回到范围里。
    pub fn clamp(&mut self) {
        self.cursor = self.cursor.min(self.rows().len().saturating_sub(1));
    }

    pub fn key(&mut self, key: &KeyEvent) -> PanelAction {
        match &mut self.sub {
            Sub::Form(form) => {
                return match form.key(key) {
                    FormKey::Stay => PanelAction::Stay,
                    FormKey::Cancel => {
                        self.sub = Sub::List;
                        PanelAction::Stay
                    }
                    FormKey::Submit => PanelAction::Browser(BrowserAction::Save),
                };
            }
            Sub::ConfirmDelete(index) => {
                let index = *index;
                let id = self.credential(index).map(|c| c.id.clone());
                self.sub = Sub::List;
                return match id.filter(|_| yes(key)) {
                    Some(id) => PanelAction::Browser(BrowserAction::Delete(id)),
                    None => PanelAction::Stay,
                };
            }
            Sub::ConfirmClear => {
                self.sub = Sub::List;
                return if yes(key) {
                    PanelAction::Browser(BrowserAction::ClearChoices)
                } else {
                    PanelAction::Stay
                };
            }
            Sub::List => {}
        }
        self.list_key(key)
    }

    fn list_key(&mut self, key: &KeyEvent) -> PanelAction {
        let last = self.rows().len().saturating_sub(1);
        let vault = self.vault.ready().is_some();
        match key.code {
            KeyCode::Esc => return PanelAction::Close,
            KeyCode::Tab | KeyCode::BackTab => {
                return PanelAction::Browser(BrowserAction::Tab(key.code == KeyCode::Tab));
            }
            KeyCode::Up => self.cursor = self.cursor.saturating_sub(1),
            KeyCode::Down => self.cursor = (self.cursor + 1).min(last),
            KeyCode::Char('r' | 'R') => return PanelAction::Browser(BrowserAction::Reload),
            KeyCode::Char('o' | 'O') if !matches!(self.vault, Section::Unsupported) => {
                self.owner = self.owner.other();
                self.cursor = 0;
                return PanelAction::Browser(BrowserAction::Reload);
            }
            KeyCode::Char('n' | 'N') if vault => {
                self.sub = Sub::Form(Box::default());
            }
            KeyCode::Char('d' | 'D') | KeyCode::Delete => {
                if let Some(BrowserRow::Credential(i)) = self.row() {
                    self.sub = Sub::ConfirmDelete(i);
                }
            }
            KeyCode::Enter | KeyCode::Char(' ') => return self.enter(),
            _ => {}
        }
        PanelAction::Stay
    }

    fn enter(&mut self) -> PanelAction {
        match self.row() {
            Some(BrowserRow::Credential(i)) => {
                if let Some(credential) = self.credential(i) {
                    self.sub = Sub::Form(Box::new(CredentialForm::edit(credential)));
                }
            }
            Some(BrowserRow::Add) => self.sub = Sub::Form(Box::default()),
            Some(BrowserRow::Mode(mode)) => {
                let current = self.settings.ready().map(|s| s.login_mode.as_str());
                if current != Some(mode) {
                    return PanelAction::Browser(BrowserAction::SetMode(mode));
                }
            }
            Some(BrowserRow::Clear) => self.sub = Sub::ConfirmClear,
            None => {}
        }
        PanelAction::Stay
    }

    /// 粘贴：只有表单开着时收（落进当前那一栏）。
    pub fn paste(&mut self, text: &str) -> bool {
        match &mut self.sub {
            Sub::Form(form) => {
                form.paste(text);
                true
            }
            _ => false,
        }
    }
}

#[cfg(test)]
#[path = "browser_tests.rs"]
mod tests;
