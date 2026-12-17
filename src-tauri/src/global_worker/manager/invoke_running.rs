//! "仅在已运行时调用"：宿主通知类调用（`control.*`）只发给已经在跑、已握手的 Worker
//! 进程，不为发一次通知去拉起进程，也不在进程已退出时重拉或记崩溃。
//!
//! `control.turn_end` 等槽位锁有上限（[`TURN_END_LOCK_TIMEOUT`]）：同一 Worker 上正在跑的
//! 调用（如挂起等用户点「继续」）会一直占着锁，超时就放弃这次通知；`control.agent_event` 完全不等。

use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::{Mutex, MutexGuard};

use crate::plugin_worker::codes::{PLUGIN_WORKER_NOT_RUNNING, PLUGIN_WORKER_SLOT_BUSY};
use crate::plugin_worker::control::{
    AGENT_EVENT_LOCK_TIMEOUT, METHOD_AGENT_EVENT, METHOD_TURN_END, TURN_END_LOCK_TIMEOUT,
};
use crate::plugin_worker::types::WorkerCaller;

use super::invoke::invoke_response;
use super::rpc::{request, DEFAULT_TIMEOUT_MS};
use super::GlobalWorkerManager;

/// 该宿主方法等槽位锁的上限；`None` 表示一直等（与普通调用一致）。
pub(super) fn slot_lock_timeout(method: &str) -> Option<Duration> {
    match method {
        METHOD_TURN_END => Some(TURN_END_LOCK_TIMEOUT),
        METHOD_AGENT_EVENT => Some(AGENT_EVENT_LOCK_TIMEOUT),
        _ => None,
    }
}

/// 拿 Worker 进程槽位锁；给了上限且超时返回 [`PLUGIN_WORKER_SLOT_BUSY`]，不重试。
pub(super) async fn lock_slot<T>(
    slot: &Mutex<T>,
    lock_timeout: Option<Duration>,
) -> Result<MutexGuard<'_, T>, String> {
    match lock_timeout {
        None => Ok(slot.lock().await),
        Some(limit) => tokio::time::timeout(limit, slot.lock())
            .await
            .map_err(|_| PLUGIN_WORKER_SLOT_BUSY.to_owned()),
    }
}

impl GlobalWorkerManager {
    pub(super) async fn invoke_running_plugin(
        &self,
        key: &str,
        method: &str,
        params: Value,
        caller: Value,
        timeout_ms: Option<u64>,
    ) -> Result<Value, String> {
        let Some(slot) = self.processes.read().await.get(key).cloned() else {
            return Err(PLUGIN_WORKER_NOT_RUNNING.to_owned());
        };
        let mut process = lock_slot(slot.as_ref(), slot_lock_timeout(method)).await?;
        if process.has_exited()? || !process.initialized {
            return Err(PLUGIN_WORKER_NOT_RUNNING.to_owned());
        }
        if !process.declared_methods.contains(method) {
            return Err("PLUGIN_WORKER_METHOD_NOT_DECLARED".to_owned());
        }
        let host_caller: WorkerCaller = serde_json::from_value(caller.clone())
            .map_err(|_| "PLUGIN_WORKER_INVALID_CALLER".to_owned())?;
        let response = request(
            &mut process,
            "worker.invoke",
            json!({ "operation": method, "input": params, "context": caller }),
            timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).clamp(100, 120_000),
            Some((&self.tokens, &host_caller, self, true)),
        )
        .await;
        invoke_response(&mut process, response).await
    }

    /// 测试与诊断：该 key 是否有进程槽位（不代表进程仍存活）。
    #[cfg(test)]
    pub(crate) async fn has_process_slot(&self, key: &str) -> bool {
        self.processes.read().await.contains_key(key)
    }

    /// 测试用：在 `key` 上放一个已握手的进程槽位，子进程是立即退出的测试二进制本身
    /// （只列用例名，不跑用例）。停止路径的用例据此验证槽位被摘掉，不用拉起真的 Worker。
    #[cfg(test)]
    pub(crate) async fn insert_idle_process_for_test(&self, key: &str) {
        let mut process = super::process::WorkerProcess::exiting_for_test();
        process.initialized = true;
        self.processes
            .write()
            .await
            .insert(key.to_owned(), std::sync::Arc::new(Mutex::new(process)));
    }
}

#[cfg(test)]
#[path = "invoke_running_tests.rs"]
mod tests;
