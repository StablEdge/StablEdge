//! 纯终端授权（对齐稿 v2 §9.5，桥 1.4.0）：插件 / MCP 的 OAuth、forge / CLI 的设备码。
//! 宿主负责开浏览器、收回调、换 token；这里只解析应答和推送，浮层状态见 [`panel`]。
//!
//! 开不开浏览器由客户端定：在 SSH 下（[`in_ssh`]）传 `never`，否则 `auto`，宿主收到 `auto`
//! 还要再看自己有没有图形会话。粘回来的回调地址里带着 code 和 state：只在内存里，
//! 不写日志，这里的类型也都不派生 `Debug`。

mod completed;
mod forge_token;
mod panel;
mod paste;
mod run_step;
pub use completed::{failure_text, parse_completed, run_yourself};
pub use forge_token::TokenForm;
pub use panel::{OAuthPanel, PanelAction, Stage};
pub use paste::{keeps_flow, paste_failure_text, paste_hint_key};
pub use run_step::{command as run_command, runnable, RunNote, RunStep};

use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::{json, Value};

use crate::commands::{Command, Group};
use crate::protocol::host_info::{HostInfo, CLI_LOGIN, FORGE_OAUTH, MCP_OAUTH, PLUGIN_OAUTH};
use crate::protocol::{events, methods};

/// 发起授权时 `open_browser` 的两个取值。
pub const OPEN_AUTO: &str = "auto";
pub const OPEN_NEVER: &str = "never";
/// 有这两个环境变量之一（非空）就算在 SSH 下：浏览器开在远端用户也看不到。
const SSH_VARS: [&str; 2] = ["SSH_CONNECTION", "SSH_TTY"];
/// 凭据已授权的状态值（`plugin.oauth.status`）；其余（未授权、要重新授权、进行中）都要授权。
pub const AUTHORIZED: &str = "authorized";
/// `/auth <名称>`：只在宿主能在终端里授权插件或 MCP 时列出。
pub const COMMAND: &str = "auth";
/// `/forge-login [主机]`：只在宿主报了 `forge.oauth` 时列出。
pub const FORGE_COMMAND: &str = "forge-login";

/// 命令表没有 App 可问：连上（重连）时把宿主能不能授权记在这里。
static AVAILABLE: AtomicBool = AtomicBool::new(false);
static FORGE_AVAILABLE: AtomicBool = AtomicBool::new(false);

/// 宿主能不能在终端里授权插件或 MCP（`/auth` 管这两类）。
pub fn host_can_authorize(host: &HostInfo) -> bool {
    [Domain::Plugin, Domain::Mcp]
        .iter()
        .any(|d| host.has(d.capability()))
}

pub fn publish_available(host: &HostInfo) {
    AVAILABLE.store(host_can_authorize(host), Ordering::Relaxed);
    FORGE_AVAILABLE.store(host.has(FORGE_OAUTH), Ordering::Relaxed);
}

/// 授权命令现在列不列；不是授权命令时 `None`。
pub fn command_visible(name: &str) -> Option<bool> {
    let flag = match name {
        COMMAND => &AVAILABLE,
        FORGE_COMMAND => &FORGE_AVAILABLE,
        _ => return None,
    };
    Some(flag.load(Ordering::Relaxed))
}

/// 命令表里的这一组（[`crate::commands::GROUPS`] 引用）：只在宿主能在终端里授权 / 登录时出现。
#[rustfmt::skip]
pub const GROUP: Group = Group {
    commands: &[
        Command { name: COMMAND, aliases: &[], args: "tui:oauth.command.args", desc: "tui:oauth.command.desc" },
        Command { name: FORGE_COMMAND, aliases: &[], args: "tui:oauth.forge.command.args", desc: "tui:oauth.forge.command.desc" },
    ],
    aliases: &[],
    visible: command_visible,
    run: |app, name, args| match name {
        COMMAND => app.auth_command(args),
        FORGE_COMMAND => app.forge_login(args),
        _ => {}
    },
};

/// 授权的四类对象。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Domain {
    Plugin,
    Mcp,
    Forge,
    Cli,
}

impl Domain {
    pub const ALL: [Self; 4] = [Self::Plugin, Self::Mcp, Self::Forge, Self::Cli];

    /// 宿主得在 `hello.host.capabilities` 里列出这一项才能调（老宿主不列就没有）。
    pub fn capability(self) -> &'static str {
        match self {
            Self::Plugin => PLUGIN_OAUTH,
            Self::Mcp => MCP_OAUTH,
            Self::Forge => FORGE_OAUTH,
            Self::Cli => CLI_LOGIN,
        }
    }

    pub fn begin_method(self) -> &'static str {
        match self {
            Self::Plugin => methods::PLUGIN_OAUTH_BEGIN,
            Self::Mcp => methods::MCP_OAUTH_BEGIN,
            Self::Forge => methods::FORGE_OAUTH_START,
            Self::Cli => methods::CLI_LOGIN_START,
        }
    }

    pub fn cancel_method(self) -> &'static str {
        match self {
            Self::Plugin => methods::PLUGIN_OAUTH_CANCEL,
            Self::Mcp => methods::MCP_OAUTH_CANCEL,
            Self::Forge => methods::FORGE_OAUTH_CANCEL,
            Self::Cli => methods::CLI_LOGIN_CANCEL,
        }
    }

    /// 把浏览器地址栏的回调地址交回宿主；只有 loopback 类（插件、MCP）有。
    pub fn manual_method(self) -> Option<&'static str> {
        match self {
            Self::Plugin => Some(methods::PLUGIN_OAUTH_COMPLETE_MANUAL),
            Self::Mcp => Some(methods::MCP_OAUTH_COMPLETE_MANUAL),
            Self::Forge | Self::Cli => None,
        }
    }

    pub fn completed_event(self) -> &'static str {
        match self {
            Self::Plugin => events::PLUGIN_OAUTH_COMPLETED,
            Self::Mcp => events::MCP_OAUTH_COMPLETED,
            Self::Forge => events::FORGE_OAUTH_COMPLETED,
            Self::Cli => events::CLI_OAUTH_COMPLETED,
        }
    }

    /// 这条推送是不是某类授权的了结。
    pub fn of_event(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|d| d.completed_event() == name)
    }

    /// 授权对象的参数名。
    fn target_field(self) -> &'static str {
        match self {
            Self::Plugin => "plugin_id",
            Self::Mcp => "server_id",
            Self::Forge => "host",
            Self::Cli => "entry_id",
        }
    }

    /// 设备码类：在别的设备上打开地址、输入码，能显示二维码；loopback 类（插件、MCP）没有。
    pub fn device_code(self) -> bool {
        matches!(self, Self::Forge | Self::Cli)
    }
}

/// 发起授权的参数。loopback 类带 `open_browser`（SSH 下 `never`），插件再带凭据；
/// 设备码类窗口够宽时带 `qr: true` 要二维码矩阵。
pub fn begin_params(
    domain: Domain,
    target: &str,
    credential_id: Option<&str>,
    ssh: bool,
    qr: bool,
) -> Value {
    // 只有 `/forge-login` 不写主机时为空：不带，由宿主按自己的默认处理。
    let mut params = json!({});
    if !target.is_empty() {
        params[domain.target_field()] = json!(target);
    }
    if domain.device_code() {
        if qr {
            params["qr"] = json!(true);
        }
        return params;
    }
    params["open_browser"] = json!(open_browser(ssh));
    if let (Domain::Plugin, Some(id)) = (domain, credential_id) {
        params["credential_id"] = json!(id);
    }
    params
}

/// 现在的 Unix 毫秒（同 `expires_at`）。
pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// 现在是不是在 SSH 下。
pub fn in_ssh() -> bool {
    SSH_VARS
        .iter()
        .any(|name| std::env::var_os(name).is_some_and(|v| !v.is_empty()))
}

/// `open_browser` 参数：SSH 下不开（开在远端桌面上用户看不到），否则交给宿主看。
pub fn open_browser(ssh: bool) -> &'static str {
    if ssh {
        OPEN_NEVER
    } else {
        OPEN_AUTO
    }
}

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

/// 插件的一个授权凭据（`plugin.oauth.status` 的一项）。
#[derive(Clone, PartialEq, Eq)]
pub struct Credential {
    pub id: String,
    pub kind: String,
    /// `authorized` / `not_authorized` / `reauth_required` / `pending`。
    pub status: String,
    /// 要先 `plugin.oauth.client_secret.set` 才能发起。
    pub needs_client_secret: bool,
}

impl Credential {
    pub fn authorized(&self) -> bool {
        self.status == AUTHORIZED
    }

    /// 状态的语言键；不认识的状态按未授权。
    pub fn status_key(&self) -> &'static str {
        match self.status.as_str() {
            AUTHORIZED => "tui:oauth.status.authorized",
            "reauth_required" => "tui:oauth.status.reauthRequired",
            "pending" => "tui:oauth.status.pending",
            _ => "tui:oauth.status.notAuthorized",
        }
    }
}

/// `plugin.oauth.status` 的结果：数组（也认包在 `credentials` 里的）；没有 id 的项丢掉。
pub fn parse_credentials(v: &Value) -> Vec<Credential> {
    let rows = v.as_array().or_else(|| v.get("credentials")?.as_array());
    rows.into_iter()
        .flatten()
        .map(|row| Credential {
            id: text(row, "credential_id"),
            kind: text(row, "kind"),
            status: text(row, "status"),
            needs_client_secret: row.get("needs_client_secret").and_then(Value::as_bool)
                == Some(true),
        })
        .filter(|c| !c.id.is_empty())
        .collect()
}

/// 不含静区的二维码矩阵；不是非空正方形就当没有。
fn square_modules(v: Option<&Value>) -> Option<Vec<Vec<bool>>> {
    let modules: Vec<Vec<bool>> = v?
        .as_array()?
        .iter()
        .map(|row| {
            row.as_array()
                .map(|cells| cells.iter().map(|c| c.as_bool() == Some(true)).collect())
        })
        .collect::<Option<_>>()?;
    let side = modules.len();
    (side > 0 && modules.iter().all(|row| row.len() == side)).then_some(modules)
}

/// 宿主发起的一次授权（`*.begin` / `*.start` 的结果）。
#[derive(Clone)]
pub struct Flow {
    pub domain: Domain,
    pub flow_id: String,
    /// 授权页（插件、MCP 的 `authorization_url`）或验证地址（设备码的 `verification_url`）。
    pub url: String,
    /// 设备码类要用户输入的码。
    pub user_code: Option<String>,
    /// Unix 毫秒；没给（0）就不显示倒计时。
    pub expires_at: i64,
    pub browser_opened: bool,
    /// 能把浏览器地址栏的回调地址粘回来：宿主报了 `oauth.manual_paste`、这次也说可以、这一类有这个方法。
    pub manual_paste: bool,
    pub qr_modules: Option<Vec<Vec<bool>>>,
}

impl Flow {
    /// `paste_supported`：宿主能力里有没有 `oauth.manual_paste`。缺 flow_id 或地址就当坏结果。
    pub fn parse(domain: Domain, v: &Value, paste_supported: bool) -> Option<Self> {
        let flow_id = text(v, "flow_id");
        let url = match text(v, "authorization_url") {
            u if u.is_empty() => text(v, "verification_url"),
            u => u,
        };
        if flow_id.is_empty() || url.is_empty() {
            return None;
        }
        let flag = |key: &str| v.get(key).and_then(Value::as_bool) == Some(true);
        Some(Self {
            domain,
            flow_id,
            url,
            user_code: Some(text(v, "user_code")).filter(|c| !c.is_empty()),
            expires_at: v.get("expires_at").and_then(Value::as_i64).unwrap_or(0),
            browser_opened: flag("browser_opened"),
            manual_paste: paste_supported
                && domain.manual_method().is_some()
                && flag("manual_paste"),
            qr_modules: square_modules(v.get("qr_modules")),
        })
    }
}

/// 还剩几秒（向上取整，到点为 0）；没给有效期时 `None`。
pub fn left_secs(expires_at: i64, now_ms: i64) -> Option<u64> {
    (expires_at > 0).then(|| {
        let left = expires_at.saturating_sub(now_ms).max(0);
        left.unsigned_abs().div_ceil(1000)
    })
}

#[cfg(test)]
#[path = "oauth_tests.rs"]
mod tests;
