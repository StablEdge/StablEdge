//! 宿主进程内事件总线：承载 `EmitTarget::Bridge` 的事件（见 [`super::events::EmitTarget`]）。
//!
//! tauri 没有「只给宿主、不给 webview」的投递目标（`EventTarget::Any` 的监听者——前端
//! `listen` 默认就是 Any——什么都收），所以 Bridge 不能映射成任何 tauri 目标，只能走这里。

use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use tokio::sync::broadcast;

type Senders = HashMap<String, Vec<(u64, broadcast::Sender<Value>)>>;

#[derive(Default)]
struct BusInner {
    next_id: AtomicU64,
    senders: Mutex<Senders>,
}

/// 按事件名登记订阅方的发送端；克隆共享同一份登记。
#[derive(Clone, Default)]
pub struct BridgeBus {
    inner: Arc<BusInner>,
}

impl BridgeBus {
    /// 登记一个订阅方，返回退订用的 id。
    pub fn attach(&self, event: &str, sender: broadcast::Sender<Value>) -> u64 {
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        self.lock()
            .entry(event.to_owned())
            .or_default()
            .push((id, sender));
        id
    }

    /// 退订；id 不存在时忽略。
    pub fn detach(&self, event: &str, id: u64) {
        let mut senders = self.lock();
        if let Some(list) = senders.get_mut(event) {
            list.retain(|(entry, _)| *entry != id);
            if list.is_empty() {
                senders.remove(event);
            }
        }
    }

    /// 发给该事件名的全部订阅方，返回送达数（接收端已丢弃的不计）。
    pub fn publish(&self, event: &str, payload: &Value) -> usize {
        self.lock().get(event).map_or(0, |list| {
            list.iter()
                .filter(|(_, sender)| sender.send(payload.clone()).is_ok())
                .count()
        })
    }

    /// 该事件名当前登记的订阅数（只有单测用）。
    #[cfg(test)]
    pub fn subscriber_count(&self, event: &str) -> usize {
        self.lock().get(event).map_or(0, Vec::len)
    }

    fn lock(&self) -> MutexGuard<'_, Senders> {
        self.inner
            .senders
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}
