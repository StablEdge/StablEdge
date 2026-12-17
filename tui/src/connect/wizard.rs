//! 新建账号向导：先选渠道，再按渠道能力走两条路——
//! - 能扫码（`qr_login`）：填模型和权限 → 取码 → 异步轮询（要验证码时输入、换了号要确认）→ 建号；
//! - 不能扫码：填账号 id、凭据（掩码显示）、模型（可空）、权限 → `channel.account.create`。
//!
//! 在已有账号上重新扫码也走 [`Scan`]（`account_id` 有值，不填模型和权限）。
//! 只管按键落到哪，调宿主在 `app_connect.rs`；凭据缓冲用 [`Zeroizing`]，向导怎么关都清零。

use crossterm::event::{KeyCode, KeyEvent};
use zeroize::Zeroizing;

use super::channels::Provider;
use super::scan::Scan;
use super::{edit, step, visible};
use crate::protocol::connect::PERMISSIONS;

/// 表单里的一栏。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Field {
    AccountId,
    Secret,
    ModelKey,
    Permission,
    Submit,
}

const QR_FIELDS: [Field; 3] = [Field::ModelKey, Field::Permission, Field::Submit];
const SECRET_FIELDS: [Field; 5] = [
    Field::AccountId,
    Field::Secret,
    Field::ModelKey,
    Field::Permission,
    Field::Submit,
];

pub struct Form {
    pub provider: Provider,
    pub cursor: usize,
    pub account_id: String,
    pub secret: Zeroizing<String>,
    pub model_key: String,
    /// [`PERMISSIONS`] 的下标；默认最低档。
    pub permission: usize,
}

impl Form {
    /// 空表单；模型预填 `model_key`（当前对话的模型），权限默认最低档。
    pub fn new(provider: Provider, model_key: String) -> Self {
        Self {
            provider,
            cursor: 0,
            account_id: String::new(),
            secret: Zeroizing::new(String::new()),
            model_key,
            permission: 0,
        }
    }

    pub fn fields(&self) -> &'static [Field] {
        if self.provider.qr_login {
            &QR_FIELDS
        } else {
            &SECRET_FIELDS
        }
    }

    pub fn field(&self) -> Field {
        self.fields()
            .get(self.cursor)
            .copied()
            .unwrap_or(Field::Submit)
    }

    fn input(&mut self) -> Option<&mut String> {
        match self.field() {
            Field::AccountId => Some(&mut self.account_id),
            Field::Secret => Some(&mut *self.secret),
            Field::ModelKey => Some(&mut self.model_key),
            Field::Permission | Field::Submit => None,
        }
    }

    pub fn permission(&self) -> &'static str {
        PERMISSIONS[self.permission.min(PERMISSIONS.len() - 1)]
    }

    /// 能交了没有：扫码要模型；填凭据要账号 id 和凭据（模型可空）。
    pub fn ready(&self) -> bool {
        if self.provider.qr_login {
            !self.model_key.trim().is_empty()
        } else {
            !self.account_id.trim().is_empty() && !self.secret.is_empty()
        }
    }
}

pub enum Stage {
    Provider { cursor: usize },
    Form(Form),
    Scan(Scan),
}

/// 按键的结果，由 `App` 去调宿主。
pub enum WizardAction {
    Stay,
    /// 关掉向导（扫码中就让宿主作废这次扫码）。
    Close,
    Create {
        provider: String,
        account_id: String,
        secret: Zeroizing<String>,
        model_key: String,
        permission: &'static str,
    },
    StartQr {
        provider: String,
        account_id: Option<String>,
        model_key: Option<String>,
        permission: &'static str,
    },
    /// 带验证码再轮询。
    VerifyCode(String),
    /// 换了号也照换。
    ConfirmIdentity,
}

pub struct Wizard {
    pub providers: Vec<Provider>,
    pub stage: Stage,
    /// 默认模型（当前对话的模型）。
    pub model_key: String,
    pub error: Option<String>,
}

impl Wizard {
    pub fn new(providers: Vec<Provider>, model_key: String) -> Self {
        Self {
            providers,
            stage: Stage::Provider { cursor: 0 },
            model_key,
            error: None,
        }
    }

    pub fn scan(&self) -> Option<&Scan> {
        match &self.stage {
            Stage::Scan(scan) => Some(scan),
            _ => None,
        }
    }

    pub fn scan_mut(&mut self) -> Option<&mut Scan> {
        match &mut self.stage {
            Stage::Scan(scan) => Some(scan),
            _ => None,
        }
    }

    pub fn paste(&mut self, pasted: &str) {
        let target = match &mut self.stage {
            Stage::Form(form) => form.input(),
            Stage::Scan(scan) => scan.verify.as_mut(),
            Stage::Provider { .. } => None,
        };
        if let Some(input) = target {
            input.extend(visible(pasted.trim()));
        }
    }

    pub fn key(&mut self, key: KeyEvent) -> WizardAction {
        match &mut self.stage {
            Stage::Provider { cursor } => match key.code {
                KeyCode::Esc => WizardAction::Close,
                KeyCode::Up | KeyCode::Down => {
                    step(cursor, key.code, self.providers.len());
                    WizardAction::Stay
                }
                KeyCode::Enter => {
                    if let Some(provider) = self.providers.get(*cursor).cloned() {
                        self.stage = Stage::Form(Form::new(provider, self.model_key.clone()));
                    }
                    WizardAction::Stay
                }
                _ => WizardAction::Stay,
            },
            Stage::Form(form) => {
                if key.code == KeyCode::Esc {
                    self.stage = Stage::Provider { cursor: 0 };
                    self.error = None;
                    return WizardAction::Stay;
                }
                form_key(form, key)
            }
            Stage::Scan(scan) => scan_key(scan, key),
        }
    }
}

fn form_key(form: &mut Form, key: KeyEvent) -> WizardAction {
    let fields = form.fields().len();
    match (form.field(), key.code) {
        (_, KeyCode::Up | KeyCode::Down) => step(&mut form.cursor, key.code, fields),
        (_, KeyCode::Tab) => form.cursor = (form.cursor + 1) % fields,
        (Field::Permission, KeyCode::Left) => form.permission = form.permission.saturating_sub(1),
        (Field::Permission, KeyCode::Right | KeyCode::Char(' ')) => {
            form.permission = (form.permission + 1) % PERMISSIONS.len();
        }
        (Field::Submit, KeyCode::Enter) if form.ready() => return submit(form),
        (Field::Submit, _) => {}
        (_, KeyCode::Enter) => step(&mut form.cursor, KeyCode::Down, fields),
        _ => {
            if let Some(input) = form.input() {
                edit(input, &key);
            }
        }
    }
    WizardAction::Stay
}

fn submit(form: &mut Form) -> WizardAction {
    let provider = form.provider.slug.clone();
    let permission = form.permission();
    if form.provider.qr_login {
        return WizardAction::StartQr {
            provider,
            account_id: None,
            model_key: Some(form.model_key.trim().to_owned()),
            permission,
        };
    }
    WizardAction::Create {
        provider,
        account_id: form.account_id.trim().to_owned(),
        secret: Zeroizing::new(std::mem::take(&mut *form.secret)),
        model_key: form.model_key.trim().to_owned(),
        permission,
    }
}

fn scan_key(scan: &mut Scan, key: KeyEvent) -> WizardAction {
    if key.code == KeyCode::Esc {
        return WizardAction::Close;
    }
    if scan.identity_changed {
        return match key.code {
            KeyCode::Enter | KeyCode::Char('y' | 'Y') => WizardAction::ConfirmIdentity,
            _ => WizardAction::Stay,
        };
    }
    if let Some(input) = &mut scan.verify {
        if key.code == KeyCode::Enter && !input.trim().is_empty() {
            let code = input.trim().to_owned();
            scan.verify = None;
            return WizardAction::VerifyCode(code);
        }
        edit(input, &key);
        return WizardAction::Stay;
    }
    // 轮询停下了（过期、被拦、出错）才能重来；还在路上时按 r 会和那轮抢会话。
    if scan.poll.is_none() && matches!(key.code, KeyCode::Char('r' | 'R')) {
        return WizardAction::StartQr {
            provider: scan.provider.clone(),
            account_id: scan.account_id.clone(),
            model_key: scan.model_key.clone(),
            permission: scan.permission,
        };
    }
    WizardAction::Stay
}
