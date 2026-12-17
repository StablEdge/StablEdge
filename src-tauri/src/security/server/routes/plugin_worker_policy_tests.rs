//! Agent 网关缺省 policy 时按插件 manifest 推导（`worker_execution_policy`）；显式值原样保留；
//! 推导结果照常经 broker 的 `policy_granted` + `authorize_policy`，未授权的放宽档被拒（403）。

use std::path::Path;

use serde_json::{json, Value};

use super::{worker_status, AgentWorkerInvokeRequest};
use crate::plugin_worker::broker::tests::{test_broker, test_caller};
use crate::plugin_worker::policy::PLUGIN_WORKER_POLICY_DENIED;
use crate::plugin_worker::types::{WorkerExecutionPolicy, WorkerInvokeRequest};
use crate::storage::db::user_schema::open_user_db;
use axum::http::StatusCode;

const PLUGIN_ID: &str = "example.plugin";
const PLUGIN_VERSION: &str = "1.0.0";
const WORKER_ID: &str = "main";
const SANDBOXED: &str = "sandboxed_plugin";
const DEV_UNRESTRICTED: &str = "dev_unrestricted";
/// broker 档位与 isolation 不匹配的拒绝码前缀（Q454 ② 起带 `:detail`，只按前缀断言）。
/// 合入 145ce1a3e 后可改用 `crate::plugin_worker::codes::PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH`。
const ISOLATION_POLICY_MISMATCH: &str = "PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH";

/// 写入一个已启用（或指定状态）的 v3 插件，唯一 Worker `main` 带给定 isolation / execution_policy。
fn install(root: &Path, status: &str, isolation: &str, execution_policy: &str) {
    let manifest = json!({
        "schema_version": 3,
        "plugin_id": PLUGIN_ID,
        "name": "Example",
        "version": PLUGIN_VERSION,
        "minimum_app_version": "0.4.0",
        "workers": [{
            "id": WORKER_ID,
            "entrypoint": "payload/workers/main.js",
            "protocol_version": "2.0",
            "isolation": isolation,
            "activation": "on_demand",
            "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 },
            "execution_policy": execution_policy
        }],
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    });
    open_user_db(root)
        .unwrap()
        .execute(
            "INSERT INTO plugin_registry (
                plugin_id, version, source, status, manifest_json, package_hash,
                signature, permissions_json, installed_at, updated_at
             ) VALUES (?1, ?2, 'test', ?3, ?4, 'hash', 'sig', '[]', 1, 1)",
            rusqlite::params![PLUGIN_ID, PLUGIN_VERSION, status, manifest.to_string()],
        )
        .unwrap();
}

/// 与 `plugin_worker_grant_policy` 命令相同的授权行。
fn grant(root: &Path, policy: WorkerExecutionPolicy) {
    open_user_db(root)
        .unwrap()
        .execute(
            "INSERT INTO plugin_worker_grant (
                plugin_id, worker_id, permission, scope_id, policy, granted, granted_at, revoked_at
             ) VALUES (?1, ?2, 'execution_policy', '', ?3, 1, 1, NULL)",
            rusqlite::params![PLUGIN_ID, WORKER_ID, policy.as_str()],
        )
        .unwrap();
}

/// sidecar 发来的请求体；`policy` 传 `None` 表示不带该字段。
fn body(policy: Option<Value>) -> Value {
    let mut body = json!({
        "client_request_id": null,
        "caller": serde_json::to_value(test_caller()).unwrap(),
        "service_id": null,
        "method": "sample",
        "params_json": "{}",
        "timeout_ms": 100
    });
    if let Some(policy) = policy {
        body["policy"] = policy;
    }
    body
}

fn resolve(root: &Path, body: Value) -> WorkerInvokeRequest {
    serde_json::from_value::<AgentWorkerInvokeRequest>(body)
        .unwrap()
        .into_request(root)
}

#[test]
fn omitted_policy_follows_sandboxed_declaration() {
    for (declared, expected) in [
        ("sandbox", WorkerExecutionPolicy::Sandbox),
        ("trusted", WorkerExecutionPolicy::Trusted),
    ] {
        let root = tempfile::tempdir().unwrap();
        install(root.path(), "enabled", SANDBOXED, declared);
        assert_eq!(
            resolve(root.path(), body(None)).policy,
            expected,
            "{declared}"
        );
    }
}

#[test]
fn omitted_policy_follows_dev_unrestricted_isolation() {
    for declared in ["sandbox", "trusted"] {
        let root = tempfile::tempdir().unwrap();
        install(root.path(), "enabled", DEV_UNRESTRICTED, declared);
        assert_eq!(
            resolve(root.path(), body(None)).policy,
            WorkerExecutionPolicy::Unrestricted,
            "{declared}"
        );
    }
}

#[test]
fn null_policy_is_derived_like_an_omitted_one() {
    let root = tempfile::tempdir().unwrap();
    install(root.path(), "enabled", DEV_UNRESTRICTED, "sandbox");
    assert_eq!(
        resolve(root.path(), body(Some(Value::Null))).policy,
        WorkerExecutionPolicy::Unrestricted
    );
}

#[test]
fn explicit_policy_is_kept_whatever_the_manifest_declares() {
    let root = tempfile::tempdir().unwrap();
    install(root.path(), "enabled", DEV_UNRESTRICTED, "trusted");
    for explicit in [
        WorkerExecutionPolicy::Sandbox,
        WorkerExecutionPolicy::Trusted,
        WorkerExecutionPolicy::Unrestricted,
    ] {
        assert_eq!(
            resolve(root.path(), body(Some(json!(explicit.as_str())))).policy,
            explicit
        );
    }
}

#[test]
fn unresolvable_worker_falls_back_to_sandbox() {
    let missing = tempfile::tempdir().unwrap();
    assert_eq!(
        resolve(missing.path(), body(None)).policy,
        WorkerExecutionPolicy::Sandbox
    );
    let disabled = tempfile::tempdir().unwrap();
    install(disabled.path(), "disabled", DEV_UNRESTRICTED, "trusted");
    assert_eq!(
        resolve(disabled.path(), body(None)).policy,
        WorkerExecutionPolicy::Sandbox
    );
    let mut other_worker = body(None);
    other_worker["caller"]["worker_id"] = json!("other");
    let declared = tempfile::tempdir().unwrap();
    install(declared.path(), "enabled", DEV_UNRESTRICTED, "trusted");
    assert_eq!(
        resolve(declared.path(), other_worker).policy,
        WorkerExecutionPolicy::Sandbox
    );
}

#[test]
fn agent_body_still_rejects_unknown_fields_and_bad_policy() {
    let mut extra = body(None);
    extra["isolation"] = json!("dev_unrestricted");
    assert!(serde_json::from_value::<AgentWorkerInvokeRequest>(extra).is_err());
    let bad_policy = body(Some(json!("root")));
    assert!(serde_json::from_value::<AgentWorkerInvokeRequest>(bad_policy).is_err());
}

/// 推导出的放宽档没有用户授权：broker 的 `authorize_policy` 拒绝，网关回 403，审计记下推导档。
#[tokio::test]
async fn derived_wider_policy_without_grant_is_denied() {
    for (isolation, declared, expected) in [
        (SANDBOXED, "trusted", WorkerExecutionPolicy::Trusted),
        (
            DEV_UNRESTRICTED,
            "sandbox",
            WorkerExecutionPolicy::Unrestricted,
        ),
    ] {
        let root = tempfile::tempdir().unwrap();
        install(root.path(), "enabled", isolation, declared);
        let broker = test_broker(root.path());
        let request = resolve(root.path(), body(None));
        assert_eq!(request.policy, expected);

        let error = broker.invoke(request).await.unwrap_err();

        assert_eq!(error, PLUGIN_WORKER_POLICY_DENIED, "{isolation}/{declared}");
        assert_eq!(worker_status(&error), StatusCode::FORBIDDEN);
        let audit = broker.list_audit(Some(PLUGIN_ID), 10).unwrap();
        assert!(audit.iter().all(|record| record.policy == expected));
        assert!(audit
            .iter()
            .any(|record| record.error_code.as_deref() == Some(PLUGIN_WORKER_POLICY_DENIED)));
    }
}

/// 用户只授权了 trusted，manifest 却是 dev_unrestricted：推导得 unrestricted，不能借 trusted 授权越级。
#[tokio::test]
async fn narrower_grant_does_not_cover_derived_unrestricted() {
    let root = tempfile::tempdir().unwrap();
    install(root.path(), "enabled", DEV_UNRESTRICTED, "trusted");
    grant(root.path(), WorkerExecutionPolicy::Trusted);
    let broker = test_broker(root.path());

    let error = broker
        .invoke(resolve(root.path(), body(None)))
        .await
        .unwrap_err();

    assert_eq!(error, PLUGIN_WORKER_POLICY_DENIED);
    assert_eq!(worker_status(&error), StatusCode::FORBIDDEN);
}

/// 旧 sidecar 写死 sandbox 的场景：显式值不被推导覆盖，照旧由 broker 按档位不匹配拒绝（403）。
#[tokio::test]
async fn explicit_sandbox_on_dev_unrestricted_worker_is_still_a_mismatch() {
    let root = tempfile::tempdir().unwrap();
    install(root.path(), "enabled", DEV_UNRESTRICTED, "sandbox");
    let broker = test_broker(root.path());

    let error = broker
        .invoke(resolve(root.path(), body(Some(json!("sandbox")))))
        .await
        .unwrap_err();

    assert!(error.starts_with(ISOLATION_POLICY_MISMATCH), "{error}");
    assert_eq!(worker_status(&error), StatusCode::FORBIDDEN);
}

/// 显式要 unrestricted 的 sandboxed Worker：即使用户授过 unrestricted，也越不过声明的 isolation。
#[tokio::test]
async fn explicit_unrestricted_on_sandboxed_worker_is_denied_despite_grant() {
    let root = tempfile::tempdir().unwrap();
    install(root.path(), "enabled", SANDBOXED, "trusted");
    grant(root.path(), WorkerExecutionPolicy::Unrestricted);
    let broker = test_broker(root.path());

    let error = broker
        .invoke(resolve(root.path(), body(Some(json!("unrestricted")))))
        .await
        .unwrap_err();

    assert!(error.starts_with(ISOLATION_POLICY_MISMATCH), "{error}");
    assert_eq!(worker_status(&error), StatusCode::FORBIDDEN);
}

/// 显式传放宽档的旧行为不变：未授权照样拒绝。
#[tokio::test]
async fn explicit_wider_policy_without_grant_is_still_denied() {
    let root = tempfile::tempdir().unwrap();
    install(root.path(), "enabled", SANDBOXED, "sandbox");
    let broker = test_broker(root.path());

    let error = broker
        .invoke(resolve(root.path(), body(Some(json!("trusted")))))
        .await
        .unwrap_err();

    assert_eq!(error, PLUGIN_WORKER_POLICY_DENIED);
    assert_eq!(worker_status(&error), StatusCode::FORBIDDEN);
}
