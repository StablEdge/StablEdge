//! 调度到期点的进程内登记（只在内存，不落盘，与 tick loop 的 `next_due` 同源）。
//!
//! tick loop 每轮结束后把自己的到期表整份发布到这里；`task_list` 经注入的查询函数
//! （[`next_due_at`]）读取，给任务列表显示「下一次运行」。
//! 还没登记的任务（调度器刚启动、刚新建）按 schedule 从现在推算，口径与首次登记一致。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use chrono::{DateTime, Utc};

use super::due::next_due_after;
use crate::commands::task_storage::types::TaskSchedule;

type DueMap = HashMap<String, DateTime<Utc>>;

fn registry() -> &'static Mutex<DueMap> {
    static DUE: OnceLock<Mutex<DueMap>> = OnceLock::new();
    DUE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// tick loop 发布自己的到期表（整份替换：被删除 / 停用的任务随之消失）。
pub(super) fn publish(due_map: &DueMap) {
    if let Ok(mut registered) = registry().lock() {
        registered.clone_from(due_map);
    }
}

/// 某任务的下一次触发：优先用调度器登记的时间，没登记就按 schedule 从 `now` 推算。
pub(crate) fn next_due_at(
    task_id: &str,
    schedule: &TaskSchedule,
    now: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    let registered = registry()
        .lock()
        .ok()
        .and_then(|due| due.get(task_id).copied());
    registered.or_else(|| next_due_after(schedule, now))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::task_storage::types::TaskScheduleKind;
    use chrono::{Duration, TimeZone};

    fn interval(minutes: &str) -> TaskSchedule {
        TaskSchedule {
            kind: TaskScheduleKind::Interval,
            expr: minutes.to_string(),
            timezone: String::new(),
        }
    }

    // 登记表是进程级单例，同一个测试里按顺序验证，避免并行测试互相覆盖。
    #[test]
    fn registered_time_wins_and_unregistered_tasks_are_estimated() {
        let now = Utc.with_ymd_and_hms(2026, 11, 12, 8, 0, 0).unwrap();
        let registered_at = now + Duration::minutes(3);
        publish(&HashMap::from([(
            "dr-registered".to_string(),
            registered_at,
        )]));

        assert_eq!(
            next_due_at("dr-registered", &interval("15"), now),
            Some(registered_at)
        );
        assert_eq!(
            next_due_at("dr-new", &interval("15"), now),
            Some(now + Duration::minutes(15))
        );
        assert_eq!(next_due_at("dr-new", &interval("abc"), now), None);

        // 整份替换：不再登记的任务回到推算口径。
        publish(&HashMap::new());
        assert_eq!(
            next_due_at("dr-registered", &interval("15"), now),
            Some(now + Duration::minutes(15))
        );
    }
}
