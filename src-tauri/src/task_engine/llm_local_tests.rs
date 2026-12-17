use super::*;

#[test]
fn success_envelope_yields_the_whole_text_without_quota() {
    let reply = reply_of(
        200,
        r#"{"success":true,"data":{"content":"你好","stop_reason":"stop"}}"#,
    )
    .expect("success");
    assert_eq!(reply.text, "你好");
    assert_eq!(reply.quota, None);
    assert!(!reply.accounting_pending);
}

#[test]
fn error_envelope_keeps_code_and_message() {
    let failure = reply_of(
        200,
        r#"{"success":false,"error":"upstream said no","code":"PROVIDER_AUTH_FAILED","retryable":false}"#,
    )
    .unwrap_err();
    assert_eq!(
        failure,
        LlmFailure::Failed("PROVIDER_AUTH_FAILED: upstream said no".into())
    );
}

#[test]
fn credential_codes_are_auth_failures() {
    let failure = reply_of(
        200,
        r#"{"success":false,"error":"no session","code":"CREDENTIAL_NOT_AUTHENTICATED"}"#,
    )
    .unwrap_err();
    assert!(matches!(failure, LlmFailure::Auth(_)));
}

#[test]
fn non_json_error_falls_back_to_status() {
    assert_eq!(
        reply_of(502, "bad gateway").unwrap_err(),
        LlmFailure::Failed("HTTP 502".into())
    );
}

#[test]
fn success_status_without_content_is_a_failure() {
    assert!(reply_of(200, r#"{"success":true,"data":{}}"#).is_err());
}
