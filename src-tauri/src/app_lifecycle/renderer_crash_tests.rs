//! `CrashTracker` 的判定用例：时间全部由测试注入，不依赖真实时钟。

use super::*;
use crate::ipc::constants::windows::{
    BROWSER_TAB_PREFIX, MAIN, PLUGIN_WEB_PREFIX, PLUGIN_WINDOW_PREFIX, WORKSPACE_PREFIX,
};

use super::CrashDecision::{GiveUp, Ignore, Reload};
use super::RendererFailure::{BrowserExited, Other, RendererExited};

const ONE_SECOND: Duration = Duration::from_secs(1);

fn secs(value: u64) -> Duration {
    Duration::from_secs(value)
}

/// 起点固定的测试时钟：`main(offset)` 表示主窗口在起点之后 `offset` 渲染进程退出一次。
struct Clock {
    base: Instant,
    tracker: CrashTracker,
}

impl Clock {
    fn new() -> Self {
        Self {
            base: Instant::now(),
            tracker: CrashTracker::default(),
        }
    }

    fn main(&mut self, offset: Duration) -> CrashDecision {
        self.observe(MAIN, RendererExited, offset)
    }

    fn observe(
        &mut self,
        label: &str,
        failure: RendererFailure,
        offset: Duration,
    ) -> CrashDecision {
        self.tracker.observe(label, failure, self.base + offset)
    }
}

#[test]
fn defaults_match_the_agreed_policy() {
    assert_eq!(CRASH_RELOAD_WINDOW, secs(300));
    assert_eq!(MAX_CRASH_AUTO_RELOADS, 1);
    assert_eq!(CRASH_RELOAD_REASON, ExitReason::WebviewReload);
    assert_eq!(CRASH_RELOAD_KIND, "renderer_crash_reload");
    assert_eq!(CRASH_GIVE_UP_REASON, ExitReason::RendererCrash);
    assert_eq!(CRASH_GIVE_UP_KIND, "renderer_crash_give_up");
}

#[test]
fn first_crash_reloads() {
    let mut clock = Clock::new();
    assert_eq!(clock.main(secs(0)), Reload);
}

#[test]
fn second_crash_within_window_gives_up() {
    let mut clock = Clock::new();
    assert_eq!(clock.main(secs(0)), Reload);
    assert_eq!(clock.main(secs(40)), GiveUp);
    // 放弃之后再崩也不会重新开始重载。
    assert_eq!(clock.main(secs(41)), GiveUp);
}

#[test]
fn window_boundary_is_inclusive() {
    let mut clock = Clock::new();
    assert_eq!(clock.main(secs(0)), Reload);
    assert_eq!(clock.main(CRASH_RELOAD_WINDOW), GiveUp);
}

#[test]
fn crash_outside_window_counts_as_first_again() {
    let mut clock = Clock::new();
    assert_eq!(clock.main(secs(0)), Reload);
    let late = CRASH_RELOAD_WINDOW + ONE_SECOND;
    assert_eq!(clock.main(late), Reload);
    assert_eq!(clock.main(late + secs(10)), GiveUp);
}

/// 冷启动时界面一次都没加载成功就崩：判定不依赖页面加载过，重载一次再崩立刻报错。
#[test]
fn startup_crash_loop_gives_up_after_one_reload() {
    let mut clock = Clock::new();
    assert_eq!(clock.main(Duration::ZERO), Reload);
    assert_eq!(clock.main(Duration::from_millis(1_500)), GiveUp);
}

#[test]
fn browser_process_exit_gives_up_immediately() {
    let mut clock = Clock::new();
    assert_eq!(clock.observe(MAIN, BrowserExited, secs(0)), GiveUp);
    let workspace = format!("{WORKSPACE_PREFIX}1");
    assert_eq!(clock.observe(&workspace, BrowserExited, secs(1)), GiveUp);
}

#[test]
fn other_failures_are_ignored_and_keep_the_reload() {
    let mut clock = Clock::new();
    for offset in [0, 1, 2] {
        assert_eq!(clock.observe(MAIN, Other, secs(offset)), Ignore);
    }
    assert_eq!(clock.main(secs(3)), Reload);
}

#[test]
fn workspace_windows_follow_the_same_policy() {
    let mut clock = Clock::new();
    let workspace = format!("{WORKSPACE_PREFIX}2");
    assert_eq!(clock.observe(&workspace, RendererExited, secs(0)), Reload);
    assert_eq!(clock.observe(&workspace, RendererExited, secs(5)), GiveUp);
}

#[test]
fn non_workspace_webviews_are_ignored() {
    let mut clock = Clock::new();
    let others = [
        format!("{PLUGIN_WINDOW_PREFIX}1-1"),
        format!("{PLUGIN_WEB_PREFIX}1-1"),
        format!("{BROWSER_TAB_PREFIX}g1-x"),
    ];
    for label in &others {
        for failure in [RendererExited, BrowserExited, Other] {
            assert_eq!(clock.observe(label, failure, secs(0)), Ignore);
        }
    }
    // 非工作区窗口不占重载次数。
    assert_eq!(clock.main(secs(1)), Reload);
}

#[test]
fn details_carry_prefix_kind_and_label() {
    assert_eq!(reload_detail(MAIN), "renderer_crash_reload main");
    assert_eq!(
        give_up_detail("render_process_exited", MAIN),
        "renderer_crash_give_up render_process_exited main"
    );
}
