//! 本轮调用过的插件 Worker 登记（Q319）。

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

use super::{MAX_TRACKED_TURNS, MAX_WORKERS_PER_TURN, TRACKED_TURN_TTL};
use crate::plugin_worker::types::{WorkerCaller, WorkerExecutionPolicy};

/// 一个被本轮调用过的 Worker；`policy` 取 Agent 调用时用的那一档，宿主通知照用，
/// 否则 `dev_unrestricted` Worker 会因策略不符被 broker 拒绝。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnWorker {
    pub plugin_id: String,
    pub plugin_version: String,
    pub worker_id: String,
    pub policy: WorkerExecutionPolicy,
}

/// 轮次结束原因，序列化为 `control.turn_end` 的 `payload.reason`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurnEndReason {
    Completed,
    Cancelled,
    Error,
}

impl TurnEndReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Completed => "completed",
            Self::Cancelled => "cancelled",
            Self::Error => "error",
        }
    }
}

struct TrackedTurn {
    created: Instant,
    workers: Vec<TurnWorker>,
}

type TurnKey = (String, String);

#[derive(Default)]
pub struct PluginTurnRegistry {
    inner: Mutex<HashMap<TurnKey, TrackedTurn>>,
}

impl PluginTurnRegistry {
    /// Agent 调用插件 Worker 时登记；没有 thread_id / stream_id 的调用不属于任何一轮。
    pub fn record(&self, caller: &WorkerCaller, policy: WorkerExecutionPolicy) {
        let (Some(thread_id), Some(stream_id)) = (&caller.thread_id, &caller.stream_id) else {
            return;
        };
        let worker = TurnWorker {
            plugin_id: caller.plugin_id.clone(),
            plugin_version: caller.plugin_version.clone(),
            worker_id: caller.worker_id.clone(),
            policy,
        };
        let mut turns = self
            .inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        turns.retain(|_, turn| turn.created.elapsed() < TRACKED_TURN_TTL);
        let key = (thread_id.clone(), stream_id.clone());
        if !turns.contains_key(&key) && turns.len() >= MAX_TRACKED_TURNS {
            if let Some(oldest) = turns
                .iter()
                .min_by_key(|(_, turn)| turn.created)
                .map(|(key, _)| key.clone())
            {
                turns.remove(&oldest);
            }
        }
        let turn = turns.entry(key).or_insert_with(|| TrackedTurn {
            created: Instant::now(),
            workers: Vec::new(),
        });
        let same = |item: &TurnWorker| {
            item.plugin_id == worker.plugin_id
                && item.plugin_version == worker.plugin_version
                && item.worker_id == worker.worker_id
        };
        if let Some(existing) = turn.workers.iter_mut().find(|item| same(item)) {
            existing.policy = worker.policy;
        } else if turn.workers.len() < MAX_WORKERS_PER_TURN {
            turn.workers.push(worker);
        }
    }

    /// 取出并清掉这一轮的登记；同一轮只会被通知一次（正常收尾与 Drop 兜底互斥）。
    pub fn take(&self, thread_id: &str, stream_id: &str) -> Vec<TurnWorker> {
        self.inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .remove(&(thread_id.to_owned(), stream_id.to_owned()))
            .map(|turn| turn.workers)
            .unwrap_or_default()
    }

    pub fn clear(&self) {
        self.inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .clear();
    }

    #[cfg(test)]
    pub fn tracked_turns(&self) -> usize {
        self.inner.lock().unwrap().len()
    }
}
