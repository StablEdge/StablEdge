//! 手机填密钥卡（§6.22）：一次性锁、防重放、截止时间、字段核对，以及值不外泄（canary）。
use super::*;
use crate::mobile::secret_input_submit::{Rejection, Submit};

/// 任何日志、回执、表单、错误里都不能出现这个串。
pub(super) const CANARY: &str = "CANARY-7f3a9c-secret-value";

pub(super) fn scope() -> AccountScopeToken {
    AccountScopeToken {
        auth_tenant_id: "t".into(),
        principal_key: "p".into(),
        storage_tenant_key: "st".into(),
        storage_user_key: "su".into(),
        generation: 1,
    }
}

pub(super) fn card(need_id: &str, kind: CardKind) -> MobileSecretCard {
    MobileSecretCard {
        need_id: need_id.into(),
        conversation_id: "thread-1".into(),
        kind,
        title: "填写 API Key".into(),
        names: vec!["API_KEY".into()],
        existing: vec![],
        description: "部署用".into(),
        group: None,
        domain: if kind == CardKind::Credential {
            "example.com".into()
        } else {
            String::new()
        },
        host: String::new(),
        profile_id: "profile-1".into(),
        thread_id: Some("thread-1".into()),
        expires_at: None,
    }
}

fn armed(reg: &mut Registry, need_id: &str, kind: CardKind) -> String {
    reg.arm(card(need_id, kind), scope())
        .unwrap()
        .unwrap()
        .token
}

pub(super) fn submit(body: serde_json::Value) -> Submit {
    Submit::parse(&body).expect("parse")
}

pub(super) fn env_body(token: &str, value: &str) -> serde_json::Value {
    serde_json::json!({
        "need_id": "q:1", "card_token": token, "action": "save",
        "values": { "API_KEY": value },
    })
}

#[test]
fn arm_is_idempotent_and_keeps_the_token() {
    let mut reg = Registry::default();
    let token = armed(&mut reg, "q:1", CardKind::SecretEnv);
    assert_eq!(token.len(), 22, "16 字节 base64url 无填充");
    assert!(reg
        .arm(card("q:1", CardKind::SecretEnv), scope())
        .unwrap()
        .is_none());
    assert_eq!(reg.open_cards()[0].token, token);
}

#[test]
fn phone_submit_is_single_use() {
    let mut reg = Registry::default();
    let token = armed(&mut reg, "q:1", CardKind::SecretEnv);
    assert!(reg.begin_phone("q:1", &token, 0).is_ok());
    assert_eq!(reg.begin_phone("q:1", &token, 0).unwrap_err(), code::BUSY);
    reg.finish_phone("q:1", true);
    assert_eq!(
        reg.begin_phone("q:1", &token, 0).unwrap_err(),
        code::ALREADY_RESOLVED
    );
    assert_eq!(reg.claim_desktop("q:1"), MobileSecretClaim::Phone);
    // 手机写入时已推过 closed，桌面了结时不再推
    assert!(!reg.settle("q:1", Some(close_reason::ANSWERED_ON_PHONE)));
    assert_eq!(
        reg.begin_phone("q:1", &token, 0).unwrap_err(),
        code::CARD_INVALID
    );
}

#[test]
fn failed_write_returns_the_card_to_open_with_the_same_token() {
    let mut reg = Registry::default();
    let token = armed(&mut reg, "q:1", CardKind::SecretEnv);
    reg.begin_phone("q:1", &token, 0).unwrap();
    reg.finish_phone("q:1", false);
    assert_eq!(reg.state_of("q:1"), Some(CardState::Open));
    assert!(reg.begin_phone("q:1", &token, 0).is_ok());
}

#[test]
fn wrong_or_replayed_token_is_refused() {
    let mut reg = Registry::default();
    let first = armed(&mut reg, "q:1", CardKind::SecretEnv);
    assert_eq!(
        reg.begin_phone("q:1", "x", 0).unwrap_err(),
        code::CARD_INVALID
    );
    assert_eq!(
        reg.begin_phone("q:2", &first, 0).unwrap_err(),
        code::CARD_INVALID
    );
    // 卡了结后重新出现：新 token，旧 token 重放无效
    assert!(reg.settle("q:1", Some(close_reason::ANSWERED)));
    let second = armed(&mut reg, "q:1", CardKind::SecretEnv);
    assert_ne!(first, second);
    assert_eq!(
        reg.begin_phone("q:1", &first, 0).unwrap_err(),
        code::CARD_INVALID
    );
}

#[test]
fn desktop_claim_blocks_the_phone_until_released() {
    let mut reg = Registry::default();
    assert_eq!(reg.claim_desktop("q:9"), MobileSecretClaim::NotArmed);
    let token = armed(&mut reg, "q:1", CardKind::Credential);
    assert_eq!(reg.claim_desktop("q:1"), MobileSecretClaim::Claimed);
    assert_eq!(
        reg.claim_desktop("q:1"),
        MobileSecretClaim::Claimed,
        "桌面重复点击"
    );
    assert_eq!(reg.begin_phone("q:1", &token, 0).unwrap_err(), code::BUSY);
    reg.settle("q:1", None);
    assert_eq!(reg.state_of("q:1"), Some(CardState::Open));
    assert!(reg.begin_phone("q:1", &token, 0).is_ok());
    // 手机持锁时桌面放锁不影响手机
    reg.settle("q:1", None);
    assert_eq!(reg.state_of("q:1"), Some(CardState::Phone));
}

#[test]
fn desktop_answer_first_closes_the_card() {
    let mut reg = Registry::default();
    let token = armed(&mut reg, "q:1", CardKind::SecretEnv);
    reg.claim_desktop("q:1");
    assert!(reg.settle("q:1", Some(close_reason::ANSWERED)));
    assert_eq!(
        reg.begin_phone("q:1", &token, 0).unwrap_err(),
        code::CARD_INVALID
    );
}

#[test]
fn expiry_has_a_safety_margin() {
    let mut reg = Registry::default();
    let mut expiring = card("q:1", CardKind::SecretEnv);
    expiring.expires_at = Some(10_000);
    let token = reg.arm(expiring, scope()).unwrap().unwrap().token;
    assert_eq!(
        reg.begin_phone("q:1", &token, 10_000 - EXPIRY_MARGIN_MS)
            .unwrap_err(),
        code::EXPIRED
    );
    assert!(reg
        .begin_phone("q:1", &token, 10_000 - EXPIRY_MARGIN_MS - 1)
        .is_ok());
}

#[test]
fn arm_has_a_ceiling() {
    let mut reg = Registry::default();
    for index in 0..MAX_ARMED_CARDS {
        armed(&mut reg, &format!("q:{index}"), CardKind::SecretEnv);
    }
    assert!(reg
        .arm(card("q:extra", CardKind::SecretEnv), scope())
        .is_err());
}

#[test]
fn sessions_track_capability_per_connection() {
    let mut reg = Registry::default();
    reg.session_opened("dev_a", 1, true);
    reg.session_opened("dev_b", 2, false);
    assert!(reg.capable("dev_a") && !reg.capable("dev_b"));
    assert_eq!(reg.capable_devices(), vec!["dev_a".to_owned()]);
    // 重连：新连接覆盖，旧连接结束不能把新连接的能力清掉
    reg.session_opened("dev_a", 3, true);
    reg.session_closed("dev_a", 1);
    assert!(reg.capable("dev_a"));
    reg.session_closed("dev_a", 3);
    assert!(!reg.capable("dev_a"));
}

#[test]
fn submit_must_match_the_registered_card_exactly() {
    let env = card("q:1", CardKind::SecretEnv);
    assert!(submit(env_body("t", "v")).check(&env).is_ok());
    let empty = submit(env_body("t", "")).check(&env).unwrap_err();
    assert_eq!(
        (empty.code, empty.reason.as_deref()),
        (code::FIELDS_INVALID, Some("API_KEY"))
    );
    let big = "x".repeat(crate::security::secret_env::MAX_VALUE_BYTES + 1);
    assert!(submit(env_body("t", &big)).check(&env).is_err());
    let mut extra = env_body("t", "v");
    extra["values"]["OTHER_NAME"] = serde_json::json!("v");
    let refused = submit(extra).check(&env).unwrap_err();
    assert_eq!(
        refused.reason.as_deref(),
        Some("values"),
        "不回显手机给的键名"
    );
    let mut wrong_action = env_body("t", "v");
    wrong_action["action"] = serde_json::json!("allow");
    assert_eq!(
        submit(wrong_action).check(&env).unwrap_err().code,
        code::BAD_REQUEST
    );
    // 手机不能改写入目标：多给的 domain / profile_id 一律无视，写入只用登记值
    let mut retarget = env_body("t", "v");
    retarget["profile_id"] = serde_json::json!("evil");
    assert!(submit(retarget).check(&env).is_ok());
}

#[test]
fn credential_and_grant_submits() {
    let login = card("q:1", CardKind::Credential);
    let ok = serde_json::json!({
        "need_id": "q:1", "card_token": "t", "action": "save",
        "username": " bot ", "password": CANARY,
    });
    assert!(submit(ok.clone()).check(&login).is_ok());
    let mut no_password = ok.clone();
    no_password["password"] = serde_json::json!("");
    assert_eq!(
        submit(no_password)
            .check(&login)
            .unwrap_err()
            .reason
            .as_deref(),
        Some("password")
    );
    let grant = card("q:2", CardKind::SecretEnvRemoteGrant);
    let allow = serde_json::json!({ "need_id": "q:2", "card_token": "t", "action": "allow" });
    assert!(submit(allow.clone()).check(&grant).is_ok());
    let mut smuggled = allow;
    smuggled["values"] = serde_json::json!({ "API_KEY": CANARY });
    assert!(submit(smuggled).check(&grant).is_err());
}

#[test]
fn malformed_frames_are_bad_requests() {
    for body in [
        serde_json::json!({}),
        serde_json::json!({ "need_id": "q:1" }),
        serde_json::json!({ "need_id": "q:1", "card_token": 5 }),
        serde_json::json!({ "need_id": "q:1", "card_token": "t", "values": [CANARY] }),
        serde_json::json!({ "need_id": "q:1", "card_token": "t", "values": { "A": 1 } }),
        serde_json::json!({ "need_id": "q:1", "card_token": "t", "password": 1 }),
    ] {
        let rejection = Submit::parse(&body).unwrap_err();
        assert_eq!(rejection, Rejection::new(code::BAD_REQUEST));
    }
}
