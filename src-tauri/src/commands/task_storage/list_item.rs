//! `task_list` 的返回行：索引行 + 下一次定时触发时间（只读派生，不落盘）。
//!
//! 下一次触发由调度器（`task_sched`）在内存里登记；依赖方向是
//! `task_sched → task_storage`，所以这里不直接引用调度器，而是由调度器启动时经
//! [`register_next_due`] 注入查询函数。没注入（单测、调度器未启动）时一律不给时间。

use std::sync::OnceLock;

use chrono::{DateTime, Utc};
use serde::Serialize;

use super::types::{TaskIndexEntry, TaskSchedule};

/// 任务列表行（任务中心列表用）。
#[derive(Serialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TaskListItem {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub schedule: Option<TaskSchedule>,
    pub updated_at: String,
    /// 下一次定时触发（RFC3339，UTC）。未启用、没有定时或表达式非法时为空。
    /// 间隔类定时按调度器登记的时间给出，误差在一个 tick 以内。
    pub next_due_at: Option<String>,
}

/// 查询某任务下一次触发：`(task_id, schedule, now)`。
pub(crate) type NextDueLookup = fn(&str, &TaskSchedule, DateTime<Utc>) -> Option<DateTime<Utc>>;

static NEXT_DUE_LOOKUP: OnceLock<NextDueLookup> = OnceLock::new();

/// 调度器启动时注入一次；重复注入忽略。
pub(crate) fn register_next_due(lookup: NextDueLookup) {
    let _ = NEXT_DUE_LOOKUP.set(lookup);
}

pub(crate) fn list_items(entries: Vec<TaskIndexEntry>, now: DateTime<Utc>) -> Vec<TaskListItem> {
    let lookup = NEXT_DUE_LOOKUP.get().copied();
    entries
        .into_iter()
        .map(|entry| to_item(entry, lookup, now))
        .collect()
}

fn to_item(
    entry: TaskIndexEntry,
    lookup: Option<NextDueLookup>,
    now: DateTime<Utc>,
) -> TaskListItem {
    let next_due_at = match (entry.enabled, &entry.schedule, lookup) {
        (true, Some(schedule), Some(lookup)) => {
            lookup(&entry.id, schedule, now).map(|due| due.to_rfc3339())
        }
        _ => None,
    };
    TaskListItem {
        id: entry.id,
        name: entry.name,
        enabled: entry.enabled,
        schedule: entry.schedule,
        updated_at: entry.updated_at,
        next_due_at,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::task_storage::types::TaskScheduleKind;
    use chrono::{Duration, TimeZone};

    fn entry(id: &str, enabled: bool, scheduled: bool) -> TaskIndexEntry {
        TaskIndexEntry {
            id: id.to_string(),
            name: format!("name-{id}"),
            enabled,
            schedule: scheduled.then(|| TaskSchedule {
                kind: TaskScheduleKind::Interval,
                expr: "15".to_string(),
                timezone: String::new(),
            }),
            updated_at: "2026-11-12T00:00:00Z".to_string(),
        }
    }

    fn in_five_minutes(
        _id: &str,
        _schedule: &TaskSchedule,
        now: DateTime<Utc>,
    ) -> Option<DateTime<Utc>> {
        Some(now + Duration::minutes(5))
    }

    #[test]
    fn only_enabled_scheduled_tasks_get_a_next_due_time() {
        let now = Utc.with_ymd_and_hms(2026, 11, 12, 8, 0, 0).unwrap();
        let lookup = Some(in_five_minutes as NextDueLookup);
        let due = to_item(entry("a", true, true), lookup, now);
        assert_eq!(
            due.next_due_at.as_deref(),
            Some("2026-11-12T08:05:00+00:00")
        );
        assert_eq!(due.name, "name-a");
        assert!(to_item(entry("b", false, true), lookup, now)
            .next_due_at
            .is_none());
        assert!(to_item(entry("c", true, false), lookup, now)
            .next_due_at
            .is_none());
        // 调度器没启动（没注入）时不编造时间。
        assert!(to_item(entry("d", true, true), None, now)
            .next_due_at
            .is_none());
    }

    #[test]
    fn serializes_camel_case_for_the_frontend() {
        let now = Utc.with_ymd_and_hms(2026, 11, 12, 8, 0, 0).unwrap();
        let item = to_item(
            entry("a", true, true),
            Some(in_five_minutes as NextDueLookup),
            now,
        );
        let value = serde_json::to_value(item).unwrap();
        assert!(value.get("nextDueAt").is_some());
        assert!(value.get("updatedAt").is_some());
    }
}
