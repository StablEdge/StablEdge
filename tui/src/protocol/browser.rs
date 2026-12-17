//! 浏览器页签（纯终端支6b，对齐稿 §2.3）：密码保管箱与 Agent 浏览器设置的线上常量与应答解析。
//! 与宿主 `tui_bridge/protocol_browser.rs`（支6a）对齐，改名两边一起改。
//! 方法要宿主在 `hello.host.capabilities` 里明确列了对应能力才调（[`caps`]，见 `HostInfo::lists`）。
//! 应答里从来没有密码；客户端也不发 `scope_token`（宿主自己取当前账号范围）。

use serde_json::Value;

pub mod methods {
    /// `{owner?}` → `{items}`（不带密码）。
    pub const CREDENTIALS_LIST: &str = "browser.credentials.list";
    /// `{id?, domain, username, password, owner?}` → `{item}`；敏感方法（带密码）。
    pub const CREDENTIALS_UPSERT: &str = "browser.credentials.upsert";
    /// `{id, owner?, confirm: true}` → `{deleted, items}`。
    pub const CREDENTIALS_DELETE: &str = "browser.credentials.delete";
    /// `{}` → [`super::AgentSettings`] 同形。
    pub const SETTINGS_GET: &str = "agent_browser.settings.get";
    /// `{login_mode}` → 同 get。
    pub const SETTINGS_SET: &str = "agent_browser.settings.set";
    /// `{confirm: true}` → 同 get。
    pub const LOGIN_CHOICES_CLEAR: &str = "agent_browser.login_choices.clear";
}

pub mod caps {
    /// `browser.credentials.*`。
    pub const VAULT: &str = "browser.vault";
    /// `agent_browser.settings.*`、`agent_browser.login_choices.clear`。
    pub const AGENT_SETTINGS: &str = "agent_browser.settings";
}

pub mod fields {
    pub const ID: &str = "id";
    pub const DOMAIN: &str = "domain";
    pub const USERNAME: &str = "username";
    pub const PASSWORD: &str = "password";
    pub const OWNER: &str = "owner";
    pub const CONFIRM: &str = "confirm";
    pub const ITEMS: &str = "items";
    pub const VERIFIED: &str = "verified";
    pub const LOGIN_MODE: &str = "login_mode";
    pub const REMEMBERED_SITES: &str = "remembered_sites";
    pub const BACKEND: &str = "backend";
    pub const ACTIVE_SESSIONS: &str = "active_sessions";
}

/// 账号归属：用户自己的、Agent 自有的。
pub mod owners {
    pub const USER: &str = "user";
    pub const AGENT: &str = "agent";
}

/// Agent 浏览器的登录方式（宿主 `LoginMode` 的线上取值），显示顺序固定。
pub const LOGIN_MODES: [&str; 3] = ["auto", "ask", "off"];

/// 宿主 `BackendKind` 的线上取值（系统 Edge 无界面、内嵌 WebView2 回落）；别的取值原样显示。
pub const BACKENDS: [&str; 2] = ["edge_cdp", "webview2"];

// 错误码（`TUI_BRIDGE_BROWSER_OWNER_INVALID` / `_VAULT_UNAVAILABLE`、`TUI_BRIDGE_AGENT_BROWSER_MODE_INVALID`）
// 客户端不特别处理：照常显示宿主带的 `tui:bridge.browser.*` 文案，所以这里不列常量。
// 保存后、删除应答没带 `items` 时都重拉列表，所以 `{item}` / `{deleted}` 也不解析。

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn count(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(Value::as_u64).unwrap_or(0)
}

/// 保管箱的一项（不带密码）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Credential {
    pub id: String,
    pub domain: String,
    pub username: String,
    /// 宿主确认过这个账号真能登录。
    pub verified: bool,
}

impl Credential {
    /// 没有 id 的项丢掉。
    pub fn parse(v: &Value) -> Option<Self> {
        let id = text(v, fields::ID);
        if id.is_empty() {
            return None;
        }
        Some(Self {
            id,
            domain: text(v, fields::DOMAIN),
            username: text(v, fields::USERNAME),
            verified: v.get(fields::VERIFIED).and_then(Value::as_bool) == Some(true),
        })
    }
}

/// `{items: [...]}`；没有这个字段时 `None`（删除应答没带列表就重拉）。
pub fn parse_credentials(v: &Value) -> Option<Vec<Credential>> {
    let rows = v.get(fields::ITEMS)?.as_array()?;
    Some(rows.iter().filter_map(Credential::parse).collect())
}

/// Agent 浏览器设置（不含本机路径）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AgentSettings {
    /// [`LOGIN_MODES`] 之一；宿主给了不认识的照样记下，界面上哪个都不选中。
    pub login_mode: String,
    /// 询问模式下记住了选择的站点数。
    pub remembered_sites: u64,
    /// 浏览器引擎（`edge_cdp` / `webview2`）。
    pub backend: String,
    pub active_sessions: u64,
}

impl AgentSettings {
    pub fn parse(v: &Value) -> Self {
        Self {
            login_mode: text(v, fields::LOGIN_MODE),
            remembered_sites: count(v, fields::REMEMBERED_SITES),
            backend: text(v, fields::BACKEND),
            active_sessions: count(v, fields::ACTIVE_SESSIONS),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn credentials_drop_rows_without_id() {
        let reply = json!({ "items": [
            { "id": "c1", "domain": "a.example", "username": "alice", "owner": "user", "verified": true },
            { "domain": "b.example", "username": "bob" },
            { "id": "c3", "domain": "c.example", "username": "carol" }
        ]});
        let items = parse_credentials(&reply).expect("items");
        assert_eq!(items.len(), 2);
        assert!(items[0].verified);
        assert!(!items[1].verified);
        assert_eq!(items[1].username, "carol");
        assert!(parse_credentials(&json!({ "deleted": true })).is_none());
    }

    #[test]
    fn settings_parse() {
        let s = AgentSettings::parse(&json!({
            "login_mode": "ask", "remembered_sites": 3, "backend": "edge_cdp", "active_sessions": 1
        }));
        assert_eq!(s.login_mode, "ask");
        assert_eq!(s.remembered_sites, 3);
        assert_eq!(s.backend, "edge_cdp");
        assert_eq!(s.active_sessions, 1);
        assert!(LOGIN_MODES.contains(&s.login_mode.as_str()));
    }
}
