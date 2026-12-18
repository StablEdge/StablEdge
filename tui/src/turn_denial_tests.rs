use serde_json::json;

use super::{balance, codes, fixed_key, message, wants_password_change};

const RAW: &str = "Backend LLM HTTP 403: denied";

fn frame(code: &str) -> serde_json::Value {
    json!({ "type": "error", "code": code, "message": RAW })
}

#[test]
fn personal_codes_get_their_own_wording() {
    for code in [
        codes::PERSONAL_CHAT_NOT_ENABLED,
        codes::PERSONAL_BALANCE_INSUFFICIENT,
        codes::REAL_NAME_REQUIRED,
        codes::NO_AVAILABLE_MODELS,
        codes::USER_NOT_USABLE,
        codes::USER_IDENTITY_REQUIRED,
        codes::PASSWORD_CHANGE_REQUIRED,
        codes::CREDENTIAL_PASSWORD_CHANGE_REQUIRED,
    ] {
        assert!(fixed_key(code).is_some(), "{code}");
        assert_ne!(message(&frame(code)), RAW, "{code}");
    }
}

#[test]
fn unusable_user_codes_share_one_wording() {
    assert_eq!(
        fixed_key(codes::USER_NOT_USABLE),
        fixed_key(codes::USER_IDENTITY_REQUIRED)
    );
}

#[test]
fn image_rejection_uses_the_chat_translation_not_the_provider_message() {
    let rejected = frame("IMAGE_REQUEST_REJECTED");
    let key = "chat:errors.codes.imageRequestRejected";
    assert_eq!(fixed_key("IMAGE_REQUEST_REJECTED"), Some(key));
    let hint = message(&rejected);
    assert_ne!(hint, RAW);
    assert_ne!(hint, key);
    assert!(hint.contains("400"));
    assert_eq!(message(&frame("PROVIDER_BAD_REQUEST")), RAW);
}

#[test]
fn other_codes_keep_the_raw_message() {
    assert_eq!(message(&frame("MODEL_NOT_ASSIGNED")), RAW);
    assert_eq!(message(&json!({ "type": "error", "message": RAW })), RAW);
    assert_eq!(message(&json!({ "type": "error" })), "");
}

#[test]
fn balance_is_read_from_the_snapshot_and_shown_with_two_decimals() {
    let mut debt = frame(codes::PERSONAL_BALANCE_INSUFFICIENT);
    debt["personal_balance"] = json!({ "currency": "CNY", "available": "-0.35000000" });
    assert_eq!(balance(&debt), Some(("CNY".to_owned(), -0.35)));
    assert!(message(&debt).contains("CNY -0.35"));

    let mut low = frame(codes::PERSONAL_BALANCE_INSUFFICIENT);
    // 没有 available 时退到 balance；DAB 旧版把 0 写成 `0E-8` 也认。
    low["personal_balance"] = json!({ "currency": "CNY", "balance": "0E-8" });
    assert_eq!(balance(&low), Some(("CNY".to_owned(), 0.0)));
    assert!(message(&low).contains("CNY 0.00"));
}

#[test]
fn overdraft_estimate_is_shown_only_with_both_fields() {
    let mut blocked = frame(codes::PERSONAL_BALANCE_INSUFFICIENT);
    blocked["personal_balance"] = json!({
        "currency": "CNY", "available": "1.20000000",
        "estimated_cost": "2.61000000", "overdraft_limit": "2.00000000",
    });
    let text = message(&blocked);
    assert!(
        text.contains("CNY 2.61") && text.contains("CNY 2.00"),
        "{text}"
    );
    assert!(!text.contains("CNY 1.20"), "预估拦下时说预估，不说余额");

    // 只有一项当没有，按原来的余额说法。
    blocked["personal_balance"]
        .as_object_mut()
        .unwrap()
        .remove("overdraft_limit");
    assert!(message(&blocked).contains("CNY 1.20"));
}

#[test]
fn debt_below_half_a_cent_is_shown_as_zero() {
    // DAB staging 真实样例：透支后 available 是 "-0.00032400"，不能写成「-0.00」。
    let mut tiny = frame(codes::PERSONAL_BALANCE_INSUFFICIENT);
    tiny["personal_balance"] = json!({ "currency": "CNY", "available": "-0.00032400" });
    let (_, amount) = balance(&tiny).unwrap();
    assert!(amount.is_sign_positive() && amount.abs() < f64::EPSILON);
    let text = message(&tiny);
    assert!(
        text.contains("CNY 0.00") && !text.contains("-0.00"),
        "{text}"
    );
}

#[test]
fn balance_without_currency_or_amount_falls_back_to_plain_wording() {
    let plain = message(&frame(codes::PERSONAL_BALANCE_INSUFFICIENT));
    let mut no_currency = frame(codes::PERSONAL_BALANCE_INSUFFICIENT);
    no_currency["personal_balance"] = json!({ "available": "1.00" });
    assert_eq!(balance(&no_currency), None);
    let mut bad_amount = frame(codes::PERSONAL_BALANCE_INSUFFICIENT);
    bad_amount["personal_balance"] = json!({ "currency": "CNY", "available": "abc" });
    assert_eq!(balance(&bad_amount), None);
    assert_eq!(message(&bad_amount), plain);
}

#[test]
fn only_password_code_asks_for_password_change() {
    assert!(wants_password_change(&frame(
        codes::PASSWORD_CHANGE_REQUIRED
    )));
    // DAB 转发的 403 + 4223 经 sidecar 改记成宿主同码。
    assert!(wants_password_change(&frame(
        codes::CREDENTIAL_PASSWORD_CHANGE_REQUIRED
    )));
    assert_eq!(
        fixed_key(codes::CREDENTIAL_PASSWORD_CHANGE_REQUIRED),
        fixed_key(codes::PASSWORD_CHANGE_REQUIRED)
    );
    assert!(!wants_password_change(&frame(codes::USER_NOT_USABLE)));
    assert!(!wants_password_change(&json!({ "type": "error" })));
}
