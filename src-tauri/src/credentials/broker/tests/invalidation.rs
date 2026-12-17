//! 他处改密后的会话失效标记（内测问题 0077）。

use super::*;

fn assert_password_changed(error: LeaseError) {
    match error {
        LeaseError::SessionInvalid(detail) => {
            assert!(detail.contains("error=PASSWORD_CHANGED"), "{detail}")
        }
        other => panic!("expected SessionInvalid, got {other:?}"),
    }
}

#[tokio::test]
async fn invalidated_session_rejects_leases_without_refreshing() {
    let rotator = Arc::new(FakeRotator::default());
    let b = broker(Arc::clone(&rotator), Arc::new(FakeSink::default()));
    let ctx = b.install_session(init(10, 10)).await;

    assert_eq!(b.invalidate_session().await, Some(ctx));
    // token 即将过期本该触发 refresh；失效后不能再去撞必然的 4221。
    assert_password_changed(b.ensure_lease(LeaseRequest::default()).await.unwrap_err());
    assert_eq!(rotator.refresh_calls.load(Ordering::SeqCst), 0);
    assert_password_changed(b.switch_company("cu-2", "company-2").await.unwrap_err());
}

#[tokio::test]
async fn invalidation_is_reported_once_per_context() {
    let b = broker(
        Arc::new(FakeRotator::default()),
        Arc::new(FakeSink::default()),
    );
    assert_eq!(b.invalidate_session().await, None, "no session yet");
    b.install_session(init(3600, 3600)).await;

    assert!(b.invalidate_session().await.is_some());
    assert_eq!(b.invalidate_session().await, None);
}

#[tokio::test]
async fn relogin_clears_the_mark() {
    let b = broker(
        Arc::new(FakeRotator::default()),
        Arc::new(FakeSink::default()),
    );
    b.install_session(init(3600, 3600)).await;
    b.invalidate_session().await;

    b.install_session(init(3600, 3600)).await;
    assert!(b.ensure_lease(LeaseRequest::default()).await.is_ok());
}

#[tokio::test]
async fn revoke_clears_the_mark() {
    let b = broker(
        Arc::new(FakeRotator::default()),
        Arc::new(FakeSink::default()),
    );
    b.install_session(init(3600, 3600)).await;
    b.invalidate_session().await;

    b.revoke("dead_session", false).await;
    assert!(b.invalidated.lock().unwrap().is_none());
    assert!(matches!(
        b.ensure_lease(LeaseRequest::default()).await,
        Err(LeaseError::NotAuthenticated)
    ));
}

#[tokio::test]
async fn account_switch_clears_the_mark_but_same_scope_rebind_keeps_it() {
    let b = broker(
        Arc::new(FakeRotator::default()),
        Arc::new(FakeSink::default()),
    );
    b.install_session(init(3600, 3600)).await;
    b.invalidate_session().await;

    // 同账号同企业的作用域重绑不是重新登录，标记必须保留。
    b.rebind_account_scope("user-1", "company-1").await;
    assert_password_changed(b.ensure_lease(LeaseRequest::default()).await.unwrap_err());

    b.rebind_account_scope("user-2", "company-9").await;
    assert!(b.invalidated.lock().unwrap().is_none());
}
