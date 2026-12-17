//! 跨进程契约：sidecar 真实请求体样本必须能反序列化成宿主 DTO。
//!
//! 样本 `tests/fixtures/mcp_call_request_samples.json` 也被 Python 侧
//! `python/app/agent/services/test_mcp_call_contract.py` 用来断言 sidecar 组出的请求体同形；
//! 两边任一侧改了形状，另一侧的测试就会失败。

use super::super::constants_text::{CHOICE_ONCE, UNATTENDED_FULL};
use super::*;
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

const SIDECAR_SAMPLES: &str = include_str!("../../tests/fixtures/mcp_call_request_samples.json");

fn samples(route: &str) -> Vec<(String, Value)> {
    let all: Value = serde_json::from_str(SIDECAR_SAMPLES).unwrap();
    let list = all[route].as_array().cloned().unwrap_or_default();
    assert!(!list.is_empty(), "fixture has no `{route}` samples");
    list.into_iter()
        .map(|sample| {
            let case = sample["case"].as_str().unwrap_or_default().to_owned();
            (case, sample["body"].clone())
        })
        .collect()
}

fn parse_all<T: DeserializeOwned>(route: &str) -> Vec<(String, T)> {
    samples(route)
        .into_iter()
        .map(|(case, body)| match serde_json::from_value::<T>(body) {
            Ok(parsed) => (case, parsed),
            Err(error) => panic!("{route}/{case} rejected by host DTO: {error}"),
        })
        .collect()
}

fn find<'a>(calls: &'a [(String, CallRequest)], case: &str) -> &'a CallRequest {
    let hit = calls.iter().find(|(name, _)| name == case);
    let (_, request) = hit.unwrap_or_else(|| panic!("fixture has no call/{case}"));
    request
}

#[test]
fn sidecar_samples_deserialize() {
    let calls = parse_all::<CallRequest>("call");
    assert!(find(&calls, "attended").unattended.is_none());
    // 没有会话作用域时 sidecar 不带 `gate_thread_id`（不发空串），宿主按缺省 `None` 解析（Q315 后续）。
    for (case, request) in &calls {
        assert!(request.gate_thread_id.is_none(), "call/{case}");
    }
    let unattended = find(&calls, "unattended").unattended.clone().unwrap();
    assert_eq!(unattended.mode, UNATTENDED_FULL);
    assert_eq!(unattended.allowlist, vec!["mcp:fs/read_file".to_owned()]);
    let approval = find(&calls, "approval_retry").approval.as_ref();
    assert_eq!(approval.map(|a| a.decision.as_str()), Some(CHOICE_ONCE));
    parse_all::<IndexRequest>("index");
    parse_all::<SearchRequest>("search");
    parse_all::<DescribeRequest>("describe");
    parse_all::<CancelRequest>("cancel");
    parse_all::<ProgressRequest>("progress");
}

/// 反例：样本有约束力——旧 sidecar 发的布尔 `unattended` 必须被拒（axum 由此回 422）。
#[test]
fn boolean_unattended_is_rejected() {
    let (_, mut body) = samples("call").remove(0);
    for bad in [json!(false), json!(true), json!({"allowlist": []})] {
        body["unattended"] = bad.clone();
        let parsed = serde_json::from_value::<CallRequest>(body.clone());
        assert!(parsed.is_err(), "unattended={bad} must not deserialize");
    }
    body["unattended"] = Value::Null;
    assert!(serde_json::from_value::<CallRequest>(body).is_ok());
}
