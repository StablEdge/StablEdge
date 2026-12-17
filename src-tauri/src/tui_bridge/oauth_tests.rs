use serde_json::json;

use super::*;
use crate::test_support::log_capture::capture;

const RAW_CODE: &str = "c0de-visible-only-in-memory";
const RAW_STATE: &str = "st4te-visible-only-in-memory";
const RAW_SECRET: &str = "s3cr3t-client-value";

fn pasted() -> String {
    format!("http://127.0.0.1:40500/callback?code={RAW_CODE}&state={RAW_STATE}")
}

#[test]
fn every_oauth_method_is_routed_here() {
    for method in [
        methods::PLUGIN_OAUTH_STATUS,
        methods::PLUGIN_OAUTH_BEGIN,
        methods::PLUGIN_OAUTH_COMPLETE_MANUAL,
        methods::PLUGIN_OAUTH_CANCEL,
        methods::PLUGIN_OAUTH_CLIENT_SECRET_SET,
        methods::PLUGIN_OAUTH_DISCONNECT,
        methods::MCP_OAUTH_BEGIN,
        methods::MCP_OAUTH_COMPLETE_MANUAL,
        methods::MCP_OAUTH_CANCEL,
        methods::MCP_OAUTH_LOGOUT,
        methods::FORGE_OAUTH_START,
        methods::FORGE_OAUTH_CANCEL,
        methods::CLI_LOGIN_START,
        methods::CLI_LOGIN_CANCEL,
        methods::CLI_LOGIN_RECHECK,
    ] {
        assert!(handles(method), "{method}");
    }
    assert!(!handles(methods::FOCUS_START));
    assert!(!handles("plugin.list"));
}

#[test]
fn open_browser_accepts_auto_never_or_nothing() {
    assert_eq!(browser_mode(&json!({})).ok(), Some(BrowserMode::Auto));
    let never = json!({"open_browser": "never"});
    assert_eq!(browser_mode(&never).ok(), Some(BrowserMode::Never));
    let error = browser_mode(&json!({"open_browser": "always"})).unwrap_err();
    assert_eq!(error.code, codes::BAD_REQUEST);
}

#[test]
fn qr_is_only_asked_by_a_literal_true() {
    assert!(wants_qr(&json!({"qr": true})));
    assert!(!wants_qr(&json!({"qr": "true"})));
    assert!(!wants_qr(&json!({})));
}

#[test]
fn mcp_targets_resolve_by_id_then_by_name() {
    let servers = [("id-1", "github"), ("github", "other")];
    assert_eq!(resolve_server(&servers, "github"), "github");
    assert_eq!(resolve_server(&servers, "id-1"), "id-1");
    assert_eq!(resolve_server(&servers[..1], "github"), "id-1");
    assert_eq!(resolve_server(&servers, "unknown"), "unknown");
}

#[test]
fn pasted_callbacks_are_logged_redacted_and_never_echoed() {
    let url = pasted();
    for result in [
        Ok(()),
        Err(ManualError::Invalid),
        Err(ManualError::NotFound),
    ] {
        let (reply, logs) = capture(|| log_manual(Domain::Plugin, "flow-x", &url, result));
        assert!(logs.contains("127.0.0.1:40500/callback"), "{logs}");
        for raw in [RAW_CODE, RAW_STATE] {
            assert!(!logs.contains(raw), "日志里出现了回调原文：{logs}");
        }
        if let Err(error) = reply {
            let wire = format!("{error:?}");
            assert!(!wire.contains(RAW_CODE) && !wire.contains(RAW_STATE));
        }
    }
    let invalid = log_manual(Domain::Mcp, "f", &url, Err(ManualError::Invalid)).unwrap_err();
    assert_eq!(invalid.code, codes::OAUTH_MANUAL_INVALID);
    let gone = log_manual(Domain::Mcp, "f", &url, Err(ManualError::NotFound)).unwrap_err();
    assert_eq!(gone.code, codes::OAUTH_FLOW_NOT_FOUND);
}

#[test]
fn client_secrets_never_reach_the_log() {
    let ((), logs) = capture(|| plugin::log_secret_set("p", "c", RAW_SECRET, true));
    assert!(logs.contains("[REDACTED]"), "{logs}");
    assert!(
        !logs.contains(RAW_SECRET),
        "日志里出现了 secret 原文：{logs}"
    );
}

#[tokio::test]
async fn other_connections_flows_are_not_found() {
    let (conn, _rx) = Connection::detached();
    let params = json!({"flow_id": "flow-not-mine", "callback_url": pasted()});
    let error = manual_params(&conn, Domain::Plugin, &params).unwrap_err();
    assert_eq!(error.code, codes::OAUTH_FLOW_NOT_FOUND);
    assert!(!format!("{error:?}").contains(RAW_CODE));
    for domain in [Domain::Plugin, Domain::Mcp, Domain::Forge, Domain::Cli] {
        let error = cancel(&conn, domain, &params).await.unwrap_err();
        assert_eq!(error.code, codes::OAUTH_FLOW_NOT_FOUND);
    }
}
