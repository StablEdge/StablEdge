//! 攒批与闸门：盯梢报出的变化攒成一批，什么时候自动发一轮。纯状态机，时间由调用方传入（毫秒）。
//!
//! 逻辑与常量照抄图形版 `src/features/focus/focusAutoTurn.ts`：
//! - 一批：最后一次变化后静 [`SETTLE_MS`] 再发；一直在变就最多攒 [`MAX_BATCH_MS`]；两轮之间至少隔
//!   [`MIN_TURN_GAP_MS`]；每小时最多 [`HOUR_LIMIT`] 轮，超了丢掉这批并进入限速。
//! - 对话正在回答（自动轮或用户自己发的）时先攒着（`waiting`），结束后再排。
//! - 回答期间和刚答完 [`OWN_UI_QUIET_MS`] 内，显示器与终端的变化不算（agent 的回复本身会让它们变）；
//!   窗口目标不受影响。

use std::collections::{BTreeSet, VecDeque};

pub(super) const SETTLE_MS: u64 = 2500;
pub(super) const MAX_BATCH_MS: u64 = 15_000;
pub(super) const MIN_TURN_GAP_MS: u64 = 10_000;
pub(super) const OWN_UI_QUIET_MS: u64 = 3000;
pub(super) const HOUR_LIMIT: usize = 60;
pub(super) const HOUR_MS: u64 = 60 * 60 * 1000;

/// 变化来自哪种目标：决定回答期间的变化算不算。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SourceKind {
    Display,
    Window,
    Terminal,
}

/// 攒着的一批：哪些目标（runner 的 watch_id）变过。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Batch {
    pub watch_ids: BTreeSet<String>,
    first_at: u64,
    last_at: u64,
}

impl Batch {
    fn merge(&mut self, other: Batch) {
        self.watch_ids.extend(other.watch_ids);
        self.first_at = self.first_at.min(other.first_at);
        self.last_at = self.last_at.max(other.last_at);
    }
}

/// [`Gate::poll`] 的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Poll {
    /// 还没到点，或被挡住了，或这批里的目标都已丢失。
    Idle,
    /// 发这一批；调用方发完（或放弃）后必须调 [`Gate::finish`]。
    Fire(Batch),
    /// 这一小时的额度用完了，这批丢掉。
    RateLimited { until_ms: u64 },
}

#[derive(Debug, Default)]
pub(super) struct Gate {
    batch: Option<Batch>,
    due_at: Option<u64>,
    waiting: bool,
    firing: bool,
    busy: bool,
    last_turn_at: Option<u64>,
    turn_log: VecDeque<u64>,
    stream_ended_at: Option<u64>,
    rate_limited_until: Option<u64>,
}

impl Gate {
    fn blocked(&self) -> bool {
        self.firing || self.busy
    }

    fn own_ui_may_have_changed(&self, now: u64) -> bool {
        self.firing
            || self.busy
            || self
                .stream_ended_at
                .is_some_and(|at| now.saturating_sub(at) < OWN_UI_QUIET_MS)
    }

    /// 定下这批最早什么时候发（前端的 `schedule` 是设定时器，这里记下到点时刻，由 `poll` 检查）。
    fn schedule(&mut self) {
        let Some(batch) = &self.batch else {
            return;
        };
        let settle = (batch.last_at + SETTLE_MS).min(batch.first_at + MAX_BATCH_MS);
        let gap = self.last_turn_at.map_or(0, |at| at + MIN_TURN_GAP_MS);
        self.due_at = Some(settle.max(gap));
    }

    /// 一个目标报了变化（画面变了 / 终端命中）。被闸门忽略时返回 `false`。
    pub fn note(&mut self, now: u64, watch_id: &str, kind: SourceKind) -> bool {
        let quiet_applies = matches!(kind, SourceKind::Display | SourceKind::Terminal);
        if quiet_applies && self.own_ui_may_have_changed(now) {
            return false;
        }
        let batch = self.batch.get_or_insert_with(|| Batch {
            first_at: now,
            last_at: now,
            ..Batch::default()
        });
        batch.last_at = now;
        batch.watch_ids.insert(watch_id.to_owned());
        if !self.waiting {
            self.schedule();
        }
        true
    }

    /// 这条对话现在有没有流在跑（任何一方发的）。从忙变闲记下回答结束的时刻，并放行等着的批次。
    pub fn set_busy(&mut self, now: u64, busy: bool) {
        if self.busy && !busy {
            self.stream_ended_at = Some(now);
        }
        self.busy = busy;
        if self.waiting && !self.blocked() {
            self.waiting = false;
            self.schedule();
        }
    }

    /// 到点了就决定发不发。`live` 判断一个 watch_id 现在还在盯（没丢失、没被移除）。
    pub fn poll(&mut self, now: u64, live: impl Fn(&str) -> bool) -> Poll {
        match self.due_at {
            Some(due) if now >= due => {}
            _ => return Poll::Idle,
        }
        self.due_at = None;
        if self.batch.is_none() {
            return Poll::Idle;
        }
        if self.blocked() {
            self.waiting = true;
            return Poll::Idle;
        }
        let mut batch = self.batch.take().unwrap_or_default();
        batch.watch_ids.retain(|id| live(id));
        if batch.watch_ids.is_empty() {
            return Poll::Idle;
        }
        if !self.consume_turn_budget(now) {
            let oldest = self.turn_log.front().copied().unwrap_or(now);
            let until_ms = oldest + HOUR_MS;
            self.rate_limited_until = Some(until_ms);
            return Poll::RateLimited { until_ms };
        }
        self.last_turn_at = Some(now);
        self.firing = true;
        Poll::Fire(batch)
    }

    /// 一次 [`Poll::Fire`] 处理完了。`sent`：真的发出了一轮（回答刚结束，进入安静期）；
    /// `requeue`：截图期间对话被别人占了，这批放回去等下一次。
    pub fn finish(&mut self, now: u64, sent: bool, requeue: Option<Batch>) {
        self.firing = false;
        if sent {
            self.stream_ended_at = Some(now);
        }
        if let Some(batch) = requeue {
            match &mut self.batch {
                Some(pending) => pending.merge(batch),
                None => self.batch = Some(batch),
            }
            self.waiting = true;
        }
        if self.waiting && !self.blocked() {
            self.waiting = false;
            self.schedule();
        }
    }

    fn prune(&mut self, now: u64) {
        while self
            .turn_log
            .front()
            .is_some_and(|at| now.saturating_sub(*at) >= HOUR_MS)
        {
            self.turn_log.pop_front();
        }
    }

    fn consume_turn_budget(&mut self, now: u64) -> bool {
        self.prune(now);
        if self.turn_log.len() >= HOUR_LIMIT {
            return false;
        }
        self.turn_log.push_back(now);
        true
    }

    /// 限速到期就解除；解除了返回 `true`（调用方推一次状态）。
    pub fn expire_rate_limit(&mut self, now: u64) -> bool {
        if self.rate_limited_until.is_some_and(|until| now >= until) {
            self.rate_limited_until = None;
            return true;
        }
        false
    }

    pub fn rate_limited_until(&self) -> Option<u64> {
        self.rate_limited_until
    }

    /// 最近一小时自动发了几轮。
    pub fn turns_this_hour(&self, now: u64) -> usize {
        self.turn_log
            .iter()
            .filter(|at| now.saturating_sub(**at) < HOUR_MS)
            .count()
    }
}

#[cfg(test)]
#[path = "gate_tests.rs"]
mod tests;
