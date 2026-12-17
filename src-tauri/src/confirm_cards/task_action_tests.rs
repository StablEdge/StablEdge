//! 任务操作卡的题面、留言、回执（对照图形版 `taskActionCardModel.test.ts`、`taskActionMessage.test.ts`）。

use super::*;
use serde_json::json;

fn card(spec: Value) -> Value {
    json!({ "id": "q1", "input_kind": "task_action_confirm", "task_action": spec })
}

fn review_card(action: &str, via: &str, comment: &str, reason: &str) -> Value {
    card(json!({
        "action": action,
        "issue_id": "I1",
        "review_via": via,
        "comment": comment,
        "reason": reason,
    }))
}

#[test]
fn unknown_action_is_unsupported_and_missing_target_is_invalid() {
    let odd = card(json!({ "action": "share", "item_key": "external:1" }));
    assert_eq!(plan(&odd, &Value::Null, "T"), Err(Refusal::UnsupportedKind));
    assert_eq!(view(&odd), Err(Refusal::UnsupportedKind));
    let no_target = card(json!({ "action": "accept" }));
    assert_eq!(
        plan(&no_target, &Value::Null, "T"),
        Err(Refusal::FieldsInvalid("item_key".into()))
    );
    let no_spec = json!({ "id": "q1", "input_kind": "task_action_confirm" });
    assert_eq!(
        plan(&no_spec, &Value::Null, "T"),
        Err(Refusal::FieldsInvalid(SPEC_FIELD.into()))
    );
}

#[test]
fn accept_defaults_to_this_thread_of_the_turn() {
    let accept = card(json!({ "action": "accept", "item_key": "external:1", "to_thread": "odd" }));
    let planned = plan(&accept, &Value::Null, "TURN").unwrap();
    assert_eq!(planned.spec.to_thread, ToThread::This);
    assert_eq!(planned.thread_id, "TURN");
    let given = card(json!({
        "action": "accept", "item_key": "external:1", "to_thread": "new", "thread_id": "OTHER",
    }));
    let planned = plan(&given, &Value::Null, "TURN").unwrap();
    assert_eq!(planned.spec.to_thread, ToThread::New);
    assert_eq!(planned.thread_id, "OTHER");
    assert_eq!(done_receipt(&planned.spec), "accept to_thread=new");
}

#[test]
fn message_rules_follow_the_review_route() {
    let spec = |action: &str, via: &str| parse(&review_card(action, via, "", "")).unwrap();
    let approve = message_rule(&spec("approve", "colleague")).unwrap();
    assert_eq!(
        (approve.field, approve.max, approve.required),
        ("comment", 4_000, false)
    );
    assert!(approve.to_colleague);
    let back = message_rule(&spec("return", "colleague")).unwrap();
    assert_eq!(
        (back.field, back.max, back.required),
        ("reason", TASK_REASON_MAX_CHARS, true)
    );
    let local = message_rule(&spec("approve", "thread")).unwrap();
    assert_eq!(local.max, REVIEW_REASON_MAX_CHARS);
    assert!(!local.to_colleague);
    let accept = parse(&card(json!({ "action": "accept", "item_key": "a:b" }))).unwrap();
    assert_eq!(message_rule(&accept), None);
}

#[test]
fn clip_counts_code_points() {
    assert_eq!(clip("你好世界", 2), ("你好".to_owned(), true));
    assert_eq!(clip("你好", 2), ("你好".to_owned(), false));
    assert_eq!(clip("", 0), (String::new(), false));
}

#[test]
fn edited_message_replaces_and_clips_the_draft() {
    let long = "字".repeat(REVIEW_REASON_MAX_CHARS + 5);
    let approve = review_card("approve", "thread", "草稿", "");
    let planned = plan(&approve, &json!({ "message": long }), "T").unwrap();
    assert_eq!(
        planned.spec.comment.chars().count(),
        REVIEW_REASON_MAX_CHARS
    );
    let kept = plan(&approve, &Value::Null, "T").unwrap();
    assert_eq!(kept.spec.comment, "草稿");
    assert_eq!(
        plan(&approve, &json!({ "message": 3 }), "T"),
        Err(Refusal::FieldsInvalid("message".into()))
    );
}

#[test]
fn return_needs_a_reason() {
    let back = review_card("return", "colleague", "", "  ");
    assert_eq!(
        plan(&back, &Value::Null, "T"),
        Err(Refusal::FieldsInvalid("message".into()))
    );
    let fixed = plan(&back, &json!({ "message": "再补一张截图" }), "T").unwrap();
    assert_eq!(fixed.spec.reason, "再补一张截图");
}

#[test]
fn view_carries_the_message_rule_and_clipped_draft() {
    let long = "a".repeat(TASK_REASON_MAX_CHARS + 1);
    let shown = view(&review_card("return", "colleague", "", &long)).unwrap();
    assert_eq!(shown["action"], "return");
    assert_eq!(shown["message"]["field"], "reason");
    assert_eq!(shown["message"]["required"], true);
    assert_eq!(shown["message"]["clipped"], true);
    let text = shown["message"]["text"].as_str().unwrap();
    assert_eq!(text.chars().count(), TASK_REASON_MAX_CHARS);
    let accept = view(&card(json!({ "action": "accept", "item_key": "a:b" }))).unwrap();
    assert!(accept["message"].is_null());
    assert_eq!(accept["to_thread"], "this");
}

#[test]
fn receipts_match_the_desktop_wording() {
    assert_eq!(failed_receipt("ISSUE_X", ""), "ISSUE_X");
    assert_eq!(failed_receipt("ISSUE_X", "ISSUE_X"), "ISSUE_X");
    assert_eq!(failed_receipt("ISSUE_X", "说明"), "ISSUE_X: 说明");
    assert_eq!(with_message("approve".into(), "  ", ""), "approve");
    assert_eq!(
        with_message("approve".into(), "做得好", "SHARE_X"),
        "approve\nmessage_failed: SHARE_X\nmessage: 做得好"
    );
}

#[test]
fn split_key_needs_both_halves() {
    assert_eq!(
        split_key("colleague_task:abc"),
        Some(("colleague_task", "abc"))
    );
    assert_eq!(split_key("external:a:b"), Some(("external", "a:b")));
    for bad in ["", "nocolon", ":x", "x:"] {
        assert_eq!(split_key(bad), None);
    }
}
