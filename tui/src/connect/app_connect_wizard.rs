//! 新建账号向导的动作：填凭据建号、取码、异步轮询、扫码确认后建号或在已有账号上换凭据、作废扫码。
//!
//! 轮询一次只有一轮在路上（[`Scan::poll`] 记请求号），回包由主循环经 [`App::connect_owns`]
//! 认领后交给 [`App::connect_reply`]。向导收起后迟到的回包没人认，按无主回包丢掉。

use serde_json::{json, Value};

use super::{CREATED, NOT_CONNECTED, QR_FAILED, REAUTHED};
use crate::app::{App, Overlay};
use crate::connect::app_plugins::UNSUPPORTED;
use crate::connect::center::Center;
use crate::connect::channels::{Channels, Provider};
use crate::connect::scan::{parse_modules, PollStep, Scan};
use crate::connect::wizard::{Form, Stage, Wizard, WizardAction};
use crate::connect::{text, ConnectOverlay};
use crate::i18n::t;
use crate::msg::RemoteError;
use crate::protocol::connect::{caps, codes, methods, params};

impl App {
    /// 这个回包是不是向导那轮在路上的扫码轮询。
    pub(crate) fn connect_owns(&self, id: u64) -> bool {
        let Some(Overlay::Connect(panel)) = &self.overlay else {
            return false;
        };
        match &**panel {
            ConnectOverlay::Center(center) => {
                let scan = center.wizard.as_ref().and_then(Wizard::scan);
                scan.and_then(|scan| scan.poll) == Some(id)
            }
            ConnectOverlay::Plugins(_) | ConnectOverlay::Install(_) => false,
        }
    }

    /// 扫码轮询的回包（[`App::connect_owns`] 认领过的）。
    pub(crate) fn connect_reply(&mut self, result: Result<Value, RemoteError>) {
        let mut center = match self.overlay.take() {
            Some(Overlay::Connect(panel)) => match *panel {
                ConnectOverlay::Center(center) => center,
                other => return self.set_connect(other),
            },
            other => {
                self.overlay = other;
                return;
            }
        };
        if let Some(mut wizard) = center.wizard.take() {
            if !self.poll_reply(&mut center, &mut wizard, result) {
                center.wizard = Some(wizard);
            }
        }
        self.set_connect(ConnectOverlay::Center(center));
    }

    /// 一轮轮询回来：接着发、停下等用户，或扫码确认了去建号 / 换凭据。返回 true 表示向导做完了。
    fn poll_reply(
        &mut self,
        center: &mut Center,
        wizard: &mut Wizard,
        result: Result<Value, RemoteError>,
    ) -> bool {
        let Some(scan) = wizard.scan_mut() else {
            return false;
        };
        let state = match result {
            Ok(v) => text(&v, params::STATE),
            Err(error) => {
                scan.poll = None;
                wizard.error = Some(error.to_string());
                return false;
            }
        };
        match scan.apply_poll(&state) {
            PollStep::Again => {
                self.send_poll(wizard, None);
                false
            }
            PollStep::Wait => false,
            PollStep::Finish => self.finish_scan(center, wizard, false),
        }
    }

    /// 向导按键的结果（向导还在 `center.wizard` 里；做完或关掉就不放回）。
    pub(super) fn wizard_action(&mut self, center: &mut Center, action: WizardAction) {
        let Some(mut wizard) = center.wizard.take() else {
            return;
        };
        let done = match action {
            WizardAction::Stay => false,
            WizardAction::Close => {
                self.cancel_scan(&wizard);
                true
            }
            WizardAction::Create {
                provider,
                account_id,
                secret,
                model_key,
                permission,
            } => {
                // `Value` 里的凭据副本由 `Bridge::request` 写完清零（敏感方法表）。
                let mut body = json!({
                    params::PROVIDER: provider,
                    params::ACCOUNT_ID: account_id,
                    params::SECRET: secret.as_str(),
                    params::PERMISSION: permission,
                });
                if !model_key.is_empty() {
                    body[params::MODEL_KEY] = Value::String(model_key);
                }
                match self.call(methods::CHANNEL_ACCOUNT_CREATE, body) {
                    Ok(v) => {
                        center.set_channels(Channels::parse(&v));
                        self.flash(t(CREATED));
                        true
                    }
                    Err(error) => {
                        wizard.error = Some(error.to_string());
                        false
                    }
                }
            }
            WizardAction::StartQr {
                provider,
                account_id,
                model_key,
                permission,
            } => {
                self.start_qr(&mut wizard, provider, account_id, model_key, permission);
                false
            }
            WizardAction::VerifyCode(code) => {
                self.send_poll(&mut wizard, Some(&code));
                false
            }
            WizardAction::ConfirmIdentity => self.finish_scan(center, &mut wizard, true),
        };
        if !done {
            center.wizard = Some(wizard);
        }
    }

    /// 取码并发第一轮轮询；失败把原因记在 `wizard.error`。新建时宿主说这个渠道不能扫码，
    /// 就退回填凭据的表单（已有账号上的重新扫码只提示）。
    pub(super) fn start_qr(
        &mut self,
        wizard: &mut Wizard,
        provider: String,
        account_id: Option<String>,
        model_key: Option<String>,
        permission: &'static str,
    ) {
        if !self.host.lists(caps::CHANNEL_LOGIN) {
            wizard.error = Some(t(UNSUPPORTED));
            return;
        }
        let mut body = json!({ params::PROVIDER: provider.as_str() });
        if let Some(id) = &account_id {
            body[params::ACCOUNT_ID] = Value::String(id.clone());
        }
        let started = match self.call(methods::CHANNEL_LOGIN_START, body) {
            Ok(v) => v,
            Err(error)
                if error.code == codes::CHANNEL_LOGIN_UNSUPPORTED && account_id.is_none() =>
            {
                let provider = Provider {
                    slug: provider,
                    qr_login: false,
                };
                let model = model_key.unwrap_or_else(|| wizard.model_key.clone());
                wizard.stage = Stage::Form(Form::new(provider, model));
                wizard.error = Some(error.to_string());
                return;
            }
            Err(error) => {
                wizard.error = Some(error.to_string());
                return;
            }
        };
        let session_id = text(&started, params::SESSION_ID);
        let modules = started.get(params::QR_MODULES).and_then(parse_modules);
        let (Some(modules), false) = (modules, session_id.is_empty()) else {
            wizard.error = Some(t(QR_FAILED));
            return;
        };
        let mut scan = Scan::new(provider, session_id, modules);
        scan.account_id = account_id;
        scan.model_key = model_key;
        scan.permission = permission;
        wizard.error = None;
        wizard.stage = Stage::Scan(scan);
        self.send_poll(wizard, None);
    }

    /// 异步发一轮轮询（带验证码时是输完验证码那轮），记下请求号。
    fn send_poll(&mut self, wizard: &mut Wizard, verify_code: Option<&str>) {
        let Some(scan) = wizard.scan_mut() else {
            return;
        };
        let mut body = json!({ params::SESSION_ID: scan.session_id });
        if let Some(code) = verify_code {
            body[params::VERIFY_CODE] = Value::String(code.to_owned());
        }
        let disconnected = self.disconnected;
        let sent = self
            .bridge
            .as_mut()
            .filter(|_| !disconnected)
            .map(|bridge| bridge.request(methods::CHANNEL_LOGIN_POLL, body));
        match sent {
            Some(Ok(id)) => scan.poll = Some(id),
            Some(Err(message)) => wizard.error = Some(message),
            None => wizard.error = Some(t(NOT_CONNECTED)),
        }
    }

    /// 扫码确认后：新建账号，或在已有账号上换凭据（换了号先问，`confirm` 为真时照换）。
    /// 返回 true 表示做完了。
    fn finish_scan(&mut self, center: &mut Center, wizard: &mut Wizard, confirm: bool) -> bool {
        let Some(scan) = wizard.scan_mut() else {
            return false;
        };
        let mut body = json!({ params::SESSION_ID: scan.session_id });
        let reauth = match &scan.account_id {
            Some(id) => {
                body[params::ACCOUNT_ID] = Value::String(id.clone());
                body[params::CONFIRM_IDENTITY_CHANGE] = Value::Bool(confirm);
                true
            }
            None => {
                let model_key = scan.model_key.as_deref().unwrap_or_default();
                body[params::MODEL_KEY] = Value::String(model_key.to_owned());
                body[params::PERMISSION] = Value::String(scan.permission.to_owned());
                false
            }
        };
        match self.call(methods::CHANNEL_LOGIN_FINISH, body) {
            Ok(v) => {
                center.set_channels(Channels::parse(&v));
                self.flash(t(if reauth { REAUTHED } else { CREATED }));
                true
            }
            Err(error) if codes::is_reauth_identity_changed(&error.code) && !confirm => {
                scan.identity_changed = true;
                false
            }
            Err(error) => {
                scan.identity_changed = false;
                wizard.error = Some(error.to_string());
                false
            }
        }
    }

    /// 让宿主作废这次扫码：异步发、不等回包（回包没人认，按无主回包丢掉）；没连上就算了，
    /// 宿主那次扫码到点自己作废。
    pub(super) fn cancel_scan(&mut self, wizard: &Wizard) {
        let Some(scan) = wizard.scan() else {
            return;
        };
        let disconnected = self.disconnected;
        if let Some(bridge) = self.bridge.as_mut().filter(|_| !disconnected) {
            let body = json!({ params::SESSION_ID: scan.session_id });
            // 发不出去（桥刚断）也没有别的办法，宿主到点会作废。
            let _ = bridge.request(methods::CHANNEL_LOGIN_CANCEL, body);
        }
    }
}
