use super::*;

#[test]
fn unanswered_request_exits_on_timeout() {
    let mut gate = TrayExitGate::new();
    let id = gate.begin();
    assert!(gate.timed_out(id));
    // 只退出一次。
    assert!(!gate.timed_out(id));
}

#[test]
fn exit_response_exits_and_stops_the_timer() {
    let mut gate = TrayExitGate::new();
    let id = gate.begin();
    assert_eq!(gate.respond(id, TrayExitResponse::Exit), GateOutcome::Exit);
    assert!(!gate.timed_out(id));
}

#[test]
fn waiting_stops_the_timer_and_reveals_main_window() {
    let mut gate = TrayExitGate::new();
    let id = gate.begin();
    assert_eq!(
        gate.respond(id, TrayExitResponse::Waiting),
        GateOutcome::RevealMain
    );
    assert!(!gate.timed_out(id));
}

#[test]
fn cancel_after_waiting_does_not_exit() {
    let mut gate = TrayExitGate::new();
    let id = gate.begin();
    gate.respond(id, TrayExitResponse::Waiting);
    assert_eq!(
        gate.respond(id, TrayExitResponse::Cancel),
        GateOutcome::Nothing
    );
    assert!(!gate.timed_out(id));
}

#[test]
fn stale_waiting_or_cancel_does_not_touch_the_newer_request() {
    let mut gate = TrayExitGate::new();
    let old = gate.begin();
    let new = gate.begin();
    assert_ne!(old, new);
    assert_eq!(
        gate.respond(old, TrayExitResponse::Waiting),
        GateOutcome::Nothing
    );
    assert_eq!(
        gate.respond(old, TrayExitResponse::Cancel),
        GateOutcome::Nothing
    );
    // 新请求仍在计时，没有回话照样超时退出。
    assert!(gate.timed_out(new));
}

#[test]
fn clicking_exit_again_while_waiting_restarts_the_timer() {
    let mut gate = TrayExitGate::new();
    let first = gate.begin();
    gate.respond(first, TrayExitResponse::Waiting);
    let second = gate.begin();
    assert!(!gate.timed_out(first));
    assert!(gate.timed_out(second));
}

#[test]
fn user_choice_from_an_older_dialog_still_exits() {
    let mut gate = TrayExitGate::new();
    let first = gate.begin();
    gate.respond(first, TrayExitResponse::Waiting);
    let second = gate.begin();
    gate.respond(second, TrayExitResponse::Waiting);
    assert_eq!(
        gate.respond(first, TrayExitResponse::Exit),
        GateOutcome::Exit
    );
}
