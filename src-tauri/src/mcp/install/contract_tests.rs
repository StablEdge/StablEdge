//! 跨进程契约：`tests/fixtures/mcp_install_request_samples.json`。
//!
//! - 请求样本必须能反序列化成宿主 DTO；`approval.decision` 取 once / deny 以外的值必须被拒；
//! - 宿主序列化出的 ok / error 响应外层必须与样本完全一致。
//!
//! Python 侧 `python/app/tools/test_mcp_install_contract.py` 用同一份样本断言 sidecar 组出的请求体。

use super::super::codes::{LOCAL_MCP_INSTALL_DENIED, LOCAL_MCP_INSTALL_SECRET_PLAINTEXT};
use super::super::constants_text::{CHOICE_DENY, CHOICE_ONCE};
use super::constants::RISK_HAS_ENV_SECRETS;
use super::dto::{
    InstallCommitRequest, InstallCommitResponse, InstallDecision, InstallPreviewRequest,
    InstallPreviewResponse, PreviewServer,
};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

const SAMPLES: &str = include_str!("../../../tests/fixtures/mcp_install_request_samples.json");

fn sample(route: &str, case: &str) -> Value {
    let all: Value = serde_json::from_str(SAMPLES).unwrap();
    let list = all[route].as_array().cloned().unwrap_or_default();
    let hit = list.into_iter().find(|item| item["case"] == case);
    hit.unwrap_or_else(|| panic!("fixture has no {route}/{case}"))["body"].clone()
}

fn parse<T: DeserializeOwned>(route: &str, case: &str) -> T {
    match serde_json::from_value::<T>(sample(route, case)) {
        Ok(parsed) => parsed,
        Err(error) => panic!("{route}/{case} rejected by host DTO: {error}"),
    }
}

#[test]
fn request_samples_deserialize() {
    let preview: InstallPreviewRequest = parse("preview", "attended");
    assert_eq!(preview.thread_id, "t1");
    assert!(preview.mcp_servers.contains_key("fs"));
    assert!(preview.unattended.is_none());
    let preview: InstallPreviewRequest = parse("preview", "unattended");
    assert!(preview.unattended.is_some());

    let approved: InstallCommitRequest = parse("commit", "approved");
    assert_eq!(approved.approval.decision, InstallDecision::Once);
    assert!(approved.unattended.is_none());
    let denied: InstallCommitRequest = parse("commit", "denied");
    assert_eq!(denied.approval.decision, InstallDecision::Deny);
    let unattended: InstallCommitRequest = parse("commit", "unattended");
    assert!(unattended.unattended.is_some());
}

#[test]
fn decision_values_match_mcp_choices() {
    assert_eq!(json!(InstallDecision::Once), json!(CHOICE_ONCE));
    assert_eq!(json!(InstallDecision::Deny), json!(CHOICE_DENY));
}

/// 反例：没有「总是允许」；其他取值、缺字段、布尔 unattended 都必须被拒（axum 由此回 422）。
#[test]
fn unknown_decision_is_rejected() {
    let base = sample("commit", "approved");
    for bad in [
        json!("always"),
        json!("session"),
        json!("ONCE"),
        json!(true),
        Value::Null,
    ] {
        let mut body = base.clone();
        body["approval"]["decision"] = bad.clone();
        let parsed = serde_json::from_value::<InstallCommitRequest>(body);
        assert!(parsed.is_err(), "decision={bad} must not deserialize");
    }
    let mut missing = base.clone();
    missing.as_object_mut().unwrap().remove("preview_token");
    assert!(serde_json::from_value::<InstallCommitRequest>(missing).is_err());
    let mut boolean = base;
    boolean["unattended"] = json!(true);
    assert!(serde_json::from_value::<InstallCommitRequest>(boolean).is_err());
}

#[test]
fn response_envelopes_match_samples() {
    let ok = InstallPreviewResponse::Ok {
        preview_token: "<preview_token>".into(),
        servers: vec![PreviewServer {
            name: "fs".into(),
            command: "npx".into(),
            args: vec![
                "-y".into(),
                "@modelcontextprotocol/server-filesystem".into(),
                "C:\\data".into(),
            ],
            env_names: vec!["GITHUB_TOKEN".into()],
            risk: vec![RISK_HAS_ENV_SECRETS.into()],
        }],
    };
    assert_eq!(json!(ok), sample("preview_response", "ok"));
    let error = InstallPreviewResponse::Error {
        error_code: LOCAL_MCP_INSTALL_SECRET_PLAINTEXT.into(),
        message: "plaintext secrets are not accepted".into(),
    };
    assert_eq!(json!(error), sample("preview_response", "error"));

    let ok = InstallCommitResponse::Ok {
        written: vec!["fs".into()],
        enabled: false,
    };
    assert_eq!(json!(ok), sample("commit_response", "ok"));
    let error = InstallCommitResponse::Error {
        error_code: LOCAL_MCP_INSTALL_DENIED.into(),
        message: "the user declined to install these MCP servers".into(),
    };
    assert_eq!(json!(error), sample("commit_response", "error"));
}
