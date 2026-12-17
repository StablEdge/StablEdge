//! 跨进程契约：sidecar 发往 `/secure/cli/index` 的请求体样本必须能反序列化成宿主 DTO，反例必须被拒。
//!
//! 样本 `tests/fixtures/cli_index_request_samples.json` 也被 Python 侧
//! `python/app/cli/test_cli_gateway.py` 用来断言 sidecar 组出的请求体一致。

use super::gateway_types::{index_response, IndexRequest, IndexResponse};
use super::types::{CliToolEntry, CliToolSource, CliToolStatus};
use serde_json::{json, Value};

const SIDECAR_SAMPLES: &str = include_str!("../../tests/fixtures/cli_index_request_samples.json");

fn samples(key: &str) -> Vec<(String, Value)> {
    let all: Value = serde_json::from_str(SIDECAR_SAMPLES).expect("fixture json");
    let list = all[key].as_array().cloned().unwrap_or_default();
    assert!(!list.is_empty(), "fixture has no `{key}` samples");
    list.into_iter()
        .map(|sample| {
            let case = sample["case"].as_str().unwrap_or_default().to_owned();
            (case, sample["body"].clone())
        })
        .collect()
}

#[test]
fn sidecar_samples_deserialize() {
    for (case, body) in samples("index") {
        let parsed: IndexRequest = serde_json::from_value(body)
            .unwrap_or_else(|error| panic!("index/{case} rejected by host DTO: {error}"));
        assert_eq!(parsed.thread_id.as_deref(), Some("t1"), "{case}");
    }
}

#[test]
fn malformed_samples_are_rejected() {
    for (case, body) in samples("rejected") {
        assert!(
            serde_json::from_value::<IndexRequest>(body).is_err(),
            "rejected/{case} must not deserialize"
        );
    }
}

#[test]
fn request_is_lenient_on_missing_and_extra_fields() {
    let empty: IndexRequest = serde_json::from_value(json!({})).expect("empty body");
    assert_eq!(empty.thread_id, None);
    let extra: IndexRequest =
        serde_json::from_value(json!({"thread_id": "t1", "future": 1})).expect("extra field");
    assert_eq!(extra.thread_id.as_deref(), Some("t1"));
}

#[test]
fn response_shape_is_snake_case_tools() {
    let entry = CliToolEntry {
        name: "gh".to_owned(),
        path: Some("/usr/bin/gh".to_owned()),
        version: Some("gh 2".to_owned()),
        summary: "GitHub".to_owned(),
        secret_env_names: vec!["GH_TOKEN".to_owned()],
        enabled: true,
        source: CliToolSource::Scanned,
        status: CliToolStatus::Installed,
        last_checked_at: None,
        npx_spec: None,
        npx_ignore_scripts: true,
        in_bundled_runtime: false,
        catalog_id: None,
    };
    let npx = CliToolEntry {
        name: "say".to_owned(),
        path: Some("C:/node/npx.cmd".to_owned()),
        version: Some("1.6.0".to_owned()),
        summary: "cow".to_owned(),
        secret_env_names: vec![],
        status: CliToolStatus::OnDemand,
        npx_spec: Some("cowsay@1.6.0".to_owned()),
        ..entry.clone()
    };
    let response: IndexResponse = index_response(&[entry, npx]);
    assert_eq!(
        serde_json::to_value(response).expect("serialize"),
        json!({"tools": [
            {"name": "gh", "summary": "GitHub", "secret_env_names": ["GH_TOKEN"], "invocation": "gh",
             "path": "/usr/bin/gh"},
            {"name": "say", "summary": "cow", "secret_env_names": [],
             "invocation": "npx --yes --ignore-scripts cowsay@1.6.0"}
        ]})
    );
}

/// 宿主响应样本（夹具 `index_response`）与 Python 侧解析用的是同一份，字段必须是宿主真实产出的形状。
#[test]
fn response_sample_round_trips_through_the_host_dto() {
    let all: Value = serde_json::from_str(SIDECAR_SAMPLES).expect("fixture json");
    let sample = all["index_response"].clone();
    let parsed: IndexResponse = serde_json::from_value(sample.clone()).expect("response sample");
    assert_eq!(serde_json::to_value(parsed).expect("serialize"), sample);
}
