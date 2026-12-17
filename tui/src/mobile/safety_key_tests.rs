//! 安全公钥确认卡：收到请求弹卡、了结收卡、多张排队一次一张、只认 Y / N / Esc、decide 的结果怎么收场。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::*;
use crate::mobile::MobileCaps;

/// 第一张卡弹出的时刻（毫秒）。
const T0: i64 = 1_764_000_000_000;
const WAIT_MS: i64 = 60_000;
const ARMED: i64 = T0 + QUIET_MS;
const FINGERPRINT: &str = "D12F B2A6 953F 71CA 0B5E 44C1 9A7D 2E60";

fn request(id: &str, expires_at: i64) -> Value {
    json!({
        "request_id": id, "device_id": format!("dev-{id}"), "device_name": "Pixel",
        "model": "P8", "fingerprint": FINGERPRINT, "expires_at": expires_at,
    })
}

fn ready(safety_key: bool) -> MobileState {
    let mut state = MobileState {
        caps: MobileCaps {
            safety_key,
            ..MobileCaps::default()
        },
        ..MobileState::default()
    };
    state.apply(&json!({"available": true, "enabled": true, "devices": []}));
    state
}

fn front_id(state: &MobileState) -> Option<&str> {
    state.safety_key().map(|p| p.request_id.as_str())
}

#[test]
fn no_card_without_capability_or_gate() {
    let mut state = ready(false);
    assert!(!state.open_safety_key(&request("r1", T0 + WAIT_MS), T0));
    assert!(state.safety_key().is_none() && !state.card_open());
    // 能力列了但总闸关着也不弹。
    let mut gated = ready(true);
    gated.apply(&json!({"available": false}));
    assert!(!gated.open_safety_key(&request("r1", T0 + WAIT_MS), T0));
    // 没有 request_id 的坏事件不弹。
    let mut state = ready(true);
    assert!(!state.open_safety_key(&json!({"device_name": "x"}), T0));
}

#[test]
fn request_opens_card_with_full_fingerprint() {
    let mut state = ready(true);
    assert!(state.open_safety_key(&request("r1", T0 + WAIT_MS), T0));
    let card = state.safety_key().expect("card");
    assert_eq!(card.fingerprint, FINGERPRINT);
    assert_eq!(card.device_id, "dev-r1");
    assert_eq!(card.label(), "Pixel");
    assert_eq!(card.remaining_secs(T0), 60);
    assert!(state.card_open());
}

#[test]
fn several_requests_queue_one_card_at_a_time() {
    let mut state = ready(true);
    state.open_safety_key(&request("r1", T0 + WAIT_MS), T0);
    state.open_safety_key(&request("r2", T0 + WAIT_MS), T0);
    state.open_safety_key(&request("r3", T0 + WAIT_MS), T0);
    // 同一个请求再来一次不重复排。
    assert!(!state.open_safety_key(&request("r2", T0 + WAIT_MS), T0));
    assert_eq!(front_id(&state), Some("r1"));
    assert_eq!(state.safety_keys_waiting(), 2);
    // 排队的那张先了结：队首不变。
    let (gone, end) = state
        .resolve_safety_key(&json!({"request_id": "r2", "outcome": "rejected"}), T0)
        .expect("queued r2");
    assert_eq!(
        (gone.request_id.as_str(), end),
        ("r2", SafetyEnd::RejectedElsewhere)
    );
    assert_eq!(front_id(&state), Some("r1"));
    // 队首了结：下一张顶上来，并重新算安静期。
    let (gone, end) = state
        .resolve_safety_key(&json!({"request_id": "r1", "outcome": "accepted"}), ARMED)
        .expect("front r1");
    assert_eq!(
        (gone.request_id.as_str(), end),
        ("r1", SafetyEnd::AllowedElsewhere)
    );
    assert_eq!(front_id(&state), Some("r3"));
    assert!(!state.safety_key().expect("r3").armed(ARMED));
    assert_eq!(
        state.safety_key_press(KeyCode::Char('y'), ARMED),
        Some(SafetyStep::Swallowed)
    );
    assert_eq!(front_id(&state), Some("r3"));
}

#[test]
fn resolved_closes_card_and_ignores_unknown_ids() {
    let mut state = ready(true);
    state.open_safety_key(&request("r1", T0 + WAIT_MS), T0);
    assert!(state
        .resolve_safety_key(&json!({"request_id": "other", "outcome": "accepted"}), T0)
        .is_none());
    let (_, end) = state
        .resolve_safety_key(&json!({"request_id": "r1", "outcome": "timeout"}), T0)
        .expect("r1");
    assert_eq!(end, SafetyEnd::TimedOut);
    assert!(state.safety_key().is_none());
    // 收过的再来一次（本机已经送出过决定也是这样）：不算。
    assert!(state
        .resolve_safety_key(&json!({"request_id": "r1", "outcome": "timeout"}), T0)
        .is_none());
}

#[test]
fn only_y_n_esc_decide_and_only_after_quiet() {
    let mut state = ready(true);
    state.open_safety_key(&request("r1", T0 + WAIT_MS), T0);
    // 安静期里的键吞掉。
    assert_eq!(
        state.safety_key_press(KeyCode::Char('y'), T0 + 10),
        Some(SafetyStep::Swallowed)
    );
    let later = T0 + 10 + QUIET_MS;
    // Enter、方向键都不算数。
    for code in [KeyCode::Enter, KeyCode::Right, KeyCode::Char('a')] {
        assert_eq!(
            state.safety_key_press(code, later),
            Some(SafetyStep::Swallowed)
        );
    }
    match state.safety_key_press(KeyCode::Esc, later) {
        Some(SafetyStep::Decide { prompt, allow }) => {
            assert_eq!(prompt.request_id, "r1");
            assert!(!allow);
        }
        other => panic!("expected a decision, got {other:?}"),
    }
    assert!(state.safety_key().is_none());
    assert_eq!(state.safety_key_press(KeyCode::Char('y'), later), None);
}

#[test]
fn y_allows_and_decide_params_carry_request_id() {
    let mut state = ready(true);
    state.open_safety_key(&request("r9", T0 + WAIT_MS), T0);
    assert!(matches!(
        state.safety_key_press(KeyCode::Char('Y'), ARMED),
        Some(SafetyStep::Decide { allow: true, .. })
    ));
    assert_eq!(
        decide_params("r9", true),
        json!({"request_id": "r9", "allow": true})
    );
}

#[test]
fn decide_result_maps_to_an_ending() {
    let yes = json!({"resolved": true});
    let no = json!({"resolved": false});
    assert_eq!(decide_end(&yes, true, false), SafetyEnd::Allowed);
    assert_eq!(decide_end(&yes, false, false), SafetyEnd::Rejected);
    assert_eq!(decide_end(&no, true, false), SafetyEnd::Elsewhere);
    assert_eq!(decide_end(&no, true, true), SafetyEnd::TimedOut);
    assert_eq!(decide_end(&json!({}), false, false), SafetyEnd::Elsewhere);
}

#[test]
fn expiry_drops_every_overdue_request() {
    let mut state = ready(true);
    state.open_safety_key(&request("r1", T0 + 1_000), T0);
    state.open_safety_key(&request("r2", T0 + WAIT_MS), T0);
    state.open_safety_key(&request("r3", T0 + 2_000), T0);
    assert!(state.expire_safety_keys(T0 + 500).is_empty());
    let gone: Vec<String> = state
        .expire_safety_keys(T0 + 5_000)
        .into_iter()
        .map(|p| p.request_id)
        .collect();
    assert_eq!(gone, vec!["r1".to_owned(), "r3".to_owned()]);
    assert_eq!(front_id(&state), Some("r2"));
    // 过期的队首按键时也收起。
    let mut state = ready(true);
    state.open_safety_key(&request("r1", T0 + 1_000), T0);
    assert!(matches!(
        state.safety_key_press(KeyCode::Char('y'), T0 + 1_000),
        Some(SafetyStep::Expired(_))
    ));
    assert!(state.safety_key().is_none());
}

#[test]
fn gate_closing_clears_the_queue() {
    let mut state = ready(true);
    state.open_safety_key(&request("r1", T0 + WAIT_MS), T0);
    state.apply(&json!({"available": false}));
    assert!(state.safety_key().is_none());
}
