//! `ui.open_external` 的宿主侧频率限制（Q-69）。
//!
//! 打开链接要求用户刚点击过，但一次真实点击后浏览器约 5 秒内都算激活，插件在这段时间里
//! 可以连发。宿主按 `instance_id` 做滑动窗口计数，把一次点击能打开的页面数压住。
//! 只有通过授权、URL 校验与 http 分支、即将交给系统打开的请求才计数。预览会话同样经
//! `PluginWorkspaceService::open_external`，共用这一个计数器。

use std::collections::{HashMap, VecDeque};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// 滑动窗口长度：盖住一次点击后约 5 秒的激活期并留出余量，
/// 同一次点击的激活期内连发的请求一定落在同一个窗口里。
pub(super) const OPEN_EXTERNAL_RATE_WINDOW: Duration = Duration::from_secs(10);
/// 每个实例在 [`OPEN_EXTERNAL_RATE_WINDOW`] 内最多打开几个外部链接：够正常的「点一下开一页」
/// 和偶尔连点，不够插件趁一次点击的激活期批量弹页面。
pub(super) const MAX_OPEN_EXTERNAL_PER_WINDOW: usize = 5;

/// 按 `instance_id` 记最近放行的打开时间（升序）；记录清空的实例即删键，不只增不减。
type OpenHistory = HashMap<String, VecDeque<Instant>>;

static STATE: LazyLock<Mutex<OpenHistory>> = LazyLock::new(Mutex::default);

fn state() -> MutexGuard<'static, OpenHistory> {
    STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 纯判定：`history` 为该实例最近放行的打开时间。
fn decide(history: Option<&VecDeque<Instant>>, now: Instant) -> bool {
    let recent = history.map_or(0, |opens| {
        opens
            .iter()
            .filter(|at| now.saturating_duration_since(**at) < OPEN_EXTERNAL_RATE_WINDOW)
            .count()
    });
    recent < MAX_OPEN_EXTERNAL_PER_WINDOW
}

/// 判定并（放行时）记一次。顺带丢掉所有实例窗口外的记录，记录清空的实例删键，
/// 关掉的实例最迟在下一次任意实例打开链接时被清走。
fn check_and_record_at(opens: &mut OpenHistory, instance_id: &str, now: Instant) -> bool {
    opens.retain(|_, history| {
        while history
            .front()
            .is_some_and(|at| now.saturating_duration_since(*at) >= OPEN_EXTERNAL_RATE_WINDOW)
        {
            history.pop_front();
        }
        !history.is_empty()
    });
    let allowed = decide(opens.get(instance_id), now);
    if allowed {
        opens
            .entry(instance_id.to_string())
            .or_default()
            .push_back(now);
    }
    allowed
}

/// 该实例此刻能否再打开一个外部链接；放行即记一次，拒绝不计数。
pub(super) fn check_and_record(instance_id: &str) -> bool {
    check_and_record_at(&mut state(), instance_id, Instant::now())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fill(opens: &mut OpenHistory, instance_id: &str, now: Instant) {
        for _ in 0..MAX_OPEN_EXTERNAL_PER_WINDOW {
            assert!(check_and_record_at(opens, instance_id, now));
        }
    }

    #[test]
    fn allows_up_to_the_limit_within_the_window() {
        let mut opens = OpenHistory::new();
        let now = Instant::now();
        fill(&mut opens, "instance-a", now);
        assert_eq!(opens["instance-a"].len(), MAX_OPEN_EXTERNAL_PER_WINDOW);
    }

    #[test]
    fn rejects_the_next_open_within_the_window_without_counting_it() {
        let mut opens = OpenHistory::new();
        let now = Instant::now();
        fill(&mut opens, "instance-a", now);
        let later = now + OPEN_EXTERNAL_RATE_WINDOW / 2;
        assert!(!check_and_record_at(&mut opens, "instance-a", later));
        assert_eq!(opens["instance-a"].len(), MAX_OPEN_EXTERNAL_PER_WINDOW);
    }

    #[test]
    fn recovers_once_the_window_slides_past() {
        let mut opens = OpenHistory::new();
        let start = Instant::now();
        let step = Duration::from_secs(1);
        for offset in 0..MAX_OPEN_EXTERNAL_PER_WINDOW as u32 {
            assert!(check_and_record_at(
                &mut opens,
                "instance-a",
                start + step * offset
            ));
        }
        let just_before = start + OPEN_EXTERNAL_RATE_WINDOW - step / 2;
        assert!(!check_and_record_at(&mut opens, "instance-a", just_before));
        // 最早一次滑出窗口，空出恰好一个名额。
        let slid = start + OPEN_EXTERNAL_RATE_WINDOW;
        assert!(check_and_record_at(&mut opens, "instance-a", slid));
        assert!(!check_and_record_at(&mut opens, "instance-a", slid));
        // 整个窗口滑过之后，又能打开满额。
        fill(&mut opens, "instance-a", slid + OPEN_EXTERNAL_RATE_WINDOW);
    }

    #[test]
    fn instances_are_counted_separately() {
        let mut opens = OpenHistory::new();
        let now = Instant::now();
        fill(&mut opens, "instance-a", now);
        assert!(!check_and_record_at(&mut opens, "instance-a", now));
        fill(&mut opens, "instance-b", now);
        assert!(!check_and_record_at(&mut opens, "instance-b", now));
    }

    #[test]
    fn drops_the_key_once_an_instance_has_no_records() {
        let mut opens = OpenHistory::new();
        let now = Instant::now();
        assert!(check_and_record_at(&mut opens, "instance-a", now));
        assert!(opens.contains_key("instance-a"));
        let later = now + OPEN_EXTERNAL_RATE_WINDOW;
        assert!(check_and_record_at(&mut opens, "instance-b", later));
        assert!(!opens.contains_key("instance-a"));
        assert_eq!(opens.len(), 1);
    }

    #[test]
    fn global_counter_limits_one_instance() {
        let instance_id = "external-rate-test-global-instance";
        for _ in 0..MAX_OPEN_EXTERNAL_PER_WINDOW {
            assert!(check_and_record(instance_id));
        }
        assert!(!check_and_record(instance_id));
    }
}
