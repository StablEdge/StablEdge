//! 纯终端支6b：回调方式、CLI 终端类登录在终端前台跑（C6、C10）的线上常量与应答解析。
//! 与宿主 `tui_bridge` 对齐（宿主侧由支6a 做），改名两边一起改。
//!
//! 约定（客户端假设，宿主照此实现）：
//! - `*.oauth.begin` 应答带 `callback_kind`（`loopback` / `custom_scheme` / `https_relay`，取插件清单的 `callback_mode`），没带按 `loopback`。
//! - `cli.login.start` 的 Terminal 类应答 `run_yourself` 里多一个 `exec`：
//!   `{program（绝对路径）, args, env_remove, env: {PATH}, cwd}`，同宿主 `cli/catalog/exec.rs::apply_env`。
//! - `cli.login.recheck {entry_id}` → `{logged_in, account?}`：用户在前台跑完登录命令后复查。
//! - 能在终端前台跑要宿主明确列出 [`caps::CLI_LOGIN_RUN_HERE`]（见 `HostInfo::lists`）。

use serde_json::Value;

pub mod methods {
    /// 前台跑完登录命令后复查登录态。
    pub const CLI_LOGIN_RECHECK: &str = "cli.login.recheck";
}

pub mod caps {
    /// 宿主给 `run_yourself.exec`、有 `cli.login.recheck`：终端可以在前台替用户跑登录命令。
    pub const CLI_LOGIN_RUN_HERE: &str = "cli.login.run_here";
}

pub mod codes {
    /// 宿主收不到这类回调（中转流程的 `complete_manual` 也回它）：留在浮层里显示宿主的文案，
    /// 用户还可以等浏览器那头自己回来，或 Esc 取消。勘误 §B#1：这个码保留。
    pub const OAUTH_CALLBACK_UNSUPPORTED: &str = "TUI_BRIDGE_OAUTH_CALLBACK_UNSUPPORTED";
}
// `cli.login.recheck` 的 `TUI_BRIDGE_CLI_LOGIN_NOT_TERMINAL` 不特别处理：照常把宿主文案显示在浮层里。

pub mod fields {
    pub const CALLBACK_KIND: &str = "callback_kind";
    pub const RUN_YOURSELF: &str = "run_yourself";
    pub const EXEC: &str = "exec";
    pub const PROGRAM: &str = "program";
    pub const ARGS: &str = "args";
    pub const ENV_REMOVE: &str = "env_remove";
    pub const ENV: &str = "env";
    pub const CWD: &str = "cwd";
    pub const ENTRY_ID: &str = "entry_id";
    pub const LOGGED_IN: &str = "logged_in";
    pub const ACCOUNT: &str = "account";
}

/// `exec.env` 里客户端只认这一个变量（宿主 `apply_env` 也只设它）；其余忽略。
pub const ENV_PATH: &str = "PATH";

/// `callback_kind` 的取值（`loopback` 和不认识的值都按 [`CallbackKind::Loopback`]）。
pub mod callback_kinds {
    pub const CUSTOM_SCHEME: &str = "custom_scheme";
    pub const RELAY: &str = "https_relay";
}

/// 授权回调怎么回到宿主：决定粘贴框里的提示怎么写。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CallbackKind {
    /// 回到本机端口（浏览器地址栏是 `http://127.0.0.1:…`）。
    #[default]
    Loopback,
    /// 回到 `stabledge://…`（按 Q-268：不注册系统协议，用户把这个地址粘回来）。
    CustomScheme,
    /// 经中转回来。
    Relay,
}

impl CallbackKind {
    /// 从发起应答里取；没带或不认识按 loopback。
    pub fn of(reply: &Value) -> Self {
        match reply.get(fields::CALLBACK_KIND).and_then(Value::as_str) {
            Some(callback_kinds::CUSTOM_SCHEME) => Self::CustomScheme,
            Some(callback_kinds::RELAY) => Self::Relay,
            _ => Self::Loopback,
        }
    }
}

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn strings(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// 在终端前台跑登录命令要的全部东西（`run_yourself.exec`）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Exec {
    /// 宿主解析好的绝对路径。
    pub program: String,
    pub args: Vec<String>,
    /// 先从继承的环境里去掉这些（宿主 `clear_env`）。
    pub env_remove: Vec<String>,
    /// 再设这些；只收 [`ENV_PATH`]。
    pub env: Vec<(String, String)>,
    /// 空则用系统临时目录（同宿主 `apply_env`）。
    pub cwd: String,
}

impl Exec {
    /// 从 `cli.login.start` 应答里取；没有 `exec` 或没有 program 时 `None`。
    pub fn of(reply: &Value) -> Option<Self> {
        let exec = reply.get(fields::RUN_YOURSELF)?.get(fields::EXEC)?;
        let program = text(exec, fields::PROGRAM);
        if program.is_empty() {
            return None;
        }
        let env = exec
            .get(fields::ENV)
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .filter(|(name, _)| name.as_str() == ENV_PATH)
            .filter_map(|(name, value)| Some((name.clone(), value.as_str()?.to_owned())))
            .collect();
        Some(Self {
            program,
            args: strings(exec, fields::ARGS),
            env_remove: strings(exec, fields::ENV_REMOVE),
            env,
            cwd: text(exec, fields::CWD),
        })
    }
}

/// `cli.login.recheck` 的应答。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Recheck {
    pub logged_in: bool,
    /// 登录上的账号；宿主没给为空。
    pub account: String,
}

impl Recheck {
    pub fn parse(v: &Value) -> Self {
        Self {
            logged_in: v.get(fields::LOGGED_IN).and_then(Value::as_bool) == Some(true),
            account: text(v, fields::ACCOUNT),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn callback_kind_defaults_to_loopback() {
        assert_eq!(CallbackKind::of(&json!({})), CallbackKind::Loopback);
        assert_eq!(
            CallbackKind::of(&json!({ "callback_kind": "custom_scheme" })),
            CallbackKind::CustomScheme
        );
        assert_eq!(
            CallbackKind::of(&json!({ "callback_kind": "https_relay" })),
            CallbackKind::Relay
        );
        assert_eq!(
            CallbackKind::of(&json!({ "callback_kind": "carrier_pigeon" })),
            CallbackKind::Loopback
        );
    }

    #[test]
    fn exec_keeps_only_path_env() {
        let reply = json!({ "run_yourself": {
            "command_line": "glab auth login",
            "exec": {
                "program": "/usr/bin/glab",
                "args": ["auth", "login", 3],
                "env_remove": ["GITLAB_TOKEN"],
                "env": { "PATH": "/usr/bin", "SECRET": "x" },
                "cwd": "/tmp"
            }
        }});
        let exec = Exec::of(&reply).expect("exec");
        assert_eq!(exec.program, "/usr/bin/glab");
        assert_eq!(exec.args, ["auth", "login"]);
        assert_eq!(exec.env_remove, ["GITLAB_TOKEN"]);
        assert_eq!(exec.env, [("PATH".to_owned(), "/usr/bin".to_owned())]);
        assert_eq!(exec.cwd, "/tmp");
    }

    #[test]
    fn exec_needs_program() {
        assert!(Exec::of(&json!({ "run_yourself": { "command_line": "x" } })).is_none());
        assert!(Exec::of(&json!({ "run_yourself": { "exec": { "args": [] } } })).is_none());
        assert!(Exec::of(&json!({})).is_none());
    }

    #[test]
    fn recheck_parses() {
        let done = Recheck::parse(&json!({ "logged_in": true, "account": "alice" }));
        assert!(done.logged_in);
        assert_eq!(done.account, "alice");
        assert_eq!(Recheck::parse(&json!({})), Recheck::default());
    }
}
