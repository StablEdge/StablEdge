use std::time::{Duration, Instant};

use super::*;

#[test]
fn same_thread_is_skipped_while_in_flight() {
    let mut gate = Gate::default();
    let now = Instant::now();
    assert_eq!(gate.judge("t1", true, now), Verdict::Go);
    assert_eq!(gate.judge("t1", true, now), Verdict::Skip);
    // 别的对话不受影响。
    assert_eq!(gate.judge("t2", true, now), Verdict::Go);
    gate.in_flight.remove("t1");
    assert_eq!(gate.judge("t1", true, now), Verdict::Go);
}

#[test]
fn chain_limit_is_reported_once_then_skipped() {
    let mut gate = Gate::default();
    let now = Instant::now();
    gate.chain.insert("t1".into(), MAX_CHAINED_TURNS);
    assert_eq!(gate.judge("t1", true, now), Verdict::ChainLimit);
    assert_eq!(gate.judge("t1", true, now), Verdict::Skip);
    assert_eq!(gate.judge("t1", true, now), Verdict::Skip);
    // 不计轮链的（定时轮）照常放行。
    assert_eq!(gate.judge("t1", false, now), Verdict::Go);
}

#[test]
fn below_chain_limit_goes() {
    let mut gate = Gate::default();
    gate.chain.insert("t1".into(), MAX_CHAINED_TURNS - 1);
    assert_eq!(gate.judge("t1", true, Instant::now()), Verdict::Go);
}

#[test]
fn reset_clears_chain_report_and_cooldown() {
    let mut gate = Gate::default();
    let now = Instant::now();
    gate.chain.insert("t1".into(), MAX_CHAINED_TURNS);
    assert_eq!(gate.judge("t1", true, now), Verdict::ChainLimit);
    gate.cooldown
        .insert("t1".into(), now + Duration::from_secs(60));
    gate.reset("t1");
    assert!(gate.chain.is_empty());
    assert!(gate.chain_reported.is_empty());
    assert_eq!(gate.judge("t1", true, now), Verdict::Go);
}

#[test]
fn cooldown_skips_until_it_expires() {
    let mut gate = Gate::default();
    let now = Instant::now();
    gate.cooldown.insert("t1".into(), now + FAILURE_COOLDOWN);
    assert_eq!(gate.judge("t1", true, now), Verdict::Skip);
    let later = now + FAILURE_COOLDOWN + Duration::from_secs(1);
    assert_eq!(gate.judge("t1", true, later), Verdict::Go);
    assert!(gate.cooldown.is_empty());
}
