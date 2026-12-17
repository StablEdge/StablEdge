//! 专注模式的远程投送：把一个已放行的渠道会话临时绑到一条专注对话上。
//!
//! 绑定期间，这个会话里「认的发送人」发来的消息不再跑普通远程对话，而是转给前端、进入
//! 那条专注对话；其余发送人的消息（含确认码）一律忽略。解绑后一切恢复原样。
//!
//! 绑定只在内存里：应用重启即失效，专注本身也不跨重启保持运行。
//!
//! 入站顺带记下每个会话最近的发言人，给「只认发送人」的选择列表用——连接器只给发送人 id
//! （钉钉 / Telegram 附带昵称），这里不另外查通讯录。

use std::sync::{LazyLock, Mutex, MutexGuard};

use serde::Serialize;

use super::config::{ChannelConfig, ConnectorProvider};
use super::outbound_text::{self, SendFailure};
use crate::state::AppState;

// 入站转给专注对话（`intercept`，经宿主上下文发事件）在子模块里。
mod inbound;
pub(super) use inbound::intercept;

pub const MAX_SENDERS: usize = 32;
const MAX_ID_CHARS: usize = 128;
const MAX_NAME_CHARS: usize = 64;
const MAX_TEXT_CHARS: usize = 4000;
const RECENT_SENDERS: usize = 20;
const RECENT_PEERS: usize = 32;

/// 一条专注对话绑定的会话。`senders` 为空表示这个会话里谁说话都认。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FocusBinding {
    pub thread_key: String,
    pub provider: ConnectorProvider,
    pub account_id: String,
    pub peer_id: String,
    pub senders: Vec<String>,
}

impl FocusBinding {
    fn peer(&self) -> PeerKey {
        (self.provider, self.account_id.clone(), self.peer_id.clone())
    }

    fn admits(&self, sender_id: &str) -> bool {
        self.senders.is_empty() || self.senders.iter().any(|id| id == sender_id)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct FocusRemoteSender {
    pub id: String,
    pub name: Option<String>,
    pub last_at_ms: i64,
}

/// `focus_remote_inbound` 的 payload：认的发送人发来的一条消息。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct FocusRemoteInboundPayload {
    pub thread_key: String,
    pub sender_id: String,
    pub sender_name: Option<String>,
    pub text: String,
    /// 附件不进专注对话，只告诉前端对面发了几个。
    pub attachments: u32,
}

type PeerKey = (ConnectorProvider, String, String);

#[derive(Debug, PartialEq, Eq)]
pub enum Relay {
    NotBound,
    Forward(String),
    Ignore,
}

#[derive(Default)]
pub struct FocusRelay {
    bindings: Vec<FocusBinding>,
    recent: Vec<(PeerKey, Vec<FocusRemoteSender>)>,
}

impl FocusRelay {
    /// 绑定（同一条对话重绑会替换旧绑定）。会话已被别的专注对话占用时返回 `false`。
    pub fn bind(&mut self, binding: FocusBinding) -> bool {
        let peer = binding.peer();
        if self
            .bindings
            .iter()
            .any(|b| b.peer() == peer && b.thread_key != binding.thread_key)
        {
            return false;
        }
        self.bindings.retain(|b| b.thread_key != binding.thread_key);
        self.bindings.push(binding);
        true
    }

    pub fn unbind(&mut self, thread_key: &str) -> bool {
        let before = self.bindings.len();
        self.bindings.retain(|b| b.thread_key != thread_key);
        self.bindings.len() != before
    }

    pub fn binding(&self, thread_key: &str) -> Option<FocusBinding> {
        self.bindings
            .iter()
            .find(|b| b.thread_key == thread_key)
            .cloned()
    }

    pub fn recent_senders(&self, peer: &PeerKey) -> Vec<FocusRemoteSender> {
        self.recent
            .iter()
            .find(|(key, _)| key == peer)
            .map(|(_, senders)| senders.clone())
            .unwrap_or_default()
    }

    /// 记下发言人，并裁决这条消息归谁：没绑定走普通远程对话，认的人转给专注对话，其余忽略。
    pub fn route(&mut self, peer: PeerKey, sender: FocusRemoteSender) -> Relay {
        let decision = match self.bindings.iter().find(|b| b.peer() == peer) {
            None => Relay::NotBound,
            Some(b) if !sender.id.is_empty() && b.admits(&sender.id) => {
                Relay::Forward(b.thread_key.clone())
            }
            Some(_) => Relay::Ignore,
        };
        if !sender.id.is_empty() {
            self.note_sender(peer, sender);
        }
        decision
    }

    fn note_sender(&mut self, peer: PeerKey, sender: FocusRemoteSender) {
        let index = match self.recent.iter().position(|(key, _)| *key == peer) {
            Some(index) => index,
            None => {
                if self.recent.len() >= RECENT_PEERS {
                    self.recent.remove(0);
                }
                self.recent.push((peer, Vec::new()));
                self.recent.len() - 1
            }
        };
        let senders = &mut self.recent[index].1;
        let name = senders
            .iter()
            .find(|s| s.id == sender.id)
            .and_then(|s| s.name.clone());
        senders.retain(|s| s.id != sender.id);
        senders.insert(
            0,
            FocusRemoteSender {
                name: sender.name.or(name),
                ..sender
            },
        );
        senders.truncate(RECENT_SENDERS);
    }
}

static RELAY: LazyLock<Mutex<FocusRelay>> = LazyLock::new(Mutex::default);

pub fn relay() -> MutexGuard<'static, FocusRelay> {
    RELAY
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub fn peer_key(provider: ConnectorProvider, account_id: &str, peer_id: &str) -> PeerKey {
    (provider, account_id.to_owned(), peer_id.to_owned())
}

/// 绑定前的校验：账号启用、会话在放行名单里、不是只能回复的渠道（微信）。
pub fn validate(
    config: &ChannelConfig,
    provider: ConnectorProvider,
    account_id: &str,
    peer_id: &str,
    senders: &[String],
) -> Result<(), &'static str> {
    if provider == ConnectorProvider::Wechat {
        return Err("This channel can only reply and cannot be bound to focus mode");
    }
    let account = config
        .accounts
        .iter()
        .find(|a| a.provider == provider && a.account_id == account_id)
        .ok_or("Channel account not found")?;
    if !config.enabled || !account.enabled {
        return Err("Channel account is not enabled");
    }
    if !account.allows_peer(peer_id) {
        return Err("Conversation is not in the account's allowlist");
    }
    if senders.len() > MAX_SENDERS
        || senders
            .iter()
            .any(|id| id.trim().is_empty() || id.chars().count() > MAX_ID_CHARS)
    {
        return Err("Invalid sender allowlist");
    }
    Ok(())
}

/// 往绑定的会话发一条消息（结论、提醒、确认提示、命令回执）。
pub async fn send(state: &AppState, thread_key: &str, text: &str) -> Result<(), SendFailure> {
    let Some(binding) = relay().binding(thread_key) else {
        return Err(outbound_text::CHANNEL_SEND_NO_SESSION.into());
    };
    let config = state.user_config.read().await.channel_config.clone();
    let text: String = text.chars().take(MAX_TEXT_CHARS).collect();
    outbound_text::deliver_proactive(
        &state.channel,
        &config,
        binding.provider,
        &binding.account_id,
        &binding.peer_id,
        &text,
    )
    .await
}

#[cfg(test)]
#[path = "focus_relay_tests.rs"]
mod tests;
