//! `/im …`：远端控制一级页的卡片动作（支 9a，能力 `channel.control`）——总开关、改账号设置、更新凭据、
//! 重载连接器、诊断信息。账号的新建、启停、删除、扫码和待批准会话仍在 `/connect channels`。
//!
//! 凭据不进命令行：弹掩码框输（[`super::secret`]），脚本可以改用 `--secret-env 变量名` 从本进程的环境变量读；
//! `--clear` 清掉。

use serde_json::{json, Map, Value};

use super::args::{
    text, Opts, FLAG_APPROVAL, FLAG_CLEAR, FLAG_CONFIRM, FLAG_FILES, FLAG_MODEL, FLAG_PERMISSION,
    FLAG_PROVIDER, FLAG_PROXY,
};
use super::secret::{from_env, put_secret, SecretKind, SecretPrompt};
use super::{view, IM_COMMAND};
use crate::app::App;
use crate::msg::RemoteError;
use crate::protocol::connect::{control, params, PERMISSIONS};

/// `/im` 的子命令。
const SUB_ON: &str = "on";
const SUB_OFF: &str = "off";
const SUB_RESTART: &str = "restart";
const SUB_DIAG: &str = "diag";
const SUB_SET: &str = "set";
const SUB_SECRET: &str = "secret";
/// 要二次确认的权限档（最高一档）。
const FULL_PERMISSION: &str = PERMISSIONS[PERMISSIONS.len() - 1];

/// 可清空的字符串项：给了空串就发 `null`（宿主当清掉）。
fn clearable(value: &str) -> Value {
    match value {
        "" => Value::Null,
        set => Value::from(set),
    }
}

/// `set <账号> …` 的参数；有不认识的取值时 `Err(选项名)`。只带给了的项。
pub(super) fn update_params(opts: &Opts) -> Result<Map<String, Value>, &'static str> {
    let mut patch = Map::new();
    if let Some(model) = opts
        .value(FLAG_MODEL)
        .or(opts.has(FLAG_MODEL).then_some(""))
    {
        patch.insert(params::MODEL_KEY.to_owned(), clearable(model));
    }
    if let Some(proxy) = opts
        .value(FLAG_PROXY)
        .or(opts.has(FLAG_PROXY).then_some(""))
    {
        patch.insert(control::PROXY_URL.to_owned(), clearable(proxy));
    }
    if opts.has(FLAG_PERMISSION) {
        let permission = opts
            .value(FLAG_PERMISSION)
            .filter(|p| PERMISSIONS.contains(p))
            .ok_or(FLAG_PERMISSION)?;
        patch.insert(params::PERMISSION.to_owned(), Value::from(permission));
    }
    if let Some(files) = opts.switch(FLAG_FILES).map_err(|()| FLAG_FILES)? {
        patch.insert(control::ALLOW_SEND_FILES.to_owned(), Value::Bool(files));
    }
    if opts.has(FLAG_APPROVAL) {
        let approval = opts
            .value(FLAG_APPROVAL)
            .filter(|a| control::APPROVALS.contains(a))
            .ok_or(FLAG_APPROVAL)?;
        patch.insert(control::PEER_APPROVAL.to_owned(), Value::from(approval));
    }
    if let Some(provider) = opts.value(FLAG_PROVIDER) {
        patch.insert(params::PROVIDER.to_owned(), Value::from(provider));
    }
    if opts.has(FLAG_CONFIRM) {
        patch.insert(params::CONFIRM.to_owned(), Value::Bool(true));
    }
    Ok(patch)
}

impl App {
    pub(super) fn im_command(&mut self, opts: &Opts) {
        match opts.word(0) {
            Some(SUB_ON) => self.im_master(true, opts),
            Some(SUB_OFF) => self.im_master(false, opts),
            Some(SUB_RESTART) => match self.call(control::CONNECTOR_RESTART, json!({})) {
                Ok(_) => self.notice(t!("tui:projects.im.restarted")),
                Err(error) => self.fail(&error),
            },
            Some(SUB_DIAG) => match self.call(control::DIAGNOSTICS, json!({})) {
                Ok(reply) => {
                    let lines = view::text_lines(self.theme, text(&reply, control::FIELD_TEXT));
                    self.push_lines(lines);
                }
                Err(error) => self.fail(&error),
            },
            Some(SUB_SET) => self.im_update(opts),
            Some(SUB_SECRET) => self.im_secret(opts),
            _ => self.flash(t!("tui:projects.usage.im")),
        }
    }

    /// `on` / `off [--confirm]`：关掉会让所有已启用账号停收消息，要再确认一次。
    fn im_master(&mut self, enabled: bool, opts: &Opts) {
        let mut params = json!({ (params::ENABLED): enabled });
        if opts.has(FLAG_CONFIRM) {
            params[params::CONFIRM] = Value::Bool(true);
        }
        match self.call(control::MASTER_SET, params) {
            Ok(_) if enabled => self.notice(t!("tui:projects.im.on")),
            Ok(_) => self.notice(t!("tui:projects.im.off")),
            Err(error) if error.code == crate::protocol::projects::codes::CONFIRM_REQUIRED => {
                let count = error.extra[control::FIELD_ENABLED_ACCOUNTS]
                    .as_u64()
                    .unwrap_or(0);
                self.warn(t!("tui:projects.im.offConfirm", count = count));
                let again = format!("/{IM_COMMAND} {SUB_OFF} {FLAG_CONFIRM}");
                self.notice(t!("tui:projects.confirmHint", command = again));
            }
            Err(error) => self.fail(&error),
        }
    }

    /// `set <账号> [--model] [--permission] [--files on|off] [--approval auto|manual] [--proxy] [--provider] [--confirm]`。
    fn im_update(&mut self, opts: &Opts) {
        let Some(account) = opts.word(1) else {
            return self.flash(t!("tui:projects.usage.imSet"));
        };
        let mut patch = match update_params(opts) {
            Ok(patch) => patch,
            Err(flag) => return self.flash(t!("tui:projects.im.badValue", flag = flag)),
        };
        patch.insert(params::ACCOUNT_ID.to_owned(), Value::from(account));
        match self.call(control::ACCOUNT_UPDATE, Value::Object(patch)) {
            Ok(_) => self.notice(t!("tui:projects.im.updated", account = account)),
            Err(error) if error.code == crate::protocol::projects::codes::CONFIRM_REQUIRED => {
                self.warn(t!(
                    "tui:projects.im.fullConfirm",
                    permission = FULL_PERMISSION
                ));
                self.notice(t!(
                    "tui:projects.confirmHint",
                    command = format!("/{IM_COMMAND} {} {FLAG_CONFIRM}", opts.raw)
                ));
            }
            Err(error) => self.fail(&error),
        }
    }

    /// `secret <账号> [--provider] [--secret-env 变量名 | --clear]`：不带后两个选项就弹掩码框。
    /// 只进系统凭据管理器，重启连接器后生效。
    fn im_secret(&mut self, opts: &Opts) {
        let Some(account) = opts.word(1) else {
            return self.flash(t!("tui:projects.usage.imSecret"));
        };
        let secret = if opts.has(FLAG_CLEAR) {
            Some(zeroize::Zeroizing::new(String::new()))
        } else {
            match from_env(opts) {
                Ok(secret) => secret,
                Err(name) => return self.flash(t!("tui:projects.secretEnvMissing", name = name)),
            }
        };
        let mut request = Map::new();
        request.insert(params::ACCOUNT_ID.to_owned(), Value::from(account));
        if let Some(provider) = opts.value(FLAG_PROVIDER) {
            request.insert(params::PROVIDER.to_owned(), Value::from(provider));
        }
        let method = control::ACCOUNT_SET_SECRET;
        let Some(mut secret) = secret else {
            let label = account.to_owned();
            let prompt = SecretPrompt::new(
                SecretKind::ImAccount,
                label,
                method,
                request,
                params::SECRET,
            );
            return self.ask_secret(prompt);
        };
        put_secret(&mut request, params::SECRET, &mut secret);
        let result = self.call(method, Value::Object(request));
        self.im_secret_saved(account, result);
    }

    /// 设凭据的应答（直接设和掩码框交完共用）。
    pub(super) fn im_secret_saved(&mut self, account: &str, result: Result<Value, RemoteError>) {
        match result {
            Ok(_) => self.notice(t!("tui:projects.im.secretSaved", account = account)),
            Err(error) => self.fail(&error),
        }
    }
}
