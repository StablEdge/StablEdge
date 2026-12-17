//! 同事卡手机确认（同事三线接口 §6）：一次性锁、token 核对、截止时间、动作与收件人核对、了结语义。
use super::*;
use crate::mobile::colleague_confirm_card::{
    form_body, validate, MobileColleagueRecipientState as RecipientState, PREVIEW_MAX_CHARS,
};
use crate::mobile::colleague_confirm_fixtures::{card, recipient, scope};

fn arm(reg: &mut Registry, card: MobileColleagueCard) -> String {
    reg.arm(card, scope()).unwrap().unwrap().token
}

pub(super) fn submit(need_id: &str, token: &str, action: &str) -> Submit {
    Submit {
        need_id: need_id.into(),
        token: token.into(),
        action: action.into(),
        note: None,
    }
}

pub(super) fn phone(frame_id: &str) -> PhoneSubmit {
    PhoneSubmit {
        device_id: "dev-1".into(),
        frame_id: frame_id.into(),
    }
}

const SHARE: MobileColleagueKind = MobileColleagueKind::ShareConfirm;
const DISPATCH: MobileColleagueKind = MobileColleagueKind::TaskDispatchConfirm;

#[test]
fn arm_is_idempotent_and_keeps_the_token() {
    let mut reg = Registry::default();
    let token = arm(&mut reg, card("q:1", SHARE));
    let mut again = card("q:1", SHARE);
    again.expires_at = Some(42);
    assert!(reg.arm(again, scope()).unwrap().is_none());
    let open = reg.open_cards();
    assert_eq!(open[0].token, token);
    assert_eq!(open[0].card.expires_at, Some(42), "重复登记只跟上截止时间");
}

#[test]
fn validate_checks_prefix_recipients_and_task() {
    assert!(validate(&card("q:1", SHARE)).is_ok());
    assert!(validate(&card("q:1", DISPATCH)).is_ok());
    assert_eq!(validate(&card("a:1", SHARE)), Err("needId"));
    assert_eq!(validate(&card("q:", SHARE)), Err("needId"));
    let mut none = card("q:1", SHARE);
    none.recipients.clear();
    assert_eq!(validate(&none), Err("recipients"));
    let mut many = card("q:1", SHARE);
    many.recipients = (0..11)
        .map(|i| recipient(&format!("p{i}"), RecipientState::Ok))
        .collect();
    assert_eq!(validate(&many), Err("recipients"));
    let mut share_with_task = card("q:1", DISPATCH);
    share_with_task.kind = SHARE;
    assert_eq!(validate(&share_with_task), Err("task"));
    let mut dispatch_with_note = card("q:1", DISPATCH);
    dispatch_with_note.note = Some("x".into());
    assert_eq!(validate(&dispatch_with_note), Err("note"));
}

#[test]
fn token_is_checked_and_single_use() {
    let mut reg = Registry::default();
    let token = arm(&mut reg, card("q:1", SHARE));
    let wrong = reg.begin_phone(&submit("q:1", "nope", "send"), phone("f1"), 0);
    assert_eq!(wrong.unwrap_err(), code::CARD_INVALID);
    assert!(reg
        .begin_phone(&submit("q:1", &token, "send"), phone("f2"), 0)
        .is_ok());
    let again = reg.begin_phone(&submit("q:1", &token, "send"), phone("f3"), 0);
    assert_eq!(again.unwrap_err(), code::BUSY, "同一张卡只能有一个人在处理");
    let settled = reg.settle("q:1", Some(close_reason::ANSWERED_ON_PHONE));
    assert_eq!(settled.phone_ack, Some((phone("f2"), Ok("sent"))));
    assert!(settled.notify_closed);
    let replay = reg.begin_phone(&submit("q:1", &token, "send"), phone("f4"), 0);
    assert_eq!(replay.unwrap_err(), code::CARD_INVALID, "了结后 token 作废");
}

#[test]
fn action_must_match_kind_and_dispatch_takes_no_note() {
    let mut reg = Registry::default();
    let share = arm(&mut reg, card("q:1", SHARE));
    let dispatch = arm(&mut reg, card("q:2", DISPATCH));
    let bad = reg.begin_phone(&submit("q:1", &share, "dispatch"), phone("f1"), 0);
    assert_eq!(bad.unwrap_err(), code::BAD_REQUEST);
    let mut with_note = submit("q:2", &dispatch, "dispatch");
    with_note.note = Some("x".into());
    let bad = reg.begin_phone(&with_note, phone("f2"), 0);
    assert_eq!(bad.unwrap_err(), code::BAD_REQUEST);
    assert_eq!(reg.state_of("q:2"), Some(CardState::Open), "拒绝不占锁");
    assert!(reg
        .begin_phone(&submit("q:2", &dispatch, "dispatch"), phone("f3"), 0)
        .is_ok());
    let settled = reg.settle("q:2", Some(close_reason::ANSWERED_ON_PHONE));
    assert_eq!(settled.phone_ack, Some((phone("f3"), Ok("dispatched"))));
}

#[test]
fn unresolved_recipients_are_refused_on_phone() {
    for state in [RecipientState::Ambiguous, RecipientState::Missing] {
        let mut reg = Registry::default();
        let mut c = card("q:1", SHARE);
        c.recipients.push(recipient("李四", state));
        let token = arm(&mut reg, c);
        let refused = reg.begin_phone(&submit("q:1", &token, "send"), phone("f1"), 0);
        assert_eq!(refused.unwrap_err(), code::RECIPIENTS_UNRESOLVED);
        assert_eq!(reg.state_of("q:1"), Some(CardState::Open));
    }
}

#[test]
fn near_deadline_is_expired() {
    let mut reg = Registry::default();
    let mut c = card("q:1", SHARE);
    c.expires_at = Some(10_000);
    let token = arm(&mut reg, c);
    let late = reg.begin_phone(
        &submit("q:1", &token, "send"),
        phone("f1"),
        10_000 - EXPIRY_MARGIN_MS,
    );
    assert_eq!(late.unwrap_err(), code::EXPIRED);
    assert!(reg
        .begin_phone(&submit("q:1", &token, "send"), phone("f2"), 0)
        .is_ok());
}

#[test]
fn desktop_and_phone_race_for_one_lock() {
    let mut reg = Registry::default();
    let token = arm(&mut reg, card("q:1", SHARE));
    assert_eq!(reg.claim_desktop("q:1"), MobileColleagueClaim::Claimed);
    let late = reg.begin_phone(&submit("q:1", &token, "send"), phone("f1"), 0);
    assert_eq!(late.unwrap_err(), code::BUSY, "桌面先抢到，手机回 busy");
    // 桌面发送失败放回：手机可以再确认，此时桌面抢不到。
    assert_eq!(reg.settle("q:1", None), Settled::default());
    assert!(reg
        .begin_phone(&submit("q:1", &token, "send"), phone("f2"), 0)
        .is_ok());
    assert_eq!(reg.claim_desktop("q:1"), MobileColleagueClaim::Phone);
    assert_eq!(reg.claim_desktop("q:none"), MobileColleagueClaim::NotArmed);
}

#[test]
fn failed_send_releases_lock_and_answers_the_phone() {
    let mut reg = Registry::default();
    let token = arm(&mut reg, card("q:1", SHARE));
    assert!(reg
        .begin_phone(&submit("q:1", &token, "send"), phone("f1"), 0)
        .is_ok());
    let settled = reg.settle("q:1", None);
    assert_eq!(
        settled.phone_ack,
        Some((phone("f1"), Err(code::SEND_FAILED)))
    );
    assert!(!settled.notify_closed, "失败不收表单，手机可以再试");
    assert_eq!(reg.state_of("q:1"), Some(CardState::Open));
}

#[test]
fn settle_with_other_reasons_tells_the_waiting_phone() {
    let cases = [
        (close_reason::EXPIRED, code::EXPIRED),
        (close_reason::ANSWERED, code::ALREADY_RESOLVED),
        (close_reason::SCOPE_CHANGED, code::ALREADY_RESOLVED),
    ];
    for (reason, expected) in cases {
        let mut reg = Registry::default();
        let token = arm(&mut reg, card("q:1", SHARE));
        assert!(reg
            .begin_phone(&submit("q:1", &token, "send"), phone("f1"), 0)
            .is_ok());
        let settled = reg.settle("q:1", Some(reason));
        assert_eq!(settled.phone_ack, Some((phone("f1"), Err(expected))));
        assert!(settled.notify_closed);
        assert!(reg.state_of("q:1").is_none());
    }
}

#[test]
fn release_phone_puts_the_card_back() {
    let mut reg = Registry::default();
    let token = arm(&mut reg, card("q:1", SHARE));
    assert!(reg
        .begin_phone(&submit("q:1", &token, "send"), phone("f1"), 0)
        .is_ok());
    reg.release_phone("q:1");
    assert_eq!(reg.state_of("q:1"), Some(CardState::Open));
    assert_eq!(
        reg.settle("q:1", None).phone_ack,
        None,
        "已放回的卡不再回执"
    );
}

#[test]
fn submit_parse_requires_fields_and_bounds_note() {
    let body = |note: serde_json::Value| serde_json::json!({ "need_id": "q:1", "card_token": "t", "action": "send", "note": note });
    let parsed = Submit::parse(&body(serde_json::json!("好"))).unwrap();
    assert_eq!(parsed.note.as_deref(), Some("好"));
    assert_eq!(
        Submit::parse(&body(serde_json::Value::Null)).unwrap().note,
        None
    );
    let long = "字".repeat(NOTE_MAX_CHARS + 1);
    assert_eq!(
        Submit::parse(&body(serde_json::json!(long))),
        Err(code::BAD_REQUEST)
    );
    assert_eq!(
        Submit::parse(&body(serde_json::json!(1))),
        Err(code::BAD_REQUEST)
    );
    let missing = serde_json::json!({ "need_id": "q:1", "action": "send" });
    assert_eq!(Submit::parse(&missing), Err(code::BAD_REQUEST));
}

#[test]
fn form_body_is_whitelisted_and_clipped() {
    let mut c = card("q:1", SHARE);
    c.preview = "x".repeat(PREVIEW_MAX_CHARS + 50);
    let body = form_body(&c, "tok");
    let keys: Vec<&str> = body
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    let mut sorted = keys.clone();
    sorted.sort_unstable();
    assert_eq!(
        sorted,
        [
            "card_token",
            "conversation_id",
            "expires_at",
            "kind",
            "need_id",
            "note",
            "preview",
            "recipients",
            "title"
        ]
    );
    assert_eq!(
        body["preview"].as_str().unwrap().chars().count(),
        PREVIEW_MAX_CHARS
    );
    assert_eq!(body["kind"], "share_confirm");
    assert_eq!(body["recipients"][0]["state"], "ok");
    let dispatch = form_body(&card("q:2", DISPATCH), "tok");
    assert!(dispatch.get("note").is_none());
    assert_eq!(dispatch["task"]["title"], "整理报表");
    assert_eq!(dispatch["kind"], "task_dispatch_confirm");
}

#[test]
fn sessions_track_capability_per_connection() {
    let mut reg = Registry::default();
    reg.session_opened("dev-1", 1, true);
    reg.session_opened("dev-2", 2, false);
    assert!(reg.capable("dev-1") && !reg.capable("dev-2"));
    assert_eq!(reg.capable_devices(), vec!["dev-1".to_string()]);
    reg.session_opened("dev-1", 3, true);
    reg.session_closed("dev-1", 1);
    assert!(reg.capable("dev-1"), "旧连接关闭不注销新连接");
    reg.session_closed("dev-1", 3);
    assert!(!reg.capable("dev-1"));
}
