//! 入站放行：过宿主裁决；名单外的会话按账号的 [`PeerApproval`] 自动写进名单或记成待批准。
//!
//! 自动档也走 [`super::commands::admit_peer`]——与设置页的「允许」是同一条写盘路径，只多记一个
//! 放行时间，事后在设置页能看出哪些会话不是本人点的。
use super::config::{ChannelConfig, ConnectorProvider, PeerApproval};
use super::generated_inbound::ChannelInboundEvent;
use super::policy::{authorize_inbound, CHANNEL_INBOUND_DENIED};
use crate::state::AppState;

/// 放行后（可能刚写过名单）的配置；`None` 表示这条入站到此为止。
pub(super) async fn authorize(
    state: &AppState,
    event: &ChannelInboundEvent,
    attachment_ids: &[String],
) -> Option<ChannelConfig> {
    let config = state.user_config.read().await.channel_config.clone();
    let Err(code) = authorize_inbound(&config, event) else {
        return Some(config);
    };
    if let Some(saved) = auto_admit(state, &config, event, code).await {
        return Some(saved);
    }
    reject(state, event, attachment_ids, code).await;
    None
}

/// 只接"不在名单里"这一种拒绝：渠道或账号被关掉是用户的决定，不能被一条来信绕过。
/// 写盘失败也退回待批准，而不是在内存里放行一个重启就会消失的会话。
async fn auto_admit(
    state: &AppState,
    config: &ChannelConfig,
    event: &ChannelInboundEvent,
    code: &str,
) -> Option<ChannelConfig> {
    if code != CHANNEL_INBOUND_DENIED {
        return None;
    }
    let provider = ConnectorProvider::from(event.provider);
    let account = config
        .accounts
        .iter()
        .find(|item| item.provider == provider && item.account_id == event.account_id)?;
    // 公开渠道（谁都能私信 Bot）无视账号设置一律待审，见 `allows_auto_peer_approval`。
    if account.peer_approval != PeerApproval::Auto || !provider.allows_auto_peer_approval() {
        return None;
    }
    let peer_id = event.peer.get("id").and_then(serde_json::Value::as_str)?;
    match super::commands::admit_peer(state, &event.account_id, peer_id, Some(now_ms())).await {
        Ok(saved) => {
            tracing::info!(account_id = event.account_id, "channel peer auto-approved");
            Some(saved)
        }
        Err(_) => {
            tracing::warn!("channel peer auto-approval failed; left for manual approval");
            None
        }
    }
}

async fn reject(
    state: &AppState,
    event: &ChannelInboundEvent,
    attachment_ids: &[String],
    code: &str,
) {
    // 字节先走：未获准的人发来的附件不该在宿主内存里多待一秒，更不该落盘。
    state.channel.discard_attachments(attachment_ids).await;
    // 名单外的人来敲门是**接入过程的正常一步**：用户看不到自己的 chat id，只能先发
    // 一条消息、再在设置页放行。所以这里把敲门记进待批准列表（只记路由标识）。
    if code == CHANNEL_INBOUND_DENIED {
        // 只有首次敲门抬到 info：一个持续发消息的人不该把日志刷满同一条。
        if state.channel.record_pending_peer(event).await {
            tracing::info!("channel peer awaiting approval in settings");
            super::notify_events::peer_pending(event);
            return;
        }
        tracing::debug!(code, "channel inbound still awaiting approval");
        return;
    }
    tracing::warn!(code, "channel inbound denied by host policy");
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}
