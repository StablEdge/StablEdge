//! 中转凭据的刷新：走 `relay/refresh`；6406 要求重新授权；6408 不重试也不退避；6404 退避。

use super::tests_support::*;
use super::wire::PATH_REFRESH;
use super::*;

/// 一份已过期、带 refresh token 的会话。
fn expired_session(harness: &Harness) -> PluginCredentialManifest {
    let declaration = relay_declaration();
    let session = PluginOAuthSession {
        version: OAUTH_SESSION_VERSION,
        generation: 1,
        binding_hash: credential_binding_hash(&declaration),
        access_token: "old-access".to_owned(),
        refresh_token: Some("relay-refresh".to_owned()),
        token_type: Some("Bearer".to_owned()),
        expires_at: Some(crate::credentials::jwt::now_secs() - 10),
        saved_at: crate::credentials::jwt::now_secs() - 3600,
        reauth_required: false,
        last_error_code: None,
        metadata: BTreeMap::new(),
    };
    harness
        .broker
        .persist_session(&harness.scope, PLUGIN_ID, &declaration.id, &session)
        .unwrap();
    declaration
}

async fn refresh(
    harness: &Harness,
    declaration: &PluginCredentialManifest,
) -> Result<PluginOAuthLease, PluginOAuthError> {
    harness
        .broker
        .ensure_access_token(&harness.scope, PLUGIN_ID, declaration, None, false)
        .await
}

#[tokio::test]
async fn refresh_goes_through_the_relay_and_keeps_the_refresh_token() {
    let harness = Harness::new(false);
    let declaration = expired_session(&harness);
    harness.ub().push(
        PATH_REFRESH,
        ok(serde_json::json!({
            "token": {"access_token": "new-access", "expires_in": 3600},
            "raw_metadata": {"user": {"name": "Example User"}},
            "client_id": CLIENT_ID
        })),
    );
    let lease = refresh(&harness, &declaration).await.unwrap();
    assert_eq!(lease.access_token, "new-access");

    let calls = harness.ub().calls_to(PATH_REFRESH);
    assert_eq!(calls.len(), 1);
    let body = calls[0].body.clone().unwrap();
    assert_eq!(body["plugin_id"], PLUGIN_ID);
    assert_eq!(body["credential_id"], "account");
    assert_eq!(body["refresh_token"], "relay-refresh");
    let session = harness
        .broker
        .load_session(&harness.scope, PLUGIN_ID, "account")
        .unwrap()
        .unwrap();
    assert_eq!(session.refresh_token.as_deref(), Some("relay-refresh"));
    assert_eq!(session.metadata["client_id"], CLIENT_ID);
    assert_eq!(session.metadata["account_name"], "Example User");
    assert_eq!(session.generation, 2);
}

#[tokio::test]
async fn upstream_rejection_requires_authorization_again() {
    let harness = Harness::new(false);
    let declaration = expired_session(&harness);
    harness.ub().push(
        PATH_REFRESH,
        fail(
            400,
            6406,
            "PLUGIN_OAUTH_UPSTREAM_REJECTED",
            serde_json::json!({"error": "invalid_grant"}),
            None,
        ),
    );
    let error = refresh(&harness, &declaration).await.err().unwrap();
    assert_eq!(error.code, "PLUGIN_OAUTH_REAUTH_REQUIRED");
    let session = harness
        .broker
        .load_session(&harness.scope, PLUGIN_ID, "account")
        .unwrap()
        .unwrap();
    assert!(session.reauth_required);
    let status = harness
        .broker
        .status(&harness.scope, PLUGIN_ID, &declaration)
        .unwrap();
    assert!(status.needs_reauthorization);
    assert!(!status.authorized);
}

#[tokio::test]
async fn forbidden_refresh_is_neither_retried_nor_backed_off() {
    let harness = Harness::new(false);
    let declaration = expired_session(&harness);
    for _ in 0..2 {
        harness.ub().push(
            PATH_REFRESH,
            fail(
                403,
                6408,
                "PLUGIN_OAUTH_FORBIDDEN",
                serde_json::json!({}),
                None,
            ),
        );
    }
    for _ in 0..2 {
        let error = refresh(&harness, &declaration).await.err().unwrap();
        assert_eq!(error.code, CODE_FORBIDDEN);
        assert!(!error.retryable);
    }
    assert_eq!(harness.ub().calls_to(PATH_REFRESH).len(), 2);
}

#[tokio::test]
async fn rate_limited_refresh_backs_off() {
    let harness = Harness::new(false);
    let declaration = expired_session(&harness);
    harness.ub().push(
        PATH_REFRESH,
        fail(
            429,
            6404,
            "PLUGIN_OAUTH_RATE_LIMITED",
            serde_json::json!({"retry_after_seconds": 30}),
            Some(30),
        ),
    );
    for _ in 0..2 {
        let error = refresh(&harness, &declaration).await.err().unwrap();
        assert_eq!(error.code, "PLUGIN_OAUTH_TEMPORARILY_UNAVAILABLE");
        assert!(error.retryable);
    }
    assert_eq!(harness.ub().calls_to(PATH_REFRESH).len(), 1);
}

#[test]
fn parse_view_only_rewrites_relay_credentials() {
    let relay = relay_declaration().oauth2.unwrap();
    let view = parse_view(&relay);
    assert_eq!(view.response.metadata["account_name"], "/raw/user/name");
    assert_eq!(view.response.metadata["client_id"], "/client_id");
    assert_eq!(view.response.access_token, "/access_token");

    let direct = declaration(serde_json::json!({
        "authorization_endpoint": AUTHORIZE,
        "token_endpoint": "https://auth.example.com/oauth/token",
        "client_id": "desktop",
        "callback_mode": "loopback",
        "response": {"metadata": {"account_name": "/user/name"}}
    }))
    .oauth2
    .unwrap();
    assert!(matches!(parse_view(&direct), std::borrow::Cow::Borrowed(_)));
}
