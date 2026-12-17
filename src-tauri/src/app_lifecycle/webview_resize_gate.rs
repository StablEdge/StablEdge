//! `Resized` 补发父窗口位置通知的节流闸（按窗口 label 记账）。
//!
//! 拖动边框时 `Resized` 每帧都来，逐帧 `NotifyParentWindowPositionChanged` 没有意义。规则：
//! 区间外的第一帧立即发（首帧）；区间内的后续帧合并成一次尾帧，在区间结束时再发一次，
//! 保证拖动停下后的最终尺寸一定被通知到（末帧）。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// 单个窗口的节流状态。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct ResizeGate {
    /// 最近一次真正发出通知的时刻。
    last: Option<Instant>,
    /// 已排了尾帧、还没执行。
    trailing: bool,
}

/// 收到一帧 `Resized` 后该做什么。
#[derive(Debug, PartialEq, Eq)]
pub(super) enum ResizeStep {
    /// 立即通知（首帧）。
    NotifyNow,
    /// 区间内：在给定延迟后补一次尾帧。
    ScheduleTrailing(Duration),
    /// 已有尾帧在排队，这一帧并进去。
    Skip,
}

impl ResizeGate {
    pub(super) fn on_resize(&mut self, now: Instant, interval: Duration) -> ResizeStep {
        if self.trailing {
            return ResizeStep::Skip;
        }
        match self.last.map(|last| now.saturating_duration_since(last)) {
            Some(elapsed) if elapsed < interval => {
                self.trailing = true;
                ResizeStep::ScheduleTrailing(interval - elapsed)
            }
            _ => {
                self.last = Some(now);
                ResizeStep::NotifyNow
            }
        }
    }

    pub(super) fn on_trailing(&mut self, now: Instant) {
        self.trailing = false;
        self.last = Some(now);
    }
}

/// 窗口 label → 节流状态。
static GATES: LazyLock<Mutex<HashMap<String, ResizeGate>>> = LazyLock::new(Mutex::default);

/// 记一帧 `Resized`；锁中毒时退化为每帧都发（宁可多发，不能漏发）。
pub(super) fn on_resize(window: &str, now: Instant, interval: Duration) -> ResizeStep {
    let Ok(mut gates) = GATES.lock() else {
        return ResizeStep::NotifyNow;
    };
    gates
        .entry(window.to_owned())
        .or_default()
        .on_resize(now, interval)
}

/// 尾帧已执行。窗口在此期间销毁时记录已被 [`forget`] 清掉，不再重建。
pub(super) fn on_trailing(window: &str, now: Instant) {
    if let Ok(mut gates) = GATES.lock() {
        if let Some(gate) = gates.get_mut(window) {
            gate.on_trailing(now);
        }
    }
}

/// 窗口销毁后丢弃它的记录，避免同名新窗口沿用。
pub(super) fn forget(window: &str) {
    if let Ok(mut gates) = GATES.lock() {
        gates.remove(window);
    }
}

#[cfg(test)]
fn tracked(window: &str) -> bool {
    GATES
        .lock()
        .map(|gates| gates.contains_key(window))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    const INTERVAL: Duration = Duration::from_millis(100);
    const STEP: Duration = Duration::from_millis(30);

    #[test]
    fn resize_gate_first_frame_notifies_immediately() {
        let mut gate = ResizeGate::default();
        assert_eq!(
            gate.on_resize(Instant::now(), INTERVAL),
            ResizeStep::NotifyNow
        );
    }

    #[test]
    fn resize_gate_frames_inside_interval_collapse_into_one_trailing() {
        let mut gate = ResizeGate::default();
        let start = Instant::now();
        assert_eq!(gate.on_resize(start, INTERVAL), ResizeStep::NotifyNow);
        assert_eq!(
            gate.on_resize(start + STEP, INTERVAL),
            ResizeStep::ScheduleTrailing(INTERVAL - STEP)
        );
        assert_eq!(gate.on_resize(start + STEP * 2, INTERVAL), ResizeStep::Skip);
        assert_eq!(gate.on_resize(start + STEP * 3, INTERVAL), ResizeStep::Skip);
    }

    #[test]
    fn resize_gate_trailing_reopens_the_window() {
        let mut gate = ResizeGate::default();
        let start = Instant::now();
        gate.on_resize(start, INTERVAL);
        gate.on_resize(start + STEP, INTERVAL);
        let trailing_at = start + INTERVAL;
        gate.on_trailing(trailing_at);
        // 尾帧刚发过，紧接着的一帧又进入新区间，排下一次尾帧而不是立即发。
        assert_eq!(
            gate.on_resize(trailing_at + STEP, INTERVAL),
            ResizeStep::ScheduleTrailing(INTERVAL - STEP)
        );
    }

    #[test]
    fn resize_gate_notifies_again_after_interval_elapses() {
        let mut gate = ResizeGate::default();
        let start = Instant::now();
        gate.on_resize(start, INTERVAL);
        assert_eq!(
            gate.on_resize(start + INTERVAL, INTERVAL),
            ResizeStep::NotifyNow
        );
    }

    #[test]
    fn resize_gate_registry_forgets_destroyed_window() {
        let label = "test-resize-gate-forget";
        let start = Instant::now();
        assert_eq!(on_resize(label, start, INTERVAL), ResizeStep::NotifyNow);
        assert!(tracked(label));
        forget(label);
        assert!(!tracked(label));
        // 销毁后才执行的尾帧不应把记录重建出来。
        on_trailing(label, start + INTERVAL);
        assert!(!tracked(label));
    }

    #[test]
    fn resize_gate_registry_is_per_window() {
        let a = "test-resize-gate-a";
        let b = "test-resize-gate-b";
        let start = Instant::now();
        assert_eq!(on_resize(a, start, INTERVAL), ResizeStep::NotifyNow);
        assert_eq!(on_resize(b, start + STEP, INTERVAL), ResizeStep::NotifyNow);
        forget(a);
        forget(b);
    }
}
