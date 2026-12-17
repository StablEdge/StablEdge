//! 跨进程契约：`tests/fixtures/cli_install_request_samples.json`。
//!
//! - 请求样本必须能反序列化成宿主 DTO；`decision` 取 once / deny 以外的值、`npm_mode` 未知值必须被拒；
//! - 宿主序列化出的 ok / error 响应外层必须与样本完全一致。
//!
//! Python 侧 `python/app/tools/test_cli_install_contract.py` 用同一份样本断言 sidecar 组出的请求体。

use super::super::codes::{LOCAL_CLI_INSTALL_DENIED, LOCAL_CLI_INSTALL_FAILED};
use super::constants::RISK_RUNS_INSTALL_SCRIPTS;
use super::dto::{
    CliInstallCommitRequest, CliInstallCommitResponse, CliInstallPreviewRequest,
    CliInstallPreviewResponse, InstallDecision, InstallSource, NpmMode,
};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

const SAMPLES: &str = include_str!("../../../tests/fixtures/cli_install_request_samples.json");
/// 「可能留下没装完的文件」的字段名：与 sidecar `PARTIAL_INSTALL_HINT_KEY`、前端同名常量同值。
const PARTIAL_INSTALL_HINT_KEY: &str = "partial_install_hint";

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
    let npm: CliInstallPreviewRequest = parse("preview", "npm_global");
    assert_eq!(
        (npm.source, npm.npm_mode),
        (InstallSource::Npm, Some(NpmMode::Global))
    );
    let winget: CliInstallPreviewRequest = parse("preview", "winget");
    assert_eq!(
        (winget.source, winget.npm_mode),
        (InstallSource::Winget, None)
    );
    assert!(winget.unattended.is_none());
    let unattended: CliInstallPreviewRequest = parse("preview", "unattended");
    assert!(unattended.unattended.is_some());

    let approved: CliInstallCommitRequest = parse("commit", "approved");
    assert_eq!(approved.approval.decision, InstallDecision::Once);
    assert!(approved.approval.approval_id.is_some());
    let denied: CliInstallCommitRequest = parse("commit", "denied");
    assert_eq!(denied.approval.decision, InstallDecision::Deny);
    let bare: CliInstallCommitRequest = parse("commit", "no_approval_id");
    assert!(
        bare.approval.approval_id.is_none(),
        "approval_id is optional"
    );
    let unattended: CliInstallCommitRequest = parse("commit", "unattended");
    assert!(unattended.unattended.is_some());
}

/// 反例：没有「总是允许」；未知来源 / npm_mode、缺字段、布尔 unattended 都必须被拒（axum 由此回 422）。
#[test]
fn unknown_values_are_rejected() {
    let base = sample("commit", "approved");
    for bad in [json!("always"), json!("ONCE"), json!(true), Value::Null] {
        let mut body = base.clone();
        body["approval"]["decision"] = bad.clone();
        let parsed = serde_json::from_value::<CliInstallCommitRequest>(body);
        assert!(parsed.is_err(), "decision={bad} must not deserialize");
    }
    let mut boolean = base;
    boolean["unattended"] = json!(true);
    assert!(serde_json::from_value::<CliInstallCommitRequest>(boolean).is_err());

    let preview = sample("preview", "npm_global");
    for (field, bad) in [
        ("source", json!("brew")),
        ("npm_mode", json!("local")),
        ("package", Value::Null),
    ] {
        let mut body = preview.clone();
        body[field] = bad.clone();
        let parsed = serde_json::from_value::<CliInstallPreviewRequest>(body);
        assert!(parsed.is_err(), "{field}={bad} must not deserialize");
    }
}

#[test]
fn response_envelopes_match_samples() {
    let ok = CliInstallPreviewResponse::Ok {
        preview_token: "<preview_token>".into(),
        command: "C:\\Program Files\\nodejs\\npm.cmd".into(),
        args: [
            "install",
            "--global",
            "--no-fund",
            "--no-audit",
            "typescript@5.4.2",
        ]
        .map(String::from)
        .to_vec(),
        source: InstallSource::Npm,
        risk: vec![RISK_RUNS_INSTALL_SCRIPTS.into()],
    };
    assert_eq!(json!(ok), sample("preview_response", "ok"));
    let error = CliInstallPreviewResponse::Error {
        error_code: LOCAL_CLI_INSTALL_FAILED.into(),
        message: "installer `npm` was not found on this computer; install it first or add the CLI manually".into(),
    };
    assert_eq!(json!(error), sample("preview_response", "error"));

    let ok = CliInstallCommitResponse::Ok {
        installed: true,
        version: Some("Version 5.4.2".into()),
        path: Some("C:\\Users\\me\\AppData\\Roaming\\npm\\tsc.cmd".into()),
        npx: false,
    };
    assert_eq!(json!(ok), sample("commit_response", "ok"));
    let not_located = CliInstallCommitResponse::Ok {
        installed: true,
        version: None,
        path: None,
        npx: false,
    };
    assert_eq!(
        json!(not_located),
        sample("commit_response", "ok_not_located")
    );
    let npx = CliInstallCommitResponse::Ok {
        installed: false,
        version: Some("1.6.0".into()),
        path: Some("C:\\Program Files\\nodejs\\npx.cmd".into()),
        npx: true,
    };
    assert_eq!(json!(npx), sample("commit_response", "ok_npx"));
    let denied = CliInstallCommitResponse::Error {
        error_code: LOCAL_CLI_INSTALL_DENIED.into(),
        message: "the user declined to install `tsc`".into(),
        partial_install_hint: false,
    };
    assert_eq!(json!(denied), sample("commit_response", "error"));
    let partial = CliInstallCommitResponse::Error {
        error_code: LOCAL_CLI_INSTALL_FAILED.into(),
        message: "installer timed out after 600s and was stopped".into(),
        partial_install_hint: true,
    };
    let body = json!(partial);
    assert_eq!(body, sample("commit_response", "error_partial"));
    assert_eq!(body[PARTIAL_INSTALL_HINT_KEY], json!(true));
}
