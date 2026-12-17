//! `UnresponsiveTracker` 的判定用例：时间全部由测试注入，不依赖真实时钟。

use super::*;
use crate::ipc::constants::windows::{BROWSER_TAB_PREFIX, PLUGIN_WINDOW_PREFIX, WORKSPACE_PREFIX};

use super::UnresponsiveDecision::{Cooldown, Ignore, Reload};

const ONE_SECOND: Duration = Duration::from_secs(1);

fn secs(value: u64) -> Duration {
    Duration::from_secs(value)
}

/// 起点固定的测试时钟：`main(offset)` 表示主窗口在起点之后 `offset` 收到一次 unresponsive。
struct Clock {
    base: Instant,
    tracker: UnresponsiveTracker,
}

impl Clock {
    fn new() -> Self {
        Self {
            base: Instant::now(),
            tracker: UnresponsiveTracker::default(),
        }
    }

    fn main(&mut self, offset: Duration) -> UnresponsiveDecision {
        self.observe(MAIN, offset)
    }

    fn observe(&mut self, label: &str, offset: Duration) -> UnresponsiveDecision {
        self.tracker.observe(label, self.base + offset)
    }
}

#[test]
fn defaults_match_the_agreed_policy() {
    assert_eq!(AUTO_RELOAD_UNRESPONSIVE_COUNT, 2);
    assert_eq!(AUTO_RELOAD_WINDOW, secs(180));
    assert_eq!(AUTO_RELOAD_COOLDOWN, secs(120));
    assert_eq!(AUTO_RELOAD_KIND, "renderer_auto_reload");
}

#[test]
fn single_unresponsive_does_not_reload() {
    let mut clock = Clock::new();
    assert_eq!(clock.main(secs(0)), Ignore);
}

#[test]
fn second_unresponsive_within_window_reloads() {
    let mut clock = Clock::new();
    assert_eq!(clock.main(secs(0)), Ignore);
    // 11-22 现场两次间隔 83 秒。
    assert_eq!(clock.main(secs(83)), Reload);
}

#[test]
fn window_boundary_is_inclusive() {
    let mut clock = Clock::new();
    clock.main(secs(0));
    assert_eq!(clock.main(AUTO_RELOAD_WINDOW), Reload);
}

#[test]
fn unresponsive_outside_window_restarts_count() {
    let mut clock = Clock::new();
    clock.main(secs(0));
    let late = AUTO_RELOAD_WINDOW + ONE_SECOND;
    assert_eq!(clock.main(late), Ignore);
    assert_eq!(clock.main(late + secs(10)), Reload);
}

#[test]
fn reload_resets_the_count() {
    let mut clock = Clock::new();
    clock.main(secs(0));
    assert_eq!(clock.main(secs(5)), Reload);
    let after_cooldown = secs(5) + AUTO_RELOAD_COOLDOWN + ONE_SECOND;
    assert_eq!(clock.main(after_cooldown), Ignore);
}

#[test]
fn threshold_during_cooldown_does_not_reload() {
    let mut clock = Clock::new();
    clock.main(secs(0));
    assert_eq!(clock.main(secs(10)), Reload);
    assert_eq!(clock.main(secs(20)), Ignore);
    assert_eq!(clock.main(secs(30)), Cooldown);
    assert_eq!(clock.main(secs(40)), Cooldown);
}

#[test]
fn reload_is_allowed_again_after_cooldown() {
    let mut clock = Clock::new();
    let reloaded = secs(10);
    clock.main(secs(0));
    assert_eq!(clock.main(reloaded), Reload);
    assert_eq!(clock.main(secs(20)), Ignore);
    assert_eq!(clock.main(secs(30)), Cooldown);
    assert_eq!(clock.main(reloaded + AUTO_RELOAD_COOLDOWN), Reload);
}

#[test]
fn non_main_webviews_are_ignored() {
    let mut clock = Clock::new();
    let others = [
        format!("{WORKSPACE_PREFIX}1"),
        format!("{PLUGIN_WINDOW_PREFIX}1-1"),
        format!("{BROWSER_TAB_PREFIX}g1-x"),
    ];
    for label in &others {
        for offset in [0, 1, 2] {
            assert_eq!(clock.observe(label, secs(offset)), Ignore);
        }
    }
    // 非主窗口不占主窗口的计数。
    assert_eq!(clock.main(secs(3)), Ignore);
}
