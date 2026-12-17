//! 跨进程契约：`/secure/mcp/index` 响应体。
//!
//! 夹具 `tests/fixtures/mcp_index_response_samples.json` 也被 Python 侧
//! `python/app/mcp/test_gateway.py` 读：合法样本必须能被 sidecar 解析，非法的 `catalog_version`
//! 必须退回 TTL 缓存。宿主侧断言：按样本构造的 [`IndexResponse`] 序列化后与样本逐条相等。

use super::gateway_types::{IndexResponse, IndexServer, IndexUnavailable};
use super::types::McpServerStatus;
use serde::Deserialize;
use serde_json::Value;

const SAMPLES: &str = include_str!("../../tests/fixtures/mcp_index_response_samples.json");
const VALID: &str = "valid";
const INVALID: &str = "invalid_catalog_version";

fn samples(group: &str) -> Vec<(String, Value)> {
    let all: Value = serde_json::from_str(SAMPLES).unwrap();
    let list = all[group].as_array().cloned().unwrap_or_default();
    assert!(!list.is_empty(), "fixture has no `{group}` samples");
    list.into_iter()
        .map(|sample| {
            let case = sample["case"].as_str().unwrap_or_default().to_owned();
            (case, sample["body"].clone())
        })
        .collect()
}

/// 只用来校验字段类型的镜像：`IndexResponse` 只序列化、不反序列化，这里借 serde 证明
/// `catalog_version` 的合法取值就是 `u64`（或缺省）。不参与运行时逻辑。
#[derive(Debug, Deserialize)]
struct IndexResponseShape {
    servers: Vec<IndexServerShape>,
    #[serde(default)]
    catalog_version: Option<u64>,
    #[serde(default)]
    unavailable: Vec<IndexUnavailableShape>,
}

#[derive(Debug, Deserialize)]
struct IndexServerShape {
    name: String,
    description: String,
}

#[derive(Debug, Deserialize)]
struct IndexUnavailableShape {
    name: String,
    state: McpServerStatus,
    #[serde(default)]
    error_code: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

/// 用镜像解析样本，再按解析结果构造真实 DTO。
fn rebuild(body: &Value) -> IndexResponse {
    let shape: IndexResponseShape = serde_json::from_value(body.clone()).unwrap();
    IndexResponse {
        servers: shape
            .servers
            .into_iter()
            .map(|s| IndexServer {
                name: s.name,
                description: s.description,
            })
            .collect(),
        catalog_version: shape.catalog_version,
        unavailable: shape
            .unavailable
            .into_iter()
            .map(|u| IndexUnavailable {
                name: u.name,
                state: u.state,
                error_code: u.error_code,
                message: u.message,
            })
            .collect(),
    }
}

#[test]
fn host_serializes_exactly_the_fixture_shapes() {
    for (case, body) in samples(VALID) {
        let encoded = serde_json::to_value(rebuild(&body)).unwrap();
        assert_eq!(encoded, body, "index/{case}");
    }
}

#[test]
fn missing_version_is_omitted_not_null() {
    let response = IndexResponse {
        servers: Vec::new(),
        catalog_version: None,
        unavailable: Vec::new(),
    };
    let encoded = serde_json::to_value(response).unwrap();
    assert_eq!(encoded, serde_json::json!({ "servers": [] }));
}

#[test]
fn invalid_versions_do_not_fit_the_host_type() {
    for (case, body) in samples(INVALID) {
        let parsed = serde_json::from_value::<IndexResponseShape>(body);
        assert!(parsed.is_err(), "index/{case} must not parse as u64");
    }
}
