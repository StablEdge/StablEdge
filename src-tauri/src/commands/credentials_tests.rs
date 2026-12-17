//! `credential_*` 命令的会话 payload / view 契约（Q-91 强制改密标志）。

use super::*;
use crate::credentials::CredentialSnapshot;

/// 0.4.5 之前前端发出的安装 payload：没有 `mustChangePassword`。
fn legacy_payload() -> serde_json::Value {
    serde_json::json!({
        "baseUrl": "https://api.example/api/v1",
        "backendUrl": "https://api.example",
        "agentBackendUrl": "https://dab.example",
        "userUuid": "user-1",
        "userAccess": "user-access",
        "refreshToken": "refresh-token",
    })
}

fn snapshot(must_change_password: bool) -> CredentialSnapshot {
    CredentialSnapshot {
        auth_context_id: "ctx-1".into(),
        generation: 7,
        base_url: "https://api.example/api/v1".into(),
        user_uuid: "user-1".into(),
        username: Some("alice".into()),
        company_uuid: String::new(),
        backend_url: "https://api.example".into(),
        agent_backend_url: "https://dab.example".into(),
        token_expires_at: 1_700_000_000,
        must_change_password,
    }
}

#[test]
fn payload_without_must_change_password_defaults_to_false() {
    let payload: CredentialSessionPayload =
        serde_json::from_value(legacy_payload()).expect("legacy payload must still deserialize");
    assert!(!payload.must_change_password);
}

#[test]
fn payload_reads_camel_case_must_change_password() {
    let mut raw = legacy_payload();
    raw["mustChangePassword"] = serde_json::Value::Bool(true);
    let payload: CredentialSessionPayload = serde_json::from_value(raw).expect("payload");
    assert!(payload.must_change_password);
}

fn payload_from(raw: serde_json::Value) -> CredentialSessionPayload {
    serde_json::from_value(raw).expect("payload")
}

#[test]
fn checked_session_init_rejects_missing_tokens_and_member_id() {
    let mut no_refresh = legacy_payload();
    no_refresh["refreshToken"] = serde_json::Value::from("  ");
    let error = install::checked_session_init(payload_from(no_refresh), "dev".into()).unwrap_err();
    assert_eq!(error.code, codes::SESSION_INVALID_ARGUMENT);

    let mut enterprise = legacy_payload();
    enterprise["companyUuid"] = serde_json::Value::from("company-1");
    let error = install::checked_session_init(payload_from(enterprise), "dev".into()).unwrap_err();
    assert_eq!(error.code, codes::SESSION_INVALID_ARGUMENT);

    let init = install::checked_session_init(payload_from(legacy_payload()), "dev".into())
        .expect("valid personal payload");
    assert_eq!(init.device_id, "dev");
    assert!(init.company_uuid.is_empty());
}

/// 会话写进去读不回来时，前端拿到的是「钥匙串没有存处」这一类，原因是 `not_persisted`。
#[test]
fn unpersisted_session_reports_keyring_unavailable() {
    let error = install::not_persisted_error("readback mismatch".into());
    assert_eq!(error.code, session_keyring::codes::KEYRING_UNAVAILABLE);
    let reason = error.details.and_then(|details| details.key);
    assert_eq!(reason.as_deref(), Some("not_persisted"));
}

#[tokio::test]
async fn storable_check_is_skipped_where_durable_sessions_are_not_required() {
    let refusing = std::sync::Arc::new(crate::security::ApiKeyStore::in_memory_refusing(|| {
        crate::security::error::SecurityError::KeyringLocked(
            crate::security::error::KeyringLockedReason::Locked,
        )
    }));
    let outcome = install::ensure_storable(refusing).await;
    assert_eq!(outcome.is_err(), install::DURABLE_SESSION_REQUIRED);
}

#[test]
fn view_reports_must_change_password_from_snapshot() {
    let forced = CredentialSessionView::from(snapshot(true));
    assert!(forced.must_change_password);
    let json = serde_json::to_value(&forced).expect("serialize view");
    assert_eq!(json["mustChangePassword"], serde_json::Value::Bool(true));

    let normal = serde_json::to_value(CredentialSessionView::from(snapshot(false))).expect("view");
    assert_eq!(normal["mustChangePassword"], serde_json::Value::Bool(false));
    assert_eq!(normal["authContextId"], "ctx-1");
}

/// `credential_session_install_inner` 的参数校验（方案 C 1c 拆出，不碰宿主状态）：
/// `baseUrl` 为空或全是空白时先于源站白名单报 `CREDENTIAL_SESSION_INVALID_ARGUMENT`。
#[test]
fn install_rejects_blank_base_url_before_touching_host() {
    for base_url in ["", "   "] {
        let mut raw = legacy_payload();
        raw["baseUrl"] = serde_json::Value::String(base_url.to_owned());
        let payload: CredentialSessionPayload = serde_json::from_value(raw).expect("payload");
        let error = session::validate_install(payload, "dev".into())
            .expect_err("blank baseUrl must fail");
        assert_eq!(error.code, codes::SESSION_INVALID_ARGUMENT);
    }
}
