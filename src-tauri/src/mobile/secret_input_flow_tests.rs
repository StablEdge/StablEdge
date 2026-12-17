//! 手机填密钥卡（§6.22）的宿主处理：值不外泄（canary，含写入失败路径）、帧清零、能力协商、防重放。
//!
//! 帧处理（`secret_input_flow`）方案 C 第 2 步起两种宿主共用，全部用例两宿主都测。
use super::tests::card;
use super::tests::{env_body, scope, submit, CANARY};
use super::*;
use crate::commands::error::SerializableError;
use crate::mobile::protocol::{types, Frame};
use crate::mobile::secret_input_card::{form_body, validate};
use crate::mobile::secret_input_exec::marker_of;
use crate::mobile::secret_input_exec::rejection_of;
use crate::mobile::secret_input_flow::{begin, reject_frame};
use crate::security::secret_env::MAX_VALUE_BYTES;

#[test]
fn canary_never_leaks_through_debug_rejections_or_frames() {
    let env = card("q:1", CardKind::SecretEnv);
    let parsed = submit(env_body("t", CANARY));
    assert!(!format!("{parsed:?}").contains(CANARY));
    let login = submit(serde_json::json!({
        "need_id": "q:1", "card_token": "t", "action": "save",
        "username": "bot", "password": CANARY,
    }));
    assert!(!format!("{login:?}").contains(CANARY));
    // 字段校验失败的路径
    let oversize = CANARY.repeat(1 + MAX_VALUE_BYTES / CANARY.len());
    let failed = submit(env_body("t", &oversize)).check(&env).unwrap_err();
    assert!(!format!("{failed:?}").contains(CANARY));
    assert!(!reject_frame("f0", &failed).encode().contains(CANARY));
    // 写入失败的路径：底层错误信息里即使带了值，回给手机的也只有错误码
    let store_error = SerializableError::new("SECRET_ENV_GROUP_FULL", format!("bad {CANARY}"));
    let rejection = rejection_of(&store_error);
    assert_eq!(rejection.code, code::STORE_FAILED);
    assert_eq!(rejection.reason.as_deref(), Some("SECRET_ENV_GROUP_FULL"));
    assert!(!reject_frame("f1", &rejection).encode().contains(CANARY));
    let stale = rejection_of(&SerializableError::new(
        crate::commands::scope_guard::SCOPE_STALE,
        CANARY,
    ));
    assert_eq!(stale.code, code::SCOPE_CHANGED);
    assert!(!reject_frame("f2", &stale).encode().contains(CANARY));
}

fn submit_frame(need_id: &str, token: &str) -> Frame {
    let mut body = env_body(token, CANARY);
    body["need_id"] = serde_json::json!(need_id);
    let mut frame = Frame::new(types::SECRET_SUBMIT, body);
    frame.id = "f1".into();
    frame
}

#[test]
fn begin_scrubs_the_frame_and_refuses_sessions_without_the_capability() {
    let (device, need) = ("dev_secret_input_begin", "q:begin-1");
    let token = registry()
        .arm(card(need, CardKind::SecretEnv), scope())
        .unwrap()
        .unwrap()
        .token;
    let mut old_phone = submit_frame(need, &token);
    assert_eq!(
        begin(device, &mut old_phone).unwrap_err().code,
        code::UNSUPPORTED
    );
    assert!(
        !old_phone.encode().contains(CANARY),
        "拒绝时帧里的明文也已清零"
    );
    registry().session_opened(device, 77, true);
    let mut first = submit_frame(need, &token);
    let (armed, parsed) = begin(device, &mut first).unwrap();
    assert!(!first.encode().contains(CANARY));
    assert_eq!(parsed.named_values(&armed.card.names)[0].1, CANARY);
    let mut replay = submit_frame(need, &token);
    assert_eq!(begin(device, &mut replay).unwrap_err().code, code::BUSY);
    registry().finish_phone(need, true);
    let mut replay = submit_frame(need, &token);
    assert_eq!(
        begin(device, &mut replay).unwrap_err().code,
        code::ALREADY_RESOLVED
    );
    registry().settle(need, Some(close_reason::ANSWERED_ON_PHONE));
    registry().session_closed(device, 77);
}

#[test]
fn begin_returns_the_lock_when_fields_do_not_match() {
    let (device, need) = ("dev_secret_input_fields", "q:begin-2");
    let token = registry()
        .arm(card(need, CardKind::SecretEnv), scope())
        .unwrap()
        .unwrap()
        .token;
    registry().session_opened(device, 78, true);
    let mut empty = submit_frame(need, &token);
    empty.body["values"]["API_KEY"] = serde_json::json!("");
    assert_eq!(
        begin(device, &mut empty).unwrap_err().code,
        code::FIELDS_INVALID
    );
    assert_eq!(registry().state_of(need), Some(CardState::Open));
    let mut no_id = submit_frame(need, &token);
    no_id.id.clear();
    assert_eq!(
        begin(device, &mut no_id).unwrap_err().code,
        code::BAD_REQUEST
    );
    registry().settle(need, Some(close_reason::EXPIRED));
    registry().session_closed(device, 78);
}

#[test]
fn local_claim_and_settle_share_the_phone_lock() {
    let need = "q:local-claim";
    registry()
        .arm(card(need, CardKind::SecretEnv), scope())
        .unwrap();
    assert_eq!(claim(need), MobileSecretClaim::Claimed);
    assert_eq!(registry().state_of(need), Some(CardState::Desktop));
    assert_eq!(settle(need, Some("bogus")), Err(UnknownCloseReason));
    assert_eq!(registry().state_of(need), Some(CardState::Desktop));
    assert_eq!(settle(need, None), Ok(()));
    assert_eq!(registry().state_of(need), Some(CardState::Open));
    assert_eq!(settle(need, Some(close_reason::ANSWERED)), Ok(()));
    assert_eq!(registry().state_of(need), None);
    assert_eq!(claim(need), MobileSecretClaim::NotArmed);
}

#[test]
fn card_validation_names_the_bad_field() {
    let mut bad = card("x:1", CardKind::SecretEnv);
    assert_eq!(validate(&bad), Err("needId"));
    bad.need_id = "q:1".into();
    bad.names.clear();
    assert_eq!(validate(&bad), Err("names"));
    let mut login = card("q:1", CardKind::Credential);
    login.domain.clear();
    assert_eq!(validate(&login), Err("domain"));
    let mut grant = card("q:1", CardKind::SecretEnvTokenGrant);
    grant.thread_id = None;
    assert_eq!(validate(&grant), Err("threadId"));
    assert!(validate(&card("q:1", CardKind::SecretEnvRemoteGrant)).is_ok());
}

#[test]
fn form_carries_names_but_never_values() {
    let mut env = card("q:1", CardKind::SecretEnv);
    env.existing = vec!["API_KEY".into()];
    let body = form_body(&env, "tok");
    assert_eq!(body["fields"][0]["name"], "API_KEY");
    assert_eq!(body["fields"][0]["overwrite"], true);
    assert_eq!(body["card_token"], "tok");
    for key in ["value", "values", "password", "profile_id", "thread_id"] {
        assert!(body.get(key).is_none(), "表单不应带 {key}");
    }
    let login = form_body(&card("q:2", CardKind::Credential), "tok");
    assert_eq!(login["domain"], "example.com");
    assert_eq!(login["fields"], serde_json::json!([]));
}

#[test]
fn markers_match_the_desktop_cards() {
    assert_eq!(marker_of(CardKind::SecretEnv), "secret_env_saved");
    assert_eq!(marker_of(CardKind::SecretEnvDelete), "secret_env_deleted");
    assert_eq!(
        marker_of(CardKind::SecretEnvTokenGrant),
        "secret_env_granted"
    );
    assert_eq!(
        marker_of(CardKind::SecretEnvRemoteGrant),
        "secret_env_granted"
    );
    assert_eq!(marker_of(CardKind::Credential), "credential_saved");
}
