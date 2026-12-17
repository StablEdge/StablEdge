//! Agent 网关带 `service_id` 的调用（Q-60）：缺省 policy 时不按调用方 Worker 推导，按 sandbox
//! 请求，生效档由服务自己的声明决定；越过声明与未授权的拒绝都回 403。

use axum::http::StatusCode;
use serde_json::{json, Value};

use super::{worker_status, AgentWorkerInvokeRequest};
use crate::plugin_worker::broker::service_policy::tests::{
    code, install_plugin, install_service, METHOD_NOT_DECLARED, PLUGIN_A, SERVICE_ID,
    SERVICE_METHOD, UNDECLARED_METHOD,
};
use crate::plugin_worker::broker::tests::{test_broker, test_caller};
use crate::plugin_worker::codes::{
    PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED, PLUGIN_SERVICE_POLICY_NOT_GRANTED,
};
use crate::plugin_worker::types::{WorkerExecutionPolicy, WorkerInvokeRequest};

/// sidecar 发来的服务调用请求体；`policy` 传 `None` 表示不带该字段。
fn body(method: &str, policy: Option<Value>) -> Value {
    let mut body = json!({
        "client_request_id": null,
        "caller": serde_json::to_value(test_caller()).unwrap(),
        "service_id": SERVICE_ID,
        "method": method,
        "params_json": "{}",
        "timeout_ms": 100
    });
    if let Some(policy) = policy {
        body["policy"] = policy;
    }
    body
}

fn resolve(root: &std::path::Path, body: Value) -> WorkerInvokeRequest {
    serde_json::from_value::<AgentWorkerInvokeRequest>(body)
        .unwrap()
        .into_request(root)
}

/// 测试 12：调用方是 dev_unrestricted Worker、不传 policy、带 service_id——按 sandbox 请求，
/// 走服务声明（这里未声明 → sandbox），不继承调用方的 unrestricted，也就不会被判越过声明。
#[tokio::test]
async fn omitted_policy_does_not_inherit_the_caller_worker_policy() {
    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), None);
    install_plugin(root.path(), PLUGIN_A, "dev_unrestricted", "main");
    for omitted in [None, Some(Value::Null)] {
        let request = resolve(root.path(), body(UNDECLARED_METHOD, omitted));
        assert_eq!(request.policy, WorkerExecutionPolicy::Sandbox);
    }
    let broker = test_broker(root.path());

    let error = broker
        .invoke(resolve(root.path(), body(UNDECLARED_METHOD, None)))
        .await
        .unwrap_err();

    assert_eq!(error, METHOD_NOT_DECLARED);
    let audit = broker.list_audit(Some(PLUGIN_A), 10).unwrap();
    assert_eq!(audit[0].policy, WorkerExecutionPolicy::Sandbox);
}

/// 声明 unrestricted 的服务：缺省 policy（sandbox 请求）按声明运行，生效档 unrestricted 记进审计。
#[tokio::test]
async fn omitted_policy_runs_at_the_declared_unrestricted_tier_once_granted() {
    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), Some("unrestricted"));
    install_plugin(root.path(), PLUGIN_A, "sandboxed_plugin", "main");
    crate::plugin_worker::broker::service_policy::write_service_policy_grant(
        root.path(),
        PLUGIN_A,
        "main",
        SERVICE_ID,
        true,
    )
    .unwrap();
    let broker = test_broker(root.path());

    let error = broker
        .invoke(resolve(root.path(), body(UNDECLARED_METHOD, None)))
        .await
        .unwrap_err();

    assert_eq!(error, METHOD_NOT_DECLARED);
    let audit = broker.list_audit(Some(PLUGIN_A), 10).unwrap();
    assert_eq!(audit[0].policy, WorkerExecutionPolicy::Unrestricted);
}

/// 显式传高于声明的档位、或 unrestricted 服务没有授权：拒绝并回 403。
#[tokio::test]
async fn service_policy_rejections_are_forbidden() {
    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), None);
    install_plugin(root.path(), PLUGIN_A, "dev_unrestricted", "main");
    let broker = test_broker(root.path());
    let explicit = body(SERVICE_METHOD, Some(json!("unrestricted")));
    let error = broker
        .invoke(resolve(root.path(), explicit))
        .await
        .unwrap_err();
    assert_eq!(code(&error), PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED);
    assert_eq!(worker_status(&error), StatusCode::FORBIDDEN);

    let ungranted = tempfile::tempdir().unwrap();
    install_service(ungranted.path(), Some("unrestricted"));
    install_plugin(ungranted.path(), PLUGIN_A, "sandboxed_plugin", "main");
    let broker = test_broker(ungranted.path());
    let error = broker
        .invoke(resolve(ungranted.path(), body(SERVICE_METHOD, None)))
        .await
        .unwrap_err();
    assert_eq!(code(&error), PLUGIN_SERVICE_POLICY_NOT_GRANTED);
    assert_eq!(worker_status(&error), StatusCode::FORBIDDEN);
}
