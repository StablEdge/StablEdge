//! `/secure/schedule/*` 请求体契约：缺省值、八种 `when` 形态、未知字段拒收、错误信封。

use serde_json::{json, Value};

use super::{
    error_json, ScheduleCreateRequest, ScheduleDeleteRequest, ScheduleListRequest,
    SchedulePreviewRequest,
};
use crate::task_sched::thread::codes;
use crate::task_sched::thread::types::{
    HourlyWhen, MonthlyWhen, ScheduleError, ScheduleWhen, WeeklyWhen, YearlyWhen,
};
use crate::task_sched::thread::vocab::{
    LIST_SCOPE_THREAD, PROFILE_READ_ONLY, TARGET_ORIGIN_THREAD,
};

fn when(value: Value) -> Result<ScheduleWhen, serde_json::Error> {
    serde_json::from_value(value)
}

#[test]
fn create_request_fills_defaults() {
    let request: ScheduleCreateRequest = serde_json::from_value(json!({
        "from_thread_id": "t1",
        "title": "日报",
        "prompt": "汇总今天的提交",
        "when": { "daily": "09:00" },
    }))
    .expect("minimal create request");
    assert_eq!(request.target, TARGET_ORIGIN_THREAD);
    assert_eq!(request.permission_profile, PROFILE_READ_ONLY);
    assert!(!request.unattended);
    assert_eq!(request.timezone, None);
    assert_eq!(request.when, ScheduleWhen::Daily("09:00".to_owned()));
}

#[test]
fn list_request_defaults_to_thread_scope() {
    let request: ScheduleListRequest =
        serde_json::from_value(json!({ "from_thread_id": "t1" })).expect("list request");
    assert_eq!(request.scope, LIST_SCOPE_THREAD);
}

#[test]
fn every_when_form_round_trips() {
    let forms = [
        (json!({ "in_minutes": 90 }), ScheduleWhen::InMinutes(90)),
        (
            json!({ "at": "2039-03-01T09:00" }),
            ScheduleWhen::At("2039-03-01T09:00".to_owned()),
        ),
        (json!({ "every_minutes": 1 }), ScheduleWhen::EveryMinutes(1)),
        (
            json!({ "hourly": { "minute": 15 } }),
            ScheduleWhen::Hourly(HourlyWhen {
                every_hours: None,
                minute: 15,
            }),
        ),
        (
            json!({ "weekly": { "days": ["mon", "fri"], "time": "09:00" } }),
            ScheduleWhen::Weekly(WeeklyWhen {
                days: vec!["mon".to_owned(), "fri".to_owned()],
                time: "09:00".to_owned(),
            }),
        ),
        (
            json!({ "monthly": { "day": 31, "time": "08:30" } }),
            ScheduleWhen::Monthly(MonthlyWhen {
                day: 31,
                time: "08:30".to_owned(),
            }),
        ),
        (
            json!({ "yearly": { "month": 2, "day": 29, "time": "09:00" } }),
            ScheduleWhen::Yearly(YearlyWhen {
                month: 2,
                day: 29,
                time: "09:00".to_owned(),
            }),
        ),
    ];
    for (raw, expected) in forms {
        let parsed = when(raw.clone()).expect("known form");
        assert_eq!(parsed, expected);
        let back = serde_json::to_value(&parsed).expect("serialize");
        assert_eq!(when(back).expect("reparse"), expected, "{raw}");
    }
}

#[test]
fn unknown_or_ambiguous_when_is_rejected() {
    assert!(when(json!({ "every_seconds": 5 })).is_err());
    assert!(when(json!({ "daily": "09:00", "in_minutes": 5 })).is_err());
    assert!(when(json!({ "hourly": { "minute": 0, "second": 1 } })).is_err());
    assert!(when(json!("daily")).is_err());
}

#[test]
fn preview_and_delete_requests_parse() {
    let preview: SchedulePreviewRequest = serde_json::from_value(json!({
        "from_thread_id": "t1",
        "when": { "in_minutes": 5 },
        "timezone": "Asia/Shanghai",
    }))
    .expect("preview request");
    assert_eq!(preview.timezone.as_deref(), Some("Asia/Shanghai"));
    let delete: ScheduleDeleteRequest =
        serde_json::from_value(json!({ "from_thread_id": "t1", "id": "ts_1" }))
            .expect("delete request");
    assert_eq!(delete.id, "ts_1");
}

#[test]
fn error_envelope_marks_only_store_failures_retryable() {
    let stored = error_json(&ScheduleError::new(codes::SCHEDULE_STORE_FAILED, "busy"));
    assert_eq!(stored["ok"], json!(false));
    assert_eq!(stored["error"]["code"], json!(codes::SCHEDULE_STORE_FAILED));
    assert_eq!(stored["error"]["retryable"], json!(true));
    let invalid = error_json(&ScheduleError::new(codes::SCHEDULE_RULE_INVALID, "bad"));
    assert_eq!(invalid["error"]["retryable"], json!(false));
}
