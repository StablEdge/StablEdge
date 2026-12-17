use super::*;

fn run(status: &str, unread: bool) -> ThreadScheduleRunChangedPayload {
    ThreadScheduleRunChangedPayload {
        run_id: "run-1".into(),
        schedule_id: "sch-1".into(),
        source_thread_id: "src".into(),
        exec_thread_id: None,
        status: status.into(),
        delayed: false,
        unread,
    }
}

#[test]
fn only_unread_terminal_runs_notify() {
    for status in NOTIFY_STATUSES {
        assert!(should_notify(&run(status, true)), "{status}");
        assert!(!should_notify(&run(status, false)), "{status}");
    }
    for status in ["queued", "claimed", "running", "cancelled"] {
        assert!(!should_notify(&run(status, true)), "{status}");
    }
}

#[test]
fn schedule_done_carries_note_and_dedupe_key() {
    let note = RunNote {
        title: Some("日报".into()),
        stream_id: Some("s-1".into()),
        summary: Some(String::new()),
        reasons: vec!["shell".into(), "network".into()],
    };
    let mut exec = run("needs_attention", true);
    exec.exec_thread_id = Some("exec".into());
    let event = schedule_done(&exec, note);
    assert_eq!(event.kind, AttentionKind::ScheduleDone);
    assert_eq!(event.thread_id, "exec");
    assert_eq!(event.stream_id, "s-1");
    assert_eq!(event.dedupe_key, "thread-schedule-run:run-1");
    assert_eq!(
        event
            .body_params
            .get(PARAM_SCHEDULE_NAME)
            .map(String::as_str),
        Some("日报")
    );
    // 空摘要不带。
    assert!(!event.body_params.contains_key(PARAM_SUMMARY));
    assert_eq!(
        event.body_params.get(PARAM_REASON).map(String::as_str),
        Some("shell,network")
    );
}

#[test]
fn skipped_run_without_note_goes_to_source_thread() {
    let event = schedule_done(&run("skipped", true), RunNote::default());
    assert_eq!(event.thread_id, "src");
    assert!(event.stream_id.is_empty());
    assert_eq!(
        event
            .body_params
            .get(PARAM_SCHEDULE_STATUS)
            .map(String::as_str),
        Some("skipped")
    );
}

#[test]
fn host_notifies_when_claiming_or_window_hands_over() {
    assert!(host_notifies(true, false), "terminal host claims");
    assert!(host_notifies(false, true), "window on host projection");
    assert!(
        !host_notifies(false, false),
        "window projection (ts): frontend notifies"
    );
}

/// 宿主模式下窗口发起的一个定时轮只推一条：流结束不发轮次完成 / 失败（超时中止也一样），
/// 结算时发一条 `ScheduleDone`，流 id 来自开跑时的标记。
#[test]
fn window_scheduled_run_notifies_once_in_host_mode() {
    scheduled_turn_started("run-w", "s-w");
    // `host::attention` 收到这条流的 `done` / `error` 帧时就查这个标记，查到就不发。
    assert!(crate::host::attention_schedule::take_scheduled("s-w"));
    assert!(!crate::host::attention_schedule::take_scheduled("s-w"));
    let mut failed = run("failed", true);
    failed.run_id = "run-w".into();
    assert!(should_notify(&failed) && host_notifies(false, true));
    let event = schedule_done(&failed, take_note("run-w"));
    assert_eq!(event.kind, AttentionKind::ScheduleDone);
    assert_eq!(event.stream_id, "s-w");
    assert_eq!(event.dedupe_key, "thread-schedule-run:run-w");
    assert_eq!(take_note("run-w"), RunNote::default(), "noted once");
}

#[test]
fn notes_are_taken_once() {
    note_run("run-notes", |note| note.title = Some("t".into()));
    note_run("run-notes", |note| note.summary = Some("s".into()));
    let note = take_note("run-notes");
    assert_eq!(note.title.as_deref(), Some("t"));
    assert_eq!(note.summary.as_deref(), Some("s"));
    assert_eq!(take_note("run-notes"), RunNote::default());
}
