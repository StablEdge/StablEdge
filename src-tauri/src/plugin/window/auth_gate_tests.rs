//! 登录闸门的纯判定。闸门与随启动记录都是进程级单例，这里不动它们，免得并行用例互相干扰。

use super::*;

#[test]
fn signed_in_needs_identity_session_and_no_forced_password_change() {
    assert!(signed_in_from(true, true, false));
}

#[test]
fn no_saved_identity_is_signed_out() {
    assert!(!signed_in_from(false, true, false));
}

#[test]
fn no_host_session_is_signed_out() {
    assert!(!signed_in_from(true, false, false));
}

#[test]
fn forced_password_change_counts_as_signed_out() {
    assert!(!signed_in_from(true, true, true));
}

#[test]
fn gate_starts_closed_and_opens_with_a_current_ticket() {
    let mut gate = GateState::default();
    assert!(!gate.open);
    let ticket = gate.epoch;
    assert!(gate.open_with(ticket));
    assert!(gate.open);
}

#[test]
fn closing_reports_whether_the_gate_was_open() {
    let mut gate = GateState::default();
    assert!(!gate.close());
    let ticket = gate.epoch;
    assert!(gate.open_with(ticket));
    assert!(gate.close());
    assert!(!gate.open);
}

#[test]
fn a_ticket_taken_before_a_close_cannot_reopen_the_gate() {
    let mut gate = GateState::default();
    let stale = gate.epoch;
    gate.close();
    assert!(!gate.open_with(stale));
    assert!(!gate.open);
    let fresh = gate.epoch;
    assert!(gate.open_with(fresh));
}
