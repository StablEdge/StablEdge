//! 转发卡在进程里的备忘（不落盘），按卡的键记：
//!
//! - message 范围那条消息的时间（第一次组内容时定下）、sidecar 生成的摘要；
//! - 幂等键同图形版 `send/shareSender.ts`：请求指纹不变就沿用同一个键（失败重试不会重复发），
//!   指纹变了换新键，发成功后清掉；
//! - 执行状态：同一张卡同时只执行一次，了结后再执行回「已了结」（各条连接的登记表之外的一道闸，
//!   终端确认与手机确认都走这里；派待办卡也只用这一项，见 `task_dispatch_exec::run_once`）。
//!
//! 最多记 [`MEMO_MAX`] 张卡，满了挤掉最早一张不在执行中的。

use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, MutexGuard, OnceLock};

use super::registry::CardKey;
use super::share_constants::MEMO_MAX;
use super::Refusal;

#[derive(Debug, Clone, Default)]
struct Memo {
    created_at: Option<String>,
    generated_summary: Option<String>,
    idempotency: Option<(String, String)>,
    in_flight: bool,
    resolved: Option<String>,
}

#[derive(Default)]
struct Store {
    memos: HashMap<CardKey, Memo>,
    order: VecDeque<CardKey>,
}

impl Store {
    fn memo(&mut self, key: &CardKey) -> &mut Memo {
        if !self.memos.contains_key(key) {
            if self.order.len() >= MEMO_MAX {
                let victim = self
                    .order
                    .iter()
                    .position(|k| self.memos.get(k).is_none_or(|m| !m.in_flight))
                    .unwrap_or(0);
                if let Some(old) = self.order.remove(victim) {
                    self.memos.remove(&old);
                }
            }
            self.order.push_back(key.clone());
        }
        self.memos.entry(key.clone()).or_default()
    }
}

fn store() -> MutexGuard<'static, Store> {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    STORE
        .get_or_init(|| Mutex::new(Store::default()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// 开始执行：已了结回「已了结」，正在执行回「执行中」。
pub(crate) fn begin(key: &CardKey) -> Result<(), Refusal> {
    let mut store = store();
    let memo = store.memo(key);
    if let Some(marker) = &memo.resolved {
        return Err(Refusal::AlreadyResolved {
            marker: marker.clone(),
        });
    }
    if memo.in_flight {
        return Err(Refusal::Busy);
    }
    memo.in_flight = true;
    Ok(())
}

/// 执行结束或作过答：`marker` 为 `Some` 表示已了结，`None` 表示没执行成、可以再试。
pub(crate) fn finish(key: &CardKey, marker: Option<&str>) {
    let mut store = store();
    let memo = store.memo(key);
    memo.in_flight = false;
    if let Some(marker) = marker {
        memo.resolved = Some(marker.to_owned());
        memo.idempotency = None;
    }
}

/// message 范围那条消息的时间：第一次调用时用 `now` 定下，之后不变（同图形版按卡 memo）。
pub(crate) fn created_at(key: &CardKey, now: impl FnOnce() -> String) -> String {
    store().memo(key).created_at.get_or_insert_with(now).clone()
}

pub(crate) fn set_generated_summary(key: &CardKey, text: &str) {
    store().memo(key).generated_summary = Some(text.to_owned());
}

pub(crate) fn generated_summary(key: &CardKey) -> Option<String> {
    store()
        .memos
        .get(key)
        .and_then(|memo| memo.generated_summary.clone())
}

/// 这份请求指纹对应的幂等键：指纹不变沿用，变了换新（uuid v4）。
pub(crate) fn idempotency_key(key: &CardKey, fingerprint: &str) -> String {
    let mut store = store();
    let memo = store.memo(key);
    match &memo.idempotency {
        Some((print, idem)) if print == fingerprint => idem.clone(),
        _ => {
            let idem = uuid::Uuid::new_v4().to_string();
            memo.idempotency = Some((fingerprint.to_owned(), idem.clone()));
            idem
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(id: &str) -> CardKey {
        CardKey {
            question_id: id.to_owned(),
            sub_id: "q1".to_owned(),
        }
    }

    #[test]
    fn idempotency_key_follows_fingerprint_and_clears_on_success() {
        let k = key(&format!("memo-{}", uuid::Uuid::new_v4()));
        let first = idempotency_key(&k, "a");
        assert_eq!(idempotency_key(&k, "a"), first);
        let second = idempotency_key(&k, "b");
        assert_ne!(second, first);
        begin(&k).unwrap();
        assert_eq!(begin(&k), Err(Refusal::Busy));
        finish(&k, None);
        assert_eq!(idempotency_key(&k, "b"), second);
        begin(&k).unwrap();
        finish(&k, Some("share_sent"));
        assert_eq!(
            begin(&k),
            Err(Refusal::AlreadyResolved {
                marker: "share_sent".to_owned()
            })
        );
    }

    #[test]
    fn created_at_is_fixed_once() {
        let k = key(&format!("memo-{}", uuid::Uuid::new_v4()));
        assert_eq!(created_at(&k, || "t1".to_owned()), "t1");
        assert_eq!(created_at(&k, || "t2".to_owned()), "t1");
    }

    #[test]
    fn keeps_at_most_memo_max_cards() {
        let mut store = Store::default();
        for n in 0..=MEMO_MAX {
            store.memo(&key(&format!("k{n}")));
        }
        assert_eq!(store.memos.len(), MEMO_MAX);
        assert!(!store.memos.contains_key(&key("k0")));
    }
}
