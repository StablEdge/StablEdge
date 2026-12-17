//! 本族共用的小工具：取参数、签令牌、取守卫、宿主错误转桥错误、宿主侧二次确认。

use serde::Serialize;
use serde_json::Value;
use tokio::sync::RwLockReadGuard;

use crate::channel::config::{ConnectorProvider, RemotePermission};
use crate::commands::error::SerializableError;
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use crate::tui_bridge::mobile::keys as mobile_keys;
use crate::tui_bridge::mode::keys::BAD_PARAM;
use crate::tui_bridge::protocol::{codes, manage, BridgeError, BridgeResult};
use crate::tui_bridge::text::localized;

/// 参数名。
pub(super) mod params {
    pub const PROVIDER: &str = "provider";
    pub const ACCOUNT_ID: &str = "account_id";
    pub const PEER_ID: &str = "peer_id";
    pub const ENABLED: &str = "enabled";
    pub const CONFIRM: &str = "confirm";
    pub const PERMISSION: &str = "permission";
    pub const MODEL_KEY: &str = "model_key";
    pub const SECRET: &str = "secret";
    pub const SESSION_ID: &str = "session_id";
    pub const VERIFY_CODE: &str = "verify_code";
    pub const CONFIRM_IDENTITY_CHANGE: &str = "confirm_identity_change";
    pub const PLUGIN_ID: &str = "plugin_id";
    pub const REPLACE_CONFLICTS: &str = "replace_conflicts";
    pub const PURGE_DATA: &str = "purge_data";
    pub const PACKAGE_PATH: &str = "package_path";
    pub const PREVIEW_ID: &str = "preview_id";
    pub const DEVELOPER_MODE: &str = "developer_mode";
    pub const GRANTED_OPTIONAL_PERMISSIONS: &str = "granted_optional_permissions";
    pub const APPROVE_TRUSTED_WORKERS: &str = "approve_trusted_workers";
}

/// 文案键（`src/i18n/locales/<lang>/tui.json` 的 `bridge` 组）。确认码的键归 t1c（`protocol_manage`）。
pub(super) mod keys {
    pub const CONFIRM_REQUIRED: &str = "tui:bridge.manage.confirmRequired";
    pub const STALE: &str = "tui:bridge.manage.stale";
    /// `{{path}}`。
    pub const PACKAGE_INVALID: &str = "tui:bridge.plugin.packageInvalid";
    /// `{{provider}}`。
    pub const LOGIN_UNSUPPORTED: &str = "tui:bridge.channel.loginUnsupported";
}

/// 错误对象里另带的字段名。
pub(super) mod fields {
    /// 缺的是哪一项确认（`confirm` / `developer_mode`）。
    pub const FIELD: &str = "field";
    /// 顶栏分区被哪些已启用插件占着。
    pub const CONFLICTS: &str = "conflicts";
    pub const PATH: &str = "path";
    pub const PROVIDER: &str = "provider";
}

pub(super) fn bad_param(name: &str) -> BridgeError {
    localized(codes::BAD_REQUEST, BAD_PARAM, &[("name", name)])
}

/// 必填布尔参数。
pub(super) fn required_bool(params: &Value, key: &str) -> Result<bool, BridgeError> {
    params
        .get(key)
        .and_then(Value::as_bool)
        .ok_or_else(|| bad_param(key))
}

/// 可选布尔参数：没给按假；给了但不是布尔算参数错。
pub(super) fn flag(params: &Value, key: &str) -> Result<bool, BridgeError> {
    match params.get(key) {
        None | Some(Value::Null) => Ok(false),
        Some(value) => value.as_bool().ok_or_else(|| bad_param(key)),
    }
}

/// 渠道 slug → 渠道；不认识算参数错。
pub(super) fn provider(params: &Value) -> Result<ConnectorProvider, BridgeError> {
    optional_provider(params)?.ok_or_else(|| bad_param(params::PROVIDER))
}

pub(super) fn optional_provider(params: &Value) -> Result<Option<ConnectorProvider>, BridgeError> {
    match crate::tui_bridge::protocol::optional_str(params, params::PROVIDER) {
        None => Ok(None),
        Some(slug) => ConnectorProvider::from_slug(slug)
            .map(Some)
            .ok_or_else(|| bad_param(params::PROVIDER)),
    }
}

/// 权限档：没给按新账号默认（最小档只读）。
pub(super) fn permission(params: &Value) -> Result<RemotePermission, BridgeError> {
    match params.get(params::PERMISSION) {
        None | Some(Value::Null) => Ok(RemotePermission::default()),
        Some(value) => {
            serde_json::from_value(value.clone()).map_err(|_| bad_param(params::PERMISSION))
        }
    }
}

/// 宿主侧二次确认没给：`field` 指明缺的是哪一项，什么都没做。
pub(super) fn confirm_required(field: &str) -> BridgeError {
    localized(
        manage::codes::MANAGE_CONFIRM_REQUIRED,
        keys::CONFIRM_REQUIRED,
        &[],
    )
    .with_field(fields::FIELD, field)
}

/// 破坏性操作必须带 `confirm: true`（只认布尔真，字符串 `"true"` 不算）。
pub(super) fn require_confirm(params: &Value) -> Result<(), BridgeError> {
    if params.get(params::CONFIRM).and_then(Value::as_bool) == Some(true) {
        Ok(())
    } else {
        Err(confirm_required(params::CONFIRM))
    }
}

/// 签当前账号的作用域令牌；账号正在切换时签不出。
pub(super) fn scope_token(state: &AppState) -> Result<AccountScopeToken, BridgeError> {
    state
        .issue_account_scope_token()
        .ok_or_else(|| localized(codes::NOT_READY, mobile_keys::BUSY, &[]))
}

/// 签令牌并取账号写守卫（配置类写操作用；建号删号别用，服务层自己拿）。
pub(super) async fn write_guard<'a>(
    state: &'a AppState,
    operation: &'static str,
) -> Result<RwLockReadGuard<'a, ()>, BridgeError> {
    let token = scope_token(state)?;
    account_write_guard(state, &token, operation)
        .await
        .map_err(host_error)
}

/// 宿主错误 → 桥错误：码和消息照搬；启用冲突时把占着分区的插件带成 `conflicts[]`。
pub(super) fn host_error(error: SerializableError) -> BridgeError {
    let conflicts = error
        .details
        .as_ref()
        .and_then(|details| details.conflicting_plugin_ids.clone());
    let bridged = BridgeError::from(error);
    match conflicts {
        Some(ids) => bridged.with_field(fields::CONFLICTS, ids),
        None => bridged,
    }
}

/// 宿主类型 → 线上 JSON（这些类型都是派生的 Serialize，不会失败）。
pub(super) fn to_value<T: Serialize>(value: &T) -> Value {
    serde_json::to_value(value).unwrap_or_default()
}

/// 包一层 `Ok`。
pub(super) fn ok<T: Serialize>(value: &T) -> BridgeResult {
    Ok(to_value(value))
}

#[cfg(test)]
#[path = "views_tests.rs"]
mod tests;
