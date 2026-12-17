//! 远端控制一级页上 `channel.list` 之外的几项（支 9a 补齐 `RemoteControlPage.tsx` 的卡片动作）：总开关、
//! 改账号设置、更新凭据、重载连接器、诊断信息。业务都在 `channel::commands_core`，图形版同一份。
//!
//! 写配置类先签令牌取写守卫（[`views::write_guard`]）；启动 / 重载连接器不改配置，同图形版不取守卫。凭据只进
//! keyring，不进日志、不回传，回的视图里只有「录没录」。

use serde_json::{json, Value};

use super::channel::{connector_view, view_of};
use super::views::{self, params};
use crate::channel::commands_core::{self as core, AccountPatch};
use crate::channel::config::{ChannelConfig, PeerApproval, RemotePermission};
use crate::channel::generated_status::ConnectorStatus;
use crate::tui_bridge::protocol::{required_str, BridgeError, BridgeResult};

const PARAM_ALLOW_SEND_FILES: &str = "allow_send_files";
const PARAM_PEER_APPROVAL: &str = "peer_approval";
const PARAM_PROXY_URL: &str = "proxy_url";
/// 关总开关的确认卡里带的已启用账号数。
const FIELD_ENABLED_ACCOUNTS: &str = "enabled_accounts";
/// 提权确认卡里带的目标权限档。
const FIELD_PERMISSION: &str = "permission";
const OP_MASTER: &str = "tui_channel_master_set";
const OP_UPDATE: &str = "tui_channel_account_update";
const OP_SECRET: &str = "tui_channel_secret_set";

/// 可清空的字符串参数：没给 → 不动；`null` 或空串 → 清掉；字符串 → 改成它；别的类型算参数错。
pub(super) fn clearable(params: &Value, key: &str) -> Result<Option<Option<String>>, BridgeError> {
    match params.get(key) {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(Value::String(text)) => {
            let text = text.trim();
            Ok(Some((!text.is_empty()).then(|| text.to_owned())))
        }
        Some(_) => Err(views::bad_param(key)),
    }
}

/// 可选布尔：没给 → 不动；给了但不是布尔算参数错。
fn optional_bool(params: &Value, key: &str) -> Result<Option<bool>, BridgeError> {
    match params.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_bool()
            .map(Some)
            .ok_or_else(|| views::bad_param(key)),
    }
}

/// 可选枚举（权限档、放行方式）：按宿主的线上取值解析，不认识算参数错。
fn optional_enum<T: serde::de::DeserializeOwned>(
    params: &Value,
    key: &str,
) -> Result<Option<T>, BridgeError> {
    match params.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => serde_json::from_value(value.clone())
            .map(Some)
            .map_err(|_| views::bad_param(key)),
    }
}

/// 请求里的改动。
pub(super) fn patch_of(params: &Value) -> Result<AccountPatch, BridgeError> {
    Ok(AccountPatch {
        model_key: clearable(params, params::MODEL_KEY)?,
        permission: optional_enum::<RemotePermission>(params, params::PERMISSION)?,
        allow_send_files: optional_bool(params, PARAM_ALLOW_SEND_FILES)?,
        peer_approval: optional_enum::<PeerApproval>(params, PARAM_PEER_APPROVAL)?,
        proxy_url: clearable(params, PARAM_PROXY_URL)?,
    })
}

/// 改成完全操作档且原来不是：要宿主侧确认（同图形版详情页的红色二次确认）。
pub(super) fn needs_full_confirm(current: RemotePermission, patch: &AccountPatch) -> bool {
    patch.permission == Some(RemotePermission::Full) && current != RemotePermission::Full
}

/// 同图形版 `connectorDiagnostics`：状态加账号概况，不含凭据、会话 id 与备注。
pub(super) fn diagnostics_of(status: &ConnectorStatus, config: &ChannelConfig) -> Value {
    let accounts: Vec<Value> = config
        .accounts
        .iter()
        .map(|account| {
            json!({
                "provider": views::to_value(&account.provider),
                "accountId": account.account_id,
                "enabled": account.enabled,
                "permission": views::to_value(&account.permission),
                "modelSet": account.model_key.as_deref().is_some_and(|key| !key.is_empty()),
                "sessions": account.outbound_peer_allowlist.len(),
            })
        })
        .collect();
    json!({
        "enabled": config.enabled,
        "status": views::to_value(status),
        "accounts": accounts,
    })
}

pub(super) async fn master_set(params: &Value) -> BridgeResult {
    let enabled = views::required_bool(params, params::ENABLED)?;
    let state = crate::host::app_state();
    let before = core::config(state).await;
    if !enabled && before.enabled && views::require_confirm(params).is_err() {
        let count = before
            .accounts
            .iter()
            .filter(|account| account.enabled)
            .count();
        return Err(
            views::confirm_required(params::CONFIRM).with_field(FIELD_ENABLED_ACCOUNTS, count)
        );
    }
    let saved = {
        let _scope = views::write_guard(state, OP_MASTER).await?;
        core::set_master_enabled(state, enabled)
            .await
            .map_err(views::host_error)?
    };
    if enabled && !before.enabled {
        core::start_after_enable(state).await;
    }
    view_of(&saved).await
}

pub(super) async fn account_update(params: &Value) -> BridgeResult {
    let account_id = required_str(params, params::ACCOUNT_ID)?;
    let provider = views::optional_provider(params)?;
    let patch = patch_of(params)?;
    let state = crate::host::app_state();
    let current = core::config(state)
        .await
        .accounts
        .iter()
        .find(|account| {
            account.account_id == account_id && provider.is_none_or(|p| account.provider == p)
        })
        .map(|account| account.permission);
    if current.is_some_and(|current| needs_full_confirm(current, &patch))
        && views::require_confirm(params).is_err()
    {
        return Err(views::confirm_required(params::CONFIRM)
            .with_field(FIELD_PERMISSION, views::to_value(&RemotePermission::Full)));
    }
    let saved = {
        let _scope = views::write_guard(state, OP_UPDATE).await?;
        core::update_account(state, provider, account_id, patch)
            .await
            .map_err(views::host_error)?
    };
    view_of(&saved).await
}

/// 凭据只经这里进 keyring；日志里不记，错误里不带。
pub(super) async fn set_secret(params: &Value) -> BridgeResult {
    let account_id = required_str(params, params::ACCOUNT_ID)?;
    let provider = views::optional_provider(params)?;
    let secret = params
        .get(params::SECRET)
        .and_then(Value::as_str)
        .ok_or_else(|| views::bad_param(params::SECRET))?;
    let state = crate::host::app_state();
    {
        let _scope = views::write_guard(state, OP_SECRET).await?;
        core::set_secret(state, provider, account_id, secret)
            .await
            .map_err(views::host_error)?;
    }
    view_of(&core::config(state).await).await
}

pub(super) async fn connector_restart() -> BridgeResult {
    let status = core::connector_restart(crate::host::app_state())
        .await
        .map_err(views::host_error)?;
    Ok(json!({ "connector": connector_view(&status) }))
}

pub(super) async fn diagnostics() -> BridgeResult {
    let state = crate::host::app_state();
    let status = core::connector_status(state).await;
    let report = diagnostics_of(&status, &core::config(state).await);
    let text = serde_json::to_string_pretty(&report).unwrap_or_default();
    Ok(json!({ "diagnostics": report, "text": text }))
}

#[cfg(test)]
#[path = "channel_extra_tests.rs"]
mod tests;
