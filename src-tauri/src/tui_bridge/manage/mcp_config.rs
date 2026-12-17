//! MCP 配置（能力 `mcp.config`，K5-A 字段表单）：`mcp.upsert` / `mcp.delete` / `mcp.secret.set` /
//! `mcp.secret.delete`。业务在 `crate::mcp::McpService`，图形版 MCP 页的命令调同一批方法。
//!
//! 改已有服务器时只改表单给了的字段：环境变量、请求头、超时、审批等表单里没有的设置原样保留；
//! 启动指纹变了服务层会把服务器打回「待信任」。密钥值只进钥匙串，不进日志、不回客户端。

use serde_json::{json, Value};

use super::super::capabilities_shape::kinds;
use super::super::protocol::{optional_str, required_str, BridgeResult};
use super::mcp::{detail_view, server_id};
use super::{
    bad_param, host_error, notify_changed, require_confirm, to_json, write_guard, BridgeError,
};
use crate::mcp::types::McpServerDraft;
use crate::state::AppState;

/// scope 守卫里记的操作名（区别于图形版命令）。
const OP_UPSERT: &str = "tui_mcp_upsert_server";
const OP_DELETE: &str = "tui_mcp_delete_server";
const OP_SECRET_SET: &str = "tui_mcp_set_secret";
const OP_SECRET_DELETE: &str = "tui_mcp_delete_secret";

const PARAM_SERVER_ID: &str = "server_id";
const PARAM_CONFIG: &str = "config";
const PARAM_KEY: &str = "key";
const PARAM_VALUE: &str = "value";
/// 表单字段（`config` 里的键）。
const FIELD_NAME: &str = "name";
const FIELD_TRANSPORT: &str = "transport";
const FIELD_COMMAND: &str = "command";
const FIELD_ARGS: &str = "args";
const FIELD_CWD: &str = "cwd";
const FIELD_URL: &str = "url";
const FIELD_DESCRIPTION: &str = "description";

/// 可选文字字段：没给 / null 是「不改」，给了别的类型是参数错；值去掉首尾空白。
fn field(config: &Value, key: &str) -> Result<Option<String>, BridgeError> {
    match config.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.trim().to_owned())),
        Some(_) => Err(bad_param(key)),
    }
}

/// 空字符串清掉可选字段。
fn optional(text: String) -> Option<String> {
    Some(text).filter(|t| !t.is_empty())
}

/// 把表单字段盖到草稿上（纯函数）：给了的字段才改；名字、传输方式不能改成空。
pub(super) fn apply(
    mut draft: McpServerDraft,
    config: &Value,
) -> Result<McpServerDraft, BridgeError> {
    if let Some(name) = field(config, FIELD_NAME)? {
        draft.name = optional(name).ok_or_else(|| bad_param(FIELD_NAME))?;
    }
    if let Some(transport) = field(config, FIELD_TRANSPORT)? {
        draft.transport = optional(transport).ok_or_else(|| bad_param(FIELD_TRANSPORT))?;
    }
    if let Some(command) = field(config, FIELD_COMMAND)? {
        draft.command = optional(command);
    }
    if let Some(cwd) = field(config, FIELD_CWD)? {
        draft.cwd = optional(cwd);
    }
    if let Some(url) = field(config, FIELD_URL)? {
        draft.url = optional(url);
    }
    if let Some(description) = field(config, FIELD_DESCRIPTION)? {
        draft.description = optional(description);
    }
    if let Some(args) = config.get(FIELD_ARGS).filter(|v| !v.is_null()) {
        draft.args = args
            .as_array()
            .and_then(|items| {
                items
                    .iter()
                    .map(|item| item.as_str().map(str::to_owned))
                    .collect::<Option<Vec<_>>>()
            })
            .ok_or_else(|| bad_param(FIELD_ARGS))?;
    }
    Ok(draft)
}

/// `{server_id?, config}`：不给 `server_id` 是新建（`config.name` 必填）。
pub(super) async fn upsert(state: &AppState, params: &Value) -> BridgeResult {
    let config = params
        .get(PARAM_CONFIG)
        .filter(|v| v.is_object())
        .ok_or_else(|| bad_param(PARAM_CONFIG))?;
    let existing = match optional_str(params, PARAM_SERVER_ID) {
        Some(_) => Some(server_id(state, params).await?),
        None => None,
    };
    let base = match &existing {
        Some(id) => {
            let detail = state.mcp.get_server(id.clone()).await.map_err(host_error)?;
            detail.record.draft
        }
        None => McpServerDraft::named(required_str(config, FIELD_NAME)?),
    };
    let draft = apply(base, config)?;
    let detail = {
        let _guard = write_guard(state, OP_UPSERT).await?;
        state
            .mcp
            .upsert_server(existing, draft)
            .await
            .map_err(host_error)?
    };
    notify_changed(kinds::MCP, Some(&detail.record.id));
    Ok(detail_view(&to_json(&detail)))
}

/// `{server_id, confirm: true}`：连同专用密钥、信任、快照、规则一起删。
pub(super) async fn delete(state: &AppState, params: &Value) -> BridgeResult {
    require_confirm(params)?;
    let id = server_id(state, params).await?;
    let deleted = {
        let _guard = write_guard(state, OP_DELETE).await?;
        state
            .mcp
            .delete_server(id.clone())
            .await
            .map_err(host_error)?
    };
    notify_changed(kinds::MCP, Some(&id));
    Ok(json!({ "deleted": deleted }))
}

/// 密钥状态（不带值）。
async fn secrets_of(state: &AppState, id: String) -> BridgeResult {
    let secrets = state.mcp.secret_status_of(id).await.map_err(host_error)?;
    let list: Vec<Value> = secrets
        .iter()
        .map(|s| json!({ "key": s.key, "name": s.name, "set": s.set }))
        .collect();
    Ok(json!({ "secrets": list }))
}

/// `{server_id, key, value}`：值只进钥匙串（服务层停掉在跑的进程，下次用新值启动）。
pub(super) async fn secret_set(state: &AppState, params: &Value) -> BridgeResult {
    let id = server_id(state, params).await?;
    let key = required_str(params, PARAM_KEY)?.to_owned();
    let value = required_str(params, PARAM_VALUE)?.to_owned();
    {
        let _guard = write_guard(state, OP_SECRET_SET).await?;
        state
            .mcp
            .set_secret(id.clone(), key, value)
            .await
            .map_err(host_error)?;
    }
    notify_changed(kinds::MCP, Some(&id));
    secrets_of(state, id).await
}

/// `{server_id, key}`。
pub(super) async fn secret_delete(state: &AppState, params: &Value) -> BridgeResult {
    let id = server_id(state, params).await?;
    let key = required_str(params, PARAM_KEY)?.to_owned();
    {
        let _guard = write_guard(state, OP_SECRET_DELETE).await?;
        state
            .mcp
            .delete_secret(id.clone(), key)
            .await
            .map_err(host_error)?;
    }
    notify_changed(kinds::MCP, Some(&id));
    secrets_of(state, id).await
}
