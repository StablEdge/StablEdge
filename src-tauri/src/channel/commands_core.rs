//! 渠道管理的实现（不带 tauri 类型）：终端连接中心（`tui_bridge/manage/connect`）调这里，
//! 图形版的连接器命令壳（`commands/connector/command.rs`）也改调这里，两边一份逻辑。
//!
//! 全部复用远端控制现有的模块：配置读写（`commands::persist_config`）、启动帧拼装
//! （`commands::start_payload`）、放行（`commands::admit_peer`）、原子建删号（`account_commands`）。
//! 作用域守卫：建号 / 删号在 `account_commands` 里自己拿锁并校验令牌，调用方别再套一层；
//! 其余写操作由调用方先持 `account_write_guard`。

use super::account_commands;
use super::account_inbound::{self, AccountInboundStatus};
use super::account_skip;
use super::commands::{
    account_keys, admit_peer, persist_config, start_payload, CHANNEL_ACCOUNT_UNKNOWN,
    CHANNEL_SECRET_INVALID, CHANNEL_SECRET_SAVE_FAILED,
};
use super::config::{
    ChannelConfig, ConnectorAccountConfig, ConnectorProvider, PeerApproval, RemotePermission,
};
use super::generated_status::{ConnectorLifecycleState, ConnectorStatus};
use super::lifecycle::CHANNEL_CONNECTOR_START_FAILED;
use super::pairing::PendingPeer;
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::{AccountScopeToken, AppState};

const START_FRAME_SCHEMA_VERSION: u32 = 1;
const NO_CREDENTIAL_MESSAGE: &str = "No channel account has a stored credential yet";
const START_FAILED_MESSAGE: &str = "Connector sidecar failed to start";
const STOP_FAILED_MESSAGE: &str = "Connector sidecar failed to stop";
const ACCOUNT_UNKNOWN_MESSAGE: &str = "Channel account is not configured";
const SECRET_SAVE_FAILED_MESSAGE: &str = "Failed to store channel secret";

/// 当前渠道配置（宿主存的那份）。只有路由信息和档位，不含凭据。
pub(crate) async fn config(state: &AppState) -> ChannelConfig {
    state.user_config.read().await.channel_config.clone()
}

/// 某账号是否已录入凭据。只回布尔，凭据本身不出这个函数（同图形版 `channel_secret_present`）。
pub(crate) fn secret_present(
    state: &AppState,
    config: &ChannelConfig,
    account: &ConnectorAccountConfig,
) -> bool {
    let scope = state.account_scope_snapshot();
    state
        .keyring
        .load_scoped_channel_secret(&scope, config, account.provider.slug(), &account.account_id)
        .ok()
        .flatten()
        .is_some()
}

/// 启用 / 停用一个账号（`provider` 不给时按 `account_id` 认第一个）。只改这一项，名单来源按宿主
/// 已存原样保留；连接器要重启才按新设置带账号。
pub(crate) async fn set_account_enabled(
    state: &AppState,
    provider: Option<ConnectorProvider>,
    account_id: &str,
    enabled: bool,
) -> CommandResult<ChannelConfig> {
    let mut config = config(state).await;
    let account = config
        .accounts
        .iter_mut()
        .find(|account| {
            account.account_id == account_id && provider.is_none_or(|p| account.provider == p)
        })
        .ok_or_else(|| SerializableError::new(CHANNEL_ACCOUNT_UNKNOWN, ACCOUNT_UNKNOWN_MESSAGE))?;
    account.enabled = enabled;
    persist_config(state, config).await
}

/// 启动连接器：只带已启用且读得到凭据的账号；一个都没有时不启动。
pub(crate) async fn connector_start(state: &AppState) -> CommandResult<ConnectorStatus> {
    let config = config(state).await;
    let payload = start_payload(state, &config).await;
    if payload.is_empty() {
        return Err(SerializableError::new(
            CHANNEL_SECRET_INVALID,
            NO_CREDENTIAL_MESSAGE,
        ));
    }
    state
        .channel
        .lifecycle
        .start(
            config.enabled,
            serde_json::json!({"schema_version": START_FRAME_SCHEMA_VERSION, "accounts": payload}),
        )
        .await
        .map_err(|code| {
            if config.enabled {
                account_skip::mark_start_failed(account_keys(&config));
            }
            SerializableError::retryable(code, START_FAILED_MESSAGE)
        })
}

pub(crate) async fn connector_status(state: &AppState) -> ConnectorStatus {
    state.channel.lifecycle.health().await
}

pub(crate) async fn connector_stop(state: &AppState) -> CommandResult<ConnectorStatus> {
    state.channel.lifecycle.stop().await.map_err(|_| {
        SerializableError::retryable(CHANNEL_CONNECTOR_START_FAILED, STOP_FAILED_MESSAGE)
    })
}

/// 按账号的问题：上次启动没带上的账号及原因，加上运行中没有收消息连接的账号。
pub(crate) async fn inbound_status(state: &AppState) -> Vec<AccountInboundStatus> {
    let connector = connector_status(state).await;
    let mut entries = account_skip::snapshot();
    entries.extend(account_inbound::visible_while(&connector));
    entries
}

/// 名单外来敲门的会话（只有路由标识，没有消息正文）。
pub(crate) async fn pending_peers(state: &AppState) -> Vec<PendingPeer> {
    state.channel.pending_peers().await
}

/// 放行：写进账号名单并移出待审列表（手动放行，不带自动放行时间）。
pub(crate) async fn approve_peer(
    state: &AppState,
    account_id: &str,
    peer_id: &str,
) -> CommandResult<ChannelConfig> {
    let saved = admit_peer(state, account_id, peer_id, None).await?;
    tracing::info!(account_id, "channel peer approved by user");
    Ok(saved)
}

/// 忽略：只移出待审列表，不写名单；对方再发消息会重新出现。
pub(crate) async fn ignore_peer(
    state: &AppState,
    account_id: &str,
    peer_id: &str,
) -> Vec<PendingPeer> {
    state.channel.forget_pending_peer(account_id, peer_id).await;
    pending_peers(state).await
}

/// 填凭据新建账号时用户给的字段；其余按新账号默认值（启用、不许发文件、名单为空、跟随系统代理）。
pub(crate) struct NewAccount {
    pub provider: ConnectorProvider,
    pub account_id: String,
    pub model_key: Option<String>,
    pub permission: RemotePermission,
}

impl NewAccount {
    pub(crate) fn into_config(self) -> ConnectorAccountConfig {
        ConnectorAccountConfig {
            provider: self.provider,
            account_id: self.account_id,
            enabled: true,
            permission: self.permission,
            allow_send_files: false,
            peer_approval: Default::default(),
            outbound_peer_allowlist: Vec::new(),
            model_key: self.model_key,
            proxy_url: None,
        }
    }
}

/// 填凭据建号（扫码建号走 [`super::qr_login_core`]）。原子性、模型校验、凭据形状校验都在
/// `account_commands::create_account` 里，这里不重复。
pub(crate) async fn create_account(
    state: &AppState,
    account: NewAccount,
    secret: &str,
    scope_token: &AccountScopeToken,
) -> CommandResult<ChannelConfig> {
    account_commands::create_account(state, account.into_config(), secret, scope_token).await
}

/// 原子删号，连同待审、续传游标、连接器内存凭据一起撤（见 `account_commands::delete`）。
pub(crate) async fn delete_account(
    state: &AppState,
    provider: ConnectorProvider,
    account_id: &str,
    scope_token: &AccountScopeToken,
) -> CommandResult<ChannelConfig> {
    account_commands::delete_account(state, provider, account_id, scope_token).await
}

fn account_unknown() -> SerializableError {
    SerializableError::new(CHANNEL_ACCOUNT_UNKNOWN, ACCOUNT_UNKNOWN_MESSAGE)
}

fn same_account(
    account: &ConnectorAccountConfig,
    provider: Option<ConnectorProvider>,
    account_id: &str,
) -> bool {
    account.account_id == account_id && provider.is_none_or(|p| account.provider == p)
}

/// 总开关（同图形版远端控制一级页标题行的开关）：只改 `enabled`，落盘后同步连接器启用态。调用方持写守卫。
pub(crate) async fn set_master_enabled(
    state: &AppState,
    enabled: bool,
) -> CommandResult<ChannelConfig> {
    let mut config = config(state).await;
    config.enabled = enabled;
    persist_config(state, config).await
}

/// 连接器进程在不在：启动中、正常、降级、退避重试都算（同图形版 `RUNNING_STATES`）。
pub(crate) fn connector_running(status: &ConnectorStatus) -> bool {
    matches!(
        status.state,
        ConnectorLifecycleState::Starting
            | ConnectorLifecycleState::Healthy
            | ConnectorLifecycleState::Degraded
            | ConnectorLifecycleState::Backoff
    )
}

/// 总开关从关变开后启动连接器（同图形版 `startAfterEnable`）：已在跑就不另起；起不来不报错——
/// 每个账号没起来的原因宿主已记下（[`inbound_status`]）。回之后的状态。
pub(crate) async fn start_after_enable(state: &AppState) -> ConnectorStatus {
    let current = connector_status(state).await;
    if connector_running(&current) {
        return current;
    }
    match connector_start(state).await {
        Ok(status) => status,
        Err(error) => {
            tracing::warn!(code = %error.code, "connector start after enable failed");
            connector_status(state).await
        }
    }
}

/// 重载连接器（同图形版 `restartConnector`）：对在跑的进程再 start 只回当前状态，所以先停再起，
/// 新账号、新凭据才进连接器内存。
pub(crate) async fn connector_restart(state: &AppState) -> CommandResult<ConnectorStatus> {
    connector_stop(state).await?;
    connector_start(state).await
}

/// 改一个账号的设置（图形版账号详情「Agent 行为」「会话」「接入」几栏的开关）：只改给了的项。
/// `Some(None)` 表示清掉（模型跟随默认、代理跟随系统），`None` 表示不动。
#[derive(Debug, Default)]
pub(crate) struct AccountPatch {
    pub model_key: Option<Option<String>>,
    pub permission: Option<RemotePermission>,
    pub allow_send_files: Option<bool>,
    pub peer_approval: Option<PeerApproval>,
    pub proxy_url: Option<Option<String>>,
}

impl AccountPatch {
    pub(crate) fn apply(self, account: &mut ConnectorAccountConfig) {
        if let Some(model_key) = self.model_key {
            account.model_key = model_key;
        }
        if let Some(permission) = self.permission {
            account.permission = permission;
        }
        if let Some(allow) = self.allow_send_files {
            account.allow_send_files = allow;
        }
        if let Some(approval) = self.peer_approval {
            account.peer_approval = approval;
        }
        if let Some(proxy_url) = self.proxy_url {
            account.proxy_url = proxy_url;
        }
    }
}

/// 按 [`AccountPatch`] 改一个账号并落盘（校验同图形版整份提交）。调用方持写守卫。
pub(crate) async fn update_account(
    state: &AppState,
    provider: Option<ConnectorProvider>,
    account_id: &str,
    patch: AccountPatch,
) -> CommandResult<ChannelConfig> {
    let mut config = config(state).await;
    let account = config
        .accounts
        .iter_mut()
        .find(|account| same_account(account, provider, account_id))
        .ok_or_else(account_unknown)?;
    patch.apply(account);
    persist_config(state, config).await
}

/// 录入某账号的长期凭据（同图形版 `channel_secret_set`）：只进 OS keyring，空串（去掉首尾空白后）视为清除；
/// 下一次启动连接器才注入。`provider` 不给时按 `account_id` 认第一个。调用方持写守卫。
pub(crate) async fn set_secret(
    state: &AppState,
    provider: Option<ConnectorProvider>,
    account_id: &str,
    secret: &str,
) -> CommandResult<()> {
    let config = config(state).await;
    let account = config
        .accounts
        .iter()
        .find(|account| same_account(account, provider, account_id))
        .ok_or_else(account_unknown)?;
    let slug = account.provider.slug();
    let secret = super::secret_shape::checked(account.provider, secret.trim())?;
    let scope = state.account_scope_snapshot();
    let result = if secret.is_empty() {
        state
            .keyring
            .delete_scoped_channel_secret(&scope, &config, slug, account_id)
    } else {
        state
            .keyring
            .store_scoped_channel_secret(&scope, slug, account_id, secret)
    };
    // 失败原因可能带 OS keyring 细节，不外泄；日志里也不记 secret 本身。
    result.map_err(|error| {
        tracing::warn!(error = %error, account_id, "channel secret write failed");
        SerializableError::new(CHANNEL_SECRET_SAVE_FAILED, SECRET_SAVE_FAILED_MESSAGE)
    })
}

#[cfg(test)]
#[path = "commands_core_tests.rs"]
mod tests;
