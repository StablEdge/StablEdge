//! 分组改动 → 桥广播 `folders_changed{workspace_id?}`（终端跟随图形版、手机、别的终端的分组改动）。
//!
//! 来源只有一个：`folders_core` 每次有实际改动的写入后发宿主事件 `folders_changed{workspace_id}`，
//! 起桥时在 [`spawn_forwarders`] 经宿主订阅挂上。同一项目在 [`DEBOUNCE`] 内只发一次（拖动重排、
//! 一次删分组连带清归属都会连着发）。没有终端连着时整条跳过。订阅落后丢了事件时发一条不带
//! `workspace_id` 的，终端据此把看过的项目都重拉。

use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};

use super::folders::names::events;
use super::thread_sync::{Pending, DEBOUNCE};
use super::{broadcast, host_feed};
use crate::folders_core::constants::FOLDERS_CHANGED as HOST_FOLDERS_CHANGED;

/// 推送与宿主事件载荷里的项目字段名（同 `FoldersChangedPayload`）。
const WORKSPACE_ID_FIELD: &str = "workspace_id";
/// [`Pending`] 要一个类别；分组改动只有一类，合并时只看项目。
const KIND_CHANGED: &str = "changed";

/// 推送的 `data`：`{workspace_id?}`（空键是「全部重拉」）。
pub(super) fn payload(key: &str) -> Value {
    let mut data = json!({});
    if !key.is_empty() {
        data[WORKSPACE_ID_FIELD] = Value::from(key);
    }
    data
}

/// 宿主事件载荷里的项目 id；没有或为空时 `None`（全局对话没有分组，core 不发）。
pub(super) fn workspace_of(payload: &Value) -> Option<&str> {
    payload
        .get(WORKSPACE_ID_FIELD)
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
}

static PENDING: OnceLock<Mutex<Pending>> = OnceLock::new();

fn pending() -> std::sync::MutexGuard<'static, Pending> {
    PENDING
        .get_or_init(|| Mutex::new(Pending::default()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// 记一次改动（`None` 是全部重拉）；同一项目 [`DEBOUNCE`] 后合并成一条广播。
fn notify(workspace_id: Option<&str>) {
    if !broadcast::has_subscribers() {
        return;
    }
    let key = workspace_id.unwrap_or_default().to_owned();
    if !pending().push(&key, KIND_CHANGED) {
        return;
    }
    crate::runtime::spawn_background(async move {
        tokio::time::sleep(DEBOUNCE).await;
        if pending().take(&key).is_some() {
            broadcast::publish(events::FOLDERS_CHANGED, payload(&key));
        }
    });
}

/// 起桥时挂一次：宿主的 `folders_changed` → 桥的 `folders_changed`。
pub(super) fn spawn_forwarders() {
    host_feed::forward(
        HOST_FOLDERS_CHANGED,
        |payload| {
            if let Some(workspace_id) = workspace_of(&payload) {
                notify(Some(workspace_id));
            }
        },
        |_| notify(None),
    );
}

#[cfg(test)]
#[path = "folder_sync_tests.rs"]
mod tests;
