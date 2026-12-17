//! 方案确认提醒（齐7）：`await_user_confirm` 挂起的方案 → [`AttentionKind::PlanConfirmPending`]，
//! 方案不再等人时 → [`AttentionKind::NeedResolved`]（订阅方据此撤回）。
//!
//! - 去重键 / tag 同图形版前端 `streamNotifications.ts::notifyPlanConfirmation`：
//!   `plan:<thread>:<turnId>`。`await_user_confirm` 帧本身不带轮次 id（只带 `plan_id`），
//!   turnId 取流注册表里这条流的 `assistant_turn_id`（图形版是前端生成的那个，终端轮等于流 id），
//!   查不到时退回流 id；协议里要不要直接带 turn_id 留到 0.4.7 再评估。
//! - need id `p:<plan_id>`；帧里没有 `plan_id` 时不发（记一条 warn，不编造 id）。
//! - 撤回时机（同一对话）：`plan_execute_started`、对话里开了新的一轮（别的流 id 的帧）、
//!   用户中止（`done` + `reason=aborted`）。撤回事件的去重键就是被撤回的那条。
//!
//! 挂起中的方案按对话记（方案比挂起它的那条流活得久），最多记 [`TRACKED_THREADS_MAX`] 个对话。
use std::collections::{BTreeMap, HashMap, VecDeque};

use serde_json::Value;

use super::attention::{AttentionEvent, AttentionKind};
use super::attention_frames as frames;
use crate::commands::agent::constants::sse;
use crate::state::ActiveStreamView;

/// need id 前缀（方案确认）。
pub const NEED_PLAN_PREFIX: &str = "p:";
/// 方案确认提醒的标题 / 正文（宿主 i18n 键，与前端 `notifyPlanConfirmation` 同键）。
pub const TITLE_PLAN_PENDING: &str = "chat:plan.status.pendingConfirm";
pub const BODY_PLAN_PENDING: &str = "chat:plan.notify.body";
/// 撤回事件 `body_params` 里带上被撤回方案的轮次 id。
pub const PARAM_TURN_ID: &str = "turn_id";

const LOG_TARGET: &str = "stabledge::attention";
const PLAN_DEDUPE_PREFIX: &str = "plan";
pub(super) const TRACKED_THREADS_MAX: usize = 256;

/// 方案确认的去重键 / 通知 tag（同前端 `planNotificationTag`）。
pub fn plan_dedupe_key(thread_id: &str, turn_id: &str) -> String {
    format!("{PLAN_DEDUPE_PREFIX}:{thread_id}:{turn_id}")
}

/// 这一帧是 `await_user_confirm` 时返回它的流 id（观察任务据此先去查轮次 id）。
pub(super) fn confirm_stream(frame: &Value) -> Option<&str> {
    let kind = frame.get(sse::TYPE_FIELD).and_then(Value::as_str)?;
    if kind != frames::AWAIT_USER_CONFIRM {
        return None;
    }
    frame
        .get(sse::STREAM_ID_FIELD)
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
}

/// 在活跃流里找这条流的轮次 id（空串当没有）。
pub(super) fn turn_id_in(streams: &[ActiveStreamView], stream_id: &str) -> Option<String> {
    streams
        .iter()
        .find(|view| view.stream_id == stream_id)
        .map(|view| view.assistant_turn_id.clone())
        .filter(|id| !id.is_empty())
}

/// 查流注册表里这条流的 `assistant_turn_id`；宿主上下文或 `AppState` 没就绪、流已不在时 `None`。
pub(super) async fn turn_id_for(stream_id: &str) -> Option<String> {
    let state = crate::host::context().ok()?.try_state()?;
    let streams = state.stream_abort.read().await.active_streams();
    turn_id_in(&streams, stream_id)
}

struct Pending {
    stream_id: String,
    turn_id: String,
    need_id: String,
    dedupe_key: String,
}

/// 各对话挂起中的方案。
#[derive(Default)]
pub(super) struct Plans {
    by_thread: HashMap<String, Pending>,
    order: VecDeque<String>,
}

impl Plans {
    /// 帧到来时先看同一对话挂着的方案该不该撤回（新的一轮、开始执行、用户中止）。
    pub(super) fn before(
        &mut self,
        kind: &str,
        thread_id: &str,
        stream_id: &str,
        frame: &Value,
    ) -> Option<AttentionEvent> {
        let pending = self.by_thread.get(thread_id)?;
        let aborted = kind == sse::DONE_TYPE
            && frame.get(sse::REASON_FIELD).and_then(Value::as_str) == Some(sse::ABORTED_REASON);
        if pending.stream_id != stream_id || kind == frames::PLAN_EXECUTE_STARTED || aborted {
            return self.resolve(thread_id);
        }
        None
    }

    /// `await_user_confirm`：记下挂起的方案，返回 [`AttentionKind::PlanConfirmPending`]；
    /// 同一轮已提醒过、或帧里没有 `plan_id` 时 `None`。`turn_id` 是查到的轮次 id，`None` 时用流 id。
    pub(super) fn confirm(
        &mut self,
        thread_id: &str,
        stream_id: &str,
        frame: &Value,
        turn_id: Option<&str>,
    ) -> Option<AttentionEvent> {
        let Some(plan_id) = frame
            .get(frames::PLAN_ID)
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
        else {
            tracing::warn!(
                target: LOG_TARGET,
                thread_id,
                stream_id,
                "await_user_confirm without plan_id; plan reminder skipped"
            );
            return None;
        };
        let turn_id = turn_id.unwrap_or(stream_id);
        let dedupe_key = plan_dedupe_key(thread_id, turn_id);
        let need_id = format!("{NEED_PLAN_PREFIX}{plan_id}");
        if let Some(pending) = self.by_thread.get_mut(thread_id) {
            if pending.dedupe_key == dedupe_key {
                pending.need_id = need_id;
                return None;
            }
        }
        self.remember(
            thread_id,
            Pending {
                stream_id: stream_id.to_owned(),
                turn_id: turn_id.to_owned(),
                need_id: need_id.clone(),
                dedupe_key: dedupe_key.clone(),
            },
        );
        Some(AttentionEvent {
            kind: AttentionKind::PlanConfirmPending,
            thread_id: thread_id.to_owned(),
            stream_id: stream_id.to_owned(),
            need_id: Some(need_id),
            title_hint: Some(TITLE_PLAN_PENDING.to_owned()),
            body_params: BTreeMap::new(),
            dedupe_key,
        })
    }

    /// 撤回这个对话挂着的方案：返回 [`AttentionKind::NeedResolved`]（去重键 = 被撤回的那条）。
    fn resolve(&mut self, thread_id: &str) -> Option<AttentionEvent> {
        let pending = self.by_thread.remove(thread_id)?;
        self.order.retain(|id| id != thread_id);
        let mut body_params = BTreeMap::new();
        body_params.insert(PARAM_TURN_ID.to_owned(), pending.turn_id);
        Some(AttentionEvent {
            kind: AttentionKind::NeedResolved,
            thread_id: thread_id.to_owned(),
            stream_id: pending.stream_id,
            need_id: Some(pending.need_id),
            title_hint: None,
            body_params,
            dedupe_key: pending.dedupe_key,
        })
    }

    fn remember(&mut self, thread_id: &str, pending: Pending) {
        if !self.by_thread.contains_key(thread_id) {
            if self.order.len() >= TRACKED_THREADS_MAX {
                if let Some(oldest) = self.order.pop_front() {
                    self.by_thread.remove(&oldest);
                }
            }
            self.order.push_back(thread_id.to_owned());
        }
        self.by_thread.insert(thread_id.to_owned(), pending);
    }

    /// 这个对话挂着的方案的轮次 id。
    #[cfg(test)]
    pub(super) fn turn_id(&self, thread_id: &str) -> Option<&str> {
        self.by_thread
            .get(thread_id)
            .map(|pending| pending.turn_id.as_str())
    }

    #[cfg(test)]
    pub(super) fn len(&self) -> usize {
        self.by_thread.len().max(self.order.len())
    }
}
