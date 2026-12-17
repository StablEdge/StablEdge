//! UB 首次登录强制改密（Q-91）：失败分类、租约门禁与标志翻转。

use super::*;
use crate::credentials::userbackend::code;

fn gate_error() -> OpError {
    OpError {
        business_code: code::PASSWORD_CHANGE_REQUIRED,
        http_status: 403,
        message: "error=PASSWORD_CHANGE_REQUIRED: password change required".into(),
    }
}

#[test]
fn gate_rejection_is_classified_before_client_rejection() {
    let error = super::super::renewal::classify_op_error(gate_error());
    assert!(matches!(error, LeaseError::PasswordChangeRequired(_)));
    assert_eq!(error.code(), "CREDENTIAL_PASSWORD_CHANGE_REQUIRED");
    assert!(!error.retryable());
    assert!(!error.requires_reauth());
    assert!(error.to_string().contains("code=4223 status=403"));

    // 其它 403 仍按凭据被拒处理，不受门禁分支影响。
    let other = super::super::renewal::classify_op_error(OpError {
        business_code: 4506,
        http_status: 403,
        message: "realname required".into(),
    });
    assert!(matches!(other, LeaseError::SessionInvalid(_)));
}

fn forced_init() -> SessionInit {
    SessionInit {
        must_change_password: true,
        ..init(3600, 3600)
    }
}

fn user_first() -> LeaseRequest {
    LeaseRequest {
        scope: TokenScope::UserFirst,
        ..Default::default()
    }
}

fn flagged(flag: Option<bool>) -> RefreshResult {
    RefreshResult {
        must_change_password: flag,
        ..refreshed(token("user-1", 3600), "rt-1")
    }
}

#[tokio::test]
async fn flagged_session_issues_user_first_but_rejects_effective() {
    let rotator = Arc::new(FakeRotator::default());
    let b = broker(Arc::clone(&rotator), Arc::new(FakeSink::default()));
    b.install_session(forced_init()).await;

    let lease = b.ensure_lease(user_first()).await.expect("user-first");
    assert!(!lease.token.is_empty());
    let error = b
        .ensure_lease(LeaseRequest::default())
        .await
        .expect_err("effective must be gated");
    assert!(matches!(error, LeaseError::PasswordChangeRequired(_)));
    assert!(!error.requires_reauth());
    assert!(b.password_change_required().await);
    // 门禁在本地判定，不打 UB。
    assert_eq!(rotator.refresh_calls.load(Ordering::SeqCst), 0);
    assert_eq!(rotator.switch_calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn refresh_response_false_clears_the_flag_and_restores_effective() {
    let rotator = Arc::new(FakeRotator::with_refresh(vec![Ok(flagged(Some(false)))]));
    let sink = Arc::new(FakeSink::default());
    let b = broker(Arc::clone(&rotator), Arc::clone(&sink));
    b.install_session(forced_init()).await;

    let snapshot = b.refresh_session().await.expect("refresh");
    assert!(!snapshot.must_change_password);
    assert!(!b.password_change_required().await);
    let persisted = sink.writes.lock().unwrap().last().cloned().expect("write");
    assert!(!persisted.must_change_password);
    assert_eq!(persisted.refresh_token, "rt-1");
    b.ensure_lease(LeaseRequest::default())
        .await
        .expect("effective restored");
}

#[tokio::test]
async fn refresh_without_the_field_keeps_the_flag() {
    let rotator = Arc::new(FakeRotator::with_refresh(vec![Ok(flagged(None))]));
    let b = broker(Arc::clone(&rotator), Arc::new(FakeSink::default()));
    b.install_session(forced_init()).await;

    let snapshot = b.refresh_session().await.expect("refresh");
    assert!(snapshot.must_change_password, "只有响应里的 false 能清标志");
}

#[tokio::test]
async fn rejection_marks_the_flag_once_and_persists_it() {
    let sink = Arc::new(FakeSink::default());
    let b = broker(Arc::new(FakeRotator::default()), Arc::clone(&sink));
    assert!(!b.mark_password_change_required().await, "未登录时不翻转");
    b.install_session(init(3600, 3600)).await;

    assert!(b.mark_password_change_required().await);
    assert!(!b.mark_password_change_required().await, "同值不重复翻转");
    let persisted = sink.writes.lock().unwrap().last().cloned().expect("write");
    assert!(persisted.must_change_password);
    let error = b
        .ensure_lease(LeaseRequest::default())
        .await
        .expect_err("gated after rejection");
    assert!(matches!(error, LeaseError::PasswordChangeRequired(_)));
}

#[tokio::test]
async fn refresh_that_sets_the_flag_keeps_the_rotated_token_and_stops_effective() {
    let rotator = Arc::new(FakeRotator::with_refresh(vec![Ok(flagged(Some(true)))]));
    let sink = Arc::new(FakeSink::default());
    let b = broker(Arc::clone(&rotator), Arc::clone(&sink));
    b.install_session(init(5, 5)).await;

    let error = b
        .ensure_lease(LeaseRequest::default())
        .await
        .expect_err("gated by refresh response");
    assert!(matches!(error, LeaseError::PasswordChangeRequired(_)));
    // RT 已在服务端轮转，必须先落盘；企业 token 不去换（switch_company 不在放行列表）。
    let persisted = sink.writes.lock().unwrap().last().cloned().expect("write");
    assert_eq!(persisted.refresh_token, "rt-1");
    assert!(persisted.must_change_password);
    assert_eq!(rotator.switch_calls.load(Ordering::SeqCst), 0);
    b.ensure_lease(user_first()).await.expect("user-first");
}

#[tokio::test]
async fn switch_company_is_refused_while_flagged() {
    let rotator = Arc::new(FakeRotator::default());
    let b = broker(Arc::clone(&rotator), Arc::new(FakeSink::default()));
    b.install_session(forced_init()).await;

    let error = b
        .switch_company("cu-2", "company-2")
        .await
        .expect_err("gated");
    assert!(matches!(error, LeaseError::PasswordChangeRequired(_)));
    assert_eq!(rotator.switch_calls.load(Ordering::SeqCst), 0);
    let snapshot = b.snapshot().await.expect("session kept");
    assert_eq!(snapshot.company_uuid, "company-1");
}
