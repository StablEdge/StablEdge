//! 控制连接重连节奏（relay-service.md §4.7、§4.2.1）。抖动输入 `unit ∈ [0,1]` 由调用方给，便于单测。
use std::time::Duration;

use rand::Rng;

use super::constants::{
    BACKOFF_JITTER, BACKOFF_MAX_MS, BACKOFF_START_MS, RESTART_DELAY_MAX_MS, RESTART_DELAY_MIN_MS,
};

/// 指数退避 1 s → 60 s，带 ±20% 抖动。
pub struct Backoff {
    next_ms: u64,
}

impl Default for Backoff {
    fn default() -> Self {
        Self {
            next_ms: BACKOFF_START_MS,
        }
    }
}

impl Backoff {
    /// 测试用：从极短的起点开始退避，免得多轮重试的用例真睡几十秒。
    #[cfg(test)]
    pub fn starting_at(start_ms: u64) -> Self {
        Self { next_ms: start_ms }
    }

    pub fn reset(&mut self) {
        self.next_ms = BACKOFF_START_MS;
    }

    pub fn next_delay(&mut self, unit: f64) -> Duration {
        let base = self.next_ms;
        self.next_ms = base.saturating_mul(2).min(BACKOFF_MAX_MS);
        let factor = 1.0 - BACKOFF_JITTER + 2.0 * BACKOFF_JITTER * unit.clamp(0.0, 1.0);
        let jittered = (base as f64 * factor).round() as u64;
        Duration::from_millis(jittered.min(BACKOFF_MAX_MS))
    }
}

/// 1012 service_restart：随机 0.5～5 s 后重连，打散重连风暴。
pub fn restart_delay(unit: f64) -> Duration {
    let span = (RESTART_DELAY_MAX_MS - RESTART_DELAY_MIN_MS) as f64;
    Duration::from_millis(RESTART_DELAY_MIN_MS + (span * unit.clamp(0.0, 1.0)).round() as u64)
}

pub fn random_unit() -> f64 {
    rand::thread_rng().gen::<f64>()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_doubles_to_cap_with_jitter_and_resets() {
        let mut backoff = Backoff::default();
        let mid: Vec<u64> = (0..8)
            .map(|_| backoff.next_delay(0.5).as_millis() as u64)
            .collect();
        assert_eq!(
            mid,
            [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]
        );
        backoff.reset();
        assert_eq!(backoff.next_delay(0.0), Duration::from_millis(800));
        assert_eq!(backoff.next_delay(1.0), Duration::from_millis(2_400));
        let mut capped = Backoff::default();
        for _ in 0..10 {
            capped.next_delay(0.5);
        }
        // 上限是硬上限：抖动不越过 60 s。
        assert_eq!(
            capped.next_delay(1.0),
            Duration::from_millis(BACKOFF_MAX_MS)
        );
    }

    #[test]
    fn restart_delay_stays_in_window() {
        assert_eq!(
            restart_delay(0.0),
            Duration::from_millis(RESTART_DELAY_MIN_MS)
        );
        assert_eq!(
            restart_delay(1.0),
            Duration::from_millis(RESTART_DELAY_MAX_MS)
        );
        assert_eq!(
            restart_delay(7.0),
            Duration::from_millis(RESTART_DELAY_MAX_MS)
        );
        let unit = random_unit();
        assert!((0.0..1.0).contains(&unit));
    }
}
