//! 调度 run 记录的构造：任务中心调度器（[`super::scheduler`]，图形版）与纯终端宿主的到期看守
//! （[`super::headless_due`]）共用，run_id 口径和 `skipped` 记录的字段两边一致。

use chrono::{DateTime, Utc};

use super::constants::SCHED_RUN_ID_PREFIX;
use crate::commands::task_storage::types::{
    TaskRunRecord, TaskRunStatus, TaskTrigger, TASK_SCHEMA_VERSION,
};

/// 调度 run 的 run_id：`run-sched-{ms}-{rand8}`（segment-safe）。
pub(super) fn make_run_id(now: DateTime<Utc>) -> String {
    let rand = uuid::Uuid::new_v4().simple().to_string();
    format!(
        "{}{}-{}",
        SCHED_RUN_ID_PREFIX,
        now.timestamp_millis(),
        &rand[..8]
    )
}

/// 一条 `skipped` 调度 run：开始时间记到期点，结束时间记判定时刻，`summary` 写跳过原因。
pub(super) fn skipped_record(
    task_id: &str,
    due: DateTime<Utc>,
    now: DateTime<Utc>,
    reason: &str,
) -> TaskRunRecord {
    TaskRunRecord {
        schema_version: TASK_SCHEMA_VERSION,
        run_id: make_run_id(now),
        task_id: task_id.to_string(),
        trigger: TaskTrigger::Schedule,
        status: TaskRunStatus::Skipped,
        started_at: due.to_rfc3339(),
        finished_at: Some(now.to_rfc3339()),
        summary: reason.to_string(),
        node_runs: vec![],
        logs: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_id_is_segment_safe() {
        let id = make_run_id(Utc::now());
        assert!(id.starts_with(SCHED_RUN_ID_PREFIX));
        assert!(!id.contains('/') && !id.contains('\\') && !id.contains(".."));
    }

    #[test]
    fn skipped_record_spans_due_point_to_decision_time() {
        let now = Utc::now();
        let due = now - chrono::Duration::minutes(2);
        let record = skipped_record("t1", due, now, "原因");
        assert_eq!(record.task_id, "t1");
        assert!(matches!(record.status, TaskRunStatus::Skipped));
        assert!(matches!(record.trigger, TaskTrigger::Schedule));
        assert_eq!(record.started_at, due.to_rfc3339());
        assert_eq!(record.finished_at, Some(now.to_rfc3339()));
        assert_eq!(record.summary, "原因");
        assert!(record.run_id.starts_with(SCHED_RUN_ID_PREFIX));
    }
}
