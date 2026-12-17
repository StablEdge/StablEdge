//! `control.agent_event` 的每 Worker 节流（插件平台 7c-3）：每个 Worker 每
//! [`AGENT_EVENT_WINDOW`] 最多 [`AGENT_EVENT_MAX_PER_WINDOW`] 条，超出的丢弃并计数，下一条放行的
//! 事件带上 `dropped_count` 后清零。表只在内存里，上限 [`MAX_AGENT_EVENT_WORKERS`] 个 Worker，
//! 超出时先清掉窗口已过且没有待报丢弃数的表项，仍满就淘汰窗口最早的一项。

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

use super::{AGENT_EVENT_MAX_PER_WINDOW, AGENT_EVENT_WINDOW, MAX_AGENT_EVENT_WORKERS};

type WorkerKey = (String, String);

struct Window {
    started: Instant,
    sent: u32,
    dropped: u32,
}

#[derive(Default)]
pub struct AgentEventThrottle {
    inner: Mutex<HashMap<WorkerKey, Window>>,
}

impl AgentEventThrottle {
    /// 放行时返回要随本条一起报的丢弃数（并清零）；超限时记一次丢弃、返回 `None`。
    pub fn admit(&self, plugin_id: &str, worker_id: &str, now: Instant) -> Option<u32> {
        let Ok(mut windows) = self.inner.lock() else {
            return None;
        };
        let key = (plugin_id.to_owned(), worker_id.to_owned());
        if !windows.contains_key(&key) && windows.len() >= MAX_AGENT_EVENT_WORKERS {
            make_room(&mut windows, now);
        }
        let window = windows.entry(key).or_insert(Window {
            started: now,
            sent: 0,
            dropped: 0,
        });
        if now.saturating_duration_since(window.started) >= AGENT_EVENT_WINDOW {
            window.started = now;
            window.sent = 0;
        }
        if window.sent >= AGENT_EVENT_MAX_PER_WINDOW {
            window.dropped = window.dropped.saturating_add(1);
            return None;
        }
        window.sent += 1;
        Some(std::mem::take(&mut window.dropped))
    }

    /// 已放行但没送到（Worker 正忙）的一条，计入下一条的 `dropped_count`。
    pub fn record_drop(&self, plugin_id: &str, worker_id: &str) {
        let Ok(mut windows) = self.inner.lock() else {
            return;
        };
        let key = (plugin_id.to_owned(), worker_id.to_owned());
        if let Some(window) = windows.get_mut(&key) {
            window.dropped = window.dropped.saturating_add(1);
        }
    }

    pub fn clear(&self) {
        if let Ok(mut windows) = self.inner.lock() {
            windows.clear();
        }
    }
}

fn make_room(windows: &mut HashMap<WorkerKey, Window>, now: Instant) {
    windows.retain(|_, window| {
        window.dropped > 0 || now.saturating_duration_since(window.started) < AGENT_EVENT_WINDOW
    });
    if windows.len() < MAX_AGENT_EVENT_WORKERS {
        return;
    }
    let oldest = windows
        .iter()
        .min_by_key(|(_, window)| window.started)
        .map(|(key, _)| key.clone());
    if let Some(key) = oldest {
        windows.remove(&key);
    }
}

#[cfg(test)]
#[path = "agent_event_throttle_tests.rs"]
mod tests;
