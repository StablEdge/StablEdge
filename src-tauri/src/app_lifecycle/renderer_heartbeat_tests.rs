use std::time::{Duration, Instant};

use super::*;

fn sample(visible: bool) -> RendererHeartbeat {
    RendererHeartbeat {
        heap_used_mb: Some(300),
        heap_limit_mb: Some(4096),
        dom_nodes: 900,
        long_task_ms: 120,
        long_task_max_ms: 80,
        interval_ms: 30_000,
        long_task_top: None,
        visible,
        streams: vec![RendererStreamRate {
            thread_id: "thread-a".into(),
            events: 42,
        }],
    }
}

/// 按 TICK 步进检查到 `until`（避免触发「宿主挂起」判定），返回期间所有卡死报告。
fn tick_until(monitor: &mut HeartbeatMonitor, from: Instant, until: Duration) -> Vec<StallReport> {
    let mut reports = Vec::new();
    let mut elapsed = Duration::ZERO;
    while elapsed <= until {
        reports.extend(monitor.tick(from + elapsed));
        elapsed += TICK;
    }
    reports
}

/// 同 [`tick_until`]，另外收集「第一次心跳没来」的报告（每步先 tick 再查，与检查线程一致）。
fn watch_until(
    monitor: &mut HeartbeatMonitor,
    from: Instant,
    until: Duration,
) -> (Vec<StallReport>, Vec<FirstBeatMissing>) {
    let mut stalls = Vec::new();
    let mut missing = Vec::new();
    let mut elapsed = Duration::ZERO;
    while elapsed <= until {
        let now = from + elapsed;
        stalls.extend(monitor.tick(now));
        missing.extend(monitor.overdue_first_beats(now));
        elapsed += TICK;
    }
    (stalls, missing)
}

fn first_beat_until(
    monitor: &mut HeartbeatMonitor,
    from: Instant,
    until: Duration,
) -> Vec<FirstBeatMissing> {
    watch_until(monitor, from, until).1
}

#[test]
fn first_beat_deadline_is_pinned_and_looser_than_stall() {
    assert_eq!(FIRST_BEAT_DEADLINE, Duration::from_secs(180));
    assert!(FIRST_BEAT_DEADLINE > STALL_AFTER);
    assert_eq!(FIRST_BEAT_MISSING, "no first heartbeat");
}

#[test]
fn page_without_any_heartbeat_reports_once_after_deadline() {
    let mut monitor = HeartbeatMonitor::default();
    let t0 = Instant::now();
    monitor.page_started("main", t0);
    assert!(first_beat_until(&mut monitor, t0, FIRST_BEAT_DEADLINE).is_empty());
    let missing = first_beat_until(&mut monitor, t0, FIRST_BEAT_DEADLINE + TICK * 4);
    assert_eq!(missing.len(), 1, "只报一次");
    assert_eq!(missing[0].label, "main");
    assert!(missing[0].waited > FIRST_BEAT_DEADLINE);
    assert!(missing[0].detail().starts_with("main no first heartbeat "));
    // 常规卡死判定不会因为没心跳的页面再报一次。
    assert!(tick_until(&mut monitor, t0, FIRST_BEAT_DEADLINE + TICK * 6).is_empty());
}

#[test]
fn first_beat_in_time_hands_over_to_regular_stall_detection() {
    let mut monitor = HeartbeatMonitor::default();
    let t0 = Instant::now();
    monitor.page_started("main", t0);
    let first = t0 + Duration::from_secs(20);
    assert_eq!(monitor.beat("main", sample(true), first), BeatOutcome::Log);
    // 之后再没心跳：按常规卡死报一次，不再报「第一次心跳没来」。
    let (stalls, missing) = watch_until(&mut monitor, t0, FIRST_BEAT_DEADLINE + TICK * 4);
    assert!(missing.is_empty());
    assert_eq!(stalls.len(), 1);
    assert_eq!(stalls[0].label, "main");
}

#[test]
fn reload_restarts_the_first_beat_wait() {
    let mut monitor = HeartbeatMonitor::default();
    let t0 = Instant::now();
    monitor.page_started("main", t0);
    monitor.beat("main", sample(true), t0 + TICK);
    // 重载后旧页面的心跳作废，重新等新页面的第一次心跳。
    let reload = t0 + TICK * 2;
    monitor.page_started("main", reload);
    let missing = first_beat_until(&mut monitor, reload, FIRST_BEAT_DEADLINE + TICK * 2);
    assert_eq!(missing.len(), 1);
}

#[test]
fn destroyed_window_is_not_waited_for() {
    let mut monitor = HeartbeatMonitor::default();
    let t0 = Instant::now();
    monitor.page_started("workspace-2", t0);
    monitor.forget("workspace-2");
    assert!(first_beat_until(&mut monitor, t0, FIRST_BEAT_DEADLINE + TICK * 2).is_empty());
}

#[test]
fn host_suspend_restarts_the_first_beat_wait() {
    let mut monitor = HeartbeatMonitor::default();
    let t0 = Instant::now();
    monitor.page_started("main", t0);
    assert!(monitor.tick(t0 + TICK).is_empty());
    // 系统睡了 10 分钟：醒来那一拍只重置计时，不报。
    let woke = t0 + TICK + Duration::from_secs(600);
    monitor.tick(woke);
    assert!(monitor.overdue_first_beats(woke).is_empty());
    assert!(first_beat_until(&mut monitor, woke, FIRST_BEAT_DEADLINE).is_empty());
    let missing = first_beat_until(&mut monitor, woke, FIRST_BEAT_DEADLINE + TICK * 2);
    assert_eq!(missing.len(), 1);
}

#[test]
fn no_stall_while_beats_keep_coming() {
    let mut monitor = HeartbeatMonitor::default();
    let t0 = Instant::now();
    let mut at = Duration::ZERO;
    while at < Duration::from_secs(600) {
        monitor.beat("main", sample(true), t0 + at);
        assert!(monitor.tick(t0 + at + TICK).is_empty());
        assert!(monitor.tick(t0 + at + TICK * 2).is_empty());
        at += HEARTBEAT_EXPECTED_INTERVAL;
    }
}

#[test]
fn visible_window_silent_past_threshold_reports_once_then_recovers() {
    let mut monitor = HeartbeatMonitor::default();
    let t0 = Instant::now();
    assert_eq!(monitor.beat("main", sample(true), t0), BeatOutcome::Log);
    let reports = tick_until(&mut monitor, t0, STALL_AFTER + TICK * 4);
    assert_eq!(reports.len(), 1, "只报一次");
    assert_eq!(reports[0].label, "main");
    assert!(reports[0].silent_for > STALL_AFTER);
    assert!(reports[0].detail().starts_with("main silent "));
    assert!(reports[0].detail().contains("thread-a:42"));

    let back = t0 + STALL_AFTER + TICK * 5;
    match monitor.beat("main", sample(true), back) {
        BeatOutcome::Recovered(silent) => assert!(silent > STALL_AFTER),
        other => panic!("expected recovered, got {other:?}"),
    }
    // 恢复后重新计时，再卡住还能再报
    let again = tick_until(&mut monitor, back, STALL_AFTER + TICK * 2);
    assert_eq!(again.len(), 1);
}

#[test]
fn hidden_window_uses_longer_threshold() {
    let mut monitor = HeartbeatMonitor::default();
    let t0 = Instant::now();
    monitor.beat("main", sample(false), t0);
    assert!(tick_until(&mut monitor, t0, STALL_AFTER + TICK * 2).is_empty());
    let reports = tick_until(&mut monitor, t0, HIDDEN_STALL_AFTER + TICK * 2);
    assert_eq!(reports.len(), 1);
}

#[test]
fn host_suspend_resets_timers_instead_of_reporting() {
    let mut monitor = HeartbeatMonitor::default();
    let t0 = Instant::now();
    monitor.beat("main", sample(true), t0);
    assert!(monitor.tick(t0 + TICK).is_empty());
    // 系统睡了 10 分钟：检查线程本身也停了
    let woke = t0 + TICK + Duration::from_secs(600);
    assert!(monitor.tick(woke).is_empty());
    // 醒来后从头计时
    assert!(monitor.tick(woke + TICK).is_empty());
    let reports = tick_until(&mut monitor, woke, STALL_AFTER + TICK * 2);
    assert_eq!(reports.len(), 1);
}

#[test]
fn forgotten_window_is_not_reported() {
    let mut monitor = HeartbeatMonitor::default();
    let t0 = Instant::now();
    monitor.beat("main", sample(true), t0);
    monitor.beat("workspace-2", sample(true), t0);
    monitor.forget("workspace-2");
    let reports = tick_until(&mut monitor, t0, STALL_AFTER + TICK * 2);
    assert_eq!(
        reports.iter().map(|r| r.label.as_str()).collect::<Vec<_>>(),
        vec!["main"]
    );
}

#[test]
fn routine_beats_log_every_n_and_notable_beats_always() {
    let mut monitor = HeartbeatMonitor::default();
    let t0 = Instant::now();
    assert_eq!(monitor.beat("main", sample(true), t0), BeatOutcome::Log);
    let mut logged = 0;
    for i in 1..=LOG_EVERY_N_BEATS {
        let at = t0 + HEARTBEAT_EXPECTED_INTERVAL * i as u32;
        if monitor.beat("main", sample(true), at) == BeatOutcome::Log {
            logged += 1;
        }
    }
    assert_eq!(logged, 1);

    let mut heavy = sample(true);
    heavy.long_task_ms = NOTABLE_LONG_TASK_MS;
    let at = t0 + HEARTBEAT_EXPECTED_INTERVAL * 20;
    match monitor.beat("main", heavy, at) {
        BeatOutcome::Notable {
            previous: Some(prev),
        } => {
            assert!(prev.starts_with("heap=300/4096MB"), "{prev}");
        }
        other => panic!("expected notable with previous, got {other:?}"),
    }
}

#[test]
fn stall_report_carries_recent_samples_oldest_first() {
    let mut monitor = HeartbeatMonitor::default();
    let t0 = Instant::now();
    let mut last_at = t0;
    for i in 0..(RECENT_SAMPLES as u32 + 3) {
        let mut s = sample(true);
        s.heap_used_mb = Some(100 + i);
        last_at = t0 + HEARTBEAT_EXPECTED_INTERVAL * i;
        monitor.beat("main", s, last_at);
        monitor.tick(last_at);
    }
    let reports = tick_until(&mut monitor, last_at, STALL_AFTER + TICK * 2);
    assert_eq!(reports.len(), 1);
    let recent = &reports[0].recent;
    assert_eq!(recent.len(), RECENT_SAMPLES);
    assert!(recent[0].starts_with("heap=103/"), "{}", recent[0]);
    assert!(recent[RECENT_SAMPLES - 1].starts_with("heap=108/"));
}

#[test]
fn long_task_top_is_truncated_and_shown_in_summary() {
    let mut s = sample(true);
    s.long_task_top = Some(format!("24010ms script=23900ms {}", "y".repeat(400)));
    let mut monitor = HeartbeatMonitor::default();
    let t0 = Instant::now();
    monitor.beat("main", s, t0);
    let reports = tick_until(&mut monitor, t0, STALL_AFTER + TICK * 2);
    let top = reports[0].last.long_task_top.as_deref().expect("top kept");
    assert!(top.chars().count() <= MAX_TOP_CHARS + 3, "{top}");
    assert!(reports[0]
        .last
        .summary()
        .contains(" top=[24010ms script=23900ms"));
}

#[test]
fn sample_is_truncated() {
    let mut big = sample(true);
    big.streams = (0..20)
        .map(|i| RendererStreamRate {
            thread_id: format!("{i}-{}", "x".repeat(200)),
            events: i,
        })
        .collect();
    let mut monitor = HeartbeatMonitor::default();
    let t0 = Instant::now();
    monitor.beat("main", big, t0);
    let reports = tick_until(&mut monitor, t0, STALL_AFTER + TICK * 2);
    let last = &reports[0].last;
    assert_eq!(last.streams.len(), MAX_STREAMS);
    assert!(last
        .streams
        .iter()
        .all(|s| s.thread_id.chars().count() <= 64));
}

#[test]
fn summary_formats_missing_heap() {
    let mut s = sample(false);
    s.heap_used_mb = None;
    s.streams.clear();
    let line = s.summary();
    assert!(line.starts_with("heap=? dom=900"), "{line}");
    assert!(line.contains("hidden streams=-"), "{line}");
}
