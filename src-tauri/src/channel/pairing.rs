//! 待批准会话账本：把"名单外的人来敲门"变成用户能一键放行的条目。
//!
//! # 为什么非要有这一层
//!
//! 会话名单为空等于谁都不放行——这个默认值是对的，但代价是**没人能完成接入**：
//! Telegram 的 chat id 用户在客户端里看不到，让他在设置页凭空输入等于让他猜。所以
//! 反过来做：让对方先发一条消息，Host 记下"是谁在敲门"，用户在设置页点一下允许。
//! 放行始终是本机用户的显式动作，敲门本身不会触发任何 agent 轮次、不烧配额。
//!
//! # 只记路由标识，不记正文
//!
//! 条目里只有 provider / account / peer / sender / 时间与次数。陌生人发来的文本不该
//! 因为"被拒绝"就落进宿主内存或日志——那等于给未授权的人开了一条写宿主状态的通路。
//! 容量固定 [`PENDING_CAPACITY`]，同一个会话反复敲门只更新一条，刷不满账本。
//!
//! 条目增减时叫醒手机收件箱计数（`mobile::inbox_watch`，系统通知方案 D9）。
use super::config::ConnectorProvider;
use super::generated_inbound::ChannelInboundEvent;
use serde::Serialize;
use specta::Type;

/// 账本容量；满了淘汰最久没敲门的那条。
pub const PENDING_CAPACITY: usize = 20;

/// 一个等待用户放行的渠道会话。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct PendingPeer {
    pub provider: ConnectorProvider,
    pub account_id: String,
    pub peer_id: String,
    /// `dm` / `group`，供界面说明"这是私聊还是群"。
    pub peer_type: String,
    pub sender_id: String,
    pub last_seen_at: i64,
    /// 敲门次数；用来在界面上区分"误触一次"和"一直在发"。
    pub attempts: i64,
    /// 最近一次敲门的人的显示名（同渠道提醒的 `sender_display`；群里是发消息的人，不是群名）；
    /// 拿不到为空串，不放平台内部 id。
    pub display: String,
}

#[derive(Default)]
pub struct PairingLedger {
    entries: Vec<PendingPeer>,
}

impl PairingLedger {
    /// 记一次被拒的入站。同一个 (provider, account, peer) 只保留一条。
    ///
    /// 返回是否**首次**出现：调用方据此决定日志级别，否则一个持续发消息的人会把
    /// 宿主日志刷满同一条 warn。
    pub fn record(&mut self, event: &ChannelInboundEvent) -> bool {
        let Some(peer_id) = string_field(&event.peer, "id") else {
            return false;
        };
        let provider = ConnectorProvider::from(event.provider);
        if let Some(existing) = self.entries.iter_mut().find(|entry| {
            entry.provider == provider
                && entry.account_id == event.account_id
                && entry.peer_id == peer_id
        }) {
            existing.attempts += 1;
            existing.last_seen_at = event.received_at;
            let display = super::notify_events::sender_display(event);
            if !display.is_empty() {
                existing.display = display;
            }
            return false;
        }
        self.entries.push(PendingPeer {
            provider,
            account_id: event.account_id.clone(),
            peer_id,
            peer_type: string_field(&event.peer, "type").unwrap_or_default(),
            sender_id: string_field(&event.sender, "id").unwrap_or_default(),
            last_seen_at: event.received_at,
            attempts: 1,
            display: super::notify_events::sender_display(event),
        });
        if self.entries.len() > PENDING_CAPACITY {
            // 最久没敲门的先走：正在尝试接入的人应当留在列表里。
            let oldest = self
                .entries
                .iter()
                .enumerate()
                .min_by_key(|(_, entry)| entry.last_seen_at)
                .map(|(index, _)| index);
            if let Some(index) = oldest {
                self.entries.remove(index);
            }
        }
        changed();
        true
    }

    /// 按最近敲门时间倒序列出，界面直接照序渲染。
    pub fn list(&self) -> Vec<PendingPeer> {
        let mut entries = self.entries.clone();
        entries.sort_by_key(|entry| std::cmp::Reverse(entry.last_seen_at));
        entries
    }

    /// 放行或忽略之后把条目移走；`peer_id` 为空表示清掉该账号下所有条目。
    pub fn forget(&mut self, account_id: &str, peer_id: &str) {
        self.entries.retain(|entry| {
            entry.account_id != account_id || (!peer_id.is_empty() && entry.peer_id != peer_id)
        });
        changed();
    }

    /// 清空（连接器停下、换账号时）。
    pub fn clear(&mut self) {
        self.entries.clear();
        changed();
    }
}

fn changed() {
    crate::mobile::inbox_watch::kick();
}

fn string_field(value: &serde_json::Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inbound(peer: &str, received_at: i64) -> ChannelInboundEvent {
        ChannelInboundEvent {
            schema_version: 1,
            event_id: format!("event-{peer}-{received_at}"),
            provider: super::super::generated_inbound::ChannelProvider::Telegram,
            account_id: "bot".into(),
            peer: serde_json::json!({"type": "dm", "id": peer}),
            sender: serde_json::json!({"id": "sender-1"}),
            message: serde_json::json!({"type": "text", "text": "机密内容"}),
            reply_target: serde_json::json!({}),
            received_at,
        }
    }

    #[test]
    fn repeated_knocks_collapse_into_one_entry() {
        let mut ledger = PairingLedger::default();
        // 只有首次敲门算"新"：调用方据此避免把日志刷满同一条 warn。
        assert!(ledger.record(&inbound("chat-1", 10)));
        assert!(!ledger.record(&inbound("chat-1", 20)));

        let entries = ledger.list();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].attempts, 2);
        assert_eq!(entries[0].last_seen_at, 20);
        assert_eq!(entries[0].peer_id, "chat-1");
    }

    #[test]
    fn message_text_is_never_retained() {
        let mut ledger = PairingLedger::default();
        ledger.record(&inbound("chat-1", 10));
        let encoded = serde_json::to_string(&ledger.list()).expect("encode");
        // 未授权的人发来的正文不进宿主状态，只留路由标识。
        assert!(!encoded.contains("机密内容"));
        assert!(encoded.contains("chat-1"));
    }

    #[test]
    fn ledger_is_bounded_and_keeps_the_most_recent_knocks() {
        let mut ledger = PairingLedger::default();
        for index in 0..(PENDING_CAPACITY + 5) {
            // 时间递增，因此靠前的是最久没敲门的。
            ledger.record(&inbound(&format!("chat-{index}"), index as i64));
        }
        let entries = ledger.list();
        assert_eq!(entries.len(), PENDING_CAPACITY);
        assert_eq!(entries[0].peer_id, format!("chat-{}", PENDING_CAPACITY + 4));
        assert!(!entries.iter().any(|entry| entry.peer_id == "chat-0"));
    }

    #[test]
    fn forget_removes_only_the_approved_peer() {
        let mut ledger = PairingLedger::default();
        ledger.record(&inbound("chat-1", 10));
        ledger.record(&inbound("chat-2", 11));

        ledger.forget("bot", "chat-1");
        let entries = ledger.list();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].peer_id, "chat-2");

        // 空 peer 表示清空该账号（删账号时用）。
        ledger.forget("bot", "");
        assert!(ledger.list().is_empty());
    }
}
