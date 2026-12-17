//! `/ssh …`（C9-remote）：SSH 主机增删改、测试连接、信任指纹、浏览远端目录。
//!
//! 凭据（密码或私钥口令）不进命令行：要用时弹掩码框（[`super::secret`]），脚本可以改用
//! `--secret-env 变量名` 从本进程的环境变量读；都只交给宿主写进系统凭据管理器。
//! 指纹变了一律不替换（宿主判）：这里只把新旧情况说清楚。

use serde_json::{json, Map, Value};

use super::args::{
    quoted, text, Opts, FLAG_CONFIRM, FLAG_KEY, FLAG_NAME, FLAG_PASSPHRASE, FLAG_PASSWORD,
    FLAG_TARGET,
};
use super::secret::{from_env, put_secret, SecretKind, SecretPrompt};
use super::{view, SSH_COMMAND};
use crate::app::App;
use crate::msg::RemoteError;
use crate::protocol::projects::{auth, codes, fields, methods, params, status, SSH_DEFAULT_PORT};

/// `/ssh` 的子命令。
const SUB_LIST: &str = "list";
const SUB_ADD: &str = "add";
const SUB_EDIT: &str = "edit";
const SUB_DELETE: &str = "delete";
const SUB_TEST: &str = "test";
const SUB_TRUST: &str = "trust";
const SUB_LS: &str = "ls";
/// `user@host[:port]` 里的两个分隔符。
const USER_SEPARATOR: char = '@';
const PORT_SEPARATOR: char = ':';
/// 主机项与 upsert 参数共用的字段名。
const FIELD_HOST: &str = "host";
const FIELD_PORT: &str = "port";
const FIELD_USERNAME: &str = "username";
const FIELD_AUTH_METHOD: &str = "auth_method";
const FIELD_KEY_PATH: &str = "private_key_path";
const FIELD_SECRET: &str = "secret";
const FIELD_MESSAGE: &str = "message";

/// 拆 `user@host[:port]`；端口不写或不是数字时用默认端口、整段当主机。
pub(super) fn parse_target(target: &str) -> Option<(String, String, u16)> {
    let (user, rest) = target.split_once(USER_SEPARATOR)?;
    if user.is_empty() || rest.is_empty() {
        return None;
    }
    let (host, port) = match rest.rsplit_once(PORT_SEPARATOR) {
        Some((host, port)) if !host.is_empty() => match port.parse::<u16>() {
            Ok(port) => (host, port),
            Err(_) => (rest, SSH_DEFAULT_PORT),
        },
        _ => (rest, SSH_DEFAULT_PORT),
    };
    Some((user.to_owned(), host.to_owned(), port))
}

/// 要不要弹掩码框、输什么：用密码时新建一定弹、修改只在带 `--password` 时弹（只改名字不打扰）；
/// 用密钥时带 `--passphrase` 才弹。
pub(super) fn prompt_kind(
    request: &Map<String, Value>,
    opts: &Opts,
    is_new: bool,
) -> Option<SecretKind> {
    let method = request.get(FIELD_AUTH_METHOD).and_then(Value::as_str);
    match method {
        Some(auth::KEY) => opts
            .has(FLAG_PASSPHRASE)
            .then_some(SecretKind::SshPassphrase),
        _ => (is_new || opts.has(FLAG_PASSWORD)).then_some(SecretKind::SshPassword),
    }
}

/// 在已有主机项（新建时空对象）上套用命令里给的项，拼成 upsert 参数；缺必填项时 `None`。
pub(super) fn host_request(
    base: &Value,
    opts: &Opts,
    name: Option<&str>,
    target: Option<&str>,
) -> Option<Map<String, Value>> {
    let mut request = Map::new();
    for key in [
        params::ID,
        params::NAME,
        FIELD_HOST,
        FIELD_PORT,
        FIELD_USERNAME,
        FIELD_AUTH_METHOD,
        FIELD_KEY_PATH,
    ] {
        if let Some(value) = base.get(key).filter(|v| !v.is_null()) {
            request.insert(key.to_owned(), value.clone());
        }
    }
    if let Some(name) = name {
        request.insert(params::NAME.to_owned(), Value::from(name));
    }
    if let Some(target) = target {
        let (user, host, port) = parse_target(target)?;
        request.insert(FIELD_USERNAME.to_owned(), Value::from(user));
        request.insert(FIELD_HOST.to_owned(), Value::from(host));
        request.insert(FIELD_PORT.to_owned(), Value::from(port));
    }
    if let Some(key) = opts.value(FLAG_KEY) {
        request.insert(FIELD_AUTH_METHOD.to_owned(), Value::from(auth::KEY));
        request.insert(FIELD_KEY_PATH.to_owned(), Value::from(key));
    } else if opts.has(FLAG_PASSWORD) || !request.contains_key(FIELD_AUTH_METHOD) {
        request.insert(FIELD_AUTH_METHOD.to_owned(), Value::from(auth::PASSWORD));
        request.remove(FIELD_KEY_PATH);
    }
    let complete = [params::NAME, FIELD_HOST, FIELD_USERNAME]
        .iter()
        .all(|key| {
            request
                .get(*key)
                .and_then(Value::as_str)
                .is_some_and(|v| !v.is_empty())
        });
    complete.then_some(request)
}

impl App {
    pub(super) fn ssh_command(&mut self, opts: &Opts) {
        match opts.word(0).unwrap_or(SUB_LIST) {
            SUB_LIST => self.list_hosts(),
            SUB_ADD => self.save_host(opts, None),
            SUB_EDIT => match opts.word(1).and_then(|token| self.host_ref(token)) {
                Some(host) => self.save_host(opts, Some(host)),
                None if opts.word(1).is_none() => self.flash(t!("tui:projects.usage.sshEdit")),
                None => {}
            },
            SUB_DELETE => self.delete_host(opts),
            SUB_TEST => self.test_host(opts),
            SUB_TRUST => self.trust_host(opts),
            SUB_LS => self.list_remote_dir(opts),
            _ => self.flash(t!("tui:projects.usage.ssh")),
        }
    }

    fn list_hosts(&mut self) {
        let Some(hosts) = self.host_rows() else {
            return;
        };
        let lines = view::host_lines(self.theme, &hosts);
        self.push_lines(lines);
    }

    /// `add <名字> <user@host[:port]> …` 或 `edit <主机> [--name] [--target] …`；`--key 路径` 用密钥，`--password` 改回密码。
    /// 要凭据时（见 [`prompt_kind`]）弹掩码框，交完再保存；给了 `--secret-env` 就直接保存。
    fn save_host(&mut self, opts: &Opts, existing: Option<Value>) {
        let (base, name, target, usage) = match &existing {
            Some(host) => (
                host.clone(),
                opts.value(FLAG_NAME),
                opts.value(FLAG_TARGET),
                "tui:projects.usage.sshEdit",
            ),
            None => (
                json!({}),
                opts.word(1),
                opts.word(2),
                "tui:projects.usage.sshAdd",
            ),
        };
        let Some(mut request) = host_request(&base, opts, name, target) else {
            return self.flash(crate::i18n::t(usage));
        };
        match from_env(opts) {
            Ok(Some(mut secret)) => put_secret(&mut request, FIELD_SECRET, &mut secret),
            Ok(None) => {
                if let Some(kind) = prompt_kind(&request, opts, existing.is_none()) {
                    let label = request.get(params::NAME).and_then(Value::as_str);
                    let label = label.unwrap_or_default().to_owned();
                    let method = methods::REMOTE_HOSTS_UPSERT;
                    let prompt = SecretPrompt::new(kind, label, method, request, FIELD_SECRET);
                    return self.ask_secret(prompt);
                }
            }
            Err(name) => return self.flash(t!("tui:projects.secretEnvMissing", name = name)),
        }
        let result = self.call(methods::REMOTE_HOSTS_UPSERT, Value::Object(request));
        self.host_saved(result);
    }

    /// 保存主机的应答（直接保存和掩码框交完共用）。
    pub(super) fn host_saved(&mut self, result: Result<Value, RemoteError>) {
        match result {
            Ok(saved) => {
                self.notice(t!(
                    "tui:projects.ssh.saved",
                    name = text(&saved, params::NAME)
                ));
                let token = quoted(text(&saved, params::NAME));
                self.notice(t!(
                    "tui:projects.ssh.testHint",
                    command = format!("/{SSH_COMMAND} {SUB_TEST} {token}")
                ));
            }
            Err(error) => self.fail(&error),
        }
    }

    fn second_host(&mut self, opts: &Opts, usage: &str) -> Option<Value> {
        let Some(token) = opts.word(1) else {
            self.flash(crate::i18n::t(usage));
            return None;
        };
        self.host_ref(token)
    }

    fn delete_host(&mut self, opts: &Opts) {
        let Some(host) = self.second_host(opts, "tui:projects.usage.sshDelete") else {
            return;
        };
        let mut params = json!({ (params::ID): text(&host, params::ID) });
        if opts.has(FLAG_CONFIRM) {
            params[params::CONFIRM] = Value::Bool(true);
        }
        match self.call(methods::REMOTE_HOSTS_DELETE, params) {
            Ok(_) => self.notice(t!(
                "tui:projects.ssh.deleted",
                name = text(&host, params::NAME)
            )),
            Err(error) => {
                let again = format!(
                    "/{SSH_COMMAND} {SUB_DELETE} {} {FLAG_CONFIRM}",
                    quoted(opts.word(1).unwrap_or_default())
                );
                self.ask_confirm(&error, &again);
            }
        }
    }

    fn test_host(&mut self, opts: &Opts) {
        let Some(host) = self.second_host(opts, "tui:projects.usage.sshTest") else {
            return;
        };
        let token = opts.word(1).unwrap_or_default();
        match self.call(
            methods::REMOTE_HOSTS_TEST,
            json!({ (params::ID): text(&host, params::ID) }),
        ) {
            Ok(result) => self.show_test(token, &result),
            Err(error) => self.fail(&error),
        }
    }

    /// 测试结果：通了、首次连接（给指纹和信任命令）、指纹变了（阻断，不给替换的路）。
    fn show_test(&mut self, token: &str, result: &Value) {
        let fingerprint = text(result, fields::FINGERPRINT);
        let key_type = text(result, fields::KEY_TYPE);
        match text(result, fields::STATUS) {
            status::OK => self.notice(t!("tui:projects.ssh.ok")),
            status::UNKNOWN_HOST => self.offer_trust(token, fingerprint, key_type),
            status::HOST_KEY_MISMATCH => self.warn(t!(
                "tui:projects.ssh.keyMismatch",
                fingerprint = fingerprint
            )),
            other => self.notice(match text(result, FIELD_MESSAGE) {
                "" => other.to_owned(),
                message => message.to_owned(),
            }),
        }
    }

    fn offer_trust(&mut self, token: &str, fingerprint: &str, key_type: &str) {
        self.warn(t!(
            "tui:projects.ssh.unknownHost",
            fingerprint = fingerprint,
            key_type = key_type
        ));
        let again = format!("/{SSH_COMMAND} {SUB_TRUST} {} {fingerprint}", quoted(token));
        self.notice(t!("tui:projects.ssh.trustHint", command = again));
    }

    /// `trust <主机> <指纹>`：只在首次连接、指纹与看过的一致时写入（宿主再测一次）。
    fn trust_host(&mut self, opts: &Opts) {
        let (Some(token), Some(fingerprint)) = (opts.word(1), opts.word(2)) else {
            return self.flash(t!("tui:projects.usage.sshTrust"));
        };
        let Some(host) = self.host_ref(token) else {
            return;
        };
        let params =
            json!({ (params::ID): text(&host, params::ID), (params::FINGERPRINT): fingerprint });
        match self.call(methods::REMOTE_HOSTS_TRUST, params) {
            Ok(result) if text(&result, fields::STATUS) == status::TRUSTED => {
                self.notice(t!("tui:projects.ssh.trusted"));
            }
            Ok(_) => self.notice(t!("tui:projects.ssh.ok")),
            Err(error) => self.trust_failed(token, &error),
        }
    }

    fn trust_failed(&mut self, token: &str, error: &RemoteError) {
        let fingerprint = text(&error.extra, fields::FINGERPRINT);
        let key_type = text(&error.extra, fields::KEY_TYPE);
        match error.code.as_str() {
            codes::REMOTE_FINGERPRINT_STALE => {
                self.fail(error);
                self.offer_trust(token, fingerprint, key_type);
            }
            codes::SSH_HOST_KEY_MISMATCH => self.warn(t!(
                "tui:projects.ssh.keyMismatch",
                fingerprint = fingerprint
            )),
            _ => self.fail(error),
        }
    }

    /// `ls <主机> [目录]`：不写目录从远端根开始（同图形版）。
    fn list_remote_dir(&mut self, opts: &Opts) {
        let Some(host) = self.second_host(opts, "tui:projects.usage.sshLs") else {
            return;
        };
        let mut params = json!({ (params::PROFILE_ID): text(&host, params::ID) });
        if let Some(path) = opts.word(2) {
            params[params::PATH] = Value::from(path);
        }
        match self.call(methods::REMOTE_DIR_LIST, params) {
            Ok(reply) => {
                let lines = view::dir_lines(self.theme, &reply);
                self.push_lines(lines);
            }
            Err(error) => self.fail(&error),
        }
    }
}
