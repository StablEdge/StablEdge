//! 同事卡手机确认的宿主处理（假手机）：能力两端都要有、提交帧核对、回执与事件内容。
use super::*;
use crate::mobile::colleague_confirm::MobileColleagueKind;
use crate::mobile::colleague_confirm_card::MobileColleagueRecipientState as RecipientState;
use crate::mobile::colleague_confirm_fixtures::{card, recipient, scope};
use crate::mobile::protocol::{CAP_COLLEAGUE_CONFIRM, CAP_SECRET_INPUT, FEATURES};

const SHARE: MobileColleagueKind = MobileColleagueKind::ShareConfirm;
/// 回给手机的说明不能回显任何输入。
const PROBE: &str = "PROBE-colleague-4d1e";

fn submit_frame(need_id: &str, token: &str, note: Option<&str>) -> Frame {
    let body = serde_json::json!({
        "need_id": need_id, "card_token": token, "action": "send", "note": note,
    });
    let mut frame = Frame::new(types::COLLEAGUE_SUBMIT, body);
    frame.id = "f1".into();
    frame
}

fn arm(need_id: &str, card_value: crate::mobile::colleague_confirm::MobileColleagueCard) -> String {
    let token = registry().arm(card_value, scope()).unwrap().unwrap().token;
    assert!(registry().state_of(need_id).is_some());
    token
}

#[test]
fn colleague_confirm_is_negotiated_on_its_own() {
    let hello = |body| Frame::new(types::PAIR_HELLO, body);
    let both = Caps::of(&hello(
        serde_json::json!({ "caps": [CAP_SECRET_INPUT, CAP_COLLEAGUE_CONFIRM] }),
    ));
    assert!(both.secret_input && both.colleague_confirm);
    let only_secret = Caps::of(&hello(serde_json::json!({ "caps": [CAP_SECRET_INPUT] })));
    assert!(only_secret.secret_input && !only_secret.colleague_confirm);
    let only_colleague = Caps::of(&hello(
        serde_json::json!({ "caps": [CAP_COLLEAGUE_CONFIRM] }),
    ));
    assert!(!only_colleague.secret_input && only_colleague.colleague_confirm);
    let features = serde_json::to_value(FEATURES).unwrap();
    assert_eq!(
        features["colleague_confirm"], true,
        "auth.ok / pair.accepted 都回这一位"
    );
}

#[test]
fn phone_without_the_capability_is_refused() {
    let (device, need) = ("dev_colleague_nocap", "q:colleague-flow-1");
    let token = arm(need, card(need, SHARE));
    let frame = submit_frame(need, &token, None);
    // 没有会话、或会话没声明 colleague_confirm（只声明了 secret_input 的旧手机）都不行。
    assert_eq!(begin(device, &frame).unwrap_err(), code::UNSUPPORTED);
    registry().session_opened(device, 1, false);
    assert_eq!(begin(device, &frame).unwrap_err(), code::UNSUPPORTED);
    registry().session_opened(device, 2, true);
    let (armed, submit) = begin(device, &frame).expect("capable phone");
    assert_eq!(armed.card.need_id, need);
    assert_eq!(submit.note, None);
    let settled = registry().settle(need, Some(close_reason_answered_on_phone()));
    assert_eq!(settled.phone_ack.unwrap().1, Ok("sent"));
    registry().session_closed(device, 2);
}

fn close_reason_answered_on_phone() -> &'static str {
    crate::mobile::colleague_confirm::close_reason::ANSWERED_ON_PHONE
}

#[test]
fn unresolved_recipients_and_bad_frames_are_refused_without_echo() {
    let (device, need) = ("dev_colleague_unresolved", "q:colleague-flow-2");
    registry().session_opened(device, 1, true);
    let mut c = card(need, SHARE);
    c.recipients
        .push(recipient(PROBE, RecipientState::Ambiguous));
    let token = arm(need, c);
    let refused = begin(device, &submit_frame(need, &token, Some(PROBE))).unwrap_err();
    assert_eq!(refused, code::RECIPIENTS_UNRESOLVED);
    let no_id = Frame::new(types::COLLEAGUE_SUBMIT, serde_json::json!({}));
    assert_eq!(begin(device, &no_id).unwrap_err(), code::BAD_REQUEST);
    let wrong = begin(device, &submit_frame(need, PROBE, None)).unwrap_err();
    assert_eq!(wrong, code::CARD_INVALID);
    for refusal in [refused, code::BAD_REQUEST, wrong] {
        assert!(!reject_frame("f1", refusal).encode().contains(PROBE));
    }
    registry().settle(need, Some("expired"));
    registry().session_closed(device, 1);
}

#[test]
fn confirmed_payload_carries_only_the_phone_note() {
    let (device, need) = ("dev_colleague_payload", "q:colleague-flow-3");
    registry().session_opened(device, 1, true);
    let token = arm(need, card(need, SHARE));
    let (armed, submit) = begin(device, &submit_frame(need, &token, Some("请今天看"))).unwrap();
    let payload = serde_json::to_value(payload_of(&armed, submit.note)).unwrap();
    assert_eq!(
        payload,
        serde_json::json!({
            "need_id": need, "conversation_id": "thread-1",
            "kind": "share_confirm", "note": "请今天看",
        }),
        "事件不带 token、预览或收件人"
    );
    registry().settle(need, Some(close_reason_answered_on_phone()));
    registry().session_closed(device, 1);
}

#[test]
fn account_switch_after_arming_refuses_the_phone() {
    use crate::mobile::colleague_confirm::CardState;
    let (device, need) = ("dev_colleague_scope", "q:colleague-flow-4");
    registry().session_opened(device, 1, true);
    let token = arm(need, card(need, SHARE));
    // 切换进行中：锁放回，手机稍后可再试。
    let (armed, _) = begin(device, &submit_frame(need, &token, None)).unwrap();
    assert!(matches!(
        guard_scope(&armed, true, false),
        Err(StaleScope::Switching)
    ));
    assert_eq!(registry().state_of(need), Some(CardState::Open));
    // 已切到别的账号：卡了结，手机收到「已在别处处理」，其余手机收起表单，不发事件。
    let (armed, _) = begin(device, &submit_frame(need, &token, None)).unwrap();
    let Err(StaleScope::Changed(settled)) = guard_scope(&armed, false, false) else {
        panic!("stale scope must refuse");
    };
    assert!(settled.notify_closed);
    assert_eq!(settled.phone_ack.unwrap().1, Err(code::ALREADY_RESOLVED));
    assert_eq!(registry().state_of(need), None);
    let gone = begin(device, &submit_frame(need, &token, None)).unwrap_err();
    assert_eq!(gone, code::CARD_INVALID);
    registry().session_closed(device, 1);
}

#[test]
fn current_scope_lets_the_phone_through() {
    let (device, need) = ("dev_colleague_scope_ok", "q:colleague-flow-5");
    registry().session_opened(device, 1, true);
    let token = arm(need, card(need, SHARE));
    let (armed, _) = begin(device, &submit_frame(need, &token, None)).unwrap();
    assert!(guard_scope(&armed, false, true).is_ok());
    registry().settle(need, Some(close_reason_answered_on_phone()));
    registry().session_closed(device, 1);
}

#[test]
fn ack_frames_follow_the_settle_result() {
    let phone = PhoneSubmit {
        device_id: "d".into(),
        frame_id: "f9".into(),
    };
    let ok = ack_frame(&phone, Ok("dispatched")).encode();
    assert!(ok.contains("\"f9\"") && ok.contains("dispatched"));
    let err = ack_frame(&phone, Err(code::SEND_FAILED)).encode();
    assert!(err.contains(code::SEND_FAILED));
}
