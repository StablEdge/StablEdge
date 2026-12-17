//! 会话：名单外会话的待批准 / 放行 / 忽略，以及向已放行会话主动投递文本。
use super::account::persist_config;
use super::CHANNEL_ACCOUNT_UNKNOWN;
use crate::channel::config::{ChannelConfig, PeerBinding};
#[cfg(feature = "gui")]
use crate::channel::config::{ConnectorProvider, CHANNEL_CONFIG_INVALID};
#[cfg(feature = "gui")]
use crate::channel::outbound_text::{
    self, CHANNEL_SEND_EMPTY, CHANNEL_SEND_FAILED, CHANNEL_SEND_NOT_ACKED, CHANNEL_SEND_NO_SESSION,
    CHANNEL_SEND_REJECTED,
};
#[cfg(feature = "gui")]
use crate::channel::pairing::PendingPeer;
#[cfg(feature = "gui")]
use crate::commands::error::CommandResult;
use crate::commands::error::SerializableError;
#[cfg(feature = "gui")]
use crate::state::AccountScopeToken;
use crate::state::AppState;
#[cfg(feature = "gui")]
use tauri::State;

/// 列出"名单外的人来敲门"的会话，供设置页一键放行。
///
/// 只有路由标识（provider / account / peer / sender / 时间 / 次数），没有消息正文。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn channel_pending_peers(state: State<'_, AppState>) -> CommandResult<Vec<PendingPeer>> {
    Ok(state.channel.pending_peers().await)
}

/// 放行一个会话：写进该账号的名单并从待批准列表移除。
///
/// 写完立即生效，因为入站裁决只看宿主配置，不依赖 Connector 里的快照。账号设成
/// [`PeerApproval::Auto`](crate::channel::config::PeerApproval) 时入站侧会走同一条路径（见
/// [`admit_peer`]），这里是手动档下用户的显式放行。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn channel_peer_approve(
    state: State<'_, AppState>,
    account_id: String,
    peer_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<ChannelConfig> {
    let _scope_guard = crate::commands::scope_guard::account_write_guard(
        &state,
        &scope_token,
        "channel_peer_approve",
    )
    .await?;
    let saved = admit_peer(&state, &account_id, &peer_id, None).await?;
    tracing::info!(account_id, "channel peer approved by user");
    Ok(saved)
}

/// 把会话写进账号名单（已在名单里就不动），并清掉它的待批准条目。
///
/// `auto_approved_at` 只有入站自动放行才填，手动放行传 `None`。
pub(in crate::channel) async fn admit_peer(
    state: &AppState,
    account_id: &str,
    peer_id: &str,
    auto_approved_at: Option<i64>,
) -> Result<ChannelConfig, SerializableError> {
    let mut config = state.user_config.read().await.channel_config.clone();
    let account = config
        .accounts
        .iter_mut()
        .find(|account| account.account_id == account_id)
        .ok_or_else(|| {
            SerializableError::new(CHANNEL_ACCOUNT_UNKNOWN, "Channel account is not configured")
        })?;
    if !account.allows_peer(peer_id) {
        let mut binding = PeerBinding::new(peer_id.to_owned());
        binding.auto_approved_at = auto_approved_at;
        account.outbound_peer_allowlist.push(binding);
    }
    let saved = persist_config(state, config).await?;
    state.channel.forget_pending_peer(account_id, peer_id).await;
    Ok(saved)
}

/// 忽略一个敲门：只从待批准列表移除，不写名单。对方再发消息会重新出现。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn channel_peer_ignore(
    state: State<'_, AppState>,
    account_id: String,
    peer_id: String,
) -> CommandResult<Vec<PendingPeer>> {
    state
        .channel
        .forget_pending_peer(&account_id, &peer_id)
        .await;
    Ok(state.channel.pending_peers().await)
}

/// 任务图远端节点：把一段文本发到已放行会话。
///
/// 不绑入站事件。只发到该账号名单里的 peer；连接器没在跑或名单未放行都会失败，
/// 让节点停下来而不是假装发出去了。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn channel_send_text(
    state: State<'_, AppState>,
    provider: String,
    account_id: String,
    peer_id: String,
    text: String,
) -> CommandResult<()> {
    let provider = ConnectorProvider::from_slug(&provider).ok_or_else(|| {
        SerializableError::new(CHANNEL_CONFIG_INVALID, "Unknown channel provider")
    })?;
    let config = state.user_config.read().await.channel_config.clone();
    outbound_text::deliver_proactive(
        &state.channel,
        &config,
        provider,
        &account_id,
        &peer_id,
        &text,
    )
    .await
    .map_err(|failure| {
        let code = failure.code;
        let message = match code {
            CHANNEL_SEND_EMPTY => "Message text is empty",
            CHANNEL_SEND_FAILED => "Channel connector could not deliver the message",
            CHANNEL_SEND_NO_SESSION => {
                "WeChat can only message a contact who has messaged the bot since the app started; send the bot a message from that contact first"
            }
            CHANNEL_SEND_REJECTED => "The channel provider rejected the message",
            CHANNEL_SEND_NOT_ACKED => "The channel connector did not confirm delivery in time",
            other => other,
        };
        match failure.provider_code {
            Some(provider_code) => {
                SerializableError::new(code, format!("{message} ({provider_code})"))
            }
            None => SerializableError::new(code, message),
        }
    })
}
