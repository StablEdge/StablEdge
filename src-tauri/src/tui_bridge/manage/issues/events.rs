//! 本族的三条推送：宿主的 `issue_changed` / `thread_question_changed` / `sync_domain_updated`
//! （`domain = dispatch_prefs`）→ 终端的 `issues_changed` / `questions_changed` /
//! `dispatch_allowlist_changed`。
//!
//! 宿主事件经 [`host_feed`] 收（同其他推送）。批量操作一次会发很多条，所以按事件合并：第一条到了之后等
//! [`COALESCE_WINDOW_MS`]，把期间的键去重后一起推；桥落后丢了事件时只推一条键为 `null` 的（整体重拉）。
//! 没有终端连着时不攒、不推。

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde_json::{Map, Value};

use crate::ipc::constants::events::{ISSUE_CHANGED, SYNC_DOMAIN_UPDATED, THREAD_QUESTION_CHANGED};
use crate::team_sync::dispatch_prefs::DOMAIN_DISPATCH_PREFS;
use crate::tui_bridge::protocol::issues::{events, COALESCE_WINDOW_MS};
use crate::tui_bridge::{broadcast, host_feed};

/// 宿主负载与推送负载里的字段名。
mod fields {
    pub const ISSUE_ID: &str = "issue_id";
    pub const MASTER_THREAD_ID: &str = "master_thread_id";
    pub const DOMAIN: &str = "domain";
    pub const REVISION: &str = "revision";
}

/// 一个窗口里同类事件的键怎么留。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Keep {
    /// 每个不同的键各推一次（任务、主对话）。
    Each,
    /// 只推最后一个（白名单版本号，旧的没有意义）。
    Latest,
}

/// 一个窗口里攒下的东西。
#[derive(Debug, Default)]
struct Batch {
    keys: Vec<Value>,
    /// 窗口里丢过事件，或有事件没带键：只推一条 `null`。
    resync: bool,
    /// 已经起了定时推送。
    scheduled: bool,
}

/// 一条推送的合并器。
struct Coalescer {
    event: &'static str,
    field: &'static str,
    keep: Keep,
    batch: Mutex<Batch>,
}

impl Coalescer {
    fn new(event: &'static str, field: &'static str, keep: Keep) -> Self {
        Self {
            event,
            field,
            keep,
            batch: Mutex::new(Batch::default()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Batch> {
        self.batch.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 记一条；`key` 为 `null` 表示整体重拉。返回这是不是窗口里的第一条（调用方据此起定时推送）。
    fn note(&self, key: Value) -> bool {
        let mut batch = self.lock();
        if key.is_null() {
            batch.resync = true;
        } else {
            match self.keep {
                Keep::Each => {
                    if !batch.keys.contains(&key) {
                        batch.keys.push(key);
                    }
                }
                Keep::Latest => batch.keys = vec![key],
            }
        }
        let first = !batch.scheduled;
        batch.scheduled = true;
        first
    }

    /// 取走这个窗口要推的负载，并开始新窗口。
    fn take(&self) -> Vec<Value> {
        let batch = std::mem::take(&mut *self.lock());
        let keys = if batch.resync {
            vec![Value::Null]
        } else {
            batch.keys
        };
        keys.into_iter().map(|key| self.payload(key)).collect()
    }

    fn payload(&self, key: Value) -> Value {
        let mut object = Map::new();
        object.insert(self.field.to_owned(), key);
        Value::Object(object)
    }

    /// 推出这个窗口攒下的。
    fn flush(&self) {
        for payload in self.take() {
            broadcast::publish(self.event, payload);
        }
    }
}

/// 有终端连着时记下一条，窗口里第一条起一个定时推送。
fn schedule(coalescer: &Arc<Coalescer>, key: Value) {
    if !broadcast::has_subscribers() {
        return;
    }
    if coalescer.note(key) {
        let coalescer = Arc::clone(coalescer);
        crate::runtime::spawn_background(async move {
            tokio::time::sleep(Duration::from_millis(COALESCE_WINDOW_MS)).await;
            coalescer.flush();
        });
    }
}

/// 负载里某个字符串字段；没有就是 `null`（整体重拉）。
fn string_field(payload: &Value, field: &str) -> Value {
    payload
        .get(field)
        .filter(|value| value.is_string())
        .cloned()
        .unwrap_or(Value::Null)
}

/// `issue_changed` 的键：任务 id。
fn issue_key(payload: &Value) -> Option<Value> {
    Some(string_field(payload, fields::ISSUE_ID))
}

/// `thread_question_changed` 的键：主对话 id。
fn question_key(payload: &Value) -> Option<Value> {
    Some(string_field(payload, fields::MASTER_THREAD_ID))
}

/// `sync_domain_updated` 只认派发偏好域，键是版本号；别的域返回 `None`（不推）。
fn allowlist_key(payload: &Value) -> Option<Value> {
    if payload.get(fields::DOMAIN).and_then(Value::as_str) != Some(DOMAIN_DISPATCH_PREFS) {
        return None;
    }
    Some(
        payload
            .get(fields::REVISION)
            .filter(|value| value.is_i64())
            .cloned()
            .unwrap_or(Value::Null),
    )
}

/// 一条推送的规格：收哪个宿主事件、推哪个事件、键放哪个字段、怎么留、怎么从负载取键。
struct Route {
    source: &'static str,
    event: &'static str,
    field: &'static str,
    keep: Keep,
    key: fn(&Value) -> Option<Value>,
}

const ROUTES: &[Route] = &[
    Route {
        source: ISSUE_CHANGED,
        event: events::ISSUES_CHANGED,
        field: fields::ISSUE_ID,
        keep: Keep::Each,
        key: issue_key,
    },
    Route {
        source: THREAD_QUESTION_CHANGED,
        event: events::QUESTIONS_CHANGED,
        field: fields::MASTER_THREAD_ID,
        keep: Keep::Each,
        key: question_key,
    },
    Route {
        source: SYNC_DOMAIN_UPDATED,
        event: events::DISPATCH_ALLOWLIST_CHANGED,
        field: fields::REVISION,
        keep: Keep::Latest,
        key: allowlist_key,
    },
];

fn forward(route: &Route) {
    let coalescer = Arc::new(Coalescer::new(route.event, route.field, route.keep));
    let on_lag = Arc::clone(&coalescer);
    let key = route.key;
    host_feed::forward(
        route.source,
        move |payload| {
            if let Some(key) = key(&payload) {
                schedule(&coalescer, key);
            }
        },
        move |_| schedule(&on_lag, Value::Null),
    );
}

/// 起桥时挂一次（`serve()` 里调）。
pub(in crate::tui_bridge) fn spawn_forwarders() {
    for route in ROUTES {
        forward(route);
    }
}

#[cfg(test)]
#[path = "events_tests.rs"]
mod tests;
