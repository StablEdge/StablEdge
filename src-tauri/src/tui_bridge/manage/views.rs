//! `manage.list` 与各写操作回的「项视图」（纯函数，入参是服务层结果序列化后的 JSON）。
//!
//! 一项：`{kind, id, name, description, enabled, state, state_key?, state_text?, actions[], tags[],
//! source?, version?, setup?}`。`state_key` 复用 `capabilities.list` 的不可用原因键（只写状态，
//! 不写「去哪里改」），`state_text` 是按宿主界面语言渲染好的。`actions` 由宿主按状态算，客户端只
//! 显示有的动作。插件项只读（`actions` 为空，动作归连接中心一支）。

use serde_json::{json, Value};

use super::super::capabilities_shape::{kinds, mcp_server_reason, reasons};
use super::super::protocol::{optional_str, BridgeResult};
use super::{bad_param, to_json, PARAM_KIND};
use crate::state::AppState;

/// 动作名（客户端按它出按键，`tui:manage.action.<名>` 是显示名）。
pub(super) mod actions {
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

/// 状态值（服务层原样的那些不在这里列）。
const STATE_ENABLED: &str = "enabled";
const STATE_DISABLED: &str = "disabled";
const MCP_UNTRUSTED: &str = "untrusted";
const MCP_NEEDS_AUTH: &str = "needs_auth";
/// 这些状态下撤销信任没有意义（还没信任过，或配置本身就不能跑）。
const MCP_NO_REVOKE: &[&str] = &[MCP_UNTRUSTED, "config_invalid", "policy_blocked"];
const CLI_NOT_FOUND: &str = "not_found";
const CLI_ERROR: &str = "error";
const PLUGIN_ENABLED: &str = "enabled";
const PLUGIN_ENABLING: &str = "enabling";
const PLUGIN_FAILED: &str = "failed";

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
}

fn flag(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool) == Some(true)
}

fn count(value: &Value, key: &str) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(0)
}

fn rows(list: &Value) -> &[Value] {
    list.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn non_empty(value: &str) -> Option<&str> {
    Some(value).filter(|v| !v.is_empty())
}

/// 一项的公共部分；`state_key` 有值时同时给出渲染好的 `state_text`。
pub(super) struct Item<'a> {
    pub kind: &'a str,
    pub id: &'a str,
    pub name: &'a str,
    pub description: &'a str,
    pub enabled: bool,
    pub state: &'a str,
    pub state_key: Option<&'a str>,
    pub actions: Vec<&'a str>,
    pub tags: Vec<&'a str>,
}

impl Item<'_> {
    pub(super) fn into_value(self) -> Value {
        let name = non_empty(self.name).unwrap_or(self.id);
        let mut item = json!({
            "kind": self.kind,
            "id": self.id,
            "name": name,
            "description": self.description,
            "enabled": self.enabled,
            "state": self.state,
            "actions": self.actions,
            "tags": self.tags,
        });
        if let Some(key) = self.state_key {
            item["state_key"] = Value::from(key);
            item["state_text"] = Value::from(super::super::text::render(key, &[]));
        }
        item
    }
}

/// 技能（`skill_db_list` 的一行，snake_case）。
pub(super) fn skill_item(row: &Value) -> Value {
    let enabled = flag(row, "enabled");
    let toggle = if enabled {
        actions::DISABLE
    } else {
        actions::ENABLE
    };
    let mut item = Item {
        kind: kinds::SKILL,
        id: text(row, "name"),
        name: text(row, "custom_name"),
        description: text(row, "description"),
        enabled,
        state: if enabled {
            STATE_ENABLED
        } else {
            STATE_DISABLED
        },
        state_key: (!enabled).then_some(reasons::SKILL_DISABLED),
        actions: vec![toggle],
        tags: Vec::new(),
    }
    .into_value();
    if let Some(source) = non_empty(text(row, "source")) {
        item["source"] = Value::from(source);
    }
    if let Some(version) = non_empty(text(row, "version")) {
        item["version"] = Value::from(version);
    }
    item
}

fn plugin_state_key(status: &str) -> Option<&'static str> {
    match status {
        PLUGIN_ENABLED => None,
        PLUGIN_ENABLING => Some(reasons::PLUGIN_ENABLING),
        PLUGIN_FAILED => Some(reasons::PLUGIN_FAILED),
        _ => Some(reasons::PLUGIN_DISABLED),
    }
}

/// 插件（`plugin_list` 的一条记录）：只读。
pub(super) fn plugin_item(record: &Value) -> Value {
    let manifest = record.get("manifest").unwrap_or(&Value::Null);
    let status = text(record, "status");
    let name = non_empty(text(manifest, "display_name")).unwrap_or(text(manifest, "name"));
    let mut item = Item {
        kind: kinds::PLUGIN,
        id: text(record, "plugin_id"),
        name,
        description: text(manifest, "description"),
        enabled: status == PLUGIN_ENABLED,
        state: status,
        state_key: plugin_state_key(status),
        actions: Vec::new(),
        tags: Vec::new(),
    }
    .into_value();
    if let Some(version) = non_empty(text(manifest, "version")) {
        item["version"] = Value::from(version);
    }
    item
}

/// MCP 服务器（`McpServerSummary`，camelCase）。
pub(super) fn mcp_item(server: &Value) -> Value {
    let status = text(server, "status");
    let enabled = flag(server, "enabled");
    let pending = count(server, "newToolCount") + count(server, "changedToolCount");
    let mut list = vec![if enabled {
        actions::DISABLE
    } else {
        actions::ENABLE
    }];
    if status == MCP_UNTRUSTED {
        list.push(actions::TRUST);
    } else if !MCP_NO_REVOKE.contains(&status) {
        list.push(actions::REVOKE_TRUST);
    }
    if status == MCP_NEEDS_AUTH {
        list.push(actions::AUTH);
    }
    if pending > 0 {
        list.push(actions::REVIEW_TOOLS);
    }
    list.push(actions::TOOLS);
    if enabled {
        list.push(actions::RESTART);
    }
    list.extend([
        actions::TEST,
        actions::LOGS,
        actions::EDIT,
        actions::SECRETS,
        actions::DELETE,
    ]);
    Item {
        kind: kinds::MCP,
        id: text(server, "id"),
        name: text(server, "name"),
        description: text(server, "description"),
        enabled,
        state: status,
        state_key: mcp_server_reason(server),
        actions: list,
        tags: [text(server, "transport"), text(server, "tier")]
            .into_iter()
            .filter(|t| !t.is_empty())
            .collect(),
    }
    .into_value()
}

/// CLI 登记条目（`CliToolEntry`，camelCase）。`login` / `setup`：目录里有登录 / 初始化步骤。
pub(super) fn cli_item(entry: &Value, login: bool, setup: bool) -> Value {
    let status = text(entry, "status");
    let enabled = flag(entry, "enabled");
    let state_key = match status {
        CLI_NOT_FOUND => Some(reasons::CLI_NOT_FOUND),
        CLI_ERROR => Some(reasons::CLI_ERROR),
        _ => (!enabled).then_some(reasons::CLI_DISABLED),
    };
    let mut list = vec![
        if enabled {
            actions::DISABLE
        } else {
            actions::ENABLE
        },
        actions::REDETECT,
        actions::DETAIL,
    ];
    if login {
        list.push(actions::LOGIN);
    }
    if setup {
        list.push(actions::SETUP_LOGIN);
    }
    let mut item = Item {
        kind: kinds::CLI,
        id: text(entry, "name"),
        name: text(entry, "name"),
        description: text(entry, "summary"),
        enabled,
        state: status,
        state_key,
        actions: list,
        tags: Vec::new(),
    }
    .into_value();
    item["setup"] = Value::Bool(setup);
    if let Some(source) = non_empty(text(entry, "source")) {
        item["source"] = Value::from(source);
    }
    if let Some(version) = non_empty(text(entry, "version")) {
        item["version"] = Value::from(version);
    }
    item
}

/// 面板要哪几类：不给 `kind` 是全部。
fn wanted(params: &Value) -> Result<Vec<&'static str>, super::BridgeError> {
    let all = [kinds::SKILL, kinds::PLUGIN, kinds::MCP, kinds::CLI];
    match optional_str(params, PARAM_KIND) {
        None => Ok(all.to_vec()),
        Some(kind) => all
            .into_iter()
            .find(|k| *k == kind)
            .map(|k| vec![k])
            .ok_or_else(|| bad_param(PARAM_KIND)),
    }
}

/// 某一类取失败：记日志、这一类给空（同 `capabilities.list`），不让整个面板出错。
fn or_empty<T: serde::Serialize>(
    kind: &str,
    result: crate::commands::error::CommandResult<T>,
) -> Value {
    result.map(|value| to_json(&value)).unwrap_or_else(|error| {
        tracing::warn!(target: super::super::LOG_TARGET, kind, code = %error.code, "manage list failed");
        Value::Null
    })
}

/// `manage.list`。
pub(super) async fn list(state: &AppState, params: &Value) -> BridgeResult {
    let mut items = Vec::new();
    for kind in wanted(params)? {
        match kind {
            kinds::SKILL => {
                let rows_json = or_empty(
                    kind,
                    crate::commands::skills::db::skill_db_list_inner(state).await,
                );
                items.extend(
                    rows(&rows_json)
                        .iter()
                        .filter(|r| !text(r, "name").is_empty())
                        .map(skill_item),
                );
            }
            kinds::PLUGIN => {
                let records = or_empty(
                    kind,
                    crate::commands::plugins::plugin_list_inner(state).await,
                );
                items.extend(
                    rows(&records)
                        .iter()
                        .filter(|r| !text(r, "plugin_id").is_empty())
                        .map(plugin_item),
                );
            }
            kinds::MCP => {
                let servers = or_empty(
                    kind,
                    crate::commands::mcp::mcp_list_servers_inner(state).await,
                );
                items.extend(
                    rows(&servers)
                        .iter()
                        .filter(|s| !text(s, "id").is_empty())
                        .map(mcp_item),
                );
            }
            _ => items.extend(super::cli::items(state).await),
        }
    }
    Ok(json!({ "items": items }))
}

#[cfg(test)]
#[path = "views_tests.rs"]
mod tests;
