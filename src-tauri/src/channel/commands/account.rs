//! 账号配置与凭据：渠道总配置的读写落盘，以及各账号 provider 凭据进出 OS keyring。
use super::CHANNEL_CONFIG_SAVE_FAILED;
use crate::channel::config::ChannelConfig;
#[cfg(feature = "gui")]
use crate::commands::error::CommandResult;
use crate::commands::error::SerializableError;
#[cfg(feature = "gui")]
use crate::state::AccountScopeToken;
use crate::state::AppState;
#[cfg(feature = "gui")]
use tauri::State;

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn channel_config_get(state: State<'_, AppState>) -> CommandResult<ChannelConfig> {
    Ok(state.user_config.read().await.channel_config.clone())
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn channel_config_set(
    state: State<'_, AppState>,
    config: ChannelConfig,
    scope_token: AccountScopeToken,
) -> CommandResult<ChannelConfig> {
    let _scope_guard = crate::commands::scope_guard::account_write_guard(
        &state,
        &scope_token,
        "channel_config_set",
    )
    .await?;
    // 设置页整份提交：名单来源以宿主已存为准（见 `adopt_stored_peer_origins`）。
    save_config(&state, config, true).await
}

/// 校验 → 落盘 → 同步连接器启用态。宿主内部写名单（如放行命令）用，来源原样保留。
pub(in crate::channel) async fn persist_config(
    state: &AppState,
    config: ChannelConfig,
) -> Result<ChannelConfig, SerializableError> {
    save_config(state, config, false).await
}

/// `adopt_origins`：外部提交时为 `true`，在持写锁时按已存配置归一名单来源，读与写之间
/// 不会被扫码重授权等宿主写入插队。
async fn save_config(
    state: &AppState,
    mut config: ChannelConfig,
    adopt_origins: bool,
) -> Result<ChannelConfig, SerializableError> {
    config
        .validate()
        .map_err(crate::channel::proxy_url::config_rejection)?;
    {
        let mut user_config = state.user_config.write().await;
        let previous = user_config.channel_config.clone();
        if adopt_origins {
            let converted = config.adopt_stored_peer_origins(&previous);
            if converted > 0 {
                // 只记条数，不记对端 id。
                tracing::info!(converted, "edited auto-scanned peers now kept as manual");
            }
        }
        user_config.channel_config = config.clone();
        if user_config.save(&state.user_root()).is_err() {
            // 内存与磁盘必须同进同退；否则保存失败后本次进程仍会按新配置裁决入站。
            user_config.channel_config = previous;
            return Err(SerializableError::new(
                CHANNEL_CONFIG_SAVE_FAILED,
                "Failed to save connector settings",
            ));
        }
    }
    state.channel.lifecycle.set_enabled(config.enabled).await;
    if !config.enabled {
        // 总开关关了就没有「这次没跑起来」可言；不清的话再打开时卡片会先闪一下旧原因。
        crate::channel::account_skip::clear();
    }
    tracing::info!(
        enabled = config.enabled,
        account_count = config.accounts.len(),
        "connector configuration updated"
    );
    Ok(config)
}

/// 录入某账号的 provider 长期凭据（bot token / app secret）。
///
/// 凭据只进 OS keyring，**不**进 `user_config`（那是明文落盘的）；下一次
/// `channel_connector_start` 才把它注入 Connector 内存。空串视为清除。实现在
/// `channel::commands_core::set_secret`（终端桥 `channel.account.set_secret` 共用）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn channel_secret_set(
    state: State<'_, AppState>,
    account_id: String,
    secret: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "channel_secret_set",
    )?;
    crate::channel::commands_core::set_secret(&state, None, &account_id, &secret).await
}

/// 某账号是否已录入凭据。只回布尔，不回凭据本身。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn channel_secret_present(
    state: State<'_, AppState>,
    account_id: String,
) -> CommandResult<bool> {
    let config = state.user_config.read().await.channel_config.clone();
    let Some(account) = config
        .accounts
        .iter()
        .find(|account| account.account_id == account_id)
    else {
        return Ok(false);
    };
    let scope = state.account_scope_snapshot();
    Ok(state
        .keyring
        .load_scoped_channel_secret(&scope, &config, account.provider.slug(), &account_id)
        .ok()
        .flatten()
        .is_some())
}
