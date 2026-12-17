//! 密钥卡登记表本身（纯数据，好单测）；挂点与收口说明见 [`super::secret_cards`]。

use std::collections::HashMap;

use serde_json::{json, Value};

use super::secret_card_kind::{Kind, UNSUPPORTED_MARKER};
use crate::state::AccountScopeToken;

/// 一条连接最多登记多少道密钥题；超出的不登记（照旧由客户端走拒绝表）。
pub(super) const MAX_ENTRIES: usize = 64;

/// 一道已登记的密钥题（不含值）。
#[derive(Clone)]
pub(super) struct Entry {
    pub kind: Kind,
    pub names: Vec<String>,
    pub domain: String,
    pub description: String,
    pub group: Option<String>,
    pub profile_id: String,
    pub plugin_id: String,
    pub thread_id: String,
    pub scope: Option<AccountScopeToken>,
    pub state: EntryState,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum EntryState {
    Open,
    InFlight,
    Resolved {
        marker: &'static str,
        free_text: String,
    },
}

struct Card {
    stream_id: String,
    /// 整张卡全部题的 id（含普通题），按出现顺序。
    subs: Vec<String>,
    entries: HashMap<String, Entry>,
    /// 抢过手机端的锁（`mobile::secret_input::claim`）：了结或放弃时要 `settle`。
    claimed: bool,
}

/// 一条连接的登记表。
#[derive(Default)]
pub(super) struct Registry {
    cards: HashMap<String, Card>,
}

pub(super) fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned()
}

pub(super) fn list(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn entry_of(kind: Kind, spec: &Value, thread_id: &str, scope: Option<AccountScopeToken>) -> Entry {
    let spec_thread = text(spec, "thread_id");
    Entry {
        kind,
        names: list(spec, "names"),
        domain: text(spec, "domain"),
        description: text(spec, "description"),
        group: Some(text(spec, "group")).filter(|g| !g.is_empty()),
        profile_id: text(spec, "profile_id"),
        plugin_id: text(spec, "plugin_id"),
        thread_id: if spec_thread.is_empty() {
            thread_id.to_owned()
        } else {
            spec_thread
        },
        scope,
        state: EntryState::Open,
    }
}

impl Registry {
    fn entry_count(&self) -> usize {
        self.cards.values().map(|card| card.entries.len()).sum()
    }

    /// 登记一张提问卡里的密钥题；返回新登记的条数（同一张卡不重复登记，超过上限整张不登记）。
    pub fn register(
        &mut self,
        stream_id: &str,
        thread_id: &str,
        frame: &Value,
        scope: Option<AccountScopeToken>,
    ) -> usize {
        let question_id = text(frame, "question_id");
        let questions = frame.get("questions").and_then(Value::as_array);
        let (Some(questions), false) = (questions, question_id.is_empty()) else {
            return 0;
        };
        if self.cards.contains_key(&question_id) {
            return 0;
        }
        let entries: HashMap<String, Entry> = questions
            .iter()
            .filter_map(|spec| {
                let kind = Kind::parse(&text(spec, "input_kind"))?;
                Some((
                    text(spec, "id"),
                    entry_of(kind, spec, thread_id, scope.clone()),
                ))
            })
            .collect();
        let added = entries.len();
        if added == 0 || self.entry_count() + added > MAX_ENTRIES {
            return 0;
        }
        let card = Card {
            stream_id: stream_id.to_owned(),
            subs: questions.iter().map(|spec| text(spec, "id")).collect(),
            entries,
            claimed: false,
        };
        self.cards.insert(question_id, card);
        added
    }

    /// 一道题的登记内容（副本）。
    pub fn entry(&self, question_id: &str, sub_id: &str) -> Option<Entry> {
        self.cards.get(question_id)?.entries.get(sub_id).cloned()
    }

    fn entry_mut(&mut self, question_id: &str, sub_id: &str) -> Option<&mut Entry> {
        self.cards.get_mut(question_id)?.entries.get_mut(sub_id)
    }

    /// 开始处理：只有 `Open` 的题能进 `InFlight`。
    pub fn begin(&mut self, question_id: &str, sub_id: &str) -> bool {
        match self.entry_mut(question_id, sub_id) {
            Some(entry) if entry.state == EntryState::Open => {
                entry.state = EntryState::InFlight;
                true
            }
            _ => false,
        }
    }

    /// 写入失败：放回 `Open`，可以改了再交。
    pub fn reopen(&mut self, question_id: &str, sub_id: &str) {
        if let Some(entry) = self.entry_mut(question_id, sub_id) {
            entry.state = EntryState::Open;
        }
    }

    pub fn resolve(
        &mut self,
        question_id: &str,
        sub_id: &str,
        marker: &'static str,
        free_text: String,
    ) {
        if let Some(entry) = self.entry_mut(question_id, sub_id) {
            entry.state = EntryState::Resolved { marker, free_text };
        }
    }

    /// 记下抢过手机端的锁。
    pub fn mark_claimed(&mut self, question_id: &str) {
        if let Some(card) = self.cards.get_mut(question_id) {
            card.claimed = true;
        }
    }

    /// 整张卡都是密钥题且都了结了：宿主替整张卡作答用的 `answers`。
    pub fn ready_answers(&self, question_id: &str) -> Option<Vec<Value>> {
        let card = self.cards.get(question_id)?;
        card.subs
            .iter()
            .map(
                |sub| match card.entries.get(sub).map(|entry| &entry.state) {
                    Some(EntryState::Resolved { marker, free_text }) => Some(
                        json!({ "question_id": sub, "selected": [marker], "free_text": free_text }),
                    ),
                    _ => None,
                },
            )
            .collect()
    }

    /// 收起一张卡，返回它抢没抢过手机端的锁；没登记过为 `None`。
    pub fn remove(&mut self, question_id: &str) -> Option<bool> {
        self.cards.remove(question_id).map(|card| card.claimed)
    }

    /// 这一轮结束（`Some(stream_id)`）或连接断开（`None`）：收起相关的卡，返回抢过锁的那些卡的 id。
    pub fn drain(&mut self, stream_id: Option<&str>) -> Vec<String> {
        let gone: Vec<String> = self
            .cards
            .iter()
            .filter(|(_, card)| stream_id.is_none_or(|id| card.stream_id == id))
            .map(|(question_id, _)| question_id.clone())
            .collect();
        gone.into_iter()
            .filter(|question_id| self.remove(question_id) == Some(true))
            .collect()
    }

    /// `turn.answer` 收口：登记过的题只认拒绝标记或 `frontend_unsupported`、不带 `free_text`
    /// （否则 `Err`），并换成登记表里的标记；客户端漏答的登记题补上。没登记过这张卡为 `Ok(None)`。
    pub fn merge(&self, question_id: &str, answers: &[Value]) -> Result<Option<Vec<Value>>, ()> {
        let Some(card) = self.cards.get(question_id) else {
            return Ok(None);
        };
        let mut out = Vec::with_capacity(card.subs.len());
        let mut seen = Vec::new();
        for item in answers {
            let sub = text(item, "question_id");
            let Some(entry) = card.entries.get(&sub) else {
                out.push(item.clone());
                continue;
            };
            let selected = list(item, "selected");
            let declined = selected
                .iter()
                .all(|v| v == entry.kind.decline_marker() || v == UNSUPPORTED_MARKER);
            if !declined || !text(item, "free_text").is_empty() {
                return Err(());
            }
            let unsupported = selected.iter().any(|v| v == UNSUPPORTED_MARKER);
            out.push(settled_answer(&sub, entry, unsupported));
            seen.push(sub);
        }
        for sub in &card.subs {
            if let (Some(entry), false) = (card.entries.get(sub), seen.contains(sub)) {
                out.push(settled_answer(sub, entry, false));
            }
        }
        Ok(Some(out))
    }
}

/// 一道登记过的题最终交给 sidecar 的作答：了结了用登记的标记，没了结按拒绝（`free_text` 为空）。
fn settled_answer(sub: &str, entry: &Entry, unsupported: bool) -> Value {
    let (marker, free_text) = match &entry.state {
        EntryState::Resolved { marker, free_text } => (*marker, free_text.as_str()),
        _ if unsupported => (UNSUPPORTED_MARKER, ""),
        _ => (entry.kind.decline_marker(), ""),
    };
    json!({ "question_id": sub, "selected": [marker], "free_text": free_text })
}

#[cfg(test)]
#[path = "secret_cards_registry_tests.rs"]
mod tests;
