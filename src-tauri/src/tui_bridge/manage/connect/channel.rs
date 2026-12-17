//! `connect.overview` 与 `channel.*`（扫码除外，扫码在 `channel_login.rs`）：调
//! `commands::connect_hub::overview_inner` 和 `channel::commands_core`。
//!
//! 线上只给路由信息、开关和档位；凭据只回「录没录」（`secret_present`），本身不出宿主。

use serde_json::{json, Value};

use super::views::{self, params};
use crate::channel::commands_core::{self as core, NewAccount};
use crate::channel::config::{ChannelConfig, ConnectorProvider};
use crate::channel::generated_status::{ConnectorLifecycleState, ConnectorStatus};
use crate::tui_bridge::protocol::{optional_str, required_str, BridgeResult};

const OP_SET_ENABLED: &str = "tui_channel_account_set_enabled";
const OP_PEER_APPROVE: &str = "tui_channel_peer_approve";

pub(super) async fn overview() -> BridgeResult {
    let state = crate::host::app_state();
    let overview = crate::commands::connect_hub::overview_inner(state)
        .await
        .map_err(views::host_error)?;
    views::ok(&overview)
}

/// 连接器状态 → 线上形状：`running` 表示进程在（启动中、正常、降级、退避重试都算）。
pub(super) fn connector_view(status: &ConnectorStatus) -> Value {
    let running = matches!(
        status.state,
        ConnectorLifecycleState::Starting
            | ConnectorLifecycleState::Healthy
            | ConnectorLifecycleState::Degraded
            | ConnectorLifecycleState::Backoff
    );
    json!({
        "running": running,
        "state": views::to_value(&status.state),
        "error_code": status.error_code,
        "retryable": status.retryable,
        "attempt": status.attempt,
    })
}

/// 可新建的渠道及各自能力：`qr_login` 为真走扫码向导，否则填凭据。
pub(super) fn providers_view() -> Vec<Value> {
    ConnectorProvider::ALL
        .iter()
        .map(|provider| {
            json!({
                "provider": provider.slug(),
                "qr_login": provider.supports_qr_login(),
            })
        })
        .collect()
}

/// 整份渠道视图（各写操作也回它，客户端直接重画）。
pub(super) async fn view_of(config: &ChannelConfig) -> BridgeResult {
    let state = crate::host::app_state();
    let connector = core::connector_status(state).await;
    let issues = core::inbound_status(state).await;
    let accounts: Vec<Value> = config
        .accounts
        .iter()
        .map(|account| {
            let provider = account.provider.slug();
            let inbound: Vec<&str> = issues
                .iter()
                .filter(|issue| {
                    issue.provider == provider && issue.account_id == account.account_id
                })
                .map(|issue| issue.error_code.as_str())
                .collect();
            json!({
                "account_id": account.account_id,
                "provider": provider,
                "name": account.account_id,
                "enabled": account.enabled,
                "permission": views::to_value(&account.permission),
                "model_key": account.model_key,
                "peer_count": account.outbound_peer_allowlist.len(),
                "inbound_status": inbound,
                "secret_present": core::secret_present(state, config, account),
                "qr_login": account.provider.supports_qr_login(),
            })
        })
        .collect();
    Ok(json!({
        "enabled": config.enabled,
        "connector": connector_view(&connector),
        "accounts": accounts,
        "providers": providers_view(),
    }))
}

pub(super) async fn list() -> BridgeResult {
    let config = core::config(crate::host::app_state()).await;
    view_of(&config).await
}

pub(super) async fn set_enabled(params: &Value) -> BridgeResult {
    let account_id = required_str(params, params::ACCOUNT_ID)?;
    let provider = views::optional_provider(params)?;
    let enabled = views::required_bool(params, params::ENABLED)?;
    let state = crate::host::app_state();
    let saved = {
        let _scope = views::write_guard(state, OP_SET_ENABLED).await?;
        core::set_account_enabled(state, provider, account_id, enabled)
            .await
            .map_err(views::host_error)?
    };
    view_of(&saved).await
}

/// 填凭据建号。凭据只进 keyring，日志里不记；守卫由服务层自己拿，这里只签令牌。
pub(super) async fn create(params: &Value) -> BridgeResult {
    let provider = views::provider(params)?;
    let account = NewAccount {
        provider,
        account_id: required_str(params, params::ACCOUNT_ID)?.to_owned(),
        model_key: optional_str(params, params::MODEL_KEY).map(str::to_owned),
        permission: views::permission(params)?,
    };
    let secret = required_str(params, params::SECRET)?;
    let state = crate::host::app_state();
    let token = views::scope_token(state)?;
    let saved = core::create_account(state, account, secret, &token)
        .await
        .map_err(views::host_error)?;
    view_of(&saved).await
}

/// 删号要宿主侧确认（连凭据一起删，不可恢复）。
pub(super) async fn delete(params: &Value) -> BridgeResult {
    let provider = views::provider(params)?;
    let account_id = required_str(params, params::ACCOUNT_ID)?;
    views::require_confirm(params)?;
    let state = crate::host::app_state();
    let token = views::scope_token(state)?;
    let saved = core::delete_account(state, provider, account_id, &token)
        .await
        .map_err(views::host_error)?;
    view_of(&saved).await
}

pub(super) async fn connector_start() -> BridgeResult {
    let state = crate::host::app_state();
    let status = core::connector_start(state)
        .await
        .map_err(views::host_error)?;
    Ok(json!({ "connector": connector_view(&status) }))
}

pub(super) async fn connector_stop() -> BridgeResult {
    let state = crate::host::app_state();
    let status = core::connector_stop(state)
        .await
        .map_err(views::host_error)?;
    Ok(json!({ "connector": connector_view(&status) }))
}

async fn peers_view() -> BridgeResult {
    let peers = core::pending_peers(crate::host::app_state()).await;
    Ok(json!({ "peers": views::to_value(&peers) }))
}

pub(super) async fn pending() -> BridgeResult {
    peers_view().await
}

pub(super) async fn approve(params: &Value) -> BridgeResult {
    let account_id = required_str(params, params::ACCOUNT_ID)?;
    let peer_id = required_str(params, params::PEER_ID)?;
    let state = crate::host::app_state();
    {
        let _scope = views::write_guard(state, OP_PEER_APPROVE).await?;
        core::approve_peer(state, account_id, peer_id)
            .await
            .map_err(views::host_error)?;
    }
    peers_view().await
}

/// 忽略只动内存里的待审表，不写配置，同图形版不取守卫。
pub(super) async fn ignore(params: &Value) -> BridgeResult {
    let account_id = required_str(params, params::ACCOUNT_ID)?;
    let peer_id = required_str(params, params::PEER_ID)?;
    let peers = core::ignore_peer(crate::host::app_state(), account_id, peer_id).await;
    Ok(json!({ "peers": views::to_value(&peers) }))
}
