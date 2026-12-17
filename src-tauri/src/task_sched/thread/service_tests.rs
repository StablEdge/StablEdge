//! 登记 / 预览 / 列表：入参校验、调用对话、上限、落库形态与派生字段。

use super::*;
use crate::task_sched::thread::constants::{
    MS_PER_MINUTE, MS_PER_SECOND, THREAD_SCHEDULE_JITTER_MAX_SECONDS,
};
use crate::task_sched::thread::service;
use crate::task_sched::thread::test_support::{
    add_thread, create, daily, request, row, setup, utc, HIDDEN_THREAD, OTHER_THREAD, THREAD,
};
use crate::task_sched::thread::types::ScheduleWhen;
use crate::task_sched::thread::vocab::{
    PROFILE_FULL, RULE_KIND_DAILY, RULE_KIND_ONCE, SCHEDULE_STATUS_CANCELLED,
    SCHEDULE_STATUS_PAUSED, TARGET_NEW_THREAD,
};

const NOW: &str = "2027-01-04T08:00:00Z";

fn code<T: std::fmt::Debug>(result: Result<T, ScheduleError>) -> &'static str {
    result.expect_err("should be rejected").code
}

#[test]
fn create_daily_persists_rule_and_next_due_with_jitter() {
    let (_dir, conn) = setup();
    let now = utc(NOW);
    let applied = service::create(&conn, &request(THREAD, daily("09:00")), now).unwrap();
    let dto = applied.value;
    assert!(dto.id.starts_with(SCHEDULE_ID_PREFIX));
    assert_eq!(dto.rule_kind, RULE_KIND_DAILY);
    assert_eq!(dto.rule_expr, "09:00");
    assert_eq!(dto.timezone, "UTC");
    assert_eq!(dto.status, SCHEDULE_STATUS_ACTIVE);
    assert_eq!(dto.workspace_id, None);
    let slot = utc("2027-01-04T09:00:00Z").timestamp_millis();
    assert!((0..=THREAD_SCHEDULE_JITTER_MAX_SECONDS * MS_PER_SECOND).contains(&dto.jitter_ms));
    assert_eq!(dto.next_due_at, Some(slot + dto.jitter_ms));
    assert_eq!(dto.next_runs.len(), 3);
    assert_eq!(dto.next_runs[0].at_ms, slot + dto.jitter_ms);
    assert_eq!((dto.next_runs[1].day, dto.next_runs[1].hour), (5, 9));
    assert_eq!(dto.confirmed_at, now.timestamp_millis());
    assert_eq!(applied.changes.schedules.len(), 1);
    assert_eq!(applied.changes.schedules[0].reason, CHANGE_CREATED);
    let stored = row(&conn, &dto.id).expect("row persisted");
    assert_eq!(stored.next_due_at, dto.next_due_at);
}

#[test]
fn create_relative_once_stores_instant_without_jitter() {
    let (_dir, conn) = setup();
    let now = utc(NOW);
    let dto = create(&conn, THREAD, ScheduleWhen::InMinutes(90), now);
    let due = now.timestamp_millis() + 90 * MS_PER_MINUTE;
    assert_eq!(dto.rule_kind, RULE_KIND_ONCE);
    assert_eq!(dto.rule_expr, format!("instant:{due}"));
    assert_eq!((dto.jitter_ms, dto.next_due_at), (0, Some(due)));
}

#[test]
fn create_rejects_bad_arguments() {
    let (_dir, conn) = setup();
    let now = utc(NOW);
    let mut unattended = request(THREAD, daily("09:00"));
    unattended.unattended = true;
    assert_eq!(
        code(service::create(&conn, &unattended, now)),
        codes::SCHEDULE_UNATTENDED_FORBIDDEN
    );
    let mut blank = request(THREAD, daily("09:00"));
    blank.title = "   ".to_owned();
    assert_eq!(
        code(service::create(&conn, &blank, now)),
        codes::SCHEDULE_ARGUMENT_INVALID
    );
    let mut long_title = request(THREAD, daily("09:00"));
    long_title.title = "标".repeat(THREAD_SCHEDULE_TITLE_MAX_CHARS + 1);
    assert_eq!(
        code(service::create(&conn, &long_title, now)),
        codes::SCHEDULE_ARGUMENT_INVALID
    );
    let mut exact_title = request(THREAD, daily("09:00"));
    exact_title.title = "标".repeat(THREAD_SCHEDULE_TITLE_MAX_CHARS);
    assert!(service::create(&conn, &exact_title, now).is_ok());
    let mut long_prompt = request(THREAD, daily("09:00"));
    long_prompt.prompt = "x".repeat(THREAD_SCHEDULE_PROMPT_MAX_CHARS + 1);
    assert_eq!(
        code(service::create(&conn, &long_prompt, now)),
        codes::SCHEDULE_ARGUMENT_INVALID
    );
    let mut target = request(THREAD, daily("09:00"));
    target.target = "elsewhere".to_owned();
    assert_eq!(
        code(service::create(&conn, &target, now)),
        codes::SCHEDULE_ARGUMENT_INVALID
    );
    let mut profile = request(THREAD, daily("09:00"));
    profile.permission_profile = "root".to_owned();
    assert_eq!(
        code(service::create(&conn, &profile, now)),
        codes::SCHEDULE_ARGUMENT_INVALID
    );
    let bad_rule = request(THREAD, daily("25:00"));
    assert_eq!(
        code(service::create(&conn, &bad_rule, now)),
        codes::SCHEDULE_RULE_INVALID
    );
}

#[test]
fn create_accepts_new_thread_target_and_full_profile() {
    let (_dir, conn) = setup();
    let mut input = request(THREAD, daily("09:00"));
    input.target = TARGET_NEW_THREAD.to_owned();
    input.permission_profile = PROFILE_FULL.to_owned();
    let dto = service::create(&conn, &input, utc(NOW)).unwrap().value;
    assert_eq!(
        (dto.target.as_str(), dto.permission_profile.as_str()),
        (TARGET_NEW_THREAD, PROFILE_FULL)
    );
}

#[test]
fn create_requires_a_visible_calling_thread() {
    let (_dir, conn) = setup();
    let now = utc(NOW);
    for thread in ["missing", HIDDEN_THREAD] {
        assert_eq!(
            code(service::create(
                &conn,
                &request(thread, daily("09:00")),
                now
            )),
            codes::THREAD_SCHEDULE_TARGET_MISSING
        );
    }
}

#[test]
fn per_thread_limit_counts_active_and_paused_but_not_cancelled() {
    let (_dir, conn) = setup();
    let now = utc(NOW);
    let mut ids = Vec::new();
    for _ in 0..THREAD_SCHEDULE_MAX_PER_THREAD {
        ids.push(create(&conn, THREAD, daily("09:00"), now).id);
    }
    store::set_status(&conn, &ids[0], SCHEDULE_STATUS_PAUSED, None, 0).unwrap();
    assert_eq!(
        code(service::create(
            &conn,
            &request(THREAD, daily("10:00")),
            now
        )),
        codes::SCHEDULE_LIMIT_THREAD
    );
    assert!(service::create(&conn, &request(OTHER_THREAD, daily("10:00")), now).is_ok());
    store::set_status(&conn, &ids[1], SCHEDULE_STATUS_CANCELLED, None, 0).unwrap();
    assert!(service::create(&conn, &request(THREAD, daily("10:00")), now).is_ok());
}

#[test]
fn per_user_limit_spans_threads() {
    let (_dir, conn) = setup();
    let now = utc(NOW);
    let threads = THREAD_SCHEDULE_MAX_PER_USER / THREAD_SCHEDULE_MAX_PER_THREAD;
    for index in 0..threads {
        let thread = format!("bulk-{index}");
        add_thread(&conn, &thread, false);
        for _ in 0..THREAD_SCHEDULE_MAX_PER_THREAD {
            create(&conn, &thread, daily("09:00"), now);
        }
    }
    assert_eq!(
        code(service::create(
            &conn,
            &request(THREAD, daily("09:00")),
            now
        )),
        codes::SCHEDULE_LIMIT_USER
    );
}

#[test]
fn preview_far_once_shows_years_and_does_not_persist() {
    let (_dir, conn) = setup();
    let now = utc(NOW);
    let input = SchedulePreviewRequest {
        from_thread_id: THREAD.to_owned(),
        when: ScheduleWhen::At("2041-03-01T09:00".to_owned()),
        timezone: Some("Asia/Shanghai".to_owned()),
    };
    let preview = service::preview(&input, now).unwrap();
    assert_eq!(preview.normalized_rule.rule_expr, "at:2041-03-01T09:00");
    assert_eq!(preview.normalized_rule.timezone, "Asia/Shanghai");
    assert_eq!(preview.next_runs.len(), 1);
    let first = &preview.next_runs[0];
    assert_eq!(
        (first.year, first.month, first.day, first.hour),
        (2041, 3, 1, 9)
    );
    assert_eq!(first.at_ms, utc("2041-03-01T01:00:00Z").timestamp_millis());
    assert_eq!(first.years_from_now, 14);
    assert!(first.show_years_from_now);
    assert!(service::list(&conn, None, true, now).unwrap().is_empty());
}

#[test]
fn preview_interval_flags_high_frequency() {
    let input = SchedulePreviewRequest {
        from_thread_id: THREAD.to_owned(),
        when: ScheduleWhen::EveryMinutes(5),
        timezone: None,
    };
    let preview = service::preview(&input, utc(NOW)).unwrap();
    assert!(preview.high_frequency);
    assert_eq!(preview.runs_per_day, Some(288));
    assert_eq!(preview.next_runs.len(), 3);
}

#[test]
fn agent_list_scopes_to_calling_thread_unless_all() {
    let (_dir, conn) = setup();
    let now = utc(NOW);
    let mine = create(&conn, THREAD, daily("09:00"), now);
    // 后登记、但下次时间更早（今天 08:30）：排序若按登记顺序就会挂。NOW 本身是 08:00，
    // 槽位严格晚于 now，写 08:00 会落到明天，反而排在 09:00 之后。
    create(&conn, OTHER_THREAD, daily("08:30"), now);
    let own = service::list_for_agent(&conn, THREAD, LIST_SCOPE_THREAD, now).unwrap();
    assert_eq!(
        own.iter().map(|d| d.id.as_str()).collect::<Vec<_>>(),
        [mine.id.as_str()]
    );
    let all = service::list_for_agent(&conn, THREAD, LIST_SCOPE_ALL, now).unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].thread_id, OTHER_THREAD, "sorted by next_due_at");
    assert_eq!(
        code(service::list_for_agent(&conn, THREAD, "workspace", now)),
        codes::SCHEDULE_ARGUMENT_INVALID
    );
}

#[test]
fn ui_list_hides_cancelled_unless_requested() {
    let (_dir, conn) = setup();
    let now = utc(NOW);
    let dto = create(&conn, THREAD, daily("09:00"), now);
    store::set_status(&conn, &dto.id, SCHEDULE_STATUS_CANCELLED, None, 0).unwrap();
    assert!(service::list(&conn, Some(THREAD), false, now)
        .unwrap()
        .is_empty());
    let all = service::list(&conn, Some(THREAD), true, now).unwrap();
    assert_eq!(all[0].status, SCHEDULE_STATUS_CANCELLED);
    assert!(all[0].next_runs.is_empty());
}
