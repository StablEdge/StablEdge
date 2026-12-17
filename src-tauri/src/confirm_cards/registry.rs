//! 一条终端连接登记的确认卡：卡从哪一轮来、到达时的账号、执行到哪一步。
//!
//! 状态只往前走：待确认 → 执行中 → 已了结；执行前被拦下（换了账号、手机在确认、字段不对）退回待确认。
//! 已了结的卡留在表里（最多 [`MAX_CARDS`] 张，满了挤掉最早的），重复确认回「已了结」而不是「找不到」；
//! 一轮结束时只清掉这一轮还没动过的卡（sidecar 不会再收它们的作答）。

use std::collections::VecDeque;

use serde_json::Value;

use super::frame::ObservedCard;
use super::{Kind, Refusal};
use crate::state::AccountScopeToken;

/// 每条连接最多记多少张卡。
pub(crate) const MAX_CARDS: usize = 64;

/// 卡的键：帧上的提问 id + 题目 id。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct CardKey {
    pub question_id: String,
    pub sub_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CardState {
    Open,
    InFlight,
    Resolved { marker: String },
}

impl CardState {
    /// `prepare` 应答的 `state`。
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::InFlight => "in_flight",
            Self::Resolved { .. } => "resolved",
        }
    }
}

/// 登记的一张卡。
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Card {
    pub key: CardKey,
    pub kind: Kind,
    pub question: Value,
    /// 卡到达时的账号；没登录或正在切换为 `None`（确认时按换过账号处理）。
    pub scope: Option<AccountScopeToken>,
    pub thread_id: String,
    pub stream_id: String,
}

impl Card {
    pub fn new(
        observed: ObservedCard,
        scope: Option<AccountScopeToken>,
        thread_id: &str,
        stream_id: &str,
    ) -> Self {
        Self {
            key: observed.key,
            kind: observed.kind,
            question: observed.question,
            scope,
            thread_id: thread_id.to_owned(),
            stream_id: stream_id.to_owned(),
        }
    }
}

#[derive(Debug)]
struct Entry {
    card: Card,
    state: CardState,
}

#[derive(Debug, Default)]
pub(crate) struct Cards {
    entries: VecDeque<Entry>,
}

impl Cards {
    fn position(&self, key: &CardKey) -> Option<usize> {
        self.entries.iter().position(|entry| &entry.card.key == key)
    }

    /// 登记一张新到的卡；同一张卡的重复帧不覆盖已有状态。满了先挤掉最早一张不在执行中的。
    pub fn observe(&mut self, card: Card) {
        if self.position(&card.key).is_some() {
            return;
        }
        if self.entries.len() >= MAX_CARDS {
            let victim = self
                .entries
                .iter()
                .position(|entry| entry.state != CardState::InFlight)
                .unwrap_or(0);
            self.entries.remove(victim);
        }
        self.entries.push_back(Entry {
            card,
            state: CardState::Open,
        });
    }

    /// 按提问 id（和可选的题目 id）找卡；不给题目 id 时取这次提问里的第一张。
    pub fn find(&self, question_id: &str, sub_id: Option<&str>) -> Option<(Card, CardState)> {
        self.entries
            .iter()
            .find(|entry| {
                entry.card.key.question_id == question_id
                    && sub_id.is_none_or(|sub| entry.card.key.sub_id == sub)
            })
            .map(|entry| (entry.card.clone(), entry.state.clone()))
    }

    /// 开始执行：只有待确认的卡能进执行中。
    pub fn begin(&mut self, key: &CardKey) -> Result<Card, Refusal> {
        let index = self.position(key).ok_or(Refusal::NotFound)?;
        let entry = &mut self.entries[index];
        match &entry.state {
            CardState::Open => {
                entry.state = CardState::InFlight;
                Ok(entry.card.clone())
            }
            CardState::InFlight => Err(Refusal::Busy),
            CardState::Resolved { marker } => Err(Refusal::AlreadyResolved {
                marker: marker.clone(),
            }),
        }
    }

    /// 执行前被拦下：退回待确认，可以再确认。
    pub fn reopen(&mut self, key: &CardKey) {
        if let Some(index) = self.position(key) {
            if self.entries[index].state == CardState::InFlight {
                self.entries[index].state = CardState::Open;
            }
        }
    }

    /// 执行完（或取消）并作过答：了结，之后再确认回「已了结」。转发卡同时记进进程内备忘，
    /// 别的连接或手机再执行这张卡时也回「已了结」。
    pub fn resolve(&mut self, key: &CardKey, marker: &str) {
        if let Some(index) = self.position(key) {
            let entry = &mut self.entries[index];
            entry.state = CardState::Resolved {
                marker: marker.to_owned(),
            };
            #[cfg(not(feature = "me"))]
            if entry.card.kind == Kind::Share {
                super::share_memo::finish(key, Some(marker));
            }
        }
    }

    /// 这一轮还待确认的卡（[`Self::forget_stream`] 会清掉的那些）。
    pub fn open_in_stream(&self, stream_id: &str) -> Vec<Card> {
        self.entries
            .iter()
            .filter(|entry| entry.card.stream_id == stream_id && entry.state == CardState::Open)
            .map(|entry| entry.card.clone())
            .collect()
    }

    /// 一轮结束：清掉这一轮还待确认的卡；执行中的照常跑完，已了结的留着防重复确认。
    pub fn forget_stream(&mut self, stream_id: &str) {
        self.entries
            .retain(|entry| entry.card.stream_id != stream_id || entry.state != CardState::Open);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn card(question_id: &str, stream_id: &str) -> Card {
        Card {
            key: CardKey {
                question_id: question_id.to_owned(),
                sub_id: "q1".to_owned(),
            },
            kind: Kind::TaskDispatch,
            question: json!({}),
            scope: None,
            thread_id: "t".to_owned(),
            stream_id: stream_id.to_owned(),
        }
    }

    #[test]
    fn state_moves_forward_and_back_only_from_in_flight() {
        let mut cards = Cards::default();
        let c = card("Q", "s");
        cards.observe(c.clone());
        assert!(cards.begin(&c.key).is_ok());
        assert_eq!(cards.begin(&c.key), Err(Refusal::Busy));
        cards.reopen(&c.key);
        assert!(cards.begin(&c.key).is_ok());
        cards.resolve(&c.key, "task_dispatched");
        cards.reopen(&c.key);
        assert_eq!(
            cards.begin(&c.key),
            Err(Refusal::AlreadyResolved {
                marker: "task_dispatched".to_owned()
            })
        );
        // 重复帧不把已了结的卡改回待确认。
        cards.observe(c.clone());
        assert!(matches!(
            cards.find("Q", None),
            Some((_, CardState::Resolved { .. }))
        ));
    }

    #[test]
    fn unknown_card_is_not_found() {
        let mut cards = Cards::default();
        assert_eq!(cards.begin(&card("nope", "s").key), Err(Refusal::NotFound));
        assert!(cards.find("nope", None).is_none());
    }

    #[test]
    fn keeps_at_most_max_cards_and_spares_in_flight() {
        let mut cards = Cards::default();
        let first = card("Q0", "s");
        cards.observe(first.clone());
        cards.begin(&first.key).unwrap();
        for n in 1..=MAX_CARDS {
            cards.observe(card(&format!("Q{n}"), "s"));
        }
        assert_eq!(cards.entries.len(), MAX_CARDS);
        assert!(cards.find("Q0", None).is_some());
        assert!(cards.find("Q1", None).is_none());
    }

    #[test]
    fn turn_end_drops_only_open_cards_of_that_turn() {
        let mut cards = Cards::default();
        let (open, done, other) = (card("A", "s"), card("B", "s"), card("C", "s2"));
        for c in [&open, &done, &other] {
            cards.observe(c.clone());
        }
        cards.begin(&done.key).unwrap();
        cards.resolve(&done.key, "task_dispatched");
        cards.forget_stream("s");
        assert!(cards.find("A", None).is_none());
        assert!(cards.find("B", None).is_some());
        assert!(cards.find("C", None).is_some());
    }
}
