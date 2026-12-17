//! `ui.window.position`：插件自定坐标的限频、用户拖动后的激活要求与首次提示。
//!
//! 规则（用户 11-01 拍板）：逻辑像素 + 显示器序号；夹紧到可见工作区；限频；
//! 用户拖动窗口后 [`DRAG_ACTIVATION_WINDOW`] 内改坐标必须带 `user_activated`；
//! 插件只拿得到显示器序号与尺寸，拿不到鼠标位置；授权可随时撤销，撤销后拒绝。

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// 限频窗口长度。
pub(crate) const RATE_WINDOW: Duration = Duration::from_secs(1);
/// 每个窗口在 [`RATE_WINDOW`] 内最多改几次坐标（够做吸附动画的关键帧，不够做持续追随）。
pub(crate) const MAX_MOVES_PER_WINDOW: usize = 4;
/// 用户拖动后这段时间内，插件改坐标必须带用户激活（防止和用户抢窗口）。
pub(crate) const DRAG_ACTIVATION_WINDOW: Duration = Duration::from_secs(30);
/// 宿主移动窗口（布局切换 / 自定坐标 / 初次摆放）后，这段时间内的 `Moved` 不算用户拖动。
pub(crate) const HOST_MOVE_GRACE: Duration = Duration::from_millis(500);

#[derive(Default)]
struct PositionState {
    moves: HashMap<String, VecDeque<Instant>>,
    user_moved_at: HashMap<String, Instant>,
    host_moved_at: HashMap<String, Instant>,
    /// 本次运行内已提示过「插件可自定窗口位置」的插件。
    noticed: HashSet<String>,
}

static STATE: LazyLock<Mutex<PositionState>> = LazyLock::new(Mutex::default);

fn state() -> MutexGuard<'static, PositionState> {
    STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum MoveDecision {
    Allowed,
    RateLimited,
    ActivationRequired,
}

/// 纯判定：`history` 为该窗口最近的改坐标时间（按时间升序）。
fn decide(
    history: &VecDeque<Instant>,
    user_moved_at: Option<Instant>,
    user_activated: bool,
    now: Instant,
) -> MoveDecision {
    let dragged_recently =
        user_moved_at.is_some_and(|at| now.saturating_duration_since(at) < DRAG_ACTIVATION_WINDOW);
    if dragged_recently && !user_activated {
        return MoveDecision::ActivationRequired;
    }
    let recent = history
        .iter()
        .filter(|at| now.saturating_duration_since(**at) < RATE_WINDOW)
        .count();
    if recent >= MAX_MOVES_PER_WINDOW {
        return MoveDecision::RateLimited;
    }
    MoveDecision::Allowed
}

/// 判定并（允许时）记一次。
pub(crate) fn check_and_record(label: &str, user_activated: bool) -> MoveDecision {
    let now = Instant::now();
    let mut guard = state();
    let user_moved_at = guard.user_moved_at.get(label).copied();
    let history = guard.moves.entry(label.to_string()).or_default();
    while history
        .front()
        .is_some_and(|at| now.saturating_duration_since(*at) >= RATE_WINDOW)
    {
        history.pop_front();
    }
    let decision = decide(history, user_moved_at, user_activated, now);
    if decision == MoveDecision::Allowed {
        history.push_back(now);
        guard.host_moved_at.insert(label.to_string(), now);
    }
    decision
}

/// 宿主即将移动窗口：随后到达的 `Moved` 不能算成用户拖动。
pub(crate) fn note_host_move(label: &str) {
    state()
        .host_moved_at
        .insert(label.to_string(), Instant::now());
}

/// 收到 `Moved`：不在宿主移动的宽限期内就记为用户拖动。
pub(crate) fn on_moved(label: &str) {
    let now = Instant::now();
    let mut guard = state();
    let by_host = guard
        .host_moved_at
        .get(label)
        .is_some_and(|at| now.saturating_duration_since(*at) < HOST_MOVE_GRACE);
    if !by_host {
        guard.user_moved_at.insert(label.to_string(), now);
    }
}

/// 该插件本次运行是否第一次需要提示；返回 `true` 后即记为已提示。
pub(crate) fn take_first_notice(plugin_id: &str) -> bool {
    state().noticed.insert(plugin_id.to_string())
}

pub(crate) fn forget_window(label: &str) {
    let mut guard = state();
    guard.moves.remove(label);
    guard.user_moved_at.remove(label);
    guard.host_moved_at.remove(label);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rate_limit_applies_within_the_window() {
        let now = Instant::now();
        let history: VecDeque<Instant> = (0..MAX_MOVES_PER_WINDOW).map(|_| now).collect();
        assert_eq!(decide(&history, None, true, now), MoveDecision::RateLimited);
        let later = now + RATE_WINDOW;
        assert_eq!(decide(&history, None, false, later), MoveDecision::Allowed);
    }

    #[test]
    fn recent_user_drag_requires_activation() {
        let now = Instant::now();
        let empty = VecDeque::new();
        assert_eq!(
            decide(&empty, Some(now), false, now),
            MoveDecision::ActivationRequired
        );
        assert_eq!(decide(&empty, Some(now), true, now), MoveDecision::Allowed);
        let after = now + DRAG_ACTIVATION_WINDOW;
        assert_eq!(
            decide(&empty, Some(now), false, after),
            MoveDecision::Allowed
        );
    }

    #[test]
    fn host_moves_are_not_user_drags() {
        let label = "plugin-window-test-host-move";
        note_host_move(label);
        on_moved(label);
        assert_eq!(check_and_record(label, false), MoveDecision::Allowed);
        forget_window(label);
        on_moved(label);
        assert_eq!(
            check_and_record(label, false),
            MoveDecision::ActivationRequired
        );
        forget_window(label);
    }

    #[test]
    fn first_notice_is_taken_once_per_plugin() {
        let plugin = "test.position.notice";
        assert!(take_first_notice(plugin));
        assert!(!take_first_notice(plugin));
    }
}
