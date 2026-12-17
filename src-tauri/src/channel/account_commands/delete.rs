//! 原子删除远端控制账号：先快照并删 keyring 凭据，再落配置；落盘失败把凭据放回去。
use crate::channel::commands::autostart;
use crate::channel::commands::{
    CHANNEL_ACCOUNT_UNKNOWN, CHANNEL_CONFIG_SAVE_FAILED, CHANNEL_SECRET_SAVE_FAILED,
};
use crate::channel::config::{ChannelConfig, ConnectorProvider};
use crate::commands::error::CommandResult;
use crate::commands::error::SerializableError;
use crate::state::{AccountScopeToken, AppState};
#[cfg(feature = "gui")]
use tauri::State;

/// 原子删除账号，并同步撤销 keyring、pending peers 与 Connector 内存凭据。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn channel_account_delete(
    state: State<'_, AppState>,
    provider: ConnectorProvider,
    account_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<ChannelConfig> {
    delete_account(&state, provider, &account_id, &scope_token).await
}

/// 删号的全部实现：图形版命令和终端连接中心共用。作用域守卫在里面拿，调用方别再套。
pub(in crate::channel) async fn delete_account(
    state: &AppState,
    provider: ConnectorProvider,
    account_id: &str,
    scope_token: &AccountScopeToken,
) -> CommandResult<ChannelConfig> {
    let account_id = account_id.trim();
    let provider_slug = provider.slug();
    let saved =
        delete_persisted_account(state, provider, provider_slug, account_id, scope_token).await?;

    state.channel.forget_pending_peer(account_id, "").await;
    // 进度跟着账号走：不清的话，同名账号重新接入会续用一份陌生的游标，表现为"接上了但
    // 一条消息都不来"（服务端认为那些消息早已投递过）。
    state
        .channel
        .forget_provider_cursor(provider_slug, account_id)
        .await;
    if let Err(error) = state.channel.lifecycle.stop().await {
        tracing::warn!(
            ?error,
            account_id,
            "connector stop after account delete failed"
        );
    }
    autostart(state).await;
    tracing::info!(
        provider = provider_slug,
        account_id,
        "remote control account deleted"
    );
    Ok(saved)
}

async fn delete_persisted_account(
    state: &AppState,
    provider: ConnectorProvider,
    provider_slug: &str,
    account_id: &str,
    scope_token: &AccountScopeToken,
) -> Result<ChannelConfig, SerializableError> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        state,
        Some(scope_token),
        "channel_account_delete",
    )?;
    let mut user_config = state.user_config.write().await;
    let previous = user_config.channel_config.clone();
    if !previous
        .accounts
        .iter()
        .any(|account| account.provider == provider && account.account_id == account_id)
    {
        return Err(SerializableError::new(
            CHANNEL_ACCOUNT_UNKNOWN,
            "Channel account is not configured",
        ));
    }
    let previous_secret = load_secret_for_delete(state, &previous, provider_slug, account_id)?;
    let scope = state.account_scope_snapshot();
    state
        .keyring
        .delete_scoped_channel_secret(&scope, &previous, provider_slug, account_id)
        .map_err(|error| {
            tracing::warn!(error = %error, account_id, "channel credential delete failed");
            SerializableError::new(
                CHANNEL_SECRET_SAVE_FAILED,
                "Failed to delete channel credential",
            )
        })?;

    let mut config = previous.clone();
    config
        .accounts
        .retain(|account| !(account.provider == provider && account.account_id == account_id));
    user_config.channel_config = config.clone();
    if user_config.save(&state.user_root()).is_err() {
        user_config.channel_config = previous;
        restore_deleted_secret(state, provider_slug, account_id, previous_secret);
        return Err(SerializableError::new(
            CHANNEL_CONFIG_SAVE_FAILED,
            "Failed to save connector settings",
        ));
    }
    Ok(config)
}

fn load_secret_for_delete(
    state: &AppState,
    config: &ChannelConfig,
    provider: &str,
    account_id: &str,
) -> Result<Option<String>, SerializableError> {
    let scope = state.account_scope_snapshot();
    state
        .keyring
        .load_scoped_channel_secret(&scope, config, provider, account_id)
        .map_err(|error| {
            tracing::warn!(
                error = %error,
                account_id,
                "failed to snapshot channel credential before delete"
            );
            SerializableError::new(
                CHANNEL_SECRET_SAVE_FAILED,
                "Failed to access channel credential",
            )
        })
}

fn restore_deleted_secret(
    state: &AppState,
    provider: &str,
    account_id: &str,
    previous_secret: Option<String>,
) {
    let Some(secret) = previous_secret else {
        return;
    };
    let scope = state.account_scope_snapshot();
    if let Err(error) = state
        .keyring
        .store_scoped_channel_secret(&scope, provider, account_id, &secret)
    {
        tracing::error!(
            error = %error,
            account_id,
            "failed to restore channel credential after config rollback"
        );
    }
}
