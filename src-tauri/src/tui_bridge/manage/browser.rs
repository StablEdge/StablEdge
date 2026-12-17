//! 密码保管箱与 Agent 浏览器设置（C9，能力 `browser.vault` / `agent_browser.settings`），常量在
//! `protocol::browser`。业务在 `commands::browser_credential_core` 与
//! `commands::agent_browser_settings_core`，图形版命令调同一批函数。`routes.rs` 在链尾问 [`handles`]。
//!
//! - 应答字段 snake_case（图形版 DTO 是 camelCase，这里另拼）；列表和应答里都没有密码；
//! - `owner` 只认 `user` / `agent`（缺省 `user`），别的回 `TUI_BRIDGE_BROWSER_OWNER_INVALID`；带 `id` 的
//!   upsert 与 delete 只认属于这个 `owner` 的条目；
//! - 密码原样取（不去空白），只放进 `Zeroizing`；整行请求在敏感方法表里，分派完由连接清零；
//! - 删除和清空记住的站点选择要 `confirm: true`，在取宿主状态之前先查；
//! - 主密钥取不到、数据库打不开统一回 `TUI_BRIDGE_BROWSER_VAULT_UNAVAILABLE`，其余保管箱错误原样透传。

use serde_json::{json, Value};
use zeroize::Zeroizing;

use super::super::protocol::browser::{changed_kinds, codes, methods, METHOD_PREFIXES};
use super::super::protocol::{required_str, BridgeError, BridgeResult};
use super::super::text::localized;
use super::super::LOG_TARGET;
use super::{
    bad_param, has_prefix, host_error, notify_changed, require_confirm, scope_token, to_json,
    unsupported, BUSY,
};
use crate::commands::agent_browser_settings_core as settings_core;
use crate::commands::browser_credential::{codes as vault_codes, BrowserCredentialSummary};
use crate::commands::browser_credential_core::{self as vault_core, OwnerCheck, UpsertInput};
use crate::commands::error::SerializableError;
use crate::settings_core::SettingsInitiator;
use crate::state::AppState;

/// 写入的发起方：`settings_changed{section: "browser"}` 由 core 发（终端管理面板的 `manage_changed` 照旧由这里发）。
const TERMINAL: SettingsInitiator = SettingsInitiator::Terminal;

/// 本族的文案键（`tui:bridge.browser.*`）。
mod text_keys {
    pub const OWNER_INVALID: &str = "tui:bridge.browser.ownerInvalid";
    pub const VAULT_UNAVAILABLE: &str = "tui:bridge.browser.vaultUnavailable";
    /// 带 `{{mode}}`。
    pub const MODE_INVALID: &str = "tui:bridge.browser.modeInvalid";
}

/// 参数名。
const PARAM_OWNER: &str = "owner";
const PARAM_ID: &str = "id";
const PARAM_DOMAIN: &str = "domain";
const PARAM_USERNAME: &str = "username";
const PARAM_PASSWORD: &str = "password";
const PARAM_LOGIN_MODE: &str = "login_mode";
/// `MODE_INVALID` 文案的插值名。
const TEXT_PARAM_MODE: &str = "mode";
/// 应答字段。
const FIELD_ITEMS: &str = "items";
const FIELD_ITEM: &str = "item";
const FIELD_DELETED: &str = "deleted";

/// 这个方法归不归这里分派。
pub(in crate::tui_bridge) fn handles(method: &str) -> bool {
    has_prefix(method, &METHOD_PREFIXES)
}

/// 破坏性操作：先查 `confirm`。
fn needs_confirm(method: &str) -> bool {
    matches!(
        method,
        methods::CREDENTIALS_DELETE | methods::LOGIN_CHOICES_CLEAR
    )
}

pub(in crate::tui_bridge) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    if needs_confirm(method) {
        require_confirm(params)?;
    }
    let state = app_state()?;
    match method {
        methods::CREDENTIALS_LIST => list(state, params),
        methods::CREDENTIALS_UPSERT => upsert(state, params).await,
        methods::CREDENTIALS_DELETE => delete(state, params).await,
        methods::SETTINGS_GET => Ok(to_json(&settings_core::get(state).await)),
        methods::SETTINGS_SET => settings_set(state, params).await,
        methods::LOGIN_CHOICES_CLEAR => choices_clear(state).await,
        other => Err(unsupported(other)),
    }
}

/// 宿主状态（经宿主上下文取）；还没就绪时回 `TUI_BRIDGE_NOT_READY`。
fn app_state() -> Result<&'static AppState, BridgeError> {
    crate::host::context()
        .ok()
        .and_then(|context| context.try_state())
        .ok_or_else(|| localized(super::codes::NOT_READY, BUSY, &[]))
}

fn owner_invalid() -> BridgeError {
    localized(codes::OWNER_INVALID, text_keys::OWNER_INVALID, &[])
}

/// `owner`：缺省或 null 为 `user`；不是字符串、或不是 `user` / `agent` 回 `OWNER_INVALID`。
fn owner_param(params: &Value) -> Result<&'static str, BridgeError> {
    let raw = match params.get(PARAM_OWNER) {
        None | Some(Value::Null) => None,
        Some(Value::String(owner)) => Some(owner.as_str()),
        Some(_) => return Err(owner_invalid()),
    };
    vault_core::owner(raw).map_err(|_| owner_invalid())
}

/// `password`：原样取（不去空白），空串是参数错；只放进 `Zeroizing`。
fn password_param(params: &Value) -> Result<Zeroizing<String>, BridgeError> {
    params
        .get(PARAM_PASSWORD)
        .and_then(Value::as_str)
        .filter(|password| !password.is_empty())
        .map(|password| Zeroizing::new(password.to_owned()))
        .ok_or_else(|| bad_param(PARAM_PASSWORD))
}

/// `id`：缺省、null 或空白都是新建。
fn id_param(params: &Value) -> Result<Option<&str>, BridgeError> {
    match params.get(PARAM_ID) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(id)) => Ok(Some(id.trim()).filter(|id| !id.is_empty())),
        Some(_) => Err(bad_param(PARAM_ID)),
    }
}

/// 保管箱错误：打不开（主密钥、数据库）归成 `VAULT_UNAVAILABLE`，其余原样透传。
fn vault_error(error: SerializableError) -> BridgeError {
    let unavailable = [vault_codes::DB_OPEN_FAILED, vault_codes::CRYPTO_FAILED];
    if !unavailable.contains(&error.code.as_str()) {
        return host_error(error);
    }
    tracing::warn!(
        target: LOG_TARGET,
        code = error.code.as_str(),
        message = error.message.as_str(),
        "tui browser vault unavailable"
    );
    localized(codes::VAULT_UNAVAILABLE, text_keys::VAULT_UNAVAILABLE, &[])
}

/// 一条保管箱条目（snake_case；没有密码字段）。
fn item_view(item: &BrowserCredentialSummary) -> Value {
    json!({
        "id": item.id,
        "domain": item.domain,
        "username": item.username,
        "owner": item.owner,
        "verified": item.verified,
        "updated_at": item.updated_at,
    })
}

fn items_view(items: &[BrowserCredentialSummary]) -> Value {
    Value::Array(items.iter().map(item_view).collect())
}

fn list(state: &AppState, params: &Value) -> BridgeResult {
    let owner = owner_param(params)?;
    let items = vault_core::list(state, owner).map_err(vault_error)?;
    Ok(json!({ FIELD_ITEMS: items_view(&items) }))
}

async fn upsert(state: &AppState, params: &Value) -> BridgeResult {
    let owner = owner_param(params)?;
    let id = id_param(params)?;
    let domain = required_str(params, PARAM_DOMAIN)?;
    let username = required_str(params, PARAM_USERNAME)?;
    let password = password_param(params)?;
    let token = scope_token(state)?;
    let input = UpsertInput {
        id,
        domain,
        username,
        password: &password,
        owner,
        owner_check: OwnerCheck::Verify,
    };
    let item = vault_core::upsert(state, &token, input, TERMINAL)
        .await
        .map_err(vault_error)?;
    notify_changed(changed_kinds::VAULT, Some(&item.id));
    Ok(json!({ FIELD_ITEM: item_view(&item) }))
}

async fn delete(state: &AppState, params: &Value) -> BridgeResult {
    let owner = owner_param(params)?;
    let id = required_str(params, PARAM_ID)?;
    let token = scope_token(state)?;
    let deleted = vault_core::delete(state, &token, Some(owner), id, TERMINAL)
        .await
        .map_err(vault_error)?;
    if deleted {
        notify_changed(changed_kinds::VAULT, Some(id));
    }
    let items = vault_core::list(state, owner).map_err(vault_error)?;
    Ok(json!({ FIELD_DELETED: deleted, FIELD_ITEMS: items_view(&items) }))
}

/// `login_mode`：缺了是参数错，不认得回 `MODE_INVALID`（带原值）。
fn mode_param(params: &Value) -> Result<crate::agent_browser::settings::LoginMode, BridgeError> {
    let raw = required_str(params, PARAM_LOGIN_MODE)?;
    settings_core::parse_login_mode(raw).ok_or_else(|| {
        localized(
            codes::MODE_INVALID,
            text_keys::MODE_INVALID,
            &[(TEXT_PARAM_MODE, raw)],
        )
    })
}

async fn settings_set(state: &AppState, params: &Value) -> BridgeResult {
    let mode = mode_param(params)?;
    let token = scope_token(state)?;
    let snapshot = settings_core::set_login_mode(state, &token, mode, TERMINAL)
        .await
        .map_err(host_error)?;
    notify_changed(changed_kinds::SETTINGS, None);
    Ok(to_json(&snapshot))
}

async fn choices_clear(state: &AppState) -> BridgeResult {
    let token = scope_token(state)?;
    let snapshot = settings_core::clear_login_choices(state, &token, TERMINAL)
        .await
        .map_err(host_error)?;
    notify_changed(changed_kinds::SETTINGS, None);
    Ok(to_json(&snapshot))
}

#[cfg(test)]
#[path = "browser_tests.rs"]
mod tests;
