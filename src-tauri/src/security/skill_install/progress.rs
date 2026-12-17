//! Skill 安装预览 / 提交的进度上报（Q-75）：下载、解包、校验三个阶段按节流常量发
//! `skill_install_progress` 事件，前端据此显示「正在校验 N/总数」。
//!
//! 事件出口由宿主装配时经 [`install_progress_sink`] 注入一次（与 `carrier` 的
//! `install_published_check` 同一范式）；未注入（单测）时上报是空操作。

use serde::Serialize;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

/// 每处理这么多个文件至少上报一次。
pub const PROGRESS_EMIT_EVERY_FILES: u64 = 200;
/// 距上次上报超过这么久也上报一次（大文件慢慢算时进度不至于停住）。
pub const PROGRESS_EMIT_INTERVAL_MS: u64 = 250;
/// 下载阶段按字节计时，每这么多字节至少上报一次。
pub const PROGRESS_EMIT_EVERY_BYTES: u64 = 4 * 1024 * 1024;

/// 下载阶段：`processed` / `total` 是字节数，`total = 0` 表示服务器没给长度。
pub const PHASE_DOWNLOADING: &str = "downloading";
/// 解包阶段：`processed` / `total` 是 zip 条目序号 / 条目总数（含目录条目）。
pub const PHASE_EXTRACTING: &str = "extracting";
/// 校验阶段：复制并算哈希、或提交前复核，`processed` / `total` 是文件数。
pub const PHASE_VERIFYING: &str = "verifying";

/// `skill_install_progress` 事件 payload。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SkillInstallProgressPayload {
    pub phase: String,
    pub processed: u64,
    pub total: u64,
}

pub type ProgressSink = Arc<dyn Fn(SkillInstallProgressPayload) + Send + Sync>;

static SINK: OnceLock<ProgressSink> = OnceLock::new();

/// 装配时注入事件出口；重复注入保持第一次的出口。
pub fn install_progress_sink(sink: ProgressSink) {
    let _ = SINK.set(sink);
}

/// 一个阶段的节流上报器：按文件数或时间间隔二者先到者上报，阶段结束时补报最终值。
pub(super) struct ProgressReporter {
    phase: &'static str,
    total: u64,
    step: u64,
    latest: u64,
    last_count: u64,
    last_at: Instant,
    sink: Option<ProgressSink>,
}

impl ProgressReporter {
    /// 按文件 / 条目计数的阶段。
    pub(super) fn new(phase: &'static str, total: u64) -> Self {
        Self::with_sink(phase, total, PROGRESS_EMIT_EVERY_FILES, SINK.get().cloned())
    }

    /// 按字节计数的阶段（下载）。
    pub(super) fn for_bytes(phase: &'static str, total: u64) -> Self {
        Self::with_sink(phase, total, PROGRESS_EMIT_EVERY_BYTES, SINK.get().cloned())
    }

    pub(super) fn with_sink(
        phase: &'static str,
        total: u64,
        step: u64,
        sink: Option<ProgressSink>,
    ) -> Self {
        let reporter = Self {
            phase,
            total,
            step,
            latest: 0,
            last_count: 0,
            last_at: Instant::now(),
            sink,
        };
        reporter.emit(0);
        reporter
    }

    /// 更新到 `processed`；只在跨过步长或时间间隔时真正发事件。
    pub(super) fn tick(&mut self, processed: u64) {
        self.latest = processed;
        let by_count = processed.saturating_sub(self.last_count) >= self.step;
        let by_time = self.last_at.elapsed() >= Duration::from_millis(PROGRESS_EMIT_INTERVAL_MS);
        if by_count || by_time {
            self.last_count = processed;
            self.last_at = Instant::now();
            self.emit(processed);
        }
    }

    /// 阶段结束：无论节流状态都补报一次最终值（未知总量时为最后一次 `tick` 的值）。
    pub(super) fn finish(&mut self) {
        let processed = self.latest.max(self.total);
        self.last_count = processed;
        self.emit(processed);
    }

    fn emit(&self, processed: u64) {
        if let Some(sink) = &self.sink {
            sink(SkillInstallProgressPayload {
                phase: self.phase.to_string(),
                processed,
                total: self.total,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn recording() -> (ProgressSink, Arc<Mutex<Vec<u64>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink_seen = seen.clone();
        let sink: ProgressSink = Arc::new(move |payload: SkillInstallProgressPayload| {
            sink_seen.lock().unwrap().push(payload.processed);
        });
        (sink, seen)
    }

    #[test]
    fn reporter_throttles_by_file_count_and_reports_final_value() {
        let (sink, seen) = recording();
        let mut reporter = ProgressReporter::with_sink(
            PHASE_VERIFYING,
            450,
            PROGRESS_EMIT_EVERY_FILES,
            Some(sink),
        );
        for processed in 1..=450 {
            reporter.tick(processed);
        }
        reporter.finish();
        let seen = seen.lock().unwrap().clone();
        // 开始 0、每 200 个一次、结束补报；时间间隔触发与否取决于机器快慢，只断言下限与首尾。
        assert_eq!(seen.first(), Some(&0));
        assert_eq!(seen.last(), Some(&450));
        assert!(seen.contains(&200) || seen.len() > 3);
        let emits = seen.len();
        assert!(emits < 450, "must be throttled, got {emits} emits");
    }

    #[test]
    fn reporter_without_sink_is_a_no_op() {
        let mut reporter =
            ProgressReporter::with_sink(PHASE_EXTRACTING, 3, PROGRESS_EMIT_EVERY_FILES, None);
        reporter.tick(1);
        reporter.finish();
    }

    #[test]
    fn unknown_total_finishes_at_latest_tick() {
        let (sink, seen) = recording();
        let mut reporter = ProgressReporter::with_sink(
            PHASE_DOWNLOADING,
            0,
            PROGRESS_EMIT_EVERY_BYTES,
            Some(sink),
        );
        reporter.tick(10);
        reporter.finish();
        assert_eq!(seen.lock().unwrap().last(), Some(&10));
    }
}
