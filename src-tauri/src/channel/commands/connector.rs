//! 连接器进程生命周期：启动 / 状态 / 停止、开机自启，以及启动帧账号载荷的拼装。
use crate::channel::account_skip::{self, SkipReason};
use crate::channel::config::{ChannelConfig, ConnectorAccountConfig};
use crate::security::keyring::ApiKeyStore;
use crate::state::{AccountScopeSnapshot, AppState};

// 启动 / 状态 / 停止的 tauri 命令在子模块里，只在图形版里编。
#[cfg(feature = "gui")]
mod command;
#[cfg(feature = "gui")]
pub use command::*;

/// 开机自启：用户已经打开渠道且录了凭据，就不该每次重启都回设置页点一次「启动」。
///
/// 失败只记日志：渠道连不上不能拖住桌面端启动，设置页仍会显示 backoff / failed 状态。
pub(in crate::channel) async fn autostart(state: &AppState) {
    let config = state.user_config.read().await.channel_config.clone();
    if !config.enabled {
        account_skip::clear();
        return;
    }
    let payload = start_payload(state, &config).await;
    if payload.is_empty() {
        tracing::info!(
            "channel enabled but no account has a credential yet; connector not started"
        );
        return;
    }
    match state
        .channel
        .lifecycle
        .start(
            true,
            serde_json::json!({"schema_version": 1, "accounts": payload}),
        )
        .await
    {
        Ok(status) => tracing::info!(?status.state, "connector autostarted"),
        Err(code) => {
            tracing::warn!(code, "connector autostart failed");
            account_skip::mark_start_failed(account_keys(&config));
        }
    }
}

/// 拼启动帧的账号数组；只带**已启用且已录入凭据**的账号，并记录不含密钥的筛选结果。
///
/// 没带上的账号连同原因整份替换进 [`account_skip`]，前端据此在卡片上标「要处理」。
///
/// 每个账号还带上宿主保管的续传游标（见 [`crate::channel::provider_state`]）。连接器每次都是全新
/// 内存，没有它就只能从头开始拉——要么漏消息，要么把一批历史消息重投一遍。
pub(in crate::channel) async fn start_payload(
    state: &AppState,
    config: &ChannelConfig,
) -> Vec<serde_json::Value> {
    let mut payload = Vec::new();
    let scope = state.account_scope_snapshot();
    let selection = accounts_with_credentials(&state.keyring, &scope, config);
    for (account, secret) in selection.ready {
        let provider = account.provider.slug();
        let cursor = state
            .channel
            .provider_cursor(provider, &account.account_id)
            .await
            .unwrap_or_default();
        tracing::info!(
            provider,
            account_id = account.account_id,
            resumed = !cursor.is_empty(),
            "channel account included in connector start"
        );
        // 不下发 allowlist：入站放行完全由 Host 裁决（见 `policy::authorize_inbound`）。
        // Connector 留一份副本只会带来两个坏处——用户没法完成接入（宿主看不到"名单外
        // 的人敲门"就无法提供一键放行），以及批准后副本仍是启动时的快照。
        payload.push(serde_json::json!({
            "provider": provider,
            "account_id": account.account_id,
            "secret": secret,
            "cursor": cursor,
            "proxy_url": account.proxy_url,
        }));
    }
    account_skip::replace(selection.skipped);
    payload
}

/// 启用账号的 `(provider, account_id)`：启动失败时给带进启动帧的账号补记原因。
pub(in crate::channel) fn account_keys(config: &ChannelConfig) -> Vec<(String, String)> {
    eligible_accounts(config)
        .into_iter()
        .map(|account| {
            (
                account.provider.slug().to_owned(),
                account.account_id.clone(),
            )
        })
        .collect()
}

/// 一次启动帧的账号筛选结果。
struct StartSelection<'a> {
    /// 已启用且读得到凭据的账号（连同凭据）。
    ready: Vec<(&'a ConnectorAccountConfig, String)>,
    /// 已启用但没带上的账号及原因，交给 [`account_skip::replace`]。
    skipped: Vec<(String, String, SkipReason)>,
}

/// 已启用且读得到凭据的账号（连同凭据）；读不到的记日志和原因、不进启动帧。
///
/// 原因只在 `load_scoped_channel_secret` **之后**判定：它会先按 `legacy_channel_keys` 回退读旧键
/// 并迁移，回退能救回来的账号直接进 `ready`，不会被记成要处理。回退后仍读不到时，按此刻凭据
/// 登记表的结论分「缺少凭据 / 要重新授权」；钥匙串读取本身出错记「要重新授权」。
fn accounts_with_credentials<'a>(
    keyring: &ApiKeyStore,
    scope: &AccountScopeSnapshot,
    config: &'a ChannelConfig,
) -> StartSelection<'a> {
    let mut selection = StartSelection {
        ready: Vec::new(),
        skipped: Vec::new(),
    };
    for account in eligible_accounts(config) {
        let provider = account.provider.slug();
        let reason = match keyring.load_scoped_channel_secret(
            scope,
            config,
            provider,
            &account.account_id,
        ) {
            Ok(Some(secret)) => {
                selection.ready.push((account, secret));
                continue;
            }
            Ok(None) => {
                let reason = account_skip::missing_reason(scope, provider, &account.account_id);
                tracing::warn!(
                    provider,
                    account_id = account.account_id,
                    reason = reason.code(),
                    "enabled channel account omitted from connector start: credential missing"
                );
                reason
            }
            Err(error) => {
                tracing::warn!(
                    provider,
                    account_id = account.account_id,
                    error = %error,
                    "enabled channel account omitted from connector start: credential unreadable"
                );
                SkipReason::NeedsReauth
            }
        };
        selection
            .skipped
            .push((provider.to_owned(), account.account_id.clone(), reason));
    }
    selection
}

fn eligible_accounts(config: &ChannelConfig) -> Vec<&ConnectorAccountConfig> {
    config
        .accounts
        .iter()
        .filter(|account| account.enabled)
        .collect()
}

#[cfg(test)]
#[path = "connector_tests.rs"]
mod tests;
