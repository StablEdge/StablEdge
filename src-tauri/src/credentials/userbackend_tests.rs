//! userbackend op 客户端的包络解析与失败分类测试（从 `userbackend.rs` 拆出）。

use super::*;

fn envelope(json: &str) -> Option<Envelope> {
    serde_json::from_str(json).ok()
}

#[test]
fn unwraps_successful_envelope_data() {
    let data =
        unwrap_envelope(200, envelope(r#"{"code":0,"data":{"access_token":"AT"}}"#)).expect("ok");
    assert_eq!(string_field(&data, "access_token"), "AT");
}

#[test]
fn surfaces_business_code_over_http_status() {
    // refresh 重放是 4220 + HTTP 401：只看状态码会把它当成"token 过期，再刷
    // 一次就好"，而它实际要求立刻回登录页。
    let error = unwrap_envelope(
        401,
        envelope(r#"{"code":4220,"message":"refresh token replayed"}"#),
    )
    .expect_err("must fail");
    assert_eq!(error.business_code, code::REFRESH_REPLAYED);
    assert_eq!(error.http_status, 401);
    assert!(error.is_refresh_rejected());
    assert!(!error.is_network());
}

#[test]
fn synthesizes_negative_code_when_envelope_is_missing() {
    // 网关 HTML 错误页解析不出包络；合成码取负值，不会与真实业务码撞号。
    let error = unwrap_envelope(502, None).expect_err("must fail");
    assert_eq!(error.business_code, -502);
    assert_eq!(error.http_status, 502);
    assert!(!error.is_refresh_rejected());
    assert!(!error.is_client_rejected());
}

#[test]
fn treats_error_status_without_code_as_failure() {
    let error =
        unwrap_envelope(403, envelope(r#"{"message":"forbidden"}"#)).expect_err("must fail");
    assert_eq!(error.business_code, -403);
    assert_eq!(error.message, "forbidden");
    assert!(error.is_client_rejected());
}

#[test]
fn accepts_success_without_envelope_code() {
    let data = unwrap_envelope(200, envelope(r#"{"data":{"access_token":"X"}}"#)).expect("ok");
    assert_eq!(string_field(&data, "access_token"), "X");
}

#[test]
fn password_change_gate_is_recognized_before_client_rejection() {
    let raw = r#"{"code":4223,"message":"password change required",
        "data":{"error":"PASSWORD_CHANGE_REQUIRED","details":{"allowed_ops":["change_password"]}}}"#;
    let error = unwrap_envelope(403, envelope(raw)).expect_err("must fail");
    assert_eq!(error.business_code, code::PASSWORD_CHANGE_REQUIRED);
    assert!(error.is_password_change_required());
    assert!(error
        .message
        .starts_with("error=PASSWORD_CHANGE_REQUIRED: "));
    assert!(!error.is_refresh_rejected());
}

#[test]
fn password_change_gate_without_code_is_normalized_to_4223() {
    let raw = r#"{"message":"blocked","data":{"error":"PASSWORD_CHANGE_REQUIRED"}}"#;
    let error = unwrap_envelope(403, envelope(raw)).expect_err("must fail");
    assert_eq!(error.business_code, code::PASSWORD_CHANGE_REQUIRED);
    assert!(error.is_password_change_required());
    // 4223 只在 403 下算门禁；401 + 4223 不归一（契约里不存在这种组合）。
    let other = unwrap_envelope(401, envelope(r#"{"code":4223}"#)).expect_err("must fail");
    assert!(!other.is_password_change_required());
}

#[test]
fn network_failures_are_distinguishable_from_rejections() {
    let error = OpError::network("connection refused");
    assert!(error.is_network());
    assert!(!error.is_refresh_rejected());
    assert!(!error.is_client_rejected());
}
