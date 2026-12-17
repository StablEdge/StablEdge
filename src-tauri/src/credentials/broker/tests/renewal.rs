//! 租约签发、续期与失败分类。

use super::super::renewal::classify_op_error;
use super::*;
use crate::credentials::userbackend;

#[tokio::test]
async fn refuses_to_issue_without_a_session() {
    let b = broker(
        Arc::new(FakeRotator::default()),
        Arc::new(FakeSink::default()),
    );
    let error = b
        .ensure_lease(LeaseRequest::default())
        .await
        .expect_err("must fail");
    assert!(matches!(error, LeaseError::NotAuthenticated));
    assert!(error.requires_reauth());
}

#[tokio::test]
async fn fresh_credentials_are_served_without_any_rotation() {
    let rotator = Arc::new(FakeRotator::default());
    let b = broker(Arc::clone(&rotator), Arc::new(FakeSink::default()));
    b.install_session(init(3600, 3600)).await;

    let lease = b
        .ensure_lease(LeaseRequest::default())
        .await
        .expect("lease");

    assert!(lease.satisfies(jwt::now_secs(), DEFAULT_MINIMUM_TTL_SECS));
    assert_eq!(lease.company_uuid, "company-1");
    assert_eq!(rotator.refresh_calls.load(Ordering::SeqCst), 0);
    assert_eq!(rotator.switch_calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn renews_when_the_enterprise_token_is_about_to_expire() {
    // 企业 token 只剩 10 秒：正是旧方案"流到一半 401"的窗口。
    let rotator = Arc::new(
        FakeRotator::with_refresh(vec![Ok(refreshed(token("user-1", 3600), "rt-1"))]).with_switch(
            vec![Ok(SwitchCompanyResult {
                access_token: token("ent-1", 3600),
                company_uuid: "company-1".into(),
            })],
        ),
    );
    let sink = Arc::new(FakeSink::default());
    let b = broker(Arc::clone(&rotator), Arc::clone(&sink));
    b.install_session(init(3600, 10)).await;

    let lease = b
        .ensure_lease(LeaseRequest::default())
        .await
        .expect("lease");

    assert!(lease.satisfies(jwt::now_secs(), DEFAULT_MINIMUM_TTL_SECS));
    assert_eq!(rotator.switch_calls.load(Ordering::SeqCst), 1);
    // 用户 token 还很新，不该被无谓地刷掉。
    assert_eq!(rotator.refresh_calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn refreshes_the_user_token_before_switching_company() {
    // 用户 token 也快过期时，必须先 refresh 再 switch_company——否则
    // switch_company 会拿着过期的 user-first token 撞 401。
    let rotator = Arc::new(
        FakeRotator::with_refresh(vec![Ok(refreshed(token("user-1", 3600), "rt-1"))]).with_switch(
            vec![Ok(SwitchCompanyResult {
                access_token: token("ent-1", 3600),
                company_uuid: "company-1".into(),
            })],
        ),
    );
    let sink = Arc::new(FakeSink::default());
    let b = broker(Arc::clone(&rotator), Arc::clone(&sink));
    b.install_session(init(5, 5)).await;

    b.ensure_lease(LeaseRequest::default())
        .await
        .expect("lease");

    assert_eq!(rotator.refresh_calls.load(Ordering::SeqCst), 1);
    assert_eq!(rotator.switch_calls.load(Ordering::SeqCst), 1);
    // switch_company 收到的必须是刚换来的 user token；拿过期那份去换企业
    // token 会必然撞 401，正是要根除的那类无谓失败。
    let seen = rotator.seen_user_tokens.lock().unwrap().clone();
    assert_eq!(seen.len(), 1);
    assert!(jwt::remaining_secs(&seen[0], jwt::now_secs()) > USER_TOKEN_RENEW_MARGIN_SECS);
}

#[tokio::test]
async fn rotated_refresh_token_is_persisted_before_switch_company_runs() {
    // RT 轮转后旧值立刻失效。若 switch_company 失败时丢掉新 RT，会话就永久
    // 死掉——所以刷新中间态必须先落盘。
    let rotator = Arc::new(
        FakeRotator::with_refresh(vec![
            // 第一次换到的 user token 也很短命，好让第二次调用必须再刷一次，
            // 从而暴露"是否重放了已失效的 rt-0"。
            Ok(refreshed(token("user-1", 5), "rt-1")),
            Ok(refreshed(token("user-2", 3600), "rt-2")),
        ])
        .with_switch(vec![
            Err(OpError {
                business_code: -500,
                http_status: 500,
                message: "boom".into(),
            }),
            Ok(SwitchCompanyResult {
                access_token: token("ent-2", 3600),
                company_uuid: "company-1".into(),
            }),
        ]),
    );
    let sink = Arc::new(FakeSink::default());
    let b = broker(Arc::clone(&rotator), Arc::clone(&sink));
    b.install_session(init(5, 5)).await;

    let error = b
        .ensure_lease(LeaseRequest::default())
        .await
        .expect_err("switch fails");
    assert!(matches!(error, LeaseError::Transient(_)));

    // switch_company 失败了，但新 RT 必须已经落盘——否则 rt-0 已在服务端失效、
    // rt-1 又只在内存里，会话会永久死掉。
    let after_failure = sink.writes.lock().unwrap().clone();
    assert_eq!(after_failure.len(), 2);
    assert_eq!(after_failure[0].refresh_token, "rt-0");
    assert_eq!(after_failure[1].refresh_token, "rt-1");
    assert_eq!(
        after_failure[1].refresh_expires_at.as_deref(),
        Some("2030-01-01T00:00:00Z")
    );

    // 第二次续期必须用 rt-1，绝不重放已失效的 rt-0（那会撞 4220 并撤销整条
    // session family）。
    b.ensure_lease(LeaseRequest::default())
        .await
        .expect("second attempt succeeds");
    let seen = rotator.seen_refresh_tokens.lock().unwrap().clone();
    assert_eq!(seen, vec!["rt-0", "rt-1"]);
}

#[tokio::test]
async fn concurrent_requests_trigger_a_single_refresh() {
    let rotator = Arc::new(
        FakeRotator::with_refresh(vec![Ok(refreshed(token("user-1", 3600), "rt-1"))]).with_switch(
            vec![Ok(SwitchCompanyResult {
                access_token: token("ent-1", 3600),
                company_uuid: "company-1".into(),
            })],
        ),
    );
    let b = Arc::new(broker(Arc::clone(&rotator), Arc::new(FakeSink::default())));
    b.install_session(init(5, 5)).await;

    let mut handles = Vec::new();
    for _ in 0..100 {
        let broker = Arc::clone(&b);
        handles.push(tokio::spawn(async move {
            broker.ensure_lease(LeaseRequest::default()).await
        }));
    }
    // 任务已并发跑起来，逐个 join 不影响并发度，只是收集结果。
    for handle in handles {
        handle.await.expect("task").expect("lease");
    }
    // single-flight：100 个并发请求只允许一次 refresh、一次 switch。
    assert_eq!(rotator.refresh_calls.load(Ordering::SeqCst), 1);
    assert_eq!(rotator.switch_calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn rejected_refresh_token_kills_the_session_instead_of_retrying() {
    let rotator = Arc::new(FakeRotator::with_refresh(vec![Err(OpError {
        business_code: userbackend::code::REFRESH_REPLAYED,
        http_status: 401,
        message: "replayed".into(),
    })]));
    let b = broker(Arc::clone(&rotator), Arc::new(FakeSink::default()));
    b.install_session(init(5, 5)).await;

    let error = b
        .ensure_lease(LeaseRequest::default())
        .await
        .expect_err("must fail");

    assert!(matches!(error, LeaseError::SessionInvalid(_)));
    assert!(error.requires_reauth());
    assert!(!error.retryable());
}

#[tokio::test]
async fn network_failure_is_transient_and_never_yields_a_stale_token() {
    let rotator = Arc::new(FakeRotator::with_refresh(vec![Err(OpError {
        business_code: 0,
        http_status: 0,
        message: "connection reset".into(),
    })]));
    let b = broker(Arc::clone(&rotator), Arc::new(FakeSink::default()));
    b.install_session(init(5, 5)).await;

    let error = b
        .ensure_lease(LeaseRequest::default())
        .await
        .expect_err("must fail");

    assert!(matches!(error, LeaseError::Transient(_)));
    assert!(error.retryable());
    assert!(!error.requires_reauth());
    // 关键：失败路径不返回租约，因此不可能把过期 token 递给 Sidecar。
}

#[tokio::test]
async fn generation_advances_monotonically_across_renewals() {
    let rotator = Arc::new(
        FakeRotator::with_refresh(vec![Ok(refreshed(token("user-1", 3600), "rt-1"))]).with_switch(
            vec![Ok(SwitchCompanyResult {
                access_token: token("ent-1", 3600),
                company_uuid: "company-1".into(),
            })],
        ),
    );
    let b = broker(rotator, Arc::new(FakeSink::default()));
    b.install_session(init(5, 5)).await;
    let first = b.snapshot().await.expect("snapshot").generation;

    let lease = b
        .ensure_lease(LeaseRequest::default())
        .await
        .expect("lease");

    // 重试逻辑靠 generation 判断"确实拿到了更新的凭据"，因此必须严格递增。
    assert!(lease.generation > first);
}

#[tokio::test]
async fn persist_failure_keeps_the_old_session_and_reports_transient() {
    let rotator = Arc::new(FakeRotator::with_refresh(vec![Ok(refreshed(
        token("user-1", 3600),
        "rt-1",
    ))]));
    let sink = Arc::new(FakeSink::default());
    let b = broker(rotator, Arc::clone(&sink));
    b.install_session(init(5, 5)).await;
    sink.fail.store(true, Ordering::SeqCst);

    let error = b
        .ensure_lease(LeaseRequest::default())
        .await
        .expect_err("must fail");

    assert!(matches!(error, LeaseError::Transient(_)));
    assert!(error.retryable());
}

#[tokio::test]
async fn requested_ttl_is_clamped_to_a_sane_range() {
    let rotator = Arc::new(FakeRotator::default());
    let b = broker(Arc::clone(&rotator), Arc::new(FakeSink::default()));
    b.install_session(init(3600, 3600)).await;

    // 要求一个荒谬的 TTL 不会变成刷新风暴：被夹到上限后仍由现有 token 满足。
    let lease = b
        .ensure_lease(LeaseRequest {
            minimum_ttl_secs: Some(i64::MAX),
            ..Default::default()
        })
        .await
        .expect("lease");
    assert_eq!(rotator.refresh_calls.load(Ordering::SeqCst), 0);
    assert!(lease.satisfies(jwt::now_secs(), MAX_MINIMUM_TTL_SECS));
}

#[tokio::test]
async fn personal_context_needs_no_company_switch() {
    let rotator = Arc::new(FakeRotator::default());
    let b = broker(Arc::clone(&rotator), Arc::new(FakeSink::default()));
    let mut personal = init(3600, 0);
    personal.company_uuid = String::new();
    personal.company_user_uuid = String::new();
    b.install_session(personal).await;

    let lease = b
        .ensure_lease(LeaseRequest::default())
        .await
        .expect("lease");

    assert!(lease.company_uuid.is_empty());
    assert_eq!(rotator.switch_calls.load(Ordering::SeqCst), 0);
    assert!(!lease.token.is_empty());
}

#[test]
fn op_errors_map_to_actionable_lease_errors() {
    assert!(matches!(
        classify_op_error(OpError {
            business_code: 0,
            http_status: 0,
            message: "dns".into()
        }),
        LeaseError::Transient(_)
    ));
    assert!(matches!(
        classify_op_error(OpError {
            business_code: userbackend::code::REFRESH_INVALID,
            http_status: 401,
            message: "invalid".into()
        }),
        LeaseError::SessionInvalid(_)
    ));
    // 5xx 是服务端自身故障，不能把用户踢回登录页。
    assert!(matches!(
        classify_op_error(OpError {
            business_code: -503,
            http_status: 503,
            message: "unavailable".into()
        }),
        LeaseError::Transient(_)
    ));
}
