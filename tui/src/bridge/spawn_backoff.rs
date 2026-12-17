//! 拉起的宿主拿不到宿主锁（退出码 75）以后的退避（对齐稿 t1b §7）：典型是 `--stop-host`
//! 之后马上重开、图形版刚退出，占锁的宿主正在退。按 [`LOCKED_RETRY_DELAYS`] 隔一会儿再拉起，
//! 连续被锁挡回 [`LOCKED_RETRY_MAX`] 次就放弃。只数「被锁挡回」：拉起的宿主还活着、只是桥
//! 一直不通时照旧一直等，不设上限。

use std::path::Path;
use std::process::Child;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::{spawn, try_connect, Bridge};
use crate::handshake::Failure;

/// 第几次被锁挡回后隔多久再拉起。
pub const LOCKED_RETRY_DELAYS: [Duration; 5] = [
    Duration::from_millis(500),
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(4),
    Duration::from_secs(8),
];
pub const LOCKED_RETRY_MAX: usize = LOCKED_RETRY_DELAYS.len();
const MILLIS_PER_SEC: u128 = 1000;

/// 又被锁挡回一次以后怎么办。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Next {
    /// 隔 `delay` 再拉起；这是第 `attempt` 次（从 1 起）。
    RetryAfter {
        delay: Duration,
        attempt: usize,
    },
    GiveUp,
}

/// 连续被锁挡回了几次。
#[derive(Debug, Default)]
pub struct Backoff {
    attempts: usize,
}

impl Backoff {
    /// 拉起的宿主又以 75 退出：排下一次，或者放弃。
    pub fn on_locked(&mut self) -> Next {
        match LOCKED_RETRY_DELAYS.get(self.attempts) {
            Some(&delay) => {
                self.attempts += 1;
                Next::RetryAfter {
                    delay,
                    attempt: self.attempts,
                }
            }
            None => Next::GiveUp,
        }
    }
}

/// 秒数显示：整秒不带小数，否则一位小数（0.5）。
pub fn delay_text(delay: Duration) -> String {
    let millis = delay.as_millis();
    if millis.is_multiple_of(MILLIS_PER_SEC) {
        (millis / MILLIS_PER_SEC).to_string()
    } else {
        format!("{:.1}", delay.as_secs_f64())
    }
}

pub fn retrying_text(delay: Duration, attempt: usize) -> String {
    t!(
        "tui:host.lockRetrying",
        delay = delay_text(delay),
        attempt = attempt,
        max = LOCKED_RETRY_MAX
    )
}

/// 连续被锁挡回、放弃时给用户看的话：此刻锁还被拿着就保留原来那句按宿主种类选的具体说明
/// （图形版 / 其他宿主），再接上试了几次、怎么处理；锁已经没人拿着时只说后半句。
pub fn exhausted_text() -> String {
    give_up_text(crate::host_probe::lock_held_text())
}

/// [`exhausted_text`] 的纯函数部分：`held` 是锁被拿着时的具体说明。
pub fn give_up_text(held: Option<String>) -> String {
    match held {
        Some(held) => t!(
            "tui:host.lockRetryExhaustedHeld",
            held = held,
            max = LOCKED_RETRY_MAX
        ),
        None => t!("tui:host.lockRetryExhausted", max = LOCKED_RETRY_MAX),
    }
}

/// 排好的重新拉起时间到了没有（没排就是没到）。
pub fn respawn_due(at: Option<Instant>, now: Instant) -> bool {
    at.is_some_and(|at| now >= at)
}

/// 启动阶段：拉起的宿主以 75 退出。先照旧短等占锁宿主的桥（它可能马上就好）；还不通就按
/// 退避隔一会儿，再试一次桥，还不通就重新拉起（新的子进程写回 `child`）。
/// `Ok(Some)` 连上了；`Ok(None)` 已重新拉起、调用方接着等；`Err` 停下给用户看。
pub(super) fn after_locked(
    path: &Path,
    backoff: &mut Backoff,
    child: &mut Option<Child>,
    progress: &impl Fn(&str),
) -> Result<Option<(Bridge, Value)>, String> {
    *child = None;
    if let Ok(connected) = crate::host_probe::wait_for_occupied() {
        return Ok(Some(connected));
    }
    let Next::RetryAfter { delay, attempt } = backoff.on_locked() else {
        return Err(exhausted_text());
    };
    progress(&retrying_text(delay, attempt));
    std::thread::sleep(delay);
    match try_connect(path) {
        Ok((stream, hello)) => return Ok(Some((Bridge { stream, next_id: 1 }, hello))),
        Err(Failure::Incompatible(hint)) => return Err(hint),
        Err(Failure::Retry(_)) => {}
    }
    let snapshot = std::fs::read(path).ok();
    *child = Some(spawn::spawn_host(path, snapshot.as_deref(), progress)?);
    Ok(None)
}

#[cfg(test)]
#[path = "spawn_backoff_tests.rs"]
mod tests;
