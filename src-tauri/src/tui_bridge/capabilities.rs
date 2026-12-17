//! `capabilities.list`：终端「/」菜单要的五类能力（功力包、技能、插件、MCP、CLI）。
//!
//! 数据全部取自图形版能力中心同一批宿主命令，只读：不启用、不安装、不运行任何能力，
//! MCP 工具只读快照（`refresh = false`，不拉起服务器进程）。某一类取失败只记日志、
//! 那一组给空数组，不让整个菜单出错。整形口径见 [`super::capabilities_shape`]。
//!
//! 与图形版的差别（都只会让终端少列或多列一点，不会放出图形版不让用的东西——真正调用时
//! 宿主还会按原规则校验）：
//! - 企业封存技能不合并（图形版前端另走企业目录合并）；
//! - 工作区插件不细查 `ui.workspace` 授权矩阵，已启用且声明了工作区就列；
//! - 会话模式不允许本地能力时图形版会把 MCP / CLI 标为不可用，这里不按会话模式区分。
//!
//! 插件、MCP 的授权标记与 CLI 的 `login` 见 [`super::capabilities_oauth`]。

use serde::Serialize;
use serde_json::Value;

use super::capabilities_oauth;
use super::capabilities_shape::{
    cli_items, groups, mcp_item, pack_items, plugin_items, skill_items,
};
use super::protocol::{optional_str, BridgeResult};
use super::threads::validate_thread_id;
use super::LOG_TARGET;
use crate::commands::error::CommandResult;
use crate::state::AppState;

/// 整形时存的是语言键的字段（不可用原因、小标签），发出前按宿主界面语言渲染。
const LOCALIZED_FIELDS: [&str; 2] = ["reason", "tag"];

/// 递归把 [`LOCALIZED_FIELDS`] 里的键换成文字（分组 → 条目 → MCP 工具）。
fn localize(value: &mut Value) {
    match value {
        Value::Array(list) => list.iter_mut().for_each(localize),
        Value::Object(map) => {
            for (field, inner) in map.iter_mut() {
                match inner {
                    Value::String(key) if LOCALIZED_FIELDS.contains(&field.as_str()) => {
                        *key = super::text::render(key, &[]);
                    }
                    _ => localize(inner),
                }
            }
        }
        _ => {}
    }
}

/// 命令结果转 JSON；失败（命令出错或序列化失败）记日志并当作没有数据。
fn to_json<T: Serialize>(what: &str, result: CommandResult<T>) -> Value {
    match result.map(serde_json::to_value) {
        Ok(Ok(value)) => value,
        Ok(Err(error)) => {
            tracing::warn!(target: LOG_TARGET, what, %error, "capability list not serializable");
            Value::Null
        }
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, what, code = %error.code, "capability list failed");
            Value::Null
        }
    }
}

async fn mcp_items(state: &AppState) -> Vec<Value> {
    let servers = to_json(
        "mcp",
        crate::commands::mcp::mcp_list_servers_inner(state).await,
    );
    let mut items = Vec::new();
    for server in servers.as_array().map(Vec::as_slice).unwrap_or_default() {
        let id = server
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let tools = if id.is_empty() {
            Value::Null
        } else {
            to_json(
                "mcp_tools",
                crate::commands::mcp_tools::mcp_list_tools_inner(state, id.clone(), false).await,
            )
        };
        if let Some(mut item) = mcp_item(server, &tools) {
            if !id.is_empty() {
                capabilities_oauth::mark_mcp(state, &id, &mut item).await;
            }
            items.push(item);
        }
    }
    items
}

/// `thread_id` 可选：现在只校验格式，结果不随对话变化（预留给按会话模式区分）。
pub(super) async fn list(params: &Value) -> BridgeResult {
    if let Some(raw) = optional_str(params, "thread_id") {
        validate_thread_id(raw)?;
    }
    let state = crate::host::app_state();
    let packs = to_json(
        "pack",
        crate::commands::power_pack::crud::power_pack_list_inner(state).await,
    );
    let skills = to_json(
        "skill",
        crate::commands::skills::db::skill_db_list_inner(state).await,
    );
    let plugins = to_json(
        "plugin",
        crate::commands::plugins::plugin_list_inner(state).await,
    );
    let resident: Vec<String> = crate::commands::plugins::plugin_resident_list_inner(state)
        .await
        .unwrap_or_else(|error| {
            tracing::warn!(target: LOG_TARGET, code = %error.code, "resident plugins failed");
            Vec::new()
        });
    let cli = to_json("cli", crate::commands::cli::cli_list_inner(state).await);
    let mut plugin_list = plugin_items(&plugins, &resident);
    capabilities_oauth::mark_plugins(state, &plugins, &mut plugin_list).await;
    let mut cli_list = cli_items(&cli);
    capabilities_oauth::mark_cli(state, &cli, &mut cli_list).await;
    let mut listing = groups(
        pack_items(&packs),
        skill_items(&skills),
        plugin_list,
        mcp_items(state).await,
        cli_list,
    );
    localize(&mut listing);
    Ok(listing)
}

#[cfg(test)]
mod localize_tests {
    use super::*;

    #[test]
    fn reasons_and_tags_are_rendered_other_fields_untouched() {
        let key = super::super::capabilities_shape::reasons::MCP_UNTRUSTED;
        let mut value = serde_json::json!({"groups": [{"kind": "mcp", "items": [
            {"id": "tui:bridge.x", "reason": key, "tools": [{"reason": key}]}
        ]}]});
        localize(&mut value);
        let item = &value["groups"][0]["items"][0];
        assert_ne!(item["reason"], key);
        assert_eq!(item["reason"], item["tools"][0]["reason"]);
        assert_eq!(item["id"], "tui:bridge.x");
    }
}
