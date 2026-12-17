//! 对话 → 会话路由的反查表。
//!
//! 回复入站消息不需要它（那时事件就在手里），但 agent 在**这一轮中间**主动发一个文件时需要：
//! 它只知道自己在哪条对话里，而"这条对话对应哪个渠道账号、发给哪个 chat"是宿主的知识。
//!
//! 只在内存里，且只记最近若干条：
//!
//! * 落库没有意义——重启后没有任何轮次在跑，而 peer id 属于路由标识，能不进库就不进；
//!   个别平台主动发要的长期标识（钉钉单聊的 `staff_id`）另存在 `provider_state` 的会话句柄里；
//! * "有活跃路由"本身就是一道闸：一条从没来过消息的对话发不出文件，而不是能凭对话 id 往
//!   任意会话里投递。
use super::generated_outbound::ChannelProvider;

/// 记多少条对话的路由；渠道是串行处理的，几条足够，留出余量给多个会话交替说话。
pub const ROUTE_CAPACITY: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerRoute {
    pub provider: ChannelProvider,
    pub account_id: String,
    pub peer: serde_json::Value,
    pub reply_target: serde_json::Value,
}

#[derive(Debug, Default)]
pub struct RouteLedger {
    entries: Vec<(String, PeerRoute, i64)>,
}

impl RouteLedger {
    /// 记下（或刷新）这条对话的路由。
    pub fn remember(&mut self, thread_id: &str, route: PeerRoute, now_ms: i64) {
        if let Some(slot) = self
            .entries
            .iter_mut()
            .find(|(existing, _, _)| existing == thread_id)
        {
            slot.1 = route;
            slot.2 = now_ms;
            return;
        }
        if self.entries.len() >= ROUTE_CAPACITY {
            // 最久没说话的先走：正在聊的那几条必须留着。
            if let Some(index) = self
                .entries
                .iter()
                .enumerate()
                .min_by_key(|(_, (_, _, seen))| *seen)
                .map(|(index, _)| index)
            {
                self.entries.remove(index);
            }
        }
        self.entries.push((thread_id.to_owned(), route, now_ms));
    }

    /// 这个会话最近说话的那条对话；投递提示靠它给前端一个「打开对话」的入口。
    pub fn thread_for_peer(
        &self,
        provider: ChannelProvider,
        account_id: &str,
        peer_id: &str,
    ) -> Option<String> {
        self.entries
            .iter()
            .filter(|(_, route, _)| {
                route.provider == provider
                    && route.account_id == account_id
                    && route.peer.get("id").and_then(serde_json::Value::as_str) == Some(peer_id)
            })
            .max_by_key(|(_, _, seen)| *seen)
            .map(|(thread_id, _, _)| thread_id.clone())
    }

    pub fn lookup(&self, thread_id: &str) -> Option<PeerRoute> {
        self.entries
            .iter()
            .find(|(existing, _, _)| existing == thread_id)
            .map(|(_, route, _)| route.clone())
    }

    /// 这个会话最近一次入站留下的路由。主动投递靠它带上 provider 要的会话句柄
    /// （微信的 `context_token`）；没有就说明对面自本次启动以来还没说过话。
    pub fn latest_for_peer(
        &self,
        provider: ChannelProvider,
        account_id: &str,
        peer_id: &str,
    ) -> Option<PeerRoute> {
        self.entries
            .iter()
            .filter(|(_, route, _)| {
                route.provider == provider
                    && route.account_id == account_id
                    && route.peer.get("id").and_then(serde_json::Value::as_str) == Some(peer_id)
            })
            .max_by_key(|(_, _, seen)| *seen)
            .map(|(_, route, _)| route.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn route(account: &str) -> PeerRoute {
        PeerRoute {
            provider: ChannelProvider::Lark,
            account_id: account.to_owned(),
            peer: serde_json::json!({"type": "dm", "id": "oc-1"}),
            reply_target: serde_json::json!({"message_id": "om-1"}),
        }
    }

    #[test]
    fn a_thread_that_never_spoke_has_no_route() {
        let ledger = RouteLedger::default();
        // 这就是那道闸：凭一个对话 id 往任意会话投递是不行的。
        assert_eq!(ledger.lookup("channel-lark-abc"), None);
    }

    #[test]
    fn the_latest_inbound_wins() {
        let mut ledger = RouteLedger::default();
        ledger.remember("channel-lark-abc", route("first"), 1);
        ledger.remember("channel-lark-abc", route("second"), 2);
        assert_eq!(
            ledger
                .lookup("channel-lark-abc")
                .map(|item| item.account_id),
            Some("second".to_owned())
        );
    }

    #[test]
    fn proactive_lookup_takes_the_newest_route_of_that_peer() {
        let mut ledger = RouteLedger::default();
        ledger.remember("channel-lark-a", route("bot"), 1);
        let mut newer = route("bot");
        newer.reply_target = serde_json::json!({"message_id": "om-2"});
        ledger.remember("channel-lark-b", newer, 2);
        let found = ledger.latest_for_peer(ChannelProvider::Lark, "bot", "oc-1");
        assert_eq!(
            found.map(|item| item.reply_target),
            Some(serde_json::json!({"message_id": "om-2"}))
        );
        assert!(ledger
            .latest_for_peer(ChannelProvider::Lark, "other-bot", "oc-1")
            .is_none());
        assert!(ledger
            .latest_for_peer(ChannelProvider::Lark, "bot", "oc-2")
            .is_none());
    }

    #[test]
    fn a_peer_maps_back_to_its_latest_thread() {
        let mut ledger = RouteLedger::default();
        ledger.remember("channel-lark-a", route("bot"), 1);
        ledger.remember("channel-lark-b", route("bot"), 2);
        assert_eq!(
            ledger.thread_for_peer(ChannelProvider::Lark, "bot", "oc-1"),
            Some("channel-lark-b".to_owned())
        );
        assert!(ledger
            .thread_for_peer(ChannelProvider::Lark, "bot", "oc-2")
            .is_none());
    }

    #[test]
    fn the_ledger_is_bounded_and_keeps_the_active_conversations() {
        let mut ledger = RouteLedger::default();
        for index in 0..(ROUTE_CAPACITY + 3) {
            ledger.remember(&format!("channel-lark-{index}"), route("bot"), index as i64);
        }
        assert!(ledger.lookup("channel-lark-0").is_none());
        assert!(ledger
            .lookup(&format!("channel-lark-{}", ROUTE_CAPACITY + 2))
            .is_some());
    }
}
