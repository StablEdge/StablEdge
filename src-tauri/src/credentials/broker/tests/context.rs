//! 登录上下文 / 企业语境校验与切换企业。

use super::*;

#[tokio::test]
async fn stale_auth_context_is_rejected_rather_than_silently_remapped() {
    let b = broker(
        Arc::new(FakeRotator::default()),
        Arc::new(FakeSink::default()),
    );
    let old_ctx = b.install_session(init(3600, 3600)).await;
    // 切账号：装一份新会话，旧上下文作废。
    b.install_session(init(3600, 3600)).await;

    let error = b
        .ensure_lease(LeaseRequest {
            auth_context_id: Some(old_ctx),
            ..Default::default()
        })
        .await
        .expect_err("must fail");

    assert!(matches!(error, LeaseError::ContextChanged { .. }));
    assert!(!error.retryable());
}

#[tokio::test]
async fn stale_company_scope_is_rejected_so_long_tasks_cannot_leak_across_tenants() {
    let b = broker(
        Arc::new(FakeRotator::default()),
        Arc::new(FakeSink::default()),
    );
    b.install_session(init(3600, 3600)).await;

    let error = b
        .ensure_lease(LeaseRequest {
            company_uuid: Some("company-OTHER".into()),
            ..Default::default()
        })
        .await
        .expect_err("must fail");

    assert!(matches!(error, LeaseError::ContextChanged { .. }));
}

#[tokio::test]
async fn switching_company_exchanges_a_new_enterprise_token_immediately() {
    // 切企业必须在返回前就完成 token 交换：留给下一次发流去发现失败，用户看到的
    // 是"切换成功然后对话报错"。
    let rotator = Arc::new(FakeRotator::with_refresh(vec![]).with_switch(vec![Ok(
        SwitchCompanyResult {
            access_token: token("ent-company-b", 3600),
            company_uuid: "company-b".into(),
        },
    )]));
    let b = broker(Arc::clone(&rotator), Arc::new(FakeSink::default()));
    b.install_session(init(3600, 3600)).await;

    let snapshot = b
        .switch_company("member-b", "company-b")
        .await
        .expect("switched");

    assert_eq!(snapshot.company_uuid, "company-b");
    assert_eq!(rotator.switch_calls.load(Ordering::SeqCst), 1);
    let lease = b
        .ensure_lease(LeaseRequest::default())
        .await
        .expect("lease");
    assert_eq!(lease.company_uuid, "company-b");
    // 换到的是新企业的 token，而不是安装时那份 company-a 的。
    assert_eq!(lease.token, token("ent-company-b", 3600));
}

#[tokio::test]
async fn a_failed_company_switch_never_leaves_the_old_enterprise_token_usable() {
    // 半途失败若保留旧企业 token，长任务的后续轮次会继续记到旧公司名下。
    let denied = || {
        Err(OpError {
            business_code: 403,
            http_status: 403,
            message: "not a member".into(),
        })
    };
    let rotator = Arc::new(FakeRotator::with_refresh(vec![]).with_switch(vec![denied(), denied()]));
    let b = broker(Arc::clone(&rotator), Arc::new(FakeSink::default()));
    b.install_session(init(3600, 3600)).await;

    assert!(b.switch_company("member-b", "company-b").await.is_err());

    // 后续申请不得拿到旧企业的凭据；必须继续因为无法换取新企业 token 而失败。
    let error = b
        .ensure_lease(LeaseRequest::default())
        .await
        .expect_err("must not serve the previous company");
    assert!(!matches!(error, LeaseError::NotAuthenticated));
}

#[tokio::test]
async fn switching_company_requires_a_member_identifier() {
    let b = broker(
        Arc::new(FakeRotator::default()),
        Arc::new(FakeSink::default()),
    );
    b.install_session(init(3600, 3600)).await;

    assert!(matches!(
        b.switch_company("  ", "company-b").await,
        Err(LeaseError::SessionInvalid(_))
    ));
}
