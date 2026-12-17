//! 分段耗时日志：排查「偶发要等十几秒」时定位慢在哪一段（开 `user.db`、MCP 服务器列表等）。
//!
//! 只记段名、计数和毫秒数，不记路径、账号、名称或任何用户数据。总耗时达到阈值打 warn，
//! 否则只打 debug：正常路径不刷屏，慢的那次在默认日志级别下也能留下证据。
//! 可选的 `site` 是源码里的调用点（`文件:行`），不是用户数据：Q-286 里每分钟上百次慢开库，
//! 没有调用点就查不出是谁在开。

use std::fmt::Write as _;
use std::panic::Location;
use std::time::{Duration, Instant};

pub struct PhaseTimer {
    key: &'static str,
    started: Instant,
    last: Instant,
    counts: Vec<(&'static str, usize)>,
    phases: Vec<(&'static str, u64)>,
    site: Option<&'static Location<'static>>,
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

/// 达到阈值即算慢（阈值本身也报，方便按阈值复现）。
fn is_slow(total: Duration, warn_at: Duration) -> bool {
    total >= warn_at
}

impl PhaseTimer {
    /// `key` 写进日志的 `key` 字段，便于按 key 检索。
    pub fn start(key: &'static str) -> Self {
        let now = Instant::now();
        Self {
            key,
            started: now,
            last: now,
            counts: Vec::new(),
            phases: Vec::new(),
            site: None,
        }
    }

    /// 记下调用点，慢的那次随 warn 输出。
    pub fn at(mut self, site: &'static Location<'static>) -> Self {
        self.site = Some(site);
        self
    }

    fn site_label(&self) -> String {
        self.site
            .map(|site| format!("{}:{}", site.file(), site.line()))
            .unwrap_or_default()
    }

    /// 记一段：从上一段结束（或开始计时）到现在。
    pub fn lap(&mut self, phase: &'static str) {
        let now = Instant::now();
        self.record(phase, now.saturating_duration_since(self.last));
        self.last = now;
    }

    /// 记一项不按顺序推进的耗时（如逐条累加后的最大值），不移动下一段的起点。
    pub fn record(&mut self, phase: &'static str, elapsed: Duration) {
        self.phases.push((phase, millis(elapsed)));
    }

    /// 记一个计数（如服务器个数），和各段耗时一起输出。
    pub fn count(&mut self, name: &'static str, value: usize) {
        self.counts.push((name, value));
    }

    /// 计数在前、各段按记录顺序在后（`name=value name=Nms …`）；调用方的单测用它核对段序。
    pub(crate) fn render(&self) -> String {
        let mut out = String::new();
        for (name, value) in &self.counts {
            let _ = write!(out, "{name}={value} ");
        }
        for (phase, ms) in &self.phases {
            let _ = write!(out, "{phase}={ms}ms ");
        }
        out.truncate(out.trim_end().len());
        out
    }

    /// 总耗时达到 `warn_at` 打 warn，否则 debug。
    pub fn finish(self, warn_at: Duration) {
        let total = self.started.elapsed();
        let total_ms = millis(total);
        let phases = self.render();
        if is_slow(total, warn_at) {
            tracing::warn!(
                key = self.key,
                total_ms,
                threshold_ms = millis(warn_at),
                site = %self.site_label(),
                phases = %phases,
                "slow phases"
            );
        } else {
            tracing::debug!(key = self.key, total_ms, phases = %phases, "phase timing");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "test.phases";
    const WARN_AT: Duration = Duration::from_millis(500);
    const ONE_MS: Duration = Duration::from_millis(1);

    #[test]
    fn slow_threshold_is_inclusive() {
        assert!(!is_slow(WARN_AT - ONE_MS, WARN_AT));
        assert!(is_slow(WARN_AT, WARN_AT));
    }

    #[test]
    fn render_lists_counts_then_phases_in_order() {
        let mut timer = PhaseTimer::start(KEY);
        timer.count("servers", 3);
        timer.lap("open");
        timer.record("summary_max", Duration::from_millis(7));
        let rendered = timer.render();
        assert!(rendered.starts_with("servers=3 open="), "{rendered}");
        assert!(rendered.ends_with("summary_max=7ms"), "{rendered}");
        timer.finish(WARN_AT);
    }

    #[test]
    fn site_label_is_file_and_line_of_the_caller() {
        let here = Location::caller();
        let timer = PhaseTimer::start(KEY).at(here);
        let expected = format!("{}:{}", here.file(), here.line());
        assert_eq!(timer.site_label(), expected);
        assert_eq!(PhaseTimer::start(KEY).site_label(), "");
    }

    #[test]
    fn record_does_not_move_the_lap_start() {
        let mut timer = PhaseTimer::start(KEY);
        let before = timer.last;
        timer.record("extra", Duration::from_secs(1));
        assert_eq!(timer.last, before);
        timer.lap("next");
        assert!(timer.last >= before);
    }
}
