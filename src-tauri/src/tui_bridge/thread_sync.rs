//! 外部改动 → 桥广播 [`events::THREADS_CHANGED`]（终端跟随手机、图形版、渠道、别的终端的改动）。
//!
//! 不认来源：谁改了对话（新建、消息、模型、标题、删除、一轮开始 / 结束）都转成同一条广播，
//! 只带对话 id 和类别，不带正文。终端收到后自己重拉（`threads.list` / `threads.messages` /
//! `models.list`）。
//!
//! 两类入口：
//! - 宿主已有的事件，起桥时在 [`spawn_forwarders`] 经宿主订阅挂上：`channel_thread_changed`
//!   （渠道轮次、终端轮次）、`conversation_created`（Agent 新建对话）、`thread_forked`（分叉）、
//!   `agent_thread_idle`（任何来源的一轮结束）。
//! - 没有现成事件的写库点直接调 [`notify`]：`thread_create` / `thread_messages_save` /
//!   `thread_messages_patch` / `thread_update`（改标题）/ `thread_delete`（`commands::storage::
//!   conversations`），`agent_send_message` 登记流槽成功处（一轮开始，并经 [`remember_turn_model`]
//!   把这一轮实际用的模型、档位记到对话上——图形版和手机切模型只改前端 store，宿主只在发送时
//!   看得到），以及终端自己的 `thread.model.set`。
//!
//! 去抖：同一对话在 [`DEBOUNCE`] 内只发一次，类别合并（[`Pending`]）。没有终端连着时整条跳过。
//! 订阅落后丢了事件时发一条不带对话 id 的 `created`，终端据此重拉对话列表。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};

use super::protocol::events;
use super::{broadcast, host_feed, models, LOG_TARGET};
use crate::commands::storage::channel_threads::ChannelThreads;
use crate::ipc::constants::{events as host_events, thread_events};

/// 同一对话的改动攒多久发一次。
pub(super) const DEBOUNCE: Duration = Duration::from_millis(300);
/// `hello` 应答里的能力位：`true` 表示宿主会推 `threads_changed`。
pub(super) const HELLO_FIELD: &str = "threads_changed";
/// 推送与宿主事件载荷里的字段名。
const THREAD_ID_FIELD: &str = "thread_id";
const KINDS_FIELD: &str = "kinds";
const BUSY_FIELD: &str = "busy";
/// `channel_thread_changed` 载荷里的标记：宿主侧改名后给图形版侧栏的刷新（`commands::storage::
/// thread_manage::rename`），转发时跳过。
pub(crate) const RETITLED_FIELD: &str = "retitled";
/// 模型键的占位值（`auto` 不是真模型，不记到对话上）。
const AUTO_MODEL: &str = "auto";

/// `threads_changed` 的 `kinds` 取值。
pub(crate) mod kinds {
    /// 新建了对话（含 Agent 新建、分叉）。
    pub const CREATED: &str = "created";
    /// 对话消息变了（发出、落库、编辑）。
    pub const MESSAGES: &str = "messages";
    /// 对话的模型或思考强度变了。
    pub const MODEL: &str = "model";
    /// 对话标题变了。
    pub const TITLE: &str = "title";
    /// 对话被删除。
    pub const DELETED: &str = "deleted";
    /// 对话开始跑一轮（任何来源）。
    pub const TURN_STARTED: &str = "turn_started";
    /// 对话的一轮结束。
    pub const TURN_ENDED: &str = "turn_ended";
}

/// 把一个类别并进已攒的类别：去重；一轮开始 / 结束互斥，后来的那个替掉先前的（窗口内先结束
/// 又开始就是「进行中」，先开始又结束就是「已结束」）。
pub(super) fn merge_kind(kinds: &mut Vec<&'static str>, kind: &'static str) {
    let opposite = match kind {
        kinds::TURN_STARTED => Some(kinds::TURN_ENDED),
        kinds::TURN_ENDED => Some(kinds::TURN_STARTED),
        _ => None,
    };
    if let Some(opposite) = opposite {
        kinds.retain(|existing| *existing != opposite);
    }
    if !kinds.contains(&kind) {
        kinds.push(kind);
    }
}

/// 去抖窗口里攒着的改动：键是对话 id（不针对某条对话时为空串）。
#[derive(Default)]
pub(super) struct Pending {
    map: HashMap<String, Vec<&'static str>>,
}

impl Pending {
    /// 记一条；返回 `true` 表示这个键刚开窗，调用方要在 [`DEBOUNCE`] 后 [`Pending::take`]。
    pub fn push(&mut self, key: &str, kind: &'static str) -> bool {
        match self.map.get_mut(key) {
            Some(kinds) => {
                merge_kind(kinds, kind);
                false
            }
            None => {
                self.map.insert(key.to_owned(), vec![kind]);
                true
            }
        }
    }

    /// 关窗：取走这个键攒的类别。
    pub fn take(&mut self, key: &str) -> Option<Vec<&'static str>> {
        self.map.remove(key)
    }
}

/// 推送的 `data`：`{thread_id?, kinds}`。
pub(super) fn payload(key: &str, kinds: &[&str]) -> Value {
    let mut data = json!({ KINDS_FIELD: kinds });
    if !key.is_empty() {
        data[THREAD_ID_FIELD] = Value::from(key);
    }
    data
}

static PENDING: OnceLock<Mutex<Pending>> = OnceLock::new();

fn pending() -> std::sync::MutexGuard<'static, Pending> {
    PENDING
        .get_or_init(|| Mutex::new(Pending::default()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// 记一条改动；同一对话 [`DEBOUNCE`] 后合并成一条广播。没有终端连着时直接跳过。
pub(crate) fn notify(thread_id: Option<&str>, kind: &'static str) {
    if !broadcast::has_subscribers() {
        return;
    }
    let key = thread_id.unwrap_or_default().to_owned();
    if !pending().push(&key, kind) {
        return;
    }
    crate::runtime::spawn_background(async move {
        tokio::time::sleep(DEBOUNCE).await;
        let taken = pending().take(&key);
        if let Some(kinds) = taken {
            broadcast::publish(events::THREADS_CHANGED, payload(&key, &kinds));
        }
    });
}

/// 宿主事件载荷里的对话 id。
fn thread_of(payload: &Value) -> Option<&str> {
    payload
        .get(THREAD_ID_FIELD)
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
}

/// `channel_thread_changed` 的类别：`busy: true` 是一轮开始，`busy: false` 是一轮结束
/// （消息也已落库），不带 `busy` 只是消息变了。带 [`RETITLED_FIELD`] 的是宿主侧改名后只给图形版侧栏
/// 的刷新：终端已经收过 `title`，这里不再给类别。
pub(super) fn channel_kinds(payload: &Value) -> &'static [&'static str] {
    if payload.get(RETITLED_FIELD).and_then(Value::as_bool) == Some(true) {
        return &[];
    }
    match payload.get(BUSY_FIELD).and_then(Value::as_bool) {
        Some(true) => &[kinds::TURN_STARTED],
        Some(false) => &[kinds::TURN_ENDED, kinds::MESSAGES],
        None => &[kinds::MESSAGES],
    }
}

/// 一条宿主对话事件 → 若干条 [`notify`]。
fn on_host_event(payload: &Value, fixed: Option<&'static [&'static str]>) {
    if !broadcast::has_subscribers() {
        return;
    }
    let Some(thread_id) = thread_of(payload) else {
        return;
    };
    for &kind in fixed.unwrap_or_else(|| channel_kinds(payload)) {
        notify(Some(thread_id), kind);
    }
}

fn forward(host_event: &'static str, fixed: Option<&'static [&'static str]>) {
    host_feed::forward(
        host_event,
        move |payload| on_host_event(&payload, fixed),
        |_| notify(None, kinds::CREATED),
    );
}

/// 起桥时挂一次：宿主已有的对话事件 → `threads_changed`。
pub(super) fn spawn_forwarders() {
    forward(host_events::CHANNEL_THREAD_CHANGED, None);
    forward(host_events::CONVERSATION_CREATED, Some(&[kinds::CREATED]));
    forward(host_events::THREAD_FORKED, Some(&[kinds::CREATED]));
    forward(thread_events::AGENT_THREAD_IDLE, Some(&[kinds::TURN_ENDED]));
}

/// 这一轮要不要把模型记到对话上：空串和 `auto` 不算真模型。
pub(super) fn real_model(model: Option<&str>) -> Option<&str> {
    model
        .map(str::trim)
        .filter(|key| !key.is_empty() && !key.eq_ignore_ascii_case(AUTO_MODEL))
}

/// `agent_send_message` 登记流槽成功后调：广播一轮开始；这一轮的模型 / 档位与对话记住的不同就
/// 记下并广播 `model`（图形版、手机切模型只在发送时让宿主知道）。后台做，不拖慢发送；对话还
/// 没落库（写不进）就算了，下一轮再记。
pub(crate) fn remember_turn_model(thread_id: &str, model: Option<&str>, effort: Option<&str>) {
    notify(Some(thread_id), kinds::TURN_STARTED);
    let Some(model) = real_model(model).map(str::to_owned) else {
        return;
    };
    let thread_id = thread_id.to_owned();
    let effort = effort
        .map(str::trim)
        .filter(|e| !e.is_empty())
        .map(str::to_owned);
    crate::runtime::spawn_background(async move {
        let state = crate::host::app_state();
        let threads = ChannelThreads::from(state);
        let mut changed = false;
        let current = threads.thread_model_key(&thread_id).await.ok().flatten();
        if current.as_deref() != Some(model.as_str()) {
            changed |= threads
                .set_thread_model_key(&thread_id, &model)
                .await
                .is_ok();
        }
        if let Some(effort) = effort {
            let remembered = models::remembered_effort(state, &thread_id)
                .await
                .ok()
                .flatten();
            if remembered.as_deref() != Some(effort.as_str()) {
                changed |= models::remember_effort(state, &thread_id, &effort)
                    .await
                    .is_ok();
            }
        }
        if changed {
            tracing::debug!(target: LOG_TARGET, "thread model followed a turn");
            notify(Some(&thread_id), kinds::MODEL);
        }
    });
}

#[cfg(test)]
#[path = "thread_sync_tests.rs"]
mod tests;
