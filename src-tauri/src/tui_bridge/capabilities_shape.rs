//! `capabilities.list` 的整形（纯函数，入参是各宿主命令结果序列化后的 JSON）。
//!
//! 可用性口径照图形版「/」菜单（`capability-mention/catalog/*`）：
//! - 功力包：都可选，`count` 是成员数；
//! - 技能：扫描出错（`sync_error` 非空）的不列，停用的置灰；
//! - 插件：对话插件（已启用、有 Worker 与 Skill、没有工作区）标常驻 / 按需，工作区插件标工作区；
//!   没启用的按记录状态置灰；两样都不是的不列；
//! - MCP：先看服务器状态，再看已接受的工具数；工具里已移除的不列，待确认、停用、被策略拦截的置灰；
//! - CLI：先看检测状态，再看是否启用；按需下载的可选但带标签。
//!
//! 不可用原因都写成「去图形版哪里处理」：终端里不改这些设置。

use serde_json::{json, Value};

/// 分组种类，顺序即输出顺序。
pub(super) mod kinds {
    pub const PACK: &str = "pack";
    pub const SKILL: &str = "skill";
    pub const PLUGIN: &str = "plugin";
    pub const MCP: &str = "mcp";
    pub const CLI: &str = "cli";
}

/// 不可用原因（语言键；`capabilities.rs` 发出前按宿主界面语言渲染）。
pub(super) mod reasons {
    pub const SKILL_DISABLED: &str = "tui:bridge.capability.skillDisabled";
    pub const PLUGIN_ENABLING: &str = "tui:bridge.capability.pluginEnabling";
    pub const PLUGIN_FAILED: &str = "tui:bridge.capability.pluginFailed";
    pub const PLUGIN_DISABLED: &str = "tui:bridge.capability.pluginDisabled";
    pub const MCP_DISABLED: &str = "tui:bridge.capability.mcpDisabled";
    pub const MCP_UNTRUSTED: &str = "tui:bridge.capability.mcpUntrusted";
    pub const MCP_POLICY_BLOCKED: &str = "tui:bridge.capability.mcpPolicyBlocked";
    pub const MCP_CONFIG_INVALID: &str = "tui:bridge.capability.mcpConfigInvalid";
    pub const MCP_NEEDS_AUTH: &str = "tui:bridge.capability.mcpNeedsAuth";
    pub const MCP_NO_TOOLS: &str = "chat:composer.capMenu.reason.mcp_no_tools";
    pub const TOOL_PENDING_REVIEW: &str = "tui:bridge.capability.toolPendingReview";
    pub const TOOL_DISABLED: &str = "chat:composer.capMenu.reason.tool_disabled";
    pub const CLI_NOT_FOUND: &str = "tui:bridge.capability.cliNotFound";
    pub const CLI_ERROR: &str = "tui:bridge.capability.cliError";
    pub const CLI_DISABLED: &str = "tui:bridge.capability.cliDisabled";
}

/// 条目上的小标签（语言键，同上）。
pub(super) mod tags {
    pub const PACK_PINNED: &str = "tui:bridge.capabilityTag.pinned";
    pub const PLUGIN_RESIDENT: &str = "chat:composer.capMenu.tag.resident";
    pub const PLUGIN_ON_DEMAND: &str = "chat:composer.capMenu.tag.onDemand";
    pub const PLUGIN_WORKSPACE: &str = "chat:composer.capMenu.tag.workspace";
    pub const MCP_FAULTED: &str = "tui:bridge.capabilityTag.faulted";
    pub const MCP_BACKOFF: &str = "tui:bridge.capabilityTag.backoff";
    pub const CLI_ON_DEMAND: &str = "tui:bridge.capabilityTag.downloadOnDemand";
}

/// 技能来源 → 标签（语言键）；没列的来源不带标签。
const SKILL_SOURCE_TAGS: &[(&str, &str)] = &[
    ("builtin", SKILL_BUILTIN_TAG),
    ("marketplace", "tui:bridge.capabilityTag.marketplace"),
    ("thirdparty", "tui:bridge.capabilityTag.thirdParty"),
    ("upload", "tui:bridge.capabilityTag.upload"),
    ("enterprise_managed", "tui:bridge.capabilityTag.enterprise"),
    ("plugin", "tui:bridge.capabilityTag.plugin"),
    ("agent", "tui:bridge.capabilityTag.local"),
];
const SKILL_BUILTIN_TAG: &str = "tui:bridge.capabilityTag.builtin";

const PLUGIN_STATUS_ENABLED: &str = "enabled";
const PLUGIN_STATUS_ENABLING: &str = "enabling";
const PLUGIN_STATUS_FAILED: &str = "failed";

/// MCP 服务器状态。
const MCP_STATUS_REASONS: &[(&str, &str)] = &[
    ("disabled", reasons::MCP_DISABLED),
    ("untrusted", reasons::MCP_UNTRUSTED),
    ("policy_blocked", reasons::MCP_POLICY_BLOCKED),
    ("config_invalid", reasons::MCP_CONFIG_INVALID),
    ("needs_auth", reasons::MCP_NEEDS_AUTH),
];
/// 运行时状态：只有这些状态下已接受的工具才算数（与 `mcpAvailability` 同口径）。
const MCP_RUNTIME_STATUSES: &[&str] = &["idle", "starting", "ready", "backoff", "faulted"];
const MCP_STATUS_TAGS: &[(&str, &str)] = &[
    ("faulted", tags::MCP_FAULTED),
    ("backoff", tags::MCP_BACKOFF),
];
const MCP_TOOL_STATE_REMOVED: &str = "removed";
const MCP_TOOL_STATE_NEW: &str = "new";
const MCP_APPROVAL_BLOCKED: &str = "blocked";

const CLI_STATUS_REASONS: &[(&str, &str)] = &[
    ("not_found", reasons::CLI_NOT_FOUND),
    ("error", reasons::CLI_ERROR),
];
const CLI_STATUS_ON_DEMAND: &str = "on_demand";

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

fn non_empty_array(value: Option<&Value>) -> bool {
    value
        .and_then(Value::as_array)
        .is_some_and(|items| !items.is_empty())
}

fn rows(list: &Value) -> &[Value] {
    list.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn lookup(table: &[(&str, &'static str)], key: &str) -> Option<&'static str> {
    table.iter().find(|(k, _)| *k == key).map(|(_, v)| *v)
}

/// 一条输出：`id` 是引用目标（插进消息时用），`name` 是显示名。
fn entry(
    id: &str,
    name: &str,
    description: &str,
    reason: Option<&str>,
    tag: Option<&str>,
) -> Value {
    let shown = if name.is_empty() { id } else { name };
    let mut item = json!({
        "id": id,
        "name": shown,
        "description": description,
        "available": reason.is_none(),
    });
    if let Some(reason) = reason {
        item["reason"] = Value::from(reason);
    }
    if let Some(tag) = tag {
        item["tag"] = Value::from(tag);
    }
    item
}

/// 功力包（`power_pack_list`，camelCase）。
pub(super) fn pack_items(packs: &Value) -> Vec<Value> {
    rows(packs)
        .iter()
        .filter(|pack| !text(pack, "packId").is_empty())
        .map(|pack| {
            let tag = flag(pack, "pinned").then_some(tags::PACK_PINNED);
            let mut item = entry(
                text(pack, "packId"),
                text(pack, "name"),
                text(pack, "description"),
                None,
                tag,
            );
            let members = pack
                .get("members")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            item["count"] = Value::from(members);
            item
        })
        .collect()
}

/// 技能（`skill_db_list`，snake_case）。只读库里的行，不碰技能本身。
pub(super) fn skill_items(skills: &Value) -> Vec<Value> {
    rows(skills)
        .iter()
        .filter(|skill| !text(skill, "name").is_empty() && text(skill, "sync_error").is_empty())
        .map(|skill| {
            let name = text(skill, "name");
            let shown = Some(text(skill, "custom_name"))
                .filter(|n| !n.is_empty())
                .unwrap_or(name);
            let reason = (!flag(skill, "enabled")).then_some(reasons::SKILL_DISABLED);
            let tag = if flag(skill, "is_builtin") {
                Some(SKILL_BUILTIN_TAG)
            } else {
                lookup(SKILL_SOURCE_TAGS, text(skill, "source"))
            };
            entry(name, shown, text(skill, "description"), reason, tag)
        })
        .collect()
}

fn plugin_status_reason(status: &str) -> Option<&'static str> {
    match status {
        PLUGIN_STATUS_ENABLED => None,
        PLUGIN_STATUS_ENABLING => Some(reasons::PLUGIN_ENABLING),
        PLUGIN_STATUS_FAILED => Some(reasons::PLUGIN_FAILED),
        _ => Some(reasons::PLUGIN_DISABLED),
    }
}

fn declares_workspace(manifest: &Value) -> bool {
    non_empty_array(manifest.pointer("/contributions/workspaces"))
        || non_empty_array(manifest.get("workspaces"))
}

fn has_worker_skill(manifest: &Value) -> bool {
    let has_skill = manifest
        .get("agent_integration")
        .is_some_and(|v| !v.is_null())
        || non_empty_array(manifest.pointer("/contributions/skills"));
    non_empty_array(manifest.get("workers")) && has_skill
}

/// 插件（`plugin_list`，已滤掉卸载墓碑）；`resident` 是常驻插件 id。
pub(super) fn plugin_items(records: &Value, resident: &[String]) -> Vec<Value> {
    let mut seen: Vec<&str> = Vec::new();
    let mut items = Vec::new();
    for record in rows(records) {
        let id = text(record, "plugin_id");
        let manifest = record.get("manifest").unwrap_or(&Value::Null);
        if id.is_empty() || seen.contains(&id) {
            continue;
        }
        let workspace = declares_workspace(manifest);
        if !workspace && !has_worker_skill(manifest) {
            continue;
        }
        let tag = if workspace {
            tags::PLUGIN_WORKSPACE
        } else if resident.iter().any(|r| r == id) {
            tags::PLUGIN_RESIDENT
        } else {
            tags::PLUGIN_ON_DEMAND
        };
        let display = Some(text(manifest, "display_name"))
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| text(manifest, "name"));
        let reason = plugin_status_reason(text(record, "status"));
        seen.push(id);
        items.push(entry(
            id,
            display,
            text(manifest, "description"),
            reason,
            Some(tag),
        ));
    }
    items
}

/// MCP 服务器不可用的原因（`mcp_list_servers`，camelCase）。
pub(super) fn mcp_server_reason(server: &Value) -> Option<&'static str> {
    let status = text(server, "status");
    if let Some(reason) = lookup(MCP_STATUS_REASONS, status) {
        return Some(reason);
    }
    if !flag(server, "enabled") {
        return Some(reasons::MCP_DISABLED);
    }
    let usable = count(server, "toolCount") - count(server, "newToolCount");
    (!MCP_RUNTIME_STATUSES.contains(&status) || usable <= 0).then_some(reasons::MCP_NO_TOOLS)
}

fn mcp_tool_reason(tool: &Value, server_reason: Option<&'static str>) -> Option<&'static str> {
    if server_reason.is_some() {
        return server_reason;
    }
    if text(tool, "state") == MCP_TOOL_STATE_NEW {
        return Some(reasons::TOOL_PENDING_REVIEW);
    }
    if !flag(tool, "enabled") {
        return Some(reasons::TOOL_DISABLED);
    }
    (text(tool, "approvalState") == MCP_APPROVAL_BLOCKED).then_some(reasons::MCP_POLICY_BLOCKED)
}

/// 一台 MCP 服务器及其工具（`mcp_list_tools` 快照，camelCase）。服务器的 `id` 是它的名字
/// （与图形版引用同一目标），工具的 `id` 是模型侧规范名 `mcp__<服务器>__<工具>`。
pub(super) fn mcp_item(server: &Value, tools: &Value) -> Option<Value> {
    let name = text(server, "name");
    if name.is_empty() {
        return None;
    }
    let reason = mcp_server_reason(server);
    let tag = lookup(MCP_STATUS_TAGS, text(server, "status"));
    let tool_items: Vec<Value> = rows(tools)
        .iter()
        .filter(|tool| {
            text(tool, "state") != MCP_TOOL_STATE_REMOVED && !text(tool, "canonicalName").is_empty()
        })
        .map(|tool| {
            let title = Some(text(tool, "title")).filter(|t| !t.is_empty());
            entry(
                text(tool, "canonicalName"),
                title.unwrap_or_else(|| text(tool, "name")),
                text(tool, "description"),
                mcp_tool_reason(tool, reason),
                None,
            )
        })
        .collect();
    let usable = (count(server, "toolCount") - count(server, "newToolCount")).max(0);
    let mut item = entry(name, name, text(server, "description"), reason, tag);
    item["count"] = Value::from(usable);
    item["tools"] = Value::from(tool_items);
    Some(item)
}

/// CLI（`cli_list`，camelCase）。
pub(super) fn cli_items(tools: &Value) -> Vec<Value> {
    rows(tools)
        .iter()
        .filter(|tool| !text(tool, "name").is_empty())
        .map(|tool| {
            let status = text(tool, "status");
            let reason = lookup(CLI_STATUS_REASONS, status)
                .or_else(|| (!flag(tool, "enabled")).then_some(reasons::CLI_DISABLED));
            let tag = (status == CLI_STATUS_ON_DEMAND).then_some(tags::CLI_ON_DEMAND);
            let name = text(tool, "name");
            entry(name, name, text(tool, "summary"), reason, tag)
        })
        .collect()
}

/// 五组按固定顺序拼起来；某类没有数据就是空数组。
pub(super) fn groups(
    packs: Vec<Value>,
    skills: Vec<Value>,
    plugins: Vec<Value>,
    mcp: Vec<Value>,
    cli: Vec<Value>,
) -> Value {
    let ordered = [
        (kinds::PACK, packs),
        (kinds::SKILL, skills),
        (kinds::PLUGIN, plugins),
        (kinds::MCP, mcp),
        (kinds::CLI, cli),
    ];
    let list: Vec<Value> = ordered
        .into_iter()
        .map(|(kind, items)| json!({ "kind": kind, "items": items }))
        .collect();
    json!({ "groups": list })
}

#[cfg(test)]
#[path = "capabilities_tests.rs"]
mod tests;
