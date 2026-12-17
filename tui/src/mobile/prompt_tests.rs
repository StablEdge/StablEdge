use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::*;

/// 卡片弹出的时刻（毫秒）。
const T0: i64 = 1_764_000_000_000;
/// 宿主按 60 秒等。
const HOST_WAIT_MS: i64 = 60_000;
/// 键盘已经安静够了的时刻。
const ARMED: i64 = T0 + QUIET_MS;

fn request(id: &str, via: &str) -> Value {
    json!({
        "request_id": id, "name": "phone a", "model": "iPhone16,1", "os": "iOS 18",
        "address": "192.0.2.20", "via": via, "expires_at": T0 + HOST_WAIT_MS,
    })
}

fn available() -> MobileState {
    let mut state = MobileState::default();
    state.apply(&json!({ "available": true, "enabled": true, "devices": [] }));
    state
}

fn opened(id: &str) -> MobileState {
    let mut state = available();
    assert!(state.open_prompt(&request(id, "lan"), T0));
    state
}

fn decided(step: Option<PromptStep>) -> Option<bool> {
    match step {
        Some(PromptStep::Decide { allow, .. }) => Some(allow),
        _ => None,
    }
}

#[test]
fn parse_reads_device_and_source_and_selects_reject() {
    let lan = PairPrompt::parse(&request("r1", "lan"), T0).expect("prompt");
    assert_eq!(lan.name, "phone a");
    assert_eq!(lan.address, "192.0.2.20");
    assert!(!lan.relay);
    assert!(!lan.allow_selected);
    assert_eq!(lan.remaining_secs(T0), 60);
    let relay = PairPrompt::parse(&request("r1", "relay"), T0).expect("prompt");
    assert!(relay.relay);
    assert!(PairPrompt::parse(&json!({ "name": "x" }), T0).is_none());
}

#[test]
fn countdown_rounds_up_like_the_gui() {
    let p = PairPrompt::parse(&request("r1", "lan"), T0).expect("prompt");
    assert_eq!(p.remaining_secs(T0 + 999), 60);
    assert_eq!(p.remaining_secs(T0 + 1_000), 59);
    assert_eq!(p.remaining_secs(T0 + HOST_WAIT_MS - 1), 1);
    assert_eq!(p.remaining_secs(T0 + HOST_WAIT_MS), 0);
    assert!(p.expired(T0 + HOST_WAIT_MS));
}

#[test]
fn enter_alone_rejects() {
    let mut state = opened("r1");
    assert_eq!(
        decided(state.prompt_key(KeyCode::Enter, ARMED)),
        Some(false)
    );
    assert!(state.prompt.is_none());
}

#[test]
fn allow_needs_y_or_select_then_enter() {
    let mut state = opened("r1");
    assert_eq!(
        decided(state.prompt_key(KeyCode::Char('Y'), ARMED)),
        Some(true)
    );

    let mut state = opened("r2");
    assert_eq!(
        state.prompt_key(KeyCode::Right, ARMED),
        Some(PromptStep::Swallowed)
    );
    assert!(state.prompt.as_ref().is_some_and(|p| p.allow_selected));
    assert_eq!(decided(state.prompt_key(KeyCode::Enter, ARMED)), Some(true));

    // 选过去又选回来：Enter 还是拒绝。
    let mut state = opened("r3");
    state.prompt_key(KeyCode::Left, ARMED);
    state.prompt_key(KeyCode::Tab, ARMED);
    assert_eq!(
        decided(state.prompt_key(KeyCode::Enter, ARMED)),
        Some(false)
    );
}

#[test]
fn other_keys_are_swallowed_and_do_not_decide() {
    let mut state = opened("r1");
    for code in [KeyCode::Char('a'), KeyCode::Char(' '), KeyCode::Backspace] {
        assert_eq!(state.prompt_key(code, ARMED), Some(PromptStep::Swallowed));
    }
    assert!(state.prompt.is_some());
}

#[test]
fn typing_through_the_popup_never_allows() {
    let mut state = opened("r1");
    // 卡片弹出时正在打字：每个键都离上一个不到 QUIET_MS，一直不认键（「y」也不算）。
    let mut now = T0;
    for code in "say yes".chars().map(KeyCode::Char) {
        now += QUIET_MS / 2;
        assert_eq!(state.prompt_key(code, now), Some(PromptStep::Swallowed));
    }
    assert!(state.prompt.as_ref().is_some_and(|p| !p.allow_selected));
    // 停下来够久之后才认键。
    now += QUIET_MS;
    assert_eq!(
        decided(state.prompt_key(KeyCode::Char('n'), now)),
        Some(false)
    );
}

#[test]
fn decision_counts_only_once() {
    let mut state = opened("r1");
    assert_eq!(
        decided(state.prompt_key(KeyCode::Char('y'), ARMED)),
        Some(true)
    );
    // 卡片已取走：后面的键不再是决定，照常往下走。
    assert_eq!(state.prompt_key(KeyCode::Char('n'), ARMED), None);
    assert_eq!(state.prompt_key(KeyCode::Enter, ARMED), None);
    // 宿主随后发来的了结事件也不再弹「已在另一处处理」。
    let resolved = json!({ "request_id": "r1", "outcome": "accepted", "device_id": "dev_x" });
    assert_eq!(state.resolve_prompt(&resolved), Resolved::Ignore);
}

#[test]
fn timeout_closes_as_rejected_and_late_keys_do_not_allow() {
    let deadline = T0 + HOST_WAIT_MS;
    let mut state = opened("r1");
    assert!(!state.expire_prompt(deadline - 1));
    assert!(state.expire_prompt(deadline));
    assert!(state.prompt.is_none());

    // 还没来得及收卡就按了 Y：按过期处理，不送「允许」。
    let mut state = opened("r2");
    assert_eq!(
        state.prompt_key(KeyCode::Char('y'), deadline),
        Some(PromptStep::Expired)
    );
    assert!(state.prompt.is_none());

    // 宿主先报超时：同样收卡。
    let mut state = opened("r3");
    let timeout = json!({ "request_id": "r3", "outcome": "timeout", "device_id": null });
    assert_eq!(state.resolve_prompt(&timeout), Resolved::TimedOut);
    assert!(state.prompt.is_none());
}

#[test]
fn answered_elsewhere_closes_only_the_matching_card() {
    let mut state = opened("r1");
    let other = json!({ "request_id": "r0", "outcome": "accepted" });
    assert_eq!(state.resolve_prompt(&other), Resolved::Ignore);
    assert!(state.prompt.is_some());
    for outcome in ["accepted", "rejected", "failed"] {
        let mut state = opened("r1");
        let gui = json!({ "request_id": "r1", "outcome": outcome });
        assert_eq!(state.resolve_prompt(&gui), Resolved::Elsewhere);
        assert!(state.prompt.is_none());
    }
}

#[test]
fn no_card_when_switch_is_off() {
    let mut state = MobileState::default();
    state.apply(&json!({ "available": false }));
    assert!(!state.open_prompt(&request("r1", "lan"), T0));
    assert!(state.prompt.is_none());
    assert_eq!(state.prompt_key(KeyCode::Char('y'), ARMED), None);

    // 卡片开着时生产开关被关：一起收起。
    let mut state = opened("r2");
    state.apply(&json!({ "available": false }));
    assert!(state.prompt.is_none());
}

#[test]
fn newer_request_replaces_the_card() {
    let mut state = opened("r1");
    assert!(state.open_prompt(&request("r2", "relay"), T0));
    let prompt = state.prompt.as_ref().expect("prompt");
    assert_eq!(prompt.request_id, "r2");
    assert!(prompt.relay);
}
