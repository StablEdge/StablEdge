//! `capabilities.list` 条目上的授权标记（对齐稿 v2 §9.5「终端版 17:4x」F）：
//!
//! - 插件、MCP：声明了 OAuth 的条目带 `needs_oauth: true` 和 `oauth_authorized`（插件：每个 OAuth
//!   凭据都已授权；MCP：钥匙串里有令牌、运行时也没判定要重新登录）；没声明的不带；
//! - CLI：目录条目、现在没登录（未登录、要重新登录、状态不明）的带 `login: "device" | "terminal"`；
//!   已登录、正在登录、版本不受支持、不是目录条目（不需要登录）的一律不带——客户端见到 `login` 就当要登录。
//!
//! 只读宿主缓存，不联网；CLI 状态宿主还没查过时查一次（同图形版打开 CLI 页）。整形口径不动
//! （[`super::capabilities_shape`]），这里只往整好的条目上加字段。

use serde_json::Value;

use super::LOG_TARGET;
use crate::cli::catalog::types::{CliAuthState, LoginSpec};
use crate::plugin::oauth::service::{KIND_OAUTH2, STATUS_AUTHORIZED};
use crate::state::AppState;

const NEEDS_OAUTH: &str = "needs_oauth";
const OAUTH_AUTHORIZED: &str = "oauth_authorized";
const LOGIN: &str = "login";
const LOGIN_DEVICE: &str = "device";
const LOGIN_TERMINAL: &str = "terminal";

fn item_id(item: &Value) -> Option<String> {
    item.get("id").and_then(Value::as_str).map(str::to_owned)
}

fn rows(list: &Value) -> &[Value] {
    list.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn set_oauth(item: &mut Value, authorized: bool) {
    item[NEEDS_OAUTH] = Value::Bool(true);
    item[OAUTH_AUTHORIZED] = Value::Bool(authorized);
}

/// 插件记录（`plugin_list` 的 JSON）声明了 OAuth 凭据。
fn declares_oauth(records: &Value, plugin_id: &str) -> bool {
    rows(records)
        .iter()
        .filter(|record| record.get("plugin_id").and_then(Value::as_str) == Some(plugin_id))
        .filter_map(|record| record.pointer("/manifest/credentials")?.as_array())
        .flatten()
        .any(|credential| credential.get("kind").and_then(Value::as_str) == Some(KIND_OAUTH2))
}

/// 插件条目：先按清单筛，再问服务层每个 OAuth 凭据的状态。
pub(super) async fn mark_plugins(state: &AppState, records: &Value, items: &mut [Value]) {
    for item in items.iter_mut() {
        let Some(plugin_id) = item_id(item) else {
            continue;
        };
        if !declares_oauth(records, &plugin_id) {
            continue;
        }
        match crate::plugin::oauth::service::status(state, &plugin_id).await {
            Ok(rows) if rows.is_empty() => {}
            Ok(rows) => set_oauth(item, rows.iter().all(|row| row.status == STATUS_AUTHORIZED)),
            Err(error) => {
                tracing::warn!(target: LOG_TARGET, code = %error.code, "plugin oauth status failed");
                set_oauth(item, false);
            }
        }
    }
}

/// MCP 条目（`server_id` 是服务器 id；条目 `id` 是名字）。
pub(super) async fn mark_mcp(state: &AppState, server_id: &str, item: &mut Value) {
    match crate::mcp::oauth::service::status(&state.mcp, server_id).await {
        Ok(status) if status.configured => set_oauth(item, status.signed_in && !status.needs_auth),
        Ok(_) => {}
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, code = error.code, "mcp oauth status failed");
        }
    }
}

/// 登记的工具名 → 目录条目 id：登记表里记了 `catalog_id` 的用它，否则按目录条目的命令名找；
/// 都没有就不是目录条目（不需要登录）。
pub(super) fn catalog_id_of(name: &str, registered: Option<&str>) -> Option<String> {
    registered
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            crate::cli::catalog::cli_entries()
                .find(|entry| entry.bin == name)
                .map(|entry| entry.id.clone())
        })
}

/// 现在要不要登录、用哪种方式。
fn login_kind(spec: &LoginSpec, state: CliAuthState) -> Option<&'static str> {
    let needed = matches!(
        state,
        CliAuthState::LoggedOut | CliAuthState::NeedsRelogin | CliAuthState::Unknown
    );
    needed.then_some(match spec {
        LoginSpec::DeviceCode { .. } => LOGIN_DEVICE,
        LoginSpec::Terminal { .. } => LOGIN_TERMINAL,
    })
}

/// CLI 条目（`tools` 是 `cli_list` 的 JSON，camelCase）；不可用的条目不查。
pub(super) async fn mark_cli(state: &AppState, tools: &Value, items: &mut [Value]) {
    let user_root = state.user_root();
    for item in items.iter_mut() {
        let Some(name) = item_id(item) else {
            continue;
        };
        if item.get("available").and_then(Value::as_bool) != Some(true) {
            continue;
        }
        let registered = rows(tools)
            .iter()
            .find(|tool| tool.get("name").and_then(Value::as_str) == Some(name.as_str()))
            .and_then(|tool| tool.get("catalogId").and_then(Value::as_str));
        let Some(catalog_id) = catalog_id_of(&name, registered) else {
            continue;
        };
        let Ok(entry) = crate::cli::catalog::find_cli(&catalog_id) else {
            continue;
        };
        let current = match crate::cli::catalog::auth::current(&catalog_id) {
            Some(status) => status.state,
            None => crate::cli::catalog::login::service::status(&user_root, &catalog_id)
                .await
                .map_or(CliAuthState::Unknown, |status| status.state),
        };
        if let Some(kind) = login_kind(&entry.login, current) {
            item[LOGIN] = Value::from(kind);
        }
    }
}

#[cfg(test)]
#[path = "capabilities_oauth_tests.rs"]
mod tests;
