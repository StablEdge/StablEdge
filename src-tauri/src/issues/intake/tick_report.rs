//! 一轮轮询的报告（[`super::poller::tick`] 产出）与给设置页「最近研判」看的摘要。
//!
//! 摘要只含计数和截断后的错误文本，不含外部原文与凭据；只保存在本进程内（与
//! [`super::runtime::PollStatus`] 一样），重启后要等下一轮才有。

use super::constants::{REPORT_ERROR_MAX_CHARS, REPORT_ERROR_MAX_ITEMS};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TickReport {
    pub queued: Vec<String>,
    pub duplicates: usize,
    pub judged: usize,
    /// 其中研判失败（等本人点「重新研判」）与只延后（超时、没模型等，下一轮自动重试）的条数。
    pub judge_failed: usize,
    pub judge_deferred: usize,
    pub auto_accepted: Vec<String>,
    /// 这一轮结算了回复（发出或记了失败）的待接入记录 id。
    pub replied: Vec<String>,
    /// 这一轮结算了完成回写或接入回执的任务 id（Q175-D4），运行时据此广播任务变更。
    pub issues: Vec<String>,
    pub errors: Vec<String>,
}

impl TickReport {
    pub fn changed(&self) -> bool {
        !self.queued.is_empty() || self.judged > 0 || !self.replied.is_empty()
    }

    pub fn summary(&self, at: i64) -> IntakeTickSummary {
        let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
        IntakeTickSummary {
            at,
            queued: count(self.queued.len()),
            duplicates: count(self.duplicates),
            judged: count(self.judged),
            judge_failed: count(self.judge_failed),
            judge_deferred: count(self.judge_deferred),
            auto_accepted: count(self.auto_accepted.len()),
            replied: count(self.replied.len()),
            error_count: count(self.errors.len()),
            errors: self
                .errors
                .iter()
                .take(REPORT_ERROR_MAX_ITEMS)
                .map(|e| e.chars().take(REPORT_ERROR_MAX_CHARS).collect())
                .collect(),
        }
    }
}

/// 最近一轮轮询的摘要（`issue_intake_last_report` 返回）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IntakeTickSummary {
    /// 这一轮开始的时间（毫秒）。
    pub at: i64,
    pub queued: u32,
    pub duplicates: u32,
    pub judged: u32,
    pub judge_failed: u32,
    pub judge_deferred: u32,
    pub auto_accepted: u32,
    pub replied: u32,
    pub error_count: u32,
    /// 前几条错误（截断）；完整的只在日志里。
    pub errors: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summary_counts_and_clips_errors() {
        let report = TickReport {
            queued: vec!["a".into(), "b".into()],
            duplicates: 3,
            judged: 4,
            judge_failed: 1,
            judge_deferred: 2,
            auto_accepted: vec!["i".into()],
            replied: Vec::new(),
            issues: Vec::new(),
            errors: vec!["x".repeat(REPORT_ERROR_MAX_CHARS + 5); REPORT_ERROR_MAX_ITEMS + 2],
        };
        let s = report.summary(42);
        assert_eq!((s.at, s.queued, s.duplicates, s.judged), (42, 2, 3, 4));
        assert_eq!(
            (s.judge_failed, s.judge_deferred, s.auto_accepted),
            (1, 2, 1)
        );
        assert_eq!(s.error_count as usize, REPORT_ERROR_MAX_ITEMS + 2);
        assert_eq!(s.errors.len(), REPORT_ERROR_MAX_ITEMS);
        assert!(s
            .errors
            .iter()
            .all(|e| e.chars().count() == REPORT_ERROR_MAX_CHARS));
    }

    #[test]
    fn wire_shape_is_camel_case() {
        let json = serde_json::to_value(TickReport::default().summary(1)).unwrap();
        assert!(json.get("judgeDeferred").is_some());
        assert!(json.get("errorCount").is_some());
    }
}
