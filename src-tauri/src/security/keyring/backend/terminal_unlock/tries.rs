//! 终端解锁钥匙串的两道闸：同一时间只解一次（[`InFlight`]），连错冷却（[`WrongTries`]）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// 连错这么多次开始冷却。
pub(crate) const MAX_WRONG: u32 = 5;
/// 冷却多久。
pub(crate) const COOLDOWN: Duration = Duration::from_secs(30);

static IN_FLIGHT: AtomicBool = AtomicBool::new(false);

/// 拿到就是这一次在解；放下时让出。
pub(crate) struct InFlight;

impl InFlight {
    pub(crate) fn acquire() -> Option<Self> {
        (!IN_FLIGHT.swap(true, Ordering::SeqCst)).then_some(Self)
    }
}

impl Drop for InFlight {
    fn drop(&mut self) {
        IN_FLIGHT.store(false, Ordering::SeqCst);
    }
}

/// 连错计数：到 [`MAX_WRONG`] 次冷却 [`COOLDOWN`]，冷却开始时计数归零。
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct WrongTries {
    count: u32,
    until: Option<Instant>,
}

impl WrongTries {
    pub(crate) const fn new() -> Self {
        Self {
            count: 0,
            until: None,
        }
    }

    /// 还要冷却多久；不在冷却是 `None`。
    pub(crate) fn wait_left(&self, now: Instant) -> Option<Duration> {
        self.until
            .filter(|until| *until > now)
            .map(|until| until - now)
    }

    pub(crate) fn fail(&mut self, now: Instant) {
        self.count = self.count.saturating_add(1);
        if self.count >= MAX_WRONG {
            self.count = 0;
            self.until = Some(now + COOLDOWN);
        }
    }

    pub(crate) fn reset(&mut self) {
        *self = Self::new();
    }
}
