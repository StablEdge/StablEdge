//! `model_assignments_store` 的单元测试（经 `#[path]` 挂在主文件的 `mod tests` 下）。

use super::*;
use crate::sidecar::pipe::fake_http::{self, FakeResponse, FakeSidecar};
use tempfile::tempdir;

#[test]
fn stores_only_concrete_slots_and_overwrites_the_whole_table() {
    let root = tempdir().unwrap();
    assert!(stored_assignments(root.path()).unwrap().is_empty());

    store_assignments(
        root.path(),
        &serde_json::json!({
            "success": true,
            "data": {"agent": "vendor/a", "planner": " vendor/b ", "critic": "auto", "vision": ""}
        }),
    )
    .unwrap();
    let stored = stored_assignments(root.path()).unwrap();
    assert_eq!(stored.len(), 2);
    assert_eq!(stored["agent"], "vendor/a");
    assert_eq!(stored["planner"], "vendor/b");

    store_assignments(
        root.path(),
        &serde_json::json!({"success": true, "data": {"agent": "vendor/c"}}),
    )
    .unwrap();
    let stored = stored_assignments(root.path()).unwrap();
    assert_eq!(stored.len(), 1);
    assert_eq!(stored["agent"], "vendor/c");
}

#[test]
fn keeps_efforts_only_for_slots_that_have_a_model() {
    let root = tempdir().unwrap();
    store_assignments(
        root.path(),
        &serde_json::json!({
            "success": true,
            "data": {
                "agent": "vendor/a",
                "planner": "vendor/a",
                "efforts": {"agent": "high", "planner": " low ", "critic": "high", "vision": ""}
            }
        }),
    )
    .unwrap();
    let stored = stored_assignments(root.path()).unwrap();
    assert_eq!(
        Value::Object(stored),
        serde_json::json!({
            "agent": "vendor/a",
            "planner": "vendor/a",
            "efforts": {"agent": "high", "planner": "low"}
        })
    );

    store_assignments(
        root.path(),
        &serde_json::json!({"data": {"agent": "vendor/a", "efforts": {}}}),
    )
    .unwrap();
    let stored = stored_assignments(root.path()).unwrap();
    assert_eq!(
        Value::Object(stored),
        serde_json::json!({"agent": "vendor/a"})
    );
}

#[test]
fn efforts_alone_do_not_count_as_an_assignment() {
    let payload = serde_json::json!({"data": {"efforts": {"agent": "high"}}});
    assert!(concrete_assignments(&payload).is_empty());
}

fn as_map(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        other => panic!("expected an object, got {other}"),
    }
}

#[test]
fn delisted_slots_and_their_efforts_are_dropped_before_restore() {
    let stored = as_map(serde_json::json!({
        "agent": "vendor/a",
        "planner": "vendor/gone",
        "efforts": {"agent": "high", "planner": "low"}
    }));
    let listed = vec!["vendor/a".to_owned()];
    assert_eq!(
        Value::Object(retain_listed_slots(stored.clone(), &listed)),
        serde_json::json!({"agent": "vendor/a", "efforts": {"agent": "high"}})
    );

    // 清单为空 = 目录不可用：原样推，由 sidecar fail-closed 拒绝。
    assert_eq!(retain_listed_slots(stored.clone(), &[]), stored);

    // 全部下架：什么都不剩，连档位表也不留。
    let gone = vec!["vendor/other".to_owned()];
    assert!(retain_listed_slots(stored, &gone).is_empty());
}

const GENERATION: u64 = 9;
const NOT_FOUND: u16 = 404;

/// 起一个只认模型清单 GET 和指派 PUT（原样回写）的假 sidecar；`keys` 为 `None` 时不挂清单路由。
fn fake_sidecar(keys: Option<Value>) -> FakeSidecar {
    fake_http::serve(GENERATION, move |request| {
        match (request.method.as_str(), request.path.as_str()) {
            ("PUT", sidecar_routes::SETTINGS_MODELS) => {
                FakeResponse::ok_json(&serde_json::json!({"success": true, "data": request.json()}))
            }
            ("GET", sidecar_routes::SETTINGS_MODEL_KEYS) if keys.is_some() => {
                FakeResponse::ok_json(&serde_json::json!({"success": true, "data": {"keys": keys}}))
            }
            _ => FakeResponse::status(NOT_FOUND),
        }
    })
}

#[tokio::test]
async fn stored_assignments_are_pushed_back_to_an_empty_sidecar() {
    let root = tempdir().unwrap();
    store_assignments(
        root.path(),
        &serde_json::json!({"data": {"agent": "vendor/a", "vision": "vendor/v"}}),
    )
    .unwrap();
    let _sidecar = fake_sidecar(None);

    let echoed = push_stored_assignments(GENERATION, root.path())
        .await
        .unwrap()
        .expect("stored assignments should be pushed");
    assert_eq!(
        echoed["data"],
        serde_json::json!({"agent": "vendor/a", "vision": "vendor/v"})
    );
    assert!(restore_on_sidecar_start(GENERATION, root.path()).await);
}

/// 一个槽引用的模型已下架：只推还在架的槽，不让它拖垮整份恢复。
#[tokio::test]
async fn restore_skips_slots_whose_model_is_no_longer_listed() {
    let root = tempdir().unwrap();
    store_assignments(
        root.path(),
        &serde_json::json!({"data": {"agent": "vendor/a", "planner": "vendor/gone"}}),
    )
    .unwrap();
    let _sidecar = fake_sidecar(Some(serde_json::json!(["vendor/a"])));

    let echoed = push_stored_assignments(GENERATION, root.path())
        .await
        .unwrap()
        .expect("listed slots should still be pushed");
    assert_eq!(echoed["data"], serde_json::json!({"agent": "vendor/a"}));
}

#[tokio::test]
async fn restore_pushes_unchanged_when_the_catalog_is_empty() {
    let root = tempdir().unwrap();
    store_assignments(
        root.path(),
        &serde_json::json!({"data": {"agent": "vendor/a", "planner": "vendor/gone"}}),
    )
    .unwrap();
    let _sidecar = fake_sidecar(Some(serde_json::json!([])));

    let echoed = push_stored_assignments(GENERATION, root.path())
        .await
        .unwrap()
        .expect("an empty catalog must not filter anything");
    assert_eq!(
        echoed["data"],
        serde_json::json!({"agent": "vendor/a", "planner": "vendor/gone"})
    );
}

#[tokio::test]
async fn nothing_is_pushed_when_every_stored_slot_is_delisted() {
    let root = tempdir().unwrap();
    store_assignments(
        root.path(),
        &serde_json::json!({"data": {"planner": "vendor/gone"}}),
    )
    .unwrap();
    let _sidecar = fake_sidecar(Some(serde_json::json!(["vendor/a"])));

    assert_eq!(
        push_stored_assignments(GENERATION, root.path())
            .await
            .unwrap(),
        None
    );
}

/// 未登录的 sidecar 拒绝整份写入：HTTP 200 + `success:false`，恢复结果必须是失败。
#[tokio::test]
async fn rejected_push_is_a_failure_not_restored() {
    let root = tempdir().unwrap();
    store_assignments(
        root.path(),
        &serde_json::json!({"data": {"agent": "vendor/a"}}),
    )
    .unwrap();

    let _sidecar = fake_http::serve(GENERATION, |_| {
        FakeResponse::ok_json(&serde_json::json!({
            "success": false,
            "code": "MODEL_POLICY_UNAVAILABLE",
            "error": "model catalog unavailable"
        }))
    });

    let error = push_stored_assignments(GENERATION, root.path())
        .await
        .expect_err("success:false must not count as restored");
    assert_eq!(error.code, "MODEL_POLICY_UNAVAILABLE");
    assert!(!restore_on_sidecar_start(GENERATION, root.path()).await);
    assert!(!repush_after_credential_session(GENERATION, root.path()).await);
}

#[tokio::test]
async fn nothing_stored_means_nothing_is_pushed() {
    let root = tempdir().unwrap();
    // 没有 sidecar：只要真发了请求就会报错。
    assert_eq!(
        push_stored_assignments(GENERATION, root.path())
            .await
            .unwrap(),
        None
    );
}
