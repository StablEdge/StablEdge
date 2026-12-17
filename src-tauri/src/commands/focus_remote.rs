//! 专注模式远程投送的宿主命令：把一个已放行的渠道会话绑到专注对话、解绑、往那个会话发消息、
//! 列出会话最近的发言人。
//!
//! 转接本体在 [`crate::channel::focus_relay`]；入站命中绑定时发 `focus_remote_inbound`。

use crate::channel::config::ConnectorProvider;
use crate::channel::focus_relay::{self, FocusBinding, FocusRemoteSender};
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::AppState;
use tauri::State;

const FOCUS_REMOTE_INVALID: &str = "FOCUS_REMOTE_INVALID";
const FOCUS_REMOTE_BUSY: &str = "FOCUS_REMOTE_BUSY";

fn provider_of(slug: &str) -> CommandResult<ConnectorProvider> {
    ConnectorProvider::from_slug(slug)
        .ok_or_else(|| SerializableError::new(FOCUS_REMOTE_INVALID, "Unknown channel provider"))
}

/// 绑定会话。`senders` 为空表示会话里谁说话都认；已被别的专注对话占用时报 `FOCUS_REMOTE_BUSY`。
#[tauri::command]
#[specta::specta]
pub async fn focus_remote_bind(
    state: State<'_, AppState>,
    thread_key: String,
    provider: String,
    account_id: String,
    peer_id: String,
    senders: Vec<String>,
) -> CommandResult<()> {
    let provider = provider_of(&provider)?;
    let config = state.user_config.read().await.channel_config.clone();
    focus_relay::validate(&config, provider, &account_id, &peer_id, &senders)
        .map_err(|message| SerializableError::new(FOCUS_REMOTE_INVALID, message))?;
    let bound = focus_relay::relay().bind(FocusBinding {
        thread_key,
        provider,
        account_id,
        peer_id,
        senders,
    });
    if !bound {
        return Err(SerializableError::new(
            FOCUS_REMOTE_BUSY,
            "This conversation is already bound to another focus thread",
        ));
    }
    Ok(())
}

/// 解绑（结束专注时），会话恢复普通远程对话。没绑过返回 `false`。
#[tauri::command]
#[specta::specta]
pub fn focus_remote_unbind(thread_key: String) -> CommandResult<bool> {
    Ok(focus_relay::relay().unbind(&thread_key))
}

/// 往这条专注对话绑定的会话发一条消息，等连接器确认送达。
#[tauri::command]
#[specta::specta]
pub async fn focus_remote_send(
    state: State<'_, AppState>,
    thread_key: String,
    text: String,
) -> CommandResult<()> {
    focus_relay::send(&state, &thread_key, &text)
        .await
        .map_err(|failure| {
            let message = failure.provider_code.map_or_else(
                || failure.code.to_owned(),
                |code| format!("{} ({code})", failure.code),
            );
            SerializableError::new(failure.code, message)
        })
}

/// 会话最近的发言人（新的在前），给「只认发送人」选人用。只有本次启动后来过消息的人。
#[tauri::command]
#[specta::specta]
pub fn focus_remote_recent_senders(
    provider: String,
    account_id: String,
    peer_id: String,
) -> CommandResult<Vec<FocusRemoteSender>> {
    let provider = provider_of(&provider)?;
    Ok(
        focus_relay::relay().recent_senders(&focus_relay::peer_key(
            provider,
            &account_id,
            &peer_id,
        )),
    )
}
