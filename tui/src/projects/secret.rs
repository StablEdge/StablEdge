//! 掩码输入凭据（`Overlay::Secret`）：`/ssh add|edit` 要密码或私钥口令、`/im secret` 设账号凭据时弹出，
//! 停靠在输入框上方，画在 `ui::overlays::secret_prompt_view`。
//!
//! 输入不回显（只画圆点），整行放在预留了容量的 [`Zeroizing`] 里；交出去时挪进请求、缓冲留空，取消、
//! Ctrl+C 或换掉浮层时随 drop 清零。`--secret-env 变量名` 仍可用（给脚本用），给了就不弹框。

use crossterm::event::{KeyCode, KeyEvent};
use serde_json::{Map, Value};
use zeroize::Zeroizing;

use super::args::{Opts, FLAG_SECRET_ENV};
use crate::app::{App, Overlay};
use crate::msg::RemoteError;

/// 掩码字符。
const MASK: char = '•';
/// 圆点最多画这么多个（再长也不把卡撑宽）。
const MASK_MAX: usize = 32;
/// 输入缓冲预留的容量：常见长度的凭据不会因扩容在旧内存里留下没清零的副本。
const SECRET_CAPACITY: usize = 512;

/// 凭据是给谁的：决定文案、交完怎么提示。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecretKind {
    /// SSH 主机的登录密码。
    SshPassword,
    /// SSH 私钥的口令。
    SshPassphrase,
    /// 远端控制账号的凭据。
    ImAccount,
}

/// 掩码输入框的状态（不派生 `Debug`：里面有凭据）。
pub struct SecretPrompt {
    pub kind: SecretKind,
    /// 提示里的主机名或账号。
    pub label: String,
    /// 交的时候调的方法、不含凭据的参数、参数里放凭据的字段名。
    method: &'static str,
    request: Map<String, Value>,
    field: &'static str,
    input: Zeroizing<String>,
}

/// 掩码框上一次按键的结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SecretKey {
    Keep,
    Cancel,
    Submit,
}

/// `--secret-env` 指的环境变量；没给选项 `Ok(None)`，给了却读不到 `Err(变量名)`。
pub(super) fn from_env(opts: &Opts) -> Result<Option<Zeroizing<String>>, String> {
    if !opts.has(FLAG_SECRET_ENV) {
        return Ok(None);
    }
    let name = opts.value(FLAG_SECRET_ENV).unwrap_or_default();
    match std::env::var(name) {
        Ok(value) if !name.is_empty() && !value.is_empty() => Ok(Some(Zeroizing::new(value))),
        _ => Err(name.to_owned()),
    }
}

/// 把凭据挪进请求（不复制；原缓冲留空，随 drop 清零）。
pub(super) fn put_secret(
    request: &mut Map<String, Value>,
    field: &str,
    secret: &mut Zeroizing<String>,
) {
    request.insert(
        field.to_owned(),
        Value::String(std::mem::take(&mut **secret)),
    );
}

impl SecretPrompt {
    pub(super) fn new(
        kind: SecretKind,
        label: String,
        method: &'static str,
        request: Map<String, Value>,
        field: &'static str,
    ) -> Self {
        Self {
            kind,
            label,
            method,
            request,
            field,
            input: Zeroizing::new(String::with_capacity(SECRET_CAPACITY)),
        }
    }

    /// 空着回车能不能交：SSH 可以（新建不设、修改不改）；账号凭据不行（清掉走 `--clear`）。
    pub fn allow_empty(&self) -> bool {
        self.kind != SecretKind::ImAccount
    }

    pub fn is_empty(&self) -> bool {
        self.input.is_empty()
    }

    /// 画在框里的圆点（按字符数，最多 [`MASK_MAX`] 个）。
    pub fn masked(&self) -> String {
        std::iter::repeat_n(MASK, self.input.chars().count().min(MASK_MAX)).collect()
    }

    pub fn title_key(&self) -> &'static str {
        match self.kind {
            SecretKind::SshPassword | SecretKind::SshPassphrase => "tui:projects.secret.sshTitle",
            SecretKind::ImAccount => "tui:projects.secret.imTitle",
        }
    }

    /// 框里第一行的说明。
    pub fn prompt_text(&self) -> String {
        match self.kind {
            SecretKind::SshPassword => t!("tui:projects.secret.sshPassword", name = self.label),
            SecretKind::SshPassphrase => {
                t!("tui:projects.secret.sshPassphrase", name = self.label)
            }
            SecretKind::ImAccount => t!("tui:projects.secret.imPrompt", account = self.label),
        }
    }

    /// 框底和输入框提示行列的键（键名 → 说明的语言键）。
    pub fn keys(&self) -> Vec<(&'static str, &'static str)> {
        vec![
            ("Enter", "tui:projects.secret.submitKey"),
            ("Esc", "tui:common.keys.cancel"),
        ]
    }

    /// 粘贴：去掉首尾空白和控制字符后接在后面。
    pub(super) fn paste(&mut self, text: &str) {
        for c in crate::connect::visible(text.trim()) {
            self.input.push(c);
        }
    }

    /// Esc 取消；回车在能交时交（账号凭据空着不交）；别的键落进输入（打字、退格、Ctrl+U 清空）。
    pub(super) fn key(&mut self, key: &KeyEvent) -> SecretKey {
        match key.code {
            KeyCode::Esc => SecretKey::Cancel,
            KeyCode::Enter if self.is_empty() && !self.allow_empty() => SecretKey::Keep,
            KeyCode::Enter => SecretKey::Submit,
            _ => {
                crate::connect::edit(&mut self.input, key);
                SecretKey::Keep
            }
        }
    }

    /// 交给宿主的参数：没输就不带凭据字段。
    pub(super) fn into_request(mut self) -> (&'static str, Map<String, Value>) {
        let mut request = std::mem::take(&mut self.request);
        if !self.input.is_empty() {
            put_secret(&mut request, self.field, &mut self.input);
        }
        (self.method, request)
    }
}

impl App {
    /// 弹出掩码框（换掉别的浮层）。
    pub(super) fn ask_secret(&mut self, prompt: SecretPrompt) {
        self.overlay = Some(Overlay::Secret(Box::new(prompt)));
    }

    /// 掩码框开着时的按键（`app::keys` 交过来，框已从 `overlay` 取下；留着就放回去）。
    pub(crate) fn secret_prompt_key(&mut self, mut prompt: Box<SecretPrompt>, key: KeyEvent) {
        match prompt.key(&key) {
            SecretKey::Keep => self.overlay = Some(Overlay::Secret(prompt)),
            SecretKey::Cancel => self.flash(t!("tui:projects.secret.cancelled")),
            SecretKey::Submit => {
                let kind = prompt.kind;
                let label = std::mem::take(&mut prompt.label);
                let (method, request) = (*prompt).into_request();
                let result = self.call(method, Value::Object(request));
                self.secret_saved(kind, &label, result);
            }
        }
    }

    /// 粘贴：掩码框开着时一律归它。
    pub(crate) fn secret_prompt_paste(&mut self, text: &str) -> bool {
        let Some(Overlay::Secret(prompt)) = self.overlay.as_mut() else {
            return false;
        };
        prompt.paste(text);
        true
    }

    fn secret_saved(&mut self, kind: SecretKind, label: &str, result: Result<Value, RemoteError>) {
        match kind {
            SecretKind::SshPassword | SecretKind::SshPassphrase => self.host_saved(result),
            SecretKind::ImAccount => self.im_secret_saved(label, result),
        }
    }
}
