//! 远端控制账号的原子增删命令。
//!
//! config 在 user.db、secret 在 OS keyring，二者没有数据库级事务；本模块负责显式回滚，
//! 避免创建失败留下半配置、删除失败留下仍可用的凭据。
use super::commands::{
    CHANNEL_CONFIG_SAVE_FAILED, CHANNEL_SECRET_INVALID, CHANNEL_SECRET_SAVE_FAILED,
};
use super::config::{ChannelConfig, ConnectorAccountConfig, PeerApproval};
use crate::commands::agent::models::enabled_model_keys;
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::{AccountScopeToken, AppState};
#[cfg(feature = "gui")]
use tauri::State;

// 原子删号命令及其凭据快照 / 回滚。glob 重导出连同 tauri / specta 宏生成的配套项，
// 注册路径保持 `account_commands::channel_account_delete`。
mod delete;
pub(super) use delete::delete_account;
#[cfg(feature = "gui")]
pub use delete::*;

pub const CHANNEL_ACCOUNT_EXISTS: &str = "CHANNEL_ACCOUNT_EXISTS";
pub const CHANNEL_MODEL_REQUIRED: &str = "CHANNEL_MODEL_REQUIRED";

/// 原子创建远端控制账号：先校验完整候选配置，再写 keyring，最后落配置。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn channel_account_create(
    state: State<'_, AppState>,
    mut account: ConnectorAccountConfig,
    secret: String,
    scope_token: AccountScopeToken,
) -> CommandResult<ChannelConfig> {
    // 名单来源只由宿主写：前端传来的一律清空。扫码向导直接调 `create_account`，不过这里。
    account.forget_client_peer_origins();
    create_account(&state, account, &secret, &scope_token).await
}

/// 建号的全部实现。命令与微信扫码向导共用同一条路径，凭据来源不同但原子性要求一样。
pub(super) async fn create_account(
    state: &AppState,
    mut account: ConnectorAccountConfig,
    secret: &str,
    scope_token: &AccountScopeToken,
) -> CommandResult<ChannelConfig> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        state,
        Some(scope_token),
        "channel_account_create",
    )?;
    account.account_id = account.account_id.trim().to_owned();
    account.proxy_url = super::proxy_url::normalized(account.proxy_url.take());
    if !account.provider.allows_auto_peer_approval() {
        // 存下的档位要与入站实际行为一致，设置页才不会显示一个不生效的"自动"。
        account.peer_approval = PeerApproval::Manual;
    }
    account.model_key = Some(require_available_model(state, account.model()).await?);
    let secret = secret.trim();
    if secret.is_empty() {
        return Err(SerializableError::new(
            CHANNEL_SECRET_INVALID,
            "Channel credential cannot be empty",
        ));
    }
    super::secret_shape::validate(account.provider, secret)
        .map_err(|reason| SerializableError::new(CHANNEL_SECRET_INVALID, reason))?;

    let provider = account.provider.slug();
    let saved = {
        // 从读当前配置到写盘全程持有写锁：两个窗口同时完成向导也不能互相覆盖。
        let mut user_config = state.user_config.write().await;
        let config = config_with_new_account(user_config.channel_config.clone(), account.clone())?;
        let scope = state.account_scope_snapshot();
        state
            .keyring
            .store_scoped_channel_secret(&scope, provider, &account.account_id, secret)
            .map_err(|error| {
                tracing::warn!(
                    error = %error,
                    account_id = account.account_id,
                    "atomic channel account credential write failed"
                );
                SerializableError::new(CHANNEL_SECRET_SAVE_FAILED, "Failed to store channel secret")
            })?;

        let previous = user_config.channel_config.clone();
        user_config.channel_config = config.clone();
        if user_config.save(&state.user_root()).is_err() {
            user_config.channel_config = previous;
            rollback_created_secret(
                state,
                &user_config.channel_config,
                provider,
                &account.account_id,
            );
            return Err(SerializableError::new(
                CHANNEL_CONFIG_SAVE_FAILED,
                "Failed to save connector settings",
            ));
        }
        config
    };
    state.channel.lifecycle.set_enabled(saved.enabled).await;
    tracing::info!(
        provider,
        account_id = account.account_id,
        "remote control account created atomically"
    );
    Ok(saved)
}

/// 新连接的模型：必须是真实模型；授权目录可用时还得在目录里，目录不可用时不拦
/// （与渠道 `!model` 同口径：拿不到清单是"无法校验"，不是"没有可用模型"）。
pub(super) async fn require_available_model(
    state: &AppState,
    model_key: Option<&str>,
) -> CommandResult<String> {
    let key = model_key
        .map(str::trim)
        .filter(|key| !key.is_empty() && !key.eq_ignore_ascii_case("auto"))
        .ok_or_else(|| {
            SerializableError::new(CHANNEL_MODEL_REQUIRED, "Choose a model for this connection")
        })?;
    let available = enabled_model_keys(state).await;
    if !available.is_empty() && !available.iter().any(|item| item == key) {
        return Err(SerializableError::new(
            CHANNEL_MODEL_REQUIRED,
            format!("Model {key} is not available"),
        ));
    }
    Ok(key.to_owned())
}

/// `config` 是调用方手里已有的当前渠道配置：调用时持有 `user_config` 写锁，不能再读一次。
fn rollback_created_secret(
    state: &AppState,
    config: &ChannelConfig,
    provider: &str,
    account_id: &str,
) {
    // 清理失败只会留下配置不可达的孤儿槽，但必须记日志供诊断。
    let scope = state.account_scope_snapshot();
    if let Err(error) = state
        .keyring
        .delete_scoped_channel_secret(&scope, config, provider, account_id)
    {
        tracing::warn!(
            error = %error,
            account_id,
            "failed to roll back orphaned channel credential"
        );
    }
}

fn config_with_new_account(
    mut config: ChannelConfig,
    account: ConnectorAccountConfig,
) -> Result<ChannelConfig, SerializableError> {
    if config.accounts.iter().any(|existing| {
        existing.provider == account.provider && existing.account_id == account.account_id
    }) {
        return Err(SerializableError::new(
            CHANNEL_ACCOUNT_EXISTS,
            "Channel account already exists",
        ));
    }
    config.enabled = true;
    config.accounts.push(account);
    config
        .validate()
        .map_err(super::proxy_url::config_rejection)?;
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::channel::config::{ConnectorProvider, PeerBinding, PeerOrigin};

    #[test]
    fn wizard_account_creation_enables_remote_control_without_partial_duplicates() {
        let account = ConnectorAccountConfig {
            provider: ConnectorProvider::Lark,
            account_id: "cli_a".to_owned(),
            enabled: true,
            permission: Default::default(),
            allow_send_files: false,
            peer_approval: Default::default(),
            outbound_peer_allowlist: Vec::new(),
            model_key: None,
            proxy_url: None,
        };
        let saved = config_with_new_account(ChannelConfig::default(), account.clone()).unwrap();
        assert!(saved.enabled);
        assert_eq!(saved.accounts, vec![account.clone()]);

        let error = config_with_new_account(saved, account).unwrap_err();
        assert_eq!(error.code, CHANNEL_ACCOUNT_EXISTS);
    }

    fn wechat_with(peers: Vec<PeerBinding>) -> ConnectorAccountConfig {
        ConnectorAccountConfig {
            provider: ConnectorProvider::Wechat,
            account_id: "bot@im.bot".to_owned(),
            enabled: true,
            permission: Default::default(),
            allow_send_files: false,
            peer_approval: Default::default(),
            outbound_peer_allowlist: peers,
            model_key: Some("kimi".to_owned()),
            proxy_url: None,
        }
    }

    /// `channel_account_create` 包装层先调 `forget_client_peer_origins`，再走 `create_account`。
    #[test]
    fn a_client_created_account_cannot_carry_auto_scan_origins() {
        let mut account = wechat_with(vec![
            PeerBinding::auto_scanned("owner@im.wechat".to_owned()),
            PeerBinding {
                origin: Some(PeerOrigin::Manual),
                ..PeerBinding::new("friend@im.wechat".to_owned())
            },
        ]);
        account.forget_client_peer_origins();
        let saved = config_with_new_account(ChannelConfig::default(), account).unwrap();
        let peers = &saved.accounts[0].outbound_peer_allowlist;
        assert_eq!(peers.len(), 2);
        assert!(peers.iter().all(|peer| peer.origin.is_none()));
    }

    /// 扫码向导直接调 `create_account`（不经包装层），扫码人照常存成 auto_scan。
    #[test]
    fn the_qr_wizard_path_still_stores_the_scanner_as_auto_scan() {
        let account = wechat_with(vec![PeerBinding::auto_scanned(
            "owner@im.wechat".to_owned(),
        )]);
        let saved = config_with_new_account(ChannelConfig::default(), account).unwrap();
        assert!(saved.accounts[0].outbound_peer_allowlist[0].is_auto_scanned());
    }
}
