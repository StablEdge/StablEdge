//! 轮次结束时通知本轮调用过的插件 Worker（`control.turn_end`，Q319）。
//!
//! [`TurnEndNotice`] 在发流后创建：正常收尾调 [`TurnEndNotice::fire`] 带上真实结局；
//! 没走到收尾（future 被丢弃、panic、早退）时 Drop 兜底按 `error` 发。发送本身是异步的
//! （[`spawn_turn_end`]），不阻塞本轮结束；同一轮的登记只能取一次，不会重复发。
//!
//! 同一处也收口 Agent 操作用户浏览器标签的轮次边界：`new` 解除上一轮的停止 / 接手，
//! `fire` 给进行中的指示条发 `ended(done|error)`（`agent_browser::user_tab::events`），并投递
//! 卡片镜像的轮结束清扫（`thread_question::mirror::sweep_turn_end`）。挂了 agent 浏览器状态时，
//! `fire` 还异步把本轮用过的 agent 浏览器 Cookie 写回内置浏览器
//! （`agent_browser::service::spawn_turn_end_write_back`，没用过或已关闭的不写）。
//! 用户标签指示条只在 `gui` 特性下编译；Cookie 回写两种构建都挂（纯终端只有后台 Edge，
//! 没有内置浏览器可写，来源解析回「不可用」就不写）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use crate::agent_browser::service::{spawn_turn_end_write_back, SharedState};
#[cfg(feature = "gui")]
use crate::agent_browser::user_tab::events as user_tab_events;
use crate::plugin_worker::control::notify::spawn_turn_end;
use crate::plugin_worker::control::turns::TurnEndReason;
use crate::plugin_worker::HostWorkerBroker;
use crate::security::approval_ticket::turns::TurnGuard;

use super::stream_log::StreamEndReason;

/// Done → completed，Aborted → cancelled，Error → error。
pub(super) fn turn_end_reason(reason: StreamEndReason) -> TurnEndReason {
    match reason {
        StreamEndReason::Done => TurnEndReason::Completed,
        StreamEndReason::Aborted => TurnEndReason::Cancelled,
        StreamEndReason::Error => TurnEndReason::Error,
    }
}

pub(crate) struct TurnEndNotice {
    broker: Arc<HostWorkerBroker>,
    thread_id: String,
    stream_id: String,
    fired: AtomicBool,
    /// agent 浏览器状态；有则轮末异步回写 Cookie。
    agent_browser: Option<SharedState>,
    /// 宿主 turn 表条目（安装判定用）；与本轮同生命周期，随 notice 一起丢弃。
    _turn: Option<TurnGuard>,
}

impl TurnEndNotice {
    pub(crate) fn new(broker: Arc<HostWorkerBroker>, thread_id: &str, stream_id: &str) -> Self {
        #[cfg(feature = "gui")]
        user_tab_events::on_turn_start(thread_id);
        Self {
            broker,
            thread_id: thread_id.to_owned(),
            stream_id: stream_id.to_owned(),
            fired: AtomicBool::new(false),
            agent_browser: None,
            _turn: None,
        }
    }

    /// 轮末顺带回写这一轮用过的 agent 浏览器 Cookie。
    pub(crate) fn with_agent_browser(mut self, state: SharedState) -> Self {
        self.agent_browser = Some(state);
        self
    }

    /// 把本轮的宿主 turn 登记挂在 notice 上，轮次结束（含早退）时一并失效。
    pub(crate) fn with_turn(mut self, guard: TurnGuard) -> Self {
        self._turn = Some(guard);
        self
    }

    pub(crate) fn fire(&self, reason: TurnEndReason) {
        if self.fired.swap(true, Ordering::SeqCst) {
            return;
        }
        #[cfg(feature = "gui")]
        user_tab_events::on_turn_end(&self.thread_id, reason == TurnEndReason::Completed);
        crate::thread_question::mirror::sweep_turn_end(&self.thread_id);
        if let Some(state) = &self.agent_browser {
            spawn_turn_end_write_back(state.clone(), self.thread_id.clone());
        }
        spawn_turn_end(
            self.broker.clone(),
            self.thread_id.clone(),
            self.stream_id.clone(),
            reason,
        );
    }
}

impl Drop for TurnEndNotice {
    fn drop(&mut self) {
        self.fire(TurnEndReason::Error);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_end_reason_maps_to_turn_end_reason() {
        assert_eq!(
            turn_end_reason(StreamEndReason::Done),
            TurnEndReason::Completed
        );
        assert_eq!(
            turn_end_reason(StreamEndReason::Aborted),
            TurnEndReason::Cancelled
        );
        assert_eq!(
            turn_end_reason(StreamEndReason::Error),
            TurnEndReason::Error
        );
        assert_eq!(TurnEndReason::Completed.as_str(), "completed");
        assert_eq!(TurnEndReason::Cancelled.as_str(), "cancelled");
        assert_eq!(TurnEndReason::Error.as_str(), "error");
    }
}
