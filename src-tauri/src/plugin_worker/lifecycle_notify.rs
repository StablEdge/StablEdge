//! `worker.lifecycle_changed`（插件平台 #10b）：Worker 运行状态每写一次（broker 的
//! `record_runtime_state`，状态的唯一写入口）就记一笔；同一 Worker 在 [`COALESCE`] 内只留最后一次。
//!
//! 状态表每次调用都先写 `starting`、结束再写结果，进程在不在跑都一样。所以只把界面上看得见的变化推出去：
//! 和上次推的状态、错误码都相同不推；上次是 `ready` 时的 `starting` 也不推（进程在跑，只是又来一次调用）。
//!
//! 推给谁由 `state::emitter_init` 注入的出口决定：宿主事件 `plugin_worker_lifecycle_changed` 给主窗口，
//! 主窗口转给同插件的界面实例；插件窗口由宿主直接经窗口中继投给同插件的窗口。没装出口（单测）时什么都不做。
//! 后打开的界面在握手后用 [`delivered_for`] 补一次（`plugin/workspace/worker_lifecycle_replay.rs`）。

use serde::Serialize;
use serde_json::Value;

use crate::global_worker::codes::{ERROR_DETAIL_SEPARATOR, PLUGIN_WORKER_QUARANTINED};
use std::collections::BTreeMap;
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::Duration;

/// 合并窗口：Worker 启动常常 `starting` 紧跟 `ready`，界面只需要最后那个。
pub const COALESCE: Duration = Duration::from_millis(500);

/// 调用被 `worker.cancel` 中止（进程同时被停掉）。
pub const PLUGIN_WORKER_CANCELLED: &str = "PLUGIN_WORKER_CANCELLED";

/// 运行状态表里的取值（与 `worker.lifecycle_changed` 的 `state` 同一套）。
pub const STATE_STARTING: &str = "starting";
pub const STATE_READY: &str = "ready";
pub const STATE_QUARANTINED: &str = "quarantined";
pub const STATE_FAILED_TRANSIENT: &str = "failed_transient";

/// 这次调用的结果在运行状态表里记成什么。隔离码带 `:stderr 尾部`，按裸码判。
pub fn runtime_state_after(result: &Result<Value, String>) -> &'static str {
    runtime_state_for(result.as_ref().err().map(String::as_str))
}

/// 同 [`runtime_state_after`]，只看错误码；`on_startup` 启动这类不返回值的路径用它。
pub fn runtime_state_for(error: Option<&str>) -> &'static str {
    match error {
        None => STATE_READY,
        Some(error) if bare_error_code(error).as_deref() == Some(PLUGIN_WORKER_QUARANTINED) => {
            STATE_QUARANTINED
        }
        Some(_) => STATE_FAILED_TRANSIENT,
    }
}

/// 一次状态变化。`error_code` 只有错误码（冒号前），不带细节。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WorkerLifecycleChange {
    pub plugin_id: String,
    pub plugin_version: String,
    pub worker_id: String,
    pub state: String,
    pub error_code: Option<String>,
}

impl WorkerLifecycleChange {
    /// 给插件界面的载荷：不带插件身份（只发给本插件），只有 `worker_id` / `state` / `error_code`。
    pub fn bridge_payload(&self) -> serde_json::Value {
        serde_json::json!({
            "worker_id": self.worker_id,
            "state": self.state,
            "error_code": self.error_code,
        })
    }
}

/// `PLUGIN_WORKER_X: detail` → `PLUGIN_WORKER_X`；空串为 `None`。
pub fn bare_error_code(raw: &str) -> Option<String> {
    let code = raw
        .split(ERROR_DETAIL_SEPARATOR)
        .next()
        .unwrap_or_default()
        .trim();
    (!code.is_empty()).then(|| code.to_owned())
}

type Key = (String, String, String);

fn key_of(change: &WorkerLifecycleChange) -> Key {
    (
        change.plugin_id.clone(),
        change.plugin_version.clone(),
        change.worker_id.clone(),
    )
}

/// 和上次推出去的相比，界面看不出区别就不推。
fn is_visible_change(last: Option<&WorkerLifecycleChange>, next: &WorkerLifecycleChange) -> bool {
    let Some(last) = last else {
        return true;
    };
    let running_again = last.state == STATE_READY && next.state == STATE_STARTING;
    last != next && !running_again
}

/// 待推的最新状态，按（插件、版本、Worker）去重；另记每个 Worker 上次推出去的状态。
pub struct Coalescer {
    pending: Mutex<BTreeMap<Key, WorkerLifecycleChange>>,
    delivered: Mutex<BTreeMap<Key, WorkerLifecycleChange>>,
}

impl Coalescer {
    pub const fn new() -> Self {
        Self {
            pending: Mutex::new(BTreeMap::new()),
            delivered: Mutex::new(BTreeMap::new()),
        }
    }

    /// 记下最新状态；返回 `true` 表示这一轮刚开始，调用方要在 [`COALESCE`] 后 [`Self::drain`]。
    pub fn push(&self, change: WorkerLifecycleChange) -> bool {
        let mut pending = self.pending.lock().unwrap_or_else(PoisonError::into_inner);
        let first = pending.is_empty();
        pending.insert(key_of(&change), change);
        first
    }

    /// 取出这一轮要推的变化，并记为已推；界面看不出区别的丢掉（见模块说明）。
    pub fn drain(&self) -> Vec<WorkerLifecycleChange> {
        let taken = {
            let mut pending = self.pending.lock().unwrap_or_else(PoisonError::into_inner);
            std::mem::take(&mut *pending)
        };
        let mut delivered = self
            .delivered
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let mut visible = Vec::new();
        for (key, change) in taken {
            if is_visible_change(delivered.get(&key), &change) {
                delivered.insert(key, change.clone());
                visible.push(change);
            }
        }
        visible
    }

    /// 某插件某版本各 Worker 上次推出去的状态，按 Worker id 排序。
    pub fn delivered_for(
        &self,
        plugin_id: &str,
        plugin_version: &str,
    ) -> Vec<WorkerLifecycleChange> {
        self.delivered
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .values()
            .filter(|change| {
                change.plugin_id == plugin_id && change.plugin_version == plugin_version
            })
            .cloned()
            .collect()
    }

    /// 忘掉所有「上次推出去的状态」，之后每个 Worker 的下一次状态都照推。还没推的一轮也丢掉：
    /// 那是被停掉的旧进程的状态，留着的话 drain 时会把它写回已推表。
    pub fn forget_delivered(&self) {
        self.pending
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
        self.delivered
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
    }
}

impl Default for Coalescer {
    fn default() -> Self {
        Self::new()
    }
}

type Sink = Box<dyn Fn(Vec<WorkerLifecycleChange>) + Send + Sync>;

static SINK: OnceLock<Sink> = OnceLock::new();
static PENDING: Coalescer = Coalescer::new();

/// 应用启动时装一次出口（`state::emitter_init`）。
pub fn attach_sink(sink: impl Fn(Vec<WorkerLifecycleChange>) + Send + Sync + 'static) {
    let _ = SINK.set(Box::new(sink));
}

/// 界面实例或插件窗口握手完成时补发用：该插件该版本各 Worker 上次推出去的状态。只读内存里
/// 已推过的，不读运行状态表（表里可能留着上次进程退出前的 `ready`）；应用启动后还没推过的
/// Worker 不在其中。
pub fn delivered_for(plugin_id: &str, plugin_version: &str) -> Vec<WorkerLifecycleChange> {
    PENDING.delivered_for(plugin_id, plugin_version)
}

/// 进程被整批停掉、不写状态时调用（切换账号、退出应用，见 `GlobalWorkerManager::stop_all`）。
/// 不清的话，新进程起来时的 `ready` 会被当成和上次相同而不推。
pub fn forget_delivered() {
    PENDING.forget_delivered();
}

/// 记一次状态变化（`record_runtime_state` 写库后调用）。
pub fn notify(
    plugin_id: &str,
    plugin_version: &str,
    worker_id: &str,
    state: &str,
    error: Option<&str>,
) {
    let Some(sink) = SINK.get() else {
        return;
    };
    let change = WorkerLifecycleChange {
        plugin_id: plugin_id.to_owned(),
        plugin_version: plugin_version.to_owned(),
        worker_id: worker_id.to_owned(),
        state: state.to_owned(),
        error_code: error.and_then(bare_error_code),
    };
    if PENDING.push(change) {
        crate::runtime::spawn_background(async move {
            tokio::time::sleep(COALESCE).await;
            let changes = PENDING.drain();
            if !changes.is_empty() {
                sink(changes);
            }
        });
    }
}

#[cfg(test)]
#[path = "lifecycle_notify_tests.rs"]
mod tests;
