//! 能力管理面（方案 C t1c）的线上常量与应答解析，与宿主 `tui_bridge/protocol_manage.rs` 对齐，
//! 改名两边一起改。方法要宿主在 `hello.host.capabilities` 里列了对应能力才调（见 `host_info.rs`）。

use serde_json::Value;

pub mod methods {
    pub const MANAGE_LIST: &str = "manage.list";
    pub const SKILL_SET_ENABLED: &str = "skill.set_enabled";
    pub const MCP_GET: &str = "mcp.get";
    pub const MCP_SET_ENABLED: &str = "mcp.set_enabled";
    pub const MCP_TRUST: &str = "mcp.trust";
    pub const MCP_REVOKE_TRUST: &str = "mcp.revoke_trust";
    pub const MCP_TOOLS_LIST: &str = "mcp.tools.list";
    pub const MCP_TOOLS_ACCEPT: &str = "mcp.tools.accept";
    pub const MCP_TOOL_SET_ENABLED: &str = "mcp.tool.set_enabled";
    pub const MCP_RESTART: &str = "mcp.restart";
    pub const MCP_TEST: &str = "mcp.test";
    pub const MCP_LOGS: &str = "mcp.logs";
    pub const MCP_UPSERT: &str = "mcp.upsert";
    pub const MCP_DELETE: &str = "mcp.delete";
    pub const MCP_SECRET_SET: &str = "mcp.secret.set";
    pub const MCP_SECRET_DELETE: &str = "mcp.secret.delete";
    pub const CLI_SET_ENABLED: &str = "cli.set_enabled";
    pub const CLI_REDETECT: &str = "cli.redetect";
    pub const CLI_DETAIL: &str = "cli.detail";
}

pub mod events {
    /// 管理面的写操作成功后广播：`{kind, id?}`。重拉 `manage.list`，「/」菜单的能力目录作废。
    pub const MANAGE_CHANGED: &str = "manage_changed";
}

/// 客户端要特别处理的错误码（`TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED` 不用：删除前总是先确认再带
/// `confirm: true`，收到了照常显示宿主的文案）。
pub mod codes {
    /// `cli.login.start` 带了 `step: "setup"`，但这个条目没有初始化步骤：直接登录。
    pub const CLI_SETUP_UNAVAILABLE: &str = "TUI_BRIDGE_CLI_SETUP_UNAVAILABLE";
}

/// `cli.login.start` 的 `step`（D3）：只有这一个值；不带是登录。
pub const PARAM_STEP: &str = "step";
pub const STEP_SETUP: &str = "setup";

/// 项的种类（宿主 `capabilities_shape::kinds`）。
pub mod kinds {
    pub const SKILL: &str = "skill";
    pub const PLUGIN: &str = "plugin";
    pub const MCP: &str = "mcp";
    pub const CLI: &str = "cli";
}

/// 动作名（宿主 `manage/views.rs::actions`）；显示名是 `tui:manage.action.<名>`。
pub mod actions {
    pub const ENABLE: &str = "enable";
    pub const DISABLE: &str = "disable";
    pub const TRUST: &str = "trust";
    pub const REVOKE_TRUST: &str = "revoke_trust";
    pub const REVIEW_TOOLS: &str = "review_tools";
    pub const TOOLS: &str = "tools";
    pub const RESTART: &str = "restart";
    pub const TEST: &str = "test";
    pub const LOGS: &str = "logs";
    pub const EDIT: &str = "edit";
    pub const DELETE: &str = "delete";
    pub const SECRETS: &str = "secrets";
    pub const AUTH: &str = "auth";
    pub const REDETECT: &str = "redetect";
    pub const DETAIL: &str = "detail";
    pub const LOGIN: &str = "login";
    pub const SETUP_LOGIN: &str = "setup_login";
}

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn flag(v: &Value, key: &str) -> bool {
    v.get(key).and_then(Value::as_bool) == Some(true)
}

/// 字符串数组（不是字符串的元素跳过）。
pub fn strings(v: &Value, key: &str) -> Vec<String> {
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

/// `manage.list` 的一项。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Item {
    pub kind: String,
    pub id: String,
    pub name: String,
    pub description: String,
    pub enabled: bool,
    /// 宿主按界面语言渲染好的状态说明（不可用时才有）。
    pub state_text: String,
    /// 宿主按状态算好的动作；客户端只显示这些。
    pub actions: Vec<String>,
    pub tags: Vec<String>,
    pub source: String,
    pub version: String,
}

impl Item {
    pub fn parse(v: &Value) -> Option<Self> {
        let id = text(v, "id");
        if id.is_empty() {
            return None;
        }
        let name = match text(v, "name") {
            n if n.is_empty() => id.clone(),
            n => n,
        };
        Some(Self {
            kind: text(v, "kind"),
            id,
            name,
            description: text(v, "description"),
            enabled: flag(v, "enabled"),
            state_text: text(v, "state_text"),
            actions: strings(v, "actions"),
            tags: strings(v, "tags"),
            source: text(v, "source"),
            version: text(v, "version"),
        })
    }

    pub fn has(&self, action: &str) -> bool {
        self.actions.iter().any(|a| a == action)
    }
}

/// `{items: [...]}`（`manage.list`、不带名字的 `cli.redetect`）。
pub fn parse_items(v: &Value) -> Vec<Item> {
    v.get("items")
        .and_then(Value::as_array)
        .map(|rows| rows.iter().filter_map(Item::parse).collect())
        .unwrap_or_default()
}

/// MCP 专用密钥的状态（不带值）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Secret {
    pub key: String,
    pub name: String,
    pub set: bool,
}

/// `{secrets: [...]}` 或 `mcp.get` 里的 `secrets`。
pub fn parse_secrets(v: &Value) -> Vec<Secret> {
    v.get("secrets")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .map(|s| Secret {
                    key: text(s, "key"),
                    name: text(s, "name"),
                    set: flag(s, "set"),
                })
                .filter(|s| !s.key.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

/// `mcp.get` 里表单要用的部分。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct McpDetail {
    pub command: String,
    pub args: Vec<String>,
    pub url: String,
    /// 当前启动指纹：信任时原样带回（`expected_fingerprint`）。
    pub fingerprint: String,
    pub dangers: Vec<String>,
    pub problems: Vec<String>,
    pub secrets: Vec<Secret>,
    /// 可编辑的配置（`mcp.upsert` 的 `config` 同形）。
    pub config: McpConfig,
}

/// 表单字段（K5-A）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct McpConfig {
    pub name: String,
    pub transport: String,
    pub command: String,
    /// 一行一个参数（表单里用空格分隔编辑，见 `manage::forms`）。
    pub args: Vec<String>,
    pub cwd: String,
    pub url: String,
    pub description: String,
}

impl McpDetail {
    pub fn parse(v: &Value) -> Self {
        let config = &v["config"];
        Self {
            command: text(v, "command"),
            args: strings(v, "args"),
            url: text(v, "url"),
            fingerprint: text(v, "fingerprint"),
            dangers: v
                .get("dangers")
                .and_then(Value::as_array)
                .map(|rows| rows.iter().map(|d| text(d, "detail")).collect())
                .unwrap_or_default(),
            problems: strings(v, "problems"),
            secrets: parse_secrets(v),
            config: McpConfig {
                name: text(config, "name"),
                transport: text(config, "transport"),
                command: text(config, "command"),
                args: strings(config, "args"),
                cwd: text(config, "cwd"),
                url: text(config, "url"),
                description: text(config, "description"),
            },
        }
    }
}

/// `mcp.tools.list` 的一个工具。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Tool {
    pub name: String,
    pub title: String,
    pub enabled: bool,
    /// 新增或变更、还没确认。
    pub pending: bool,
}

pub fn parse_tools(v: &Value) -> Vec<Tool> {
    v.get("tools")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .map(|t| Tool {
                    name: text(t, "name"),
                    title: text(t, "title"),
                    enabled: flag(t, "enabled"),
                    pending: flag(t, "pending"),
                })
                .filter(|t| !t.name.is_empty())
                .collect()
        })
        .unwrap_or_default()
}
