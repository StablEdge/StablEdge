use super::*;

fn all(_: &str) -> bool {
    true
}

fn fired(poll: Poll) -> Batch {
    match poll {
        Poll::Fire(batch) => batch,
        other => panic!("expected a fire, got {other:?}"),
    }
}

#[test]
fn a_change_fires_after_the_settle_time() {
    let mut gate = Gate::default();
    assert!(gate.note(0, "w1", SourceKind::Window));
    assert_eq!(gate.poll(SETTLE_MS - 1, all), Poll::Idle);
    let batch = fired(gate.poll(SETTLE_MS, all));
    assert!(batch.watch_ids.contains("w1"));
    assert_eq!(gate.turns_this_hour(SETTLE_MS), 1);
}

#[test]
fn constant_changes_fire_at_the_max_batch_time() {
    let mut gate = Gate::default();
    let mut now = 0;
    while now < MAX_BATCH_MS {
        gate.note(now, "w1", SourceKind::Window);
        assert_eq!(gate.poll(now, all), Poll::Idle);
        now += 1000;
    }
    fired(gate.poll(MAX_BATCH_MS, all));
}

#[test]
fn turns_are_at_least_the_min_gap_apart() {
    let mut gate = Gate::default();
    gate.note(0, "w1", SourceKind::Window);
    fired(gate.poll(SETTLE_MS, all));
    gate.finish(SETTLE_MS + 100, false, None);
    gate.note(SETTLE_MS + 200, "w1", SourceKind::Window);
    let earliest = SETTLE_MS + MIN_TURN_GAP_MS;
    assert_eq!(gate.poll(earliest - 1, all), Poll::Idle);
    fired(gate.poll(earliest, all));
}

#[test]
fn a_busy_thread_holds_the_batch_until_it_is_idle() {
    let mut gate = Gate::default();
    gate.note(0, "w1", SourceKind::Window);
    gate.set_busy(100, true);
    assert_eq!(gate.poll(SETTLE_MS, all), Poll::Idle);
    // 还忙着：一直不发。
    assert_eq!(gate.poll(SETTLE_MS * 4, all), Poll::Idle);
    gate.set_busy(20_000, false);
    fired(gate.poll(20_000, all));
}

#[test]
fn display_and_terminal_changes_during_and_right_after_a_reply_are_ignored() {
    let mut gate = Gate::default();
    gate.set_busy(0, true);
    assert!(!gate.note(10, "d", SourceKind::Display));
    assert!(!gate.note(10, "t", SourceKind::Terminal));
    // 窗口目标不受影响。
    assert!(gate.note(10, "w", SourceKind::Window));
    gate.set_busy(1000, false);
    assert!(!gate.note(1000 + OWN_UI_QUIET_MS - 1, "d", SourceKind::Display));
    assert!(gate.note(1000 + OWN_UI_QUIET_MS, "d", SourceKind::Display));
}

#[test]
fn changes_while_firing_are_ignored_and_a_sent_turn_starts_the_quiet_window() {
    let mut gate = Gate::default();
    gate.note(0, "w", SourceKind::Window);
    fired(gate.poll(SETTLE_MS, all));
    assert!(!gate.note(SETTLE_MS + 1, "d", SourceKind::Display));
    gate.finish(50_000, true, None);
    assert!(!gate.note(50_000 + OWN_UI_QUIET_MS - 1, "d", SourceKind::Display));
    assert!(gate.note(50_000 + OWN_UI_QUIET_MS, "d", SourceKind::Display));
}

#[test]
fn a_raced_batch_is_put_back_and_waits() {
    let mut gate = Gate::default();
    gate.note(0, "w1", SourceKind::Window);
    let batch = fired(gate.poll(SETTLE_MS, all));
    gate.set_busy(SETTLE_MS + 10, true);
    gate.finish(SETTLE_MS + 20, false, Some(batch));
    assert_eq!(gate.poll(60_000, all), Poll::Idle);
    gate.set_busy(60_000, false);
    let again = fired(gate.poll(60_000, all));
    assert!(again.watch_ids.contains("w1"));
}

#[test]
fn lost_targets_are_dropped_from_the_batch() {
    let mut gate = Gate::default();
    gate.note(0, "gone", SourceKind::Window);
    assert_eq!(gate.poll(SETTLE_MS, |id| id != "gone"), Poll::Idle);
    assert_eq!(gate.turns_this_hour(SETTLE_MS), 0);
    gate.note(SETTLE_MS, "gone", SourceKind::Window);
    gate.note(SETTLE_MS, "live", SourceKind::Window);
    let batch = fired(gate.poll(SETTLE_MS * 2, |id| id != "gone"));
    assert_eq!(batch.watch_ids.len(), 1);
}

#[test]
fn the_hour_limit_rate_limits_and_expires() {
    let mut gate = Gate::default();
    let mut now = 0;
    for _ in 0..HOUR_LIMIT {
        gate.note(now, "w", SourceKind::Window);
        now += MIN_TURN_GAP_MS;
        fired(gate.poll(now, all));
        gate.finish(now, false, None);
    }
    assert_eq!(gate.turns_this_hour(now), HOUR_LIMIT);
    gate.note(now, "w", SourceKind::Window);
    now += MIN_TURN_GAP_MS;
    let until = match gate.poll(now, all) {
        Poll::RateLimited { until_ms } => until_ms,
        other => panic!("expected rate limit, got {other:?}"),
    };
    assert_eq!(until, MIN_TURN_GAP_MS + HOUR_MS);
    assert_eq!(gate.rate_limited_until(), Some(until));
    assert!(!gate.expire_rate_limit(until - 1));
    assert!(gate.expire_rate_limit(until));
    assert_eq!(gate.rate_limited_until(), None);
    // 最早那一轮出了一小时窗口，额度回来一格。
    gate.note(until, "w", SourceKind::Window);
    fired(gate.poll(until + SETTLE_MS, all));
}
