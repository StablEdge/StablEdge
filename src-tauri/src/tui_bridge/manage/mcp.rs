//! `mcp.*`（能力 `mcp.manage`）：详情、启停、信任、工具、重连、测试、日志。只做包装，业务在
//! `crate::mcp::McpService`（图形版 MCP 页的命令调同一批方法）。配置增删和密钥在 [`super::mcp_config`]。
//!
//! `server_id` 认服务器 id，也认名字（`capabilities.list` 的 MCP 条目 `id` 是名字），同 `mcp.oauth.*`。

use serde_json::{json, Value};

use super::super::capabilities_shape::kinds;
use super::super::protocol::manage::methods;
use super::super::protocol::{required_str, BridgeResult};
use super::{
    bad_param, check_scope, enabled_param, host_error, notify_changed, to_json, unsupported, views,
    write_guard, BridgeError,
};
use crate::security::redaction::redact_and_truncate;
use crate::state::AppState;

/// 归这里分派的方法名前缀（`mcp.oauth.*` 已先被授权分派认走）。
pub(super) const PREFIX: &str = "mcp.";

/// scope 守卫里记的操作名（区别于图形版命令）。
const OP_SET_ENABLED: &str = "tui_mcp_set_enabled";
const OP_TRUST: &str = "tui_mcp_trust_server";
const OP_REVOKE: &str = "tui_mcp_revoke_trust";
const OP_TOOLS_ACCEPT: &str = "tui_mcp_accept_tool_changes";
const OP_TOOL_SET_ENABLED: &str = "tui_mcp_set_tool_enabled";
const OP_RESTART: &str = "tui_mcp_restart";
const OP_TEST: &str = "tui_mcp_test_connection";

const PARAM_SERVER_ID: &str = "server_id";
const PARAM_FINGERPRINT: &str = "expected_fingerprint";
const PARAM_REFRESH: &str = "refresh";
const PARAM_TOOLS: &str = "tools";
const PARAM_TOOL: &str = "tool";
const PARAM_TAIL: &str = "tail";

/// `mcp.logs` 默认 / 最多回几行；每行最多多少字。
const LOG_TAIL_DEFAULT: usize = 60;
const LOG_TAIL_MAX: usize = 400;
const LOG_LINE_MAX_CHARS: usize = 400;
/// 工具状态里算「待确认」的。
const PENDING_TOOL_STATES: [&str; 2] = ["new", "changed"];

pub(super) async fn dispatch(state: &AppState, method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::MCP_GET => get(state, params).await,
        methods::MCP_SET_ENABLED => set_enabled(state, params).await,
        methods::MCP_TRUST => trust(state, params).await,
        methods::MCP_REVOKE_TRUST => revoke_trust(state, params).await,
        methods::MCP_TOOLS_LIST => tools_list(state, params).await,
        methods::MCP_TOOLS_ACCEPT => tools_accept(state, params).await,
        methods::MCP_TOOL_SET_ENABLED => tool_set_enabled(state, params).await,
        methods::MCP_RESTART => restart(state, params).await,
        methods::MCP_TEST => test(state, params).await,
        methods::MCP_LOGS => logs(state, params).await,
        other => Err(unsupported(other)),
    }
}

/// `server_id` 参数解析成服务器 id（按 id 或名字）。
pub(super) async fn server_id(state: &AppState, params: &Value) -> Result<String, BridgeError> {
    let wanted = required_str(params, PARAM_SERVER_ID)?;
    Ok(super::super::oauth::mcp_server_id(state, wanted).await)
}

fn str_field<'a>(value: &'a Value, pointer: &str) -> &'a str {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn names(value: &Value, pointer: &str) -> Value {
    value.pointer(pointer).cloned().unwrap_or_else(|| json!([]))
}

/// `McpServerDetail`（camelCase）→ 桥视图。不带环境变量、请求头的值，密钥只带「有没有」。
pub(super) fn detail_view(detail: &Value) -> Value {
    let summary = detail.get("summary").unwrap_or(&Value::Null);
    let card = detail.get("trustCard").unwrap_or(&Value::Null);
    let draft = detail.pointer("/record/draft").unwrap_or(&Value::Null);
    let fingerprint = card.get("fingerprint").cloned().unwrap_or(Value::Null);
    let trusted = detail
        .get("trustedFingerprint")
        .cloned()
        .unwrap_or(Value::Null);
    let secrets: Vec<Value> = detail
        .get("secrets")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .map(|s| json!({ "key": s["key"], "name": s["name"], "set": s["set"] }))
        .collect();
    let dangers: Vec<Value> = card
        .get("dangers")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .map(|d| json!({ "kind": d["kind"], "detail": d["detail"] }))
        .collect();
    let pending = summary["newToolCount"].as_i64().unwrap_or(0)
        + summary["changedToolCount"].as_i64().unwrap_or(0);
    let mut view = json!({
        "item": views::mcp_item(summary),
        "transport": str_field(card, "/transport"),
        "tier": str_field(card, "/tier"),
        "command": card["resolvedCommand"],
        "args": names(card, "/args"),
        "cwd": card["cwd"],
        "url": card["url"],
        "env_names": names(card, "/envNames"),
        "header_names": names(card, "/headerNames"),
        "fingerprint": fingerprint,
        "trusted": !trusted.is_null() && trusted == fingerprint,
        "dangers": dangers,
        "problems": names(card, "/problems"),
        "tool_count": summary["toolCount"],
        "tools_pending": pending,
        "secrets": secrets,
        "config": {
            "name": str_field(draft, "/name"),
            "transport": str_field(draft, "/transport"),
            "command": draft["command"],
            "args": names(draft, "/args"),
            "cwd": draft["cwd"],
            "url": draft["url"],
            "description": draft["description"],
        },
    });
    if let Some(error) = summary.get("lastError").filter(|e| !e.is_null()) {
        view["last_error"] = json!({ "code": error["code"], "message": error["message"] });
    }
    view
}

async fn get(state: &AppState, params: &Value) -> BridgeResult {
    let id = server_id(state, params).await?;
    let detail = state.mcp.get_server(id).await.map_err(host_error)?;
    Ok(detail_view(&to_json(&detail)))
}

/// 写完后回这一项的视图（再取一次摘要）。
async fn item_of(state: &AppState, id: String) -> BridgeResult {
    let detail = state.mcp.get_server(id).await.map_err(host_error)?;
    Ok(views::mcp_item(&to_json(&detail.summary)))
}

async fn set_enabled(state: &AppState, params: &Value) -> BridgeResult {
    let id = server_id(state, params).await?;
    let enabled = enabled_param(params)?;
    let summary = {
        let _guard = write_guard(state, OP_SET_ENABLED).await?;
        state
            .mcp
            .set_enabled(id.clone(), enabled)
            .await
            .map_err(host_error)?
    };
    notify_changed(kinds::MCP, Some(&id));
    Ok(views::mcp_item(&to_json(&summary)))
}

async fn trust(state: &AppState, params: &Value) -> BridgeResult {
    let id = server_id(state, params).await?;
    let fingerprint = required_str(params, PARAM_FINGERPRINT)?.to_owned();
    let detail = {
        let _guard = write_guard(state, OP_TRUST).await?;
        state
            .mcp
            .trust_server(id.clone(), Some(fingerprint))
            .await
            .map_err(host_error)?
    };
    notify_changed(kinds::MCP, Some(&id));
    Ok(views::mcp_item(&to_json(&detail.summary)))
}

async fn revoke_trust(state: &AppState, params: &Value) -> BridgeResult {
    let id = server_id(state, params).await?;
    {
        let _guard = write_guard(state, OP_REVOKE).await?;
        state
            .mcp
            .revoke_trust(id.clone())
            .await
            .map_err(host_error)?;
    }
    notify_changed(kinds::MCP, Some(&id));
    item_of(state, id).await
}

/// `McpToolView`（camelCase）→ 桥视图。
pub(super) fn tool_view(tool: &Value) -> Value {
    let tool_state = str_field(tool, "/state");
    json!({
        "name": tool["name"],
        "title": tool["title"],
        "description": tool["description"],
        "enabled": tool["enabled"],
        "state": tool_state,
        "approval_state": tool["approvalState"],
        "pending": PENDING_TOOL_STATES.contains(&tool_state),
    })
}

async fn tools_of(state: &AppState, id: String, refresh: bool) -> Result<Value, BridgeError> {
    let tools = crate::commands::mcp_tools::mcp_list_tools_inner(state, id, refresh)
        .await
        .map_err(host_error)?;
    let views: Vec<Value> = tools.iter().map(|t| tool_view(&to_json(t))).collect();
    Ok(Value::from(views))
}

async fn tools_list(state: &AppState, params: &Value) -> BridgeResult {
    let id = server_id(state, params).await?;
    let refresh = params.get(PARAM_REFRESH).and_then(Value::as_bool) == Some(true);
    Ok(json!({ "tools": tools_of(state, id, refresh).await? }))
}

/// `tools` 可选：字符串数组；给了别的类型当参数错。
fn tool_names(params: &Value) -> Result<Option<Vec<String>>, BridgeError> {
    let Some(raw) = params.get(PARAM_TOOLS).filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    raw.as_array()
        .and_then(|items| {
            items
                .iter()
                .map(|item| item.as_str().map(str::to_owned))
                .collect::<Option<Vec<_>>>()
        })
        .map(Some)
        .ok_or_else(|| bad_param(PARAM_TOOLS))
}

async fn tools_accept(state: &AppState, params: &Value) -> BridgeResult {
    let id = server_id(state, params).await?;
    let wanted = tool_names(params)?;
    let accepted = {
        let _guard = write_guard(state, OP_TOOLS_ACCEPT).await?;
        state
            .mcp
            .accept_tool_changes(id.clone(), wanted)
            .await
            .map_err(host_error)?
    };
    notify_changed(kinds::MCP, Some(&id));
    Ok(json!({ "accepted": accepted, "tools": tools_of(state, id, false).await? }))
}

async fn tool_set_enabled(state: &AppState, params: &Value) -> BridgeResult {
    let id = server_id(state, params).await?;
    let tool = required_str(params, PARAM_TOOL)?.to_owned();
    let enabled = enabled_param(params)?;
    {
        let _guard = write_guard(state, OP_TOOL_SET_ENABLED).await?;
        state
            .mcp
            .set_tool_enabled(id.clone(), tool, enabled)
            .await
            .map_err(host_error)?;
    }
    notify_changed(kinds::MCP, Some(&id));
    Ok(json!({ "tools": tools_of(state, id, false).await? }))
}

async fn restart(state: &AppState, params: &Value) -> BridgeResult {
    let id = server_id(state, params).await?;
    let summary = {
        let _guard = write_guard(state, OP_RESTART).await?;
        state.mcp.restart(id.clone()).await.map_err(host_error)?
    };
    notify_changed(kinds::MCP, Some(&id));
    Ok(views::mcp_item(&to_json(&summary)))
}

/// 测试要连服务器（可能走网络）：只核对作用域、不持写锁。
async fn test(state: &AppState, params: &Value) -> BridgeResult {
    let id = server_id(state, params).await?;
    check_scope(state, OP_TEST)?;
    let result = to_json(&state.mcp.test_connection(id.clone()).await);
    notify_changed(kinds::MCP, Some(&id));
    let mut view = json!({
        "ok": result["ok"],
        "elapsed_ms": result["elapsedMs"],
        "protocol_version": result["protocolVersion"],
        "tool_count": result["toolCount"],
    });
    if let Some(error) = result.get("error").filter(|e| !e.is_null()) {
        view["error"] = json!({ "code": error["code"], "message": error["message"] });
    }
    Ok(view)
}

/// 日志合成一列文字（stderr 尾部、事件、最近调用），每行都过一遍脱敏。
pub(super) fn log_lines(logs: &Value, tail: usize) -> Vec<String> {
    let list = |key: &str| {
        logs.get(key)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let mut lines: Vec<String> = list("stderr")
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();
    lines.extend(
        list("events")
            .iter()
            .map(|e| format!("[{}] {}", str_field(e, "/kind"), str_field(e, "/message"))),
    );
    lines.extend(list("recentCalls").iter().map(|c| {
        format!(
            "{} {}ms {} {}",
            str_field(c, "/tool"),
            c["durationMs"].as_i64().unwrap_or(0),
            str_field(c, "/approval"),
            str_field(c, "/errorCode"),
        )
    }));
    let skip = lines.len().saturating_sub(tail);
    lines
        .into_iter()
        .skip(skip)
        .map(|line| redact_and_truncate(line.trim_end(), LOG_LINE_MAX_CHARS))
        .collect()
}

async fn logs(state: &AppState, params: &Value) -> BridgeResult {
    let id = server_id(state, params).await?;
    let tail = match params.get(PARAM_TAIL) {
        None | Some(Value::Null) => LOG_TAIL_DEFAULT,
        Some(raw) => raw
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .ok_or_else(|| bad_param(PARAM_TAIL))?
            .min(LOG_TAIL_MAX),
    };
    let logs = state.mcp.logs(id).await.map_err(host_error)?;
    Ok(json!({ "lines": log_lines(&to_json(&logs), tail) }))
}

#[cfg(test)]
#[path = "mcp_tests.rs"]
mod tests;
