//! 提醒事件源的定时轮一支：定时轮的结束由执行定时轮的一方报，不从流帧倒推。
//!
//! - 开跑时调 [`mark_scheduled`] 标记这条流：它的 `done` / `error` 帧不再发轮次完成 / 失败提醒
//!   （见 `attention.rs` 的 `Tracker`），标记用一次就删；
//! - 运行到终态时执行方（投递环 `host/delivery/attention_hook.rs`）造一条
//!   [`super::attention::AttentionKind::ScheduleDone`] 经 [`super::attention::publish`] 发：
//!   `body_params` 里 [`PARAM_SCHEDULE_STATUS`] 是运行状态、[`PARAM_SCHEDULE_NAME`] 是定时任务名称。
//!   订阅方按状态取标题（[`schedule_title_key`]，同 `scheduleNotifications.ts` 的四种终态）。
//!
//! 没被标记的流行为不变：执行方没接线时最多标题是「已回复」，不会漏推。
use std::collections::{BTreeMap, VecDeque};
use std::sync::{Mutex, PoisonError};

/// 定时轮结束的标题（宿主 i18n 键，`{{name}}` 取 [`PARAM_SCHEDULE_NAME`]）。
pub const TITLE_SCHEDULE_DONE: &str = "tui:mobile.push.scheduleDone";
pub const TITLE_SCHEDULE_NEEDS_YOU: &str = "tui:mobile.push.scheduleNeedsYou";
pub const TITLE_SCHEDULE_FAILED: &str = "tui:mobile.push.scheduleFailed";
pub const TITLE_SCHEDULE_SKIPPED: &str = "tui:mobile.push.scheduleSkipped";
/// 定时任务没有名称时的叫法（同前端 `threadSchedule.notify.untitled`）。
pub const TITLE_SCHEDULE_UNTITLED: &str = "tui:mobile.push.scheduleUntitled";
/// 标题模板里任务名的占位（`tui.json` 的 `{{name}}`）。
pub const TEMPLATE_SCHEDULE_NAME: &str = "name";
/// `body_params` 的键（与投递环 `attention_hook.rs` 同名）：运行状态、定时任务名称（空时订阅方用
/// 「对话定时」）。
pub const PARAM_SCHEDULE_STATUS: &str = "status";
pub const PARAM_SCHEDULE_NAME: &str = "title";
/// 运行终态（`thread_schedule_run_changed.status`；`succeeded` 与其它按「已完成」）。
pub const SCHEDULE_FAILED: &str = "failed";
pub const SCHEDULE_NEEDS_ATTENTION: &str = "needs_attention";
pub const SCHEDULE_SKIPPED: &str = "skipped";
/// 同时记住的已标记流条数（超出丢最早的，防止标了不结束的流越攒越多）。
pub(super) const SCHEDULED_STREAMS_MAX: usize = 256;

/// 按运行状态取标题键；不认识或缺省的状态按「已完成」。
pub fn schedule_title_key(status: Option<&str>) -> &'static str {
    match status {
        Some(SCHEDULE_FAILED) => TITLE_SCHEDULE_FAILED,
        Some(SCHEDULE_NEEDS_ATTENTION) => TITLE_SCHEDULE_NEEDS_YOU,
        Some(SCHEDULE_SKIPPED) => TITLE_SCHEDULE_SKIPPED,
        _ => TITLE_SCHEDULE_DONE,
    }
}

/// 填进标题 `{{name}}` 的任务名：`body_params` 里的名称去空白，空了按 `locale` 用「对话定时」。
/// 手机推送（`mobile::push_watch`）与系统通知（`notify::triggers`）共用。
pub fn schedule_name(locale: &str, body_params: &BTreeMap<String, String>) -> String {
    body_params
        .get(PARAM_SCHEDULE_NAME)
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| stabledge_tui_client::i18n::tf_in(locale, TITLE_SCHEDULE_UNTITLED, &[]))
}

/// 已标记的流（有上限，满了丢最早的）。
pub(super) struct Marks(VecDeque<String>);

impl Marks {
    pub(super) const fn new() -> Self {
        Self(VecDeque::new())
    }

    pub(super) fn mark(&mut self, stream_id: &str) {
        if self.0.iter().any(|id| id == stream_id) {
            return;
        }
        if self.0.len() >= SCHEDULED_STREAMS_MAX {
            self.0.pop_front();
        }
        self.0.push_back(stream_id.to_owned());
    }

    /// 这条流标记过没有；标记过就删掉标记（每条流只结束一次）。
    pub(super) fn take(&mut self, stream_id: &str) -> bool {
        let Some(index) = self.0.iter().position(|id| id == stream_id) else {
            return false;
        };
        self.0.remove(index);
        true
    }

    #[cfg(test)]
    pub(super) fn count(&self) -> usize {
        self.0.len()
    }
}

static SCHEDULED: Mutex<Marks> = Mutex::new(Marks::new());

/// 定时轮开跑时调：这条流结束时不发轮次完成 / 失败提醒，改由执行方发 [`schedule_done`]。
pub(crate) fn mark_scheduled(stream_id: &str) {
    SCHEDULED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .mark(stream_id);
}

/// 见 [`Marks::take`]（进程内那一份）。
pub(super) fn take_scheduled(stream_id: &str) -> bool {
    SCHEDULED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take(stream_id)
}
