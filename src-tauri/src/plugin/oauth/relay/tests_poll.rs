//! 中转授权的轮询：成功落盘、限流退避、6408 不重试、本机过期、供应商拒绝。

use super::tests_support::*;
use super::wire::{PATH_BEGIN, PATH_CONFIG, PATH_EXCHANGE};
use super::*;

fn pending() -> super::http::RelayReply {
    ok(serde_json::json!({"status": "pending", "client_id": CLIENT_ID}))
}

fn started(harness: &Harness, pkce: bool, expires_in: u64) {
    harness.ub().push(PATH_CONFIG, config(pkce));
    harness.ub().push(PATH_BEGIN, begun(expires_in));
}

#[tokio::test]
async fn polling_until_done_stores_the_session_with_client_id_metadata() {
    let harness = Harness::new(false);
    started(&harness, true, 600);
    harness.ub().push(PATH_EXCHANGE, pending());
    harness.ub().push(PATH_EXCHANGE, pending());
    harness.ub().push(
        PATH_EXCHANGE,
        ok(serde_json::json!({
            "status": "done",
            "token": {
                "access_token": "relay-access",
                "refresh_token": "relay-refresh",
                "expires_in": 3600,
                "token_type": "Bearer",
                "scope": "files.read"
            },
            "raw_metadata": {"user": {"name": "Example User"}},
            "raw_metadata_truncated": false,
            "client_id": CLIENT_ID
        })),
    );
    let begun = harness.begin().await.unwrap();
    let url = begun.result.authorization_url.clone();
    assert_eq!(outcome(begun).await, Ok(()));

    assert_eq!(harness.env.sleeps(), vec![2, 2, 2]);
    let exchanges = harness.ub().calls_to(PATH_EXCHANGE);
    assert_eq!(exchanges.len(), 3);
    let body = exchanges[0].body.clone().unwrap();
    assert_eq!(body["plugin_id"], PLUGIN_ID);
    assert_eq!(body["credential_id"], "account");
    assert_eq!(
        body["state"].as_str(),
        query_param(&url, "state").as_deref()
    );
    let verifier = body["code_verifier"].as_str().unwrap();
    assert_eq!(
        Some(pkce_challenge(verifier)),
        query_param(&url, "code_challenge")
    );

    let declaration = relay_declaration();
    let status = harness
        .broker
        .status(&harness.scope, PLUGIN_ID, &declaration)
        .unwrap();
    assert!(status.authorized);
    assert_eq!(status.metadata["client_id"], CLIENT_ID);
    assert_eq!(status.metadata["account_name"], "Example User");
    let lease = harness
        .broker
        .ensure_access_token(&harness.scope, PLUGIN_ID, &declaration, None, false)
        .await
        .unwrap();
    assert_eq!(lease.access_token, "relay-access");
    assert!(
        !harness
            .broker
            .has_pending(&harness.scope, PLUGIN_ID, "account")
            .await
    );
}

#[tokio::test]
async fn rate_limits_back_off_by_retry_after() {
    let harness = Harness::new(false);
    started(&harness, true, 600);
    let limited = |details: serde_json::Value, header: Option<u64>| {
        fail(429, 6404, "PLUGIN_OAUTH_RATE_LIMITED", details, header)
    };
    harness
        .ub()
        .push(PATH_EXCHANGE, limited(serde_json::json!({}), Some(7)));
    harness.ub().push(
        PATH_EXCHANGE,
        limited(serde_json::json!({"retry_after_seconds": 120}), None),
    );
    harness.ub().push(
        PATH_EXCHANGE,
        ok(serde_json::json!({"status": "expired", "client_id": CLIENT_ID})),
    );
    let begun = harness.begin().await.unwrap();
    assert_eq!(
        outcome(begun).await,
        Err("PLUGIN_OAUTH_STATE_EXPIRED".to_owned())
    );
    assert_eq!(harness.env.sleeps(), vec![2, 7, 60]);
}

#[tokio::test]
async fn forbidden_exchange_stops_without_retrying() {
    let harness = Harness::new(false);
    started(&harness, true, 600);
    harness.ub().push(
        PATH_EXCHANGE,
        fail(
            403,
            6408,
            "PLUGIN_OAUTH_FORBIDDEN",
            serde_json::json!({}),
            None,
        ),
    );
    harness.ub().push(PATH_EXCHANGE, pending());
    let begun = harness.begin().await.unwrap();
    assert_eq!(outcome(begun).await, Err(CODE_FORBIDDEN.to_owned()));
    assert_eq!(harness.ub().calls_to(PATH_EXCHANGE).len(), 1);
}

#[tokio::test]
async fn local_expiry_ends_the_flow_without_asking_the_relay() {
    let harness = Harness::new(false);
    started(&harness, true, 0);
    let begun = harness.begin().await.unwrap();
    assert_eq!(
        outcome(begun).await,
        Err("PLUGIN_OAUTH_STATE_EXPIRED".to_owned())
    );
    assert!(harness.ub().calls_to(PATH_EXCHANGE).is_empty());
    assert!(harness.env.sleeps().is_empty());
}

#[tokio::test]
async fn transient_failures_back_off_then_provider_denial_is_reported() {
    let harness = Harness::new(false);
    started(&harness, true, 600);
    let down = super::http::RelayReply {
        status: 503,
        retry_after: None,
        body: b"bad gateway".to_vec(),
    };
    harness.ub().push(PATH_EXCHANGE, down.clone());
    harness.ub().push(PATH_EXCHANGE, down);
    harness.ub().push(
        PATH_EXCHANGE,
        ok(serde_json::json!({
            "status": "error",
            "error_code": "access_denied",
            "client_id": CLIENT_ID
        })),
    );
    let begun = harness.begin().await.unwrap();
    assert_eq!(
        outcome(begun).await,
        Err("PLUGIN_OAUTH_AUTHORIZATION_REJECTED".to_owned())
    );
    assert_eq!(harness.env.sleeps(), vec![2, 2, 4]);
}

#[test]
fn relay_error_codes_map_to_host_codes() {
    use super::wire::exchange_error;
    assert_eq!(
        exchange_error(Some("access_denied")),
        "PLUGIN_OAUTH_AUTHORIZATION_REJECTED"
    );
    assert_eq!(
        exchange_error(Some("upstream_unreachable")),
        "PLUGIN_OAUTH_TEMPORARILY_UNAVAILABLE"
    );
    assert_eq!(
        exchange_error(Some("upstream_invalid_response")),
        "PLUGIN_OAUTH_RESPONSE_INVALID"
    );
    assert_eq!(
        exchange_error(Some("invalid_grant")),
        "PLUGIN_OAUTH_TOKEN_REJECTED"
    );
    assert_eq!(exchange_error(None), "PLUGIN_OAUTH_TOKEN_REJECTED");
}
