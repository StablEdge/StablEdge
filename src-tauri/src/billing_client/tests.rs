use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use super::*;

const FIRST_TOKEN: &str = "t1";
const RENEWED_TOKEN: &str = "t2";

/// 固定应答的 Port：记租约次数和请求次数；续期给 `renewed`（和第一份相同就是「没换」）。
struct MockPort {
    leases: AtomicUsize,
    gets: AtomicUsize,
    renewed: &'static str,
    replies: Mutex<VecDeque<UbReply>>,
    /// 每次取租约要的 token 种类。
    scopes: Mutex<Vec<TokenScope>>,
    /// 每次请求的路径。
    paths: Mutex<Vec<String>>,
}

impl MockPort {
    fn new(renewed: &'static str, replies: Vec<UbReply>) -> Self {
        Self {
            leases: AtomicUsize::new(0),
            gets: AtomicUsize::new(0),
            renewed,
            replies: Mutex::new(replies.into()),
            scopes: Mutex::new(Vec::new()),
            paths: Mutex::new(Vec::new()),
        }
    }

    fn leases(&self) -> usize {
        self.leases.load(Ordering::SeqCst)
    }

    fn gets(&self) -> usize {
        self.gets.load(Ordering::SeqCst)
    }
}

impl Port for MockPort {
    fn lease<'a>(
        &'a self,
        scope: TokenScope,
        rejected: Option<&'a Lease>,
    ) -> BoxFuture<'a, Result<Lease, LeaseError>> {
        self.leases.fetch_add(1, Ordering::SeqCst);
        self.scopes.lock().unwrap().push(scope);
        let lease = match rejected {
            None => Lease::for_tests(FIRST_TOKEN, 1),
            Some(_) if self.renewed == FIRST_TOKEN => Lease::for_tests(FIRST_TOKEN, 1),
            Some(_) => Lease::for_tests(self.renewed, 2),
        };
        Box::pin(std::future::ready(Ok(lease)))
    }

    fn get<'a>(
        &'a self,
        _lease: &'a Lease,
        path: &'a str,
    ) -> BoxFuture<'a, Result<UbReply, OpError>> {
        self.gets.fetch_add(1, Ordering::SeqCst);
        self.paths.lock().unwrap().push(path.to_owned());
        let reply = self
            .replies
            .lock()
            .unwrap()
            .pop_front()
            .expect("scripted reply");
        Box::pin(std::future::ready(Ok(reply)))
    }
}

fn reply(http_status: u16, body: Value) -> UbReply {
    UbReply {
        http_status,
        body: Some(body),
    }
}

fn quota_body() -> Value {
    json!({"code": 0, "data": {"quota": {
        "yyyymm": 202611, "budget": "10", "used": "4", "remaining": "6", "source": "member",
    }}})
}

#[tokio::test]
async fn enterprise_context_401_is_neither_renewed_nor_resent() {
    let shapes = [
        json!({"code": 4010, "message": "x", "data": {"error": "ENTERPRISE_CONTEXT_REQUIRED"}}),
        json!({"detail": {"error": "ENTERPRISE_CONTEXT_REQUIRED"}}),
        json!({"code": 4010, "message": "enterprise context required"}),
        json!({"detail": "Enterprise context required"}),
    ];
    for body in shapes {
        let port = MockPort::new(RENEWED_TOKEN, vec![reply(401, body.clone())]);
        let error = entitlement_with(&port).await.unwrap_err();
        assert_eq!(error.code, wire::ENTERPRISE_CONTEXT_REQUIRED, "{body}");
        assert_eq!(port.leases(), 1, "{body}");
        assert_eq!(port.gets(), 1, "{body}");
    }
}

#[tokio::test]
async fn token_401_renews_once_and_uses_the_second_reply() {
    let port = MockPort::new(
        RENEWED_TOKEN,
        vec![reply(401, json!({})), reply(200, quota_body())],
    );
    let result = entitlement_with(&port).await.unwrap();
    assert_eq!(result["quota"]["remaining"], "6");
    assert_eq!(port.leases(), 2);
    assert_eq!(port.gets(), 2);
}

#[tokio::test]
async fn unchanged_renewal_is_not_resent_and_a_second_401_needs_sign_in() {
    let same = MockPort::new(FIRST_TOKEN, vec![reply(401, json!({}))]);
    assert_eq!(
        entitlement_with(&same).await.unwrap_err().code,
        wire::AUTH_REQUIRED
    );
    assert_eq!(same.gets(), 1);

    let twice = MockPort::new(
        RENEWED_TOKEN,
        vec![reply(401, json!({})), reply(401, json!({}))],
    );
    assert_eq!(
        entitlement_with(&twice).await.unwrap_err().code,
        wire::AUTH_REQUIRED
    );
    assert_eq!(twice.leases(), 2);
    assert_eq!(twice.gets(), 2);
}

#[tokio::test]
async fn password_changed_401_needs_sign_in_without_renewal() {
    let body = json!({"code": 4010, "data": {"error": "PASSWORD_CHANGED"}});
    let port = MockPort::new(RENEWED_TOKEN, vec![reply(401, body)]);
    assert_eq!(
        entitlement_with(&port).await.unwrap_err().code,
        wire::AUTH_REQUIRED
    );
    assert_eq!(port.leases(), 1);
}

#[tokio::test]
async fn missing_or_malformed_quota_is_null() {
    let port = MockPort::new(
        RENEWED_TOKEN,
        vec![reply(200, json!({"code": 0, "data": {}}))],
    );
    assert_eq!(
        entitlement_with(&port).await.unwrap(),
        json!({"quota": null})
    );
}

#[test]
fn business_codes_and_statuses_map_to_wire_codes() {
    let cases = [
        (reply(403, json!({"code": 4821})), wire::FORBIDDEN),
        (reply(503, json!({"code": 4822})), wire::UNAVAILABLE),
        (reply(403, json!({"code": 4031})), wire::FORBIDDEN),
        (
            UbReply {
                http_status: 502,
                body: None,
            },
            wire::UNAVAILABLE,
        ),
        (reply(400, json!({"code": 4001})), wire::FAILED),
        (reply(200, json!({"code": 4001})), wire::FAILED),
    ];
    for (reply, expected) in cases {
        match classify(&reply) {
            Verdict::Fail(code) => assert_eq!(code, expected, "{reply:?}"),
            _ => panic!("expected a failure for {reply:?}"),
        }
    }
}

#[test]
fn lease_failures_map_to_sign_in_forbidden_or_unavailable() {
    assert_eq!(
        from_lease(LeaseError::NotAuthenticated).code,
        wire::AUTH_REQUIRED
    );
    assert_eq!(
        from_lease(LeaseError::SessionInvalid("x".into())).code,
        wire::AUTH_REQUIRED
    );
    assert_eq!(
        from_lease(LeaseError::PasswordChangeRequired("x".into())).code,
        wire::FORBIDDEN
    );
    let transient = from_lease(LeaseError::Transient("x".into()));
    assert_eq!(transient.code, wire::UNAVAILABLE);
    assert!(transient.retryable());
    assert!(!BillingError::of(wire::AUTH_REQUIRED).retryable());
}

#[test]
fn lease_targets_the_ub_api_prefix() {
    let lease = Lease::for_tests(FIRST_TOKEN, 1);
    assert_eq!(lease.context().base_url, "https://ub.test/api/v1");
    assert_eq!(lease.context().device_id.as_deref(), Some("test-device"));
}

fn recharge_body(url: Value) -> UbReply {
    reply(
        200,
        json!({"code": 0, "data": {"web_recharge_url": url, "min_amount": 1}}),
    )
}

#[tokio::test]
async fn entitlement_uses_the_enterprise_token_and_recharge_the_user_first_token() {
    let entitlement = MockPort::new(RENEWED_TOKEN, vec![reply(200, quota_body())]);
    entitlement_with(&entitlement).await.unwrap();
    assert_eq!(*entitlement.scopes.lock().unwrap(), [TokenScope::Effective]);
    assert_eq!(*entitlement.paths.lock().unwrap(), ["/desktop-entitlement"]);

    let url = "https://pay.example.test/recharge?from=desktop";
    let recharge = MockPort::new(RENEWED_TOKEN, vec![recharge_body(json!(url))]);
    assert_eq!(recharge_url_with(&recharge).await.unwrap(), url);
    assert_eq!(*recharge.scopes.lock().unwrap(), [TokenScope::UserFirst]);
    assert_eq!(
        *recharge.paths.lock().unwrap(),
        ["/payment?owner_type=user&view=recharge_config"]
    );
}

#[tokio::test]
async fn recharge_url_must_be_https_and_is_never_substituted() {
    let rejected = [
        json!("http://pay.example.test/recharge"),
        json!("javascript:alert(1)"),
        json!("https://"),
        json!(""),
        json!(null),
        json!(42),
    ];
    for url in rejected {
        let port = MockPort::new(RENEWED_TOKEN, vec![recharge_body(url.clone())]);
        let error = recharge_url_with(&port).await.unwrap_err();
        assert_eq!(error.code, wire::RECHARGE_URL_UNCONFIGURED, "{url}");
    }
    let missing = MockPort::new(
        RENEWED_TOKEN,
        vec![reply(200, json!({"code": 0, "data": {}}))],
    );
    assert_eq!(
        recharge_url_with(&missing).await.unwrap_err().code,
        wire::RECHARGE_URL_UNCONFIGURED
    );
}

#[tokio::test]
async fn recharge_token_401_renews_once_with_the_same_scope() {
    let url = "https://pay.example.test/r";
    let port = MockPort::new(
        RENEWED_TOKEN,
        vec![reply(401, json!({})), recharge_body(json!(url))],
    );
    assert_eq!(recharge_url_with(&port).await.unwrap(), url);
    assert_eq!(
        *port.scopes.lock().unwrap(),
        [TokenScope::UserFirst, TokenScope::UserFirst]
    );
}
