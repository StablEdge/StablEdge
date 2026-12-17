//! 流槽判活分档回归（Q-286-3）：确定信号优先于时间判据，活着的流不误判。

use std::sync::Arc;

use super::*;
use crate::state::ActiveStreamStatus;

const GENERATION: u64 = 18765;
const POLICY: ReclaimPolicy = ReclaimPolicy {
    terminal_grace_ms: 10_000,
    silence_limit_ms: 90_000,
};

fn current() -> SidecarIdentity {
    SidecarIdentity {
        generation: GENERATION,
    }
}

/// 返回槽和它的 abort 接收端；接收端活着代表旧任务还在。
fn slot_with(
    liveness: StreamLiveness,
) -> (
    StreamAbortSlot,
    tokio::sync::watch::Receiver<bool>,
    tokio::sync::watch::Sender<bool>,
) {
    let (tx, rx) = tokio::sync::watch::channel(false);
    let (completion_tx, completion_rx) = tokio::sync::watch::channel(false);
    let slot = StreamAbortSlot {
        session_id: 1,
        tx,
        completion_rx,
        generation: GENERATION,
        thread_id: "thread-1".to_string(),
        stream_id: "stream-old".to_string(),
        assistant_turn_id: "turn-old".to_string(),
        status: ActiveStreamStatus::Streaming,
        liveness: Arc::new(liveness),
    };
    (slot, rx, completion_tx)
}

fn snapshot(elapsed_ms: u64, last_frame_ms: u64, terminal_ms: Option<u64>) -> LivenessSnapshot {
    LivenessSnapshot {
        elapsed_ms,
        last_frame_ms,
        terminal_ms,
    }
}

#[test]
fn fresh_stream_without_terminal_is_alive() {
    let (slot, _rx, _done) = slot_with(StreamLiveness::default());
    assert_eq!(classify_busy(&slot, current(), POLICY), BusyVerdict::Alive);
}

#[test]
fn dropped_abort_receiver_means_task_gone() {
    let (slot, rx, _done) = slot_with(StreamLiveness::default());
    drop(rx);
    assert_eq!(
        classify_busy(&slot, current(), POLICY),
        BusyVerdict::Dead(ReclaimReason::TaskGone)
    );
}

#[test]
fn finished_but_unreleased_slot_is_dead() {
    let (slot, _rx, done) = slot_with(StreamLiveness::default());
    done.send(true).unwrap();
    assert_eq!(
        classify_busy(&slot, current(), POLICY),
        BusyVerdict::Dead(ReclaimReason::FinishedNotReleased)
    );
}

#[test]
fn replaced_sidecar_generation_is_dead() {
    let (slot, _rx, _done) = slot_with(StreamLiveness::default());
    let older = SidecarIdentity {
        generation: GENERATION - 1,
    };
    let newer = SidecarIdentity {
        generation: GENERATION + 1,
    };
    for identity in [older, newer] {
        assert_eq!(
            classify_busy(&slot, identity, POLICY),
            BusyVerdict::Dead(ReclaimReason::SidecarReplaced)
        );
    }
}

#[test]
fn dead_signals_win_over_fresh_liveness() {
    let (slot, rx, _done) = slot_with(StreamLiveness::default());
    slot.liveness.note_frame();
    drop(rx);
    assert!(matches!(
        classify_busy(&slot, current(), POLICY),
        BusyVerdict::Dead(_)
    ));
}

#[test]
fn terminal_forwarded_past_grace_is_stale() {
    let verdict = classify_snapshot(snapshot(20_000, 9_000, Some(9_000)), POLICY);
    assert_eq!(
        verdict,
        BusyVerdict::Stale(ReclaimReason::TerminalGraceExpired)
    );
}

#[test]
fn terminal_forwarded_within_grace_is_alive() {
    let verdict = classify_snapshot(snapshot(15_000, 9_000, Some(9_000)), POLICY);
    assert_eq!(verdict, BusyVerdict::Alive);
}

#[test]
fn silence_past_limit_is_stale_and_heartbeat_keeps_it_alive() {
    let silent = classify_snapshot(snapshot(100_000, 5_000, None), POLICY);
    assert_eq!(
        silent,
        BusyVerdict::Stale(ReclaimReason::SilenceLimitExceeded)
    );
    let heartbeat = classify_snapshot(snapshot(100_000, 95_000, None), POLICY);
    assert_eq!(heartbeat, BusyVerdict::Alive);
}

#[test]
fn aged_slot_marks_feed_the_time_rules() {
    let (terminal_slot, _rx, _done) = slot_with(StreamLiveness::aged_for_tests(20_000, true));
    assert_eq!(
        classify_busy(&terminal_slot, current(), POLICY),
        BusyVerdict::Stale(ReclaimReason::TerminalGraceExpired)
    );
    let (silent_slot, _rx2, _done2) = slot_with(StreamLiveness::aged_for_tests(100_000, false));
    assert_eq!(
        classify_busy(&silent_slot, current(), POLICY),
        BusyVerdict::Stale(ReclaimReason::SilenceLimitExceeded)
    );
}

#[test]
fn note_frame_and_terminal_update_snapshot() {
    let liveness = StreamLiveness::default();
    assert_eq!(liveness.snapshot().terminal_ms, None);
    liveness.note_frame();
    liveness.note_terminal();
    let snap = liveness.snapshot();
    assert!(snap.terminal_ms.is_some());
    assert_eq!(snap.terminal_ms, Some(snap.last_frame_ms));
}
