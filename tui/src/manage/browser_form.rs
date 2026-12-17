//! 保管箱账号的新增 / 编辑表单（三栏：网站、用户名、密码）。
//!
//! 密码只放在 `Zeroizing` 缓冲里：长不下时换一块更大的、旧的随即清零（[`push_secret`]），
//! 表单怎么关（取消、保存、面板被关、被换掉）缓冲都清零。屏幕上只画掩码，不进输入历史和草稿。
//! 编辑时不回显旧密码：宿主每次都要完整的用户名和密码（同图形版），三栏都不能空。

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use zeroize::{Zeroize, Zeroizing};

use crate::i18n::t;
use crate::manage::forms::edit;
use crate::protocol::browser::Credential;

pub const FIELD_DOMAIN: usize = 0;
pub const FIELD_USERNAME: usize = 1;
pub const FIELD_PASSWORD: usize = 2;
const FIELD_COUNT: usize = 3;
/// 密码缓冲第一次分配多大（字节）：多数密码不用再换。
const SECRET_START: usize = 64;
const INCOMPLETE_KEY: &str = "tui:manage.browser.form.incomplete";

/// 表单按键的结果。
pub enum FormKey {
    Stay,
    Cancel,
    Submit,
}

pub struct CredentialForm {
    /// 编辑时是这一项的 id；新增为 `None`。
    pub id: Option<String>,
    pub domain: String,
    pub username: String,
    pub password: Zeroizing<String>,
    /// 光标在哪一栏（`FIELD_*`）。
    pub field: usize,
    /// 宿主拒了或没填全的原因，显示在表单下面。
    pub error: Option<String>,
}

/// 往密码缓冲里加一个字：放不下就先换一块更大的，旧缓冲随 `Zeroizing` 释放清零，不留明文副本。
pub fn push_secret(secret: &mut Zeroizing<String>, c: char) {
    let need = secret.len() + c.len_utf8();
    if need > secret.capacity() {
        let size = need.max(secret.capacity() * 2).max(SECRET_START);
        let mut grown = Zeroizing::new(String::with_capacity(size));
        grown.push_str(secret);
        *secret = grown;
    }
    secret.push(c);
}

impl CredentialForm {
    pub fn new() -> Self {
        Self {
            id: None,
            domain: String::new(),
            username: String::new(),
            password: Zeroizing::new(String::with_capacity(SECRET_START)),
            field: FIELD_DOMAIN,
            error: None,
        }
    }

    /// 编辑一项：网站、用户名带上，密码要重新输入（光标直接停在密码栏）。
    pub fn edit(credential: &Credential) -> Self {
        Self {
            id: Some(credential.id.clone()),
            domain: credential.domain.clone(),
            username: credential.username.clone(),
            field: FIELD_PASSWORD,
            ..Self::new()
        }
    }

    /// 三栏都填了（网站、用户名去掉首尾空白后不空，密码不空）。
    pub fn complete(&self) -> bool {
        !self.domain.trim().is_empty()
            && !self.username.trim().is_empty()
            && !self.password.is_empty()
    }

    fn text_field(&mut self) -> Option<&mut String> {
        match self.field {
            FIELD_DOMAIN => Some(&mut self.domain),
            FIELD_USERNAME => Some(&mut self.username),
            _ => None,
        }
    }

    pub fn key(&mut self, key: &KeyEvent) -> FormKey {
        match key.code {
            KeyCode::Esc => return FormKey::Cancel,
            KeyCode::Tab | KeyCode::Down => self.field = (self.field + 1) % FIELD_COUNT,
            KeyCode::BackTab | KeyCode::Up => {
                self.field = (self.field + FIELD_COUNT - 1) % FIELD_COUNT;
            }
            KeyCode::Enter if self.complete() => return FormKey::Submit,
            KeyCode::Enter => self.error = Some(t(INCOMPLETE_KEY)),
            _ => {
                if self.secret_key(key) || self.text_field().is_some_and(|f| edit(f, key)) {
                    self.error = None;
                }
            }
        }
        FormKey::Stay
    }

    /// 密码栏的按键（同单行输入：打字、退格、Ctrl+U 清空，但字只进密码缓冲）；
    /// 不在密码栏或不是这几个键返回 false。
    fn secret_key(&mut self, key: &KeyEvent) -> bool {
        if self.field != FIELD_PASSWORD {
            return false;
        }
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        let plain = !key
            .modifiers
            .intersects(KeyModifiers::CONTROL | KeyModifiers::ALT);
        match key.code {
            KeyCode::Char('u') if ctrl => self.password.zeroize(),
            KeyCode::Char(c) if plain => push_secret(&mut self.password, c),
            KeyCode::Backspace => {
                self.password.pop();
            }
            _ => return false,
        }
        true
    }

    /// 粘贴进当前那一栏（只留可见字符；密码栏逐字放进缓冲）。
    pub fn paste(&mut self, text: &str) {
        let visible = text.chars().filter(|c| !c.is_control());
        if self.field == FIELD_PASSWORD {
            for c in visible {
                push_secret(&mut self.password, c);
            }
        } else if let Some(field) = self.text_field() {
            field.extend(visible);
        }
        self.error = None;
    }
}

impl Default for CredentialForm {
    fn default() -> Self {
        Self::new()
    }
}
