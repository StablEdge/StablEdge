//! 并发约束：同 task 单实例 + 全局并发上限（设计 §5.4 / §7）。
//!
//! 判定完全基于 `runs_index.json` 的摘要行（索引是真相源）；带
//! [`STALE_ACTIVE_RUN_SECS`] 失活门槛，避免前端异常退出留下的僵尸
//! `queued` / `running` 记录永久阻塞调度。

use chrono::{DateTime, Utc};

use super::constants::{MAX_GLOBAL_ACTIVE_RUNS, STALE_ACTIVE_RUN_SECS};
use crate::commands::task_storage::types::{TaskRunIndexEntry, TaskRunStatus};

/// 一条 run 索引行是否仍算"活跃"（非终态且未超失活门槛）。
/// `started_at` 解析失败（历史脏数据）按不活跃处理，不阻塞调度。
pub(super) fn is_active(entry: &TaskRunIndexEntry, now: DateTime<Utc>) -> bool {
    if !matches!(entry.status, TaskRunStatus::Queued | TaskRunStatus::Running) {
        return false;
    }
    match DateTime::parse_from_rfc3339(&entry.started_at) {
        Ok(t) => (now - t.with_timezone(&Utc)).num_seconds() < STALE_ACTIVE_RUN_SECS,
        Err(_) => false,
    }
}

/// 同 task 是否已有活跃 run（有则本次触发不放行）。
pub(super) fn task_has_active_run(index: &[TaskRunIndexEntry], now: DateTime<Utc>) -> bool {
    index.iter().any(|entry| is_active(entry, now))
}

/// 全局活跃 run 数是否已达上限。
pub(super) fn global_capacity_reached(active_total: usize) -> bool {
    active_total >= MAX_GLOBAL_ACTIVE_RUNS
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::task_storage::types::TaskTrigger;

    fn entry(status: TaskRunStatus, started_at: &str) -> TaskRunIndexEntry {
        TaskRunIndexEntry {
            run_id: "r1".into(),
            task_id: "t1".into(),
            trigger: TaskTrigger::Schedule,
            status,
            started_at: started_at.into(),
            finished_at: None,
            duration_ms: None,
        }
    }

    #[test]
    fn active_states_block_within_stale_window() {
        let now = Utc::now();
        let recent = now.to_rfc3339();
        assert!(is_active(&entry(TaskRunStatus::Queued, &recent), now));
        assert!(is_active(&entry(TaskRunStatus::Running, &recent), now));
        assert!(!is_active(&entry(TaskRunStatus::Succeeded, &recent), now));
        assert!(!is_active(&entry(TaskRunStatus::Skipped, &recent), now));
    }

    #[test]
    fn stale_or_dirty_active_entries_do_not_block() {
        let now = Utc::now();
        let stale = (now - chrono::Duration::seconds(STALE_ACTIVE_RUN_SECS + 60)).to_rfc3339();
        assert!(!is_active(&entry(TaskRunStatus::Running, &stale), now));
        assert!(!is_active(&entry(TaskRunStatus::Queued, "not-a-date"), now));
    }

    #[test]
    fn task_and_global_guards() {
        let now = Utc::now();
        let recent = now.to_rfc3339();
        assert!(task_has_active_run(
            &[entry(TaskRunStatus::Running, &recent)],
            now
        ));
        assert!(!task_has_active_run(&[], now));
        assert!(!global_capacity_reached(MAX_GLOBAL_ACTIVE_RUNS - 1));
        assert!(global_capacity_reached(MAX_GLOBAL_ACTIVE_RUNS));
    }
}
