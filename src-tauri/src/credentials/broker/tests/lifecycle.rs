//! 撤销、登出与日志脱敏。

use super::*;

#[tokio::test]
async fn revocation_stops_issuing_and_reports_the_dead_context() {
    let sink = Arc::new(FakeSink::default());
    let b = broker(Arc::new(FakeRotator::default()), Arc::clone(&sink));
    let ctx = b.install_session(init(3600, 3600)).await;

    assert_eq!(
        b.revoke("logout", false).await.as_deref(),
        Some(ctx.as_str())
    );

    assert!(matches!(
        b.ensure_lease(LeaseRequest::default()).await,
        Err(LeaseError::NotAuthenticated)
    ));
    assert_eq!(sink.cleared.load(Ordering::SeqCst), 1);
    assert!(b.revoke("logout again", false).await.is_none());
}

#[tokio::test]
async fn logout_revokes_the_server_session_family_with_the_current_refresh_token() {
    // 前端已不再持有 RT，服务端 session family 只能由宿主撤销；漏掉这一步会把
    // 一条仍可刷新的会话留在服务端。
    let rotator = Arc::new(FakeRotator::default());
    let b = broker(Arc::clone(&rotator), Arc::new(FakeSink::default()));
    b.install_session(init(3600, 3600)).await;

    b.revoke("logout", true).await.expect("revoked");

    assert_eq!(
        rotator.seen_logout_tokens.lock().unwrap().clone(),
        vec!["rt-0"]
    );
}

#[tokio::test]
async fn failed_server_logout_still_clears_local_state() {
    // 断网时也必须能登出：否则用户会被困在一个已无凭据可用的界面里。
    let rotator = Arc::new(FakeRotator::default());
    rotator.logout_fails.store(true, Ordering::SeqCst);
    let sink = Arc::new(FakeSink::default());
    let b = broker(Arc::clone(&rotator), Arc::clone(&sink));
    b.install_session(init(3600, 3600)).await;

    b.revoke("logout", true).await.expect("revoked locally");

    assert_eq!(sink.cleared.load(Ordering::SeqCst), 1);
    assert!(matches!(
        b.ensure_lease(LeaseRequest::default()).await,
        Err(LeaseError::NotAuthenticated)
    ));
}

#[tokio::test]
async fn install_keeps_the_password_change_flag_in_snapshot_and_keyring() {
    // Q-91：标志由宿主持有，快照（多窗口 / 重载读的就是它）与落盘（重启恢复）都要带上。
    let sink = Arc::new(FakeSink::default());
    let b = broker(Arc::new(FakeRotator::default()), Arc::clone(&sink));
    let mut forced = init(3600, 3600);
    forced.must_change_password = true;
    b.install_session(forced).await;

    assert!(b.snapshot().await.expect("installed").must_change_password);
    let persisted = sink.writes.lock().unwrap().last().cloned();
    assert!(persisted.expect("persisted").must_change_password);

    b.install_session(init(3600, 3600)).await;
    let reinstalled = b.snapshot().await.expect("reinstalled");
    assert!(!reinstalled.must_change_password);
}

#[test]
fn short_never_leaks_full_identifiers() {
    assert_eq!(short(""), "-");
    assert_eq!(short("0123456789abcdef"), "01234567");
}
