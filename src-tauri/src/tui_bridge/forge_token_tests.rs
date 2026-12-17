use serde_json::json;

use super::*;
use crate::forge::codes;
use crate::forge::constants::GITEE_PUBLIC_HOST;
use crate::forge::types::ForgeAccountOrigin;

/// 平台差异的页面表本身在 `forge::token_pages` 里测；这里只钉桥把它交出去。
#[test]
fn url_uses_the_forge_token_page() {
    let reply = url(&json!({ "platform": "gitee" })).unwrap();
    assert_eq!(
        reply["url"],
        page_url(ForgePlatform::Gitee, GITEE_PUBLIC_HOST, false)
    );
}

#[test]
fn url_defaults_to_the_public_host_and_normalizes() {
    let reply = url(&json!({ "platform": "gitee" })).unwrap();
    assert_eq!(reply["host"], GITEE_PUBLIC_HOST);
    assert_eq!(reply["device_flow"], false);
    let reply = url(&json!({ "platform": "gitlab", "host": "HTTPS://Git.Example.Test/" })).unwrap();
    assert_eq!(reply["host"], "git.example.test");
    assert!(reply["url"]
        .as_str()
        .unwrap()
        .starts_with("https://git.example.test/"));
}

#[test]
fn url_rejects_plain_http_without_confirmation() {
    let error =
        url(&json!({ "platform": "gitlab", "host": "http://git.example.test" })).unwrap_err();
    assert_eq!(error.code, codes::INSECURE_HOST);
    assert_eq!(
        error.detail.message_key.as_deref(),
        Some(keys::FORGE_FAILED)
    );
    let ok = url(&json!({
        "platform": "gitlab",
        "host": "http://git.example.test",
        "allow_insecure_http": true
    }))
    .unwrap();
    assert!(ok["url"]
        .as_str()
        .unwrap()
        .starts_with("http://git.example.test/"));
}

#[test]
fn unknown_platform_is_a_bad_request() {
    let error = url(&json!({ "platform": "svn" })).unwrap_err();
    assert_eq!(error.code, super::super::protocol::codes::BAD_REQUEST);
}

#[test]
fn device_flow_only_where_the_oauth_flow_is_open() {
    let open: Vec<_> = crate::forge::oauth::device_targets().collect();
    for (platform, host) in &open {
        assert!(has_device_flow(*platform, host));
    }
    assert!(!has_device_flow(ForgePlatform::Gitee, GITEE_PUBLIC_HOST));
    assert!(!has_device_flow(ForgePlatform::Github, "ghe.example.test"));
}

#[test]
fn forge_errors_keep_the_code_and_drop_the_downstream_text() {
    let downstream = ForgeError::new(codes::TOKEN_INVALID, "downstream detail".into());
    let error = forge_failed(&downstream);
    assert_eq!(error.code, codes::TOKEN_INVALID);
    assert!(!error.message.contains("downstream detail"));
    assert!(error.detail.extra.get("retryable").is_none());
}

#[test]
fn account_view_is_snake_case_without_token() {
    let info = ForgeAccountInfo {
        key: "gitlab/git.example.test/someone".into(),
        platform: ForgePlatform::Gitlab,
        host: "git.example.test".into(),
        login: "someone".into(),
        scopes: Some(vec!["api".into()]),
        missing_scopes: vec![],
        allow_insecure_http: false,
        token_mask: "glpat-****".into(),
        added_at: "2025-11-30T00:00:00Z".into(),
        origin: ForgeAccountOrigin::Manual,
        reauth_required: false,
        cli_check_issue: None,
    };
    let view = account_view(&info);
    assert_eq!(view["platform"], "gitlab");
    assert_eq!(view["token_mask"], "glpat-****");
    assert_eq!(view["missing_scopes"], json!([]));
    assert_eq!(view["origin"], "manual");
    assert!(view.get("token").is_none());
}
