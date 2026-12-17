use super::*;
use crate::commands::task_storage::types::{TaskSchedule, TaskScheduleKind};
use chrono::{Duration, TimeZone};

fn entry(id: &str, enabled: bool, minutes: Option<&str>) -> TaskIndexEntry {
    TaskIndexEntry {
        id: id.to_string(),
        name: format!("name-{id}"),
        enabled,
        schedule: minutes.map(|m| TaskSchedule {
            kind: TaskScheduleKind::Interval,
            expr: m.to_string(),
            timezone: String::new(),
        }),
        updated_at: String::new(),
    }
}

fn base() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 11, 30, 8, 0, 0).unwrap()
}

#[test]
fn first_registration_only_estimates() {
    let mut due = HashMap::new();
    let fired = advance(&mut due, &[entry("t1", true, Some("15"))], base());
    assert!(fired.is_empty());
    assert_eq!(due.get("t1"), Some(&(base() + Duration::minutes(15))));
}

#[test]
fn each_due_point_fires_once_and_moves_to_the_future() {
    let entries = [entry("t1", true, Some("15"))];
    let mut due = HashMap::from([("t1".to_string(), base())]);
    let now = base() + Duration::minutes(1);
    let fired = advance(&mut due, &entries, now);
    assert_eq!(
        fired,
        vec![Fired {
            task_id: "t1".into(),
            task_name: "name-t1".into(),
            due: base(),
            missed: false,
        }]
    );
    assert_eq!(due.get("t1"), Some(&(now + Duration::minutes(15))));
    // 同一 tick 再推进：下一个点还没到，不再报。
    assert!(advance(&mut due, &entries, now).is_empty());
}

#[test]
fn overdue_beyond_one_period_is_marked_missed() {
    let mut due = HashMap::from([("t1".to_string(), base())]);
    let now = base() + Duration::minutes(40);
    let fired = advance(&mut due, &[entry("t1", true, Some("15"))], now);
    assert_eq!(fired.len(), 1);
    assert!(fired[0].missed);
}

#[test]
fn disabled_removed_or_unscheduled_tasks_leave_the_table() {
    let mut due = HashMap::from([
        ("off".to_string(), base()),
        ("gone".to_string(), base()),
        ("plain".to_string(), base()),
    ]);
    let entries = [entry("off", false, Some("15")), entry("plain", true, None)];
    let fired = advance(&mut due, &entries, base() + Duration::minutes(1));
    assert!(fired.is_empty());
    assert!(due.is_empty());
}

#[test]
fn invalid_expression_is_never_registered() {
    let mut due = HashMap::new();
    assert!(advance(&mut due, &[entry("bad", true, Some("abc"))], base()).is_empty());
    assert!(due.is_empty());
}

#[test]
fn needs_gui_summary_carries_the_code() {
    let node = UnsupportedNode {
        node_id: "c1".into(),
        node_type: "code".into(),
        reason_code: crate::task_engine::codes::TASK_ENGINE_NODE_UNSUPPORTED,
    };
    let summary: serde_json::Value =
        serde_json::from_str(&dispatch::needs_gui_reason(&node)).expect("coded summary");
    assert_eq!(summary["code"], NEEDS_GUI_CODE);
}
