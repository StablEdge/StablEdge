//! 中转授权的发起：授权页参数、`state_hash`、配置核对、粘贴不收，以及原有回调模式不受影响。

use super::tests_support::*;
use super::wire::{PATH_BEGIN, PATH_CONFIG, PATH_EXCHANGE};
use super::*;
use crate::host::oauth_flow::ManualError;

#[tokio::test]
async fn begin_builds_the_authorization_page_from_relay_config() {
    let harness = Harness::new(true);
    harness.ub().push(PATH_CONFIG, config(true));
    harness.ub().push(PATH_BEGIN, begun(600));
    let begun = harness.begin().await.unwrap();

    let url = &begun.result.authorization_url;
    assert!(url.starts_with(AUTHORIZE));
    assert_eq!(begun.result.callback_mode, CALLBACK_MODE);
    assert_eq!(begun.redirect_uri, REDIRECT);
    assert_eq!(query_param(url, "client_id").as_deref(), Some(CLIENT_ID));
    assert_eq!(query_param(url, "redirect_uri").as_deref(), Some(REDIRECT));
    assert_eq!(query_param(url, "response_type").as_deref(), Some("code"));
    assert_eq!(query_param(url, "scope").as_deref(), Some("files.read"));
    assert_eq!(query_param(url, "prompt").as_deref(), Some("consent"));
    assert_eq!(
        query_param(url, "code_challenge_method").as_deref(),
        Some("S256")
    );
    assert!(query_param(url, "code_challenge").is_some());
    let remaining = begun.result.expires_at - crate::credentials::jwt::now_secs();
    assert!((595..=600).contains(&remaining), "{remaining}");

    let config_calls = harness.ub().calls_to(PATH_CONFIG);
    assert_eq!(
        config_calls[0].query,
        vec![
            ("plugin_id", PLUGIN_ID.to_owned()),
            ("credential_id", "account".to_owned())
        ]
    );
    assert!(config_calls[0].body.is_none());
    let state = query_param(url, "state").unwrap();
    let begin_body = harness.ub().calls_to(PATH_BEGIN)[0].body.clone().unwrap();
    assert_eq!(begin_body["plugin_id"], PLUGIN_ID);
    assert_eq!(begin_body["credential_id"], "account");
    let state_hash = begin_body["state_hash"].as_str().unwrap();
    assert_eq!(state_hash, super::wire::state_hash(&state));
    assert_eq!(state_hash.len(), 64);
    assert!(state_hash
        .chars()
        .all(|c| matches!(c, '0'..='9' | 'a'..='f')));
    assert!(!begin_body.to_string().contains(&state), "raw state leaked");
    assert!(
        harness
            .broker
            .has_pending(&harness.scope, PLUGIN_ID, "account")
            .await
    );
    assert!(harness.broker.cancel_flow(&begun.flow_id).await);
}

#[tokio::test]
async fn begin_without_pkce_sends_no_challenge_and_no_verifier() {
    let harness = Harness::new(false);
    harness.ub().push(PATH_CONFIG, config(false));
    harness.ub().push(PATH_BEGIN, begun(600));
    harness.ub().push(
        PATH_EXCHANGE,
        ok(serde_json::json!({"status": "expired", "client_id": CLIENT_ID})),
    );
    let begun = harness.begin().await.unwrap();
    assert!(query_param(&begun.result.authorization_url, "code_challenge").is_none());
    assert!(query_param(&begun.result.authorization_url, "code_challenge_method").is_none());
    assert_eq!(
        outcome(begun).await,
        Err("PLUGIN_OAUTH_STATE_EXPIRED".to_owned())
    );
    let exchange = harness.ub().calls_to(PATH_EXCHANGE)[0]
        .body
        .clone()
        .unwrap();
    assert!(exchange.get("code_verifier").is_none());
    assert!(exchange["state"]
        .as_str()
        .is_some_and(|state| !state.is_empty()));
}

#[tokio::test]
async fn relay_config_problems_report_not_configured_before_begin() {
    let mismatched = ok(serde_json::json!({
        "enabled": true,
        "redirect_uri": REDIRECT,
        "client_id": CLIENT_ID,
        "authorization_endpoint": "https://other.example.com/oauth/authorize",
        "pkce": true
    }));
    let disabled = ok(serde_json::json!({"enabled": false}));
    let missing = fail(
        404,
        6401,
        "PLUGIN_OAUTH_CLIENT_NOT_FOUND",
        serde_json::json!({}),
        None,
    );
    let switched_off = fail(
        503,
        6400,
        "PLUGIN_OAUTH_DISABLED",
        serde_json::json!({}),
        None,
    );
    for reply in [mismatched, disabled, missing, switched_off] {
        let harness = Harness::new(true);
        harness.ub().push(PATH_CONFIG, reply);
        let error = harness.begin().await.err().unwrap();
        assert_eq!(error.code, CODE_NOT_CONFIGURED);
        assert!(!error.retryable);
        assert!(harness.ub().calls_to(PATH_BEGIN).is_empty());
    }
}

#[tokio::test]
async fn forbidden_sign_in_cannot_begin_a_relay_flow() {
    let harness = Harness::new(true);
    harness.ub().push(PATH_CONFIG, config(true));
    harness.ub().push(
        PATH_BEGIN,
        fail(
            403,
            6408,
            "PLUGIN_OAUTH_FORBIDDEN",
            serde_json::json!({}),
            None,
        ),
    );
    let error = harness.begin().await.err().unwrap();
    assert_eq!(error.code, CODE_FORBIDDEN);
    assert!(!error.retryable);
    assert!(
        !harness
            .broker
            .has_pending(&harness.scope, PLUGIN_ID, "account")
            .await
    );
}

#[tokio::test]
async fn relay_flows_do_not_accept_a_pasted_callback() {
    let harness = Harness::new(true);
    harness.ub().push(PATH_CONFIG, config(true));
    harness.ub().push(PATH_BEGIN, begun(600));
    let begun = harness.begin().await.unwrap();
    let state = query_param(&begun.result.authorization_url, "state").unwrap();
    let pasted = format!("{REDIRECT}?code=abc&state={state}");
    assert_eq!(
        harness
            .broker
            .complete_manual(&begun.flow_id, &pasted)
            .await,
        Err(ManualError::Unsupported)
    );
    assert!(harness.broker.cancel_flow(&begun.flow_id).await);
    assert_eq!(outcome(begun).await, Err("closed".to_owned()));
}

#[tokio::test]
async fn custom_scheme_flows_keep_the_old_path() {
    let harness = Harness::new(true);
    let declaration = declaration(serde_json::json!({
        "authorization_endpoint": AUTHORIZE,
        "token_endpoint": "https://auth.example.com/oauth/token",
        "client_id": "desktop",
        "callback_mode": "custom_scheme"
    }));
    let begun = harness
        .broker
        .begin_flow(&harness.scope, PLUGIN_ID, "1.0.0", &declaration)
        .await
        .unwrap();
    assert_eq!(begun.redirect_uri, CUSTOM_CALLBACK_URI);
    assert_eq!(begun.result.callback_mode, "custom_scheme");
    assert_eq!(
        query_param(&begun.result.authorization_url, "client_id").as_deref(),
        Some("desktop")
    );
    assert_eq!(harness.env.connects(), 0);
    assert_eq!(harness.ub().total_calls(), 0);
    assert_eq!(
        harness
            .broker
            .complete_manual(&begun.flow_id, "stabledge://elsewhere/callback?state=x")
            .await,
        Err(ManualError::Invalid)
    );
    assert_eq!(
        harness.broker.complete_manual("missing", "x").await,
        Err(ManualError::NotFound)
    );
}
