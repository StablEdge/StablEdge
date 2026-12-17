//! 工作室预览（保留 id）调全局服务一律被拒：档位判定、broker 的服务入口与 Worker 内
//! `host.service.invoke`（用例在 `global_worker/manager/policy_tests.rs`）都返回 `PLUGIN_WORKER_PERMISSION_DENIED:unavailable in studio preview`，
//! 且在查解析表、授权表之前就拒绝，服务进程池里没有进程。

use serde_json::json;

use super::tests::{
    caller, code, install_service, service_manifest, service_request, METHOD_NOT_DECLARED,
    PLUGIN_A, SERVICE_ID, UNDECLARED_METHOD, UNRESTRICTED_KEY,
};
use super::*;
use crate::plugin_worker::broker::tests::test_broker;
use crate::plugin_worker::types::WorkerExecutionPolicy::{Sandbox, Trusted, Unrestricted};

/// sandbox 档服务进程池键（`service_tier::service_pool_key`）。
const SANDBOX_KEY: &str = "example.svc@1.0.0";

fn assert_preview_denied(error: &str) {
    assert_eq!(code(error), PLUGIN_WORKER_PERMISSION_DENIED, "{error}");
    assert!(error.ends_with(STUDIO_PREVIEW_UNAVAILABLE), "{error}");
}

/// 给调用方写齐解析行与 `service.invoke` 授权：换成真实 id 就能一路走到方法校验，
/// 保留 id 仍被拒说明拒绝来自预览判断，而不是缺表行。
fn link_caller(root: &std::path::Path, plugin_id: &str) {
    let conn = open_user_db(root).unwrap();
    conn.execute(
        "INSERT INTO plugin_worker_resolution (
            plugin_id, plugin_version, worker_id, service_id, service_version,
            required, status, resolved_at
         ) VALUES (?1, '1.0.0', 'main', ?2, '1.0.0', 1, 'resolved', 1)",
        params![plugin_id, SERVICE_ID],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO plugin_worker_grant (
            plugin_id, worker_id, permission, scope_id, policy, granted, granted_at, revoked_at
         ) VALUES (?1, 'main', 'service.invoke', '{}', 'sandbox', 1, 1, NULL)",
        params![plugin_id],
    )
    .unwrap();
}

#[test]
fn policy_decision_rejects_the_preview_for_every_declaration() {
    let root = tempfile::tempdir().unwrap();
    write_service_policy_grant(
        root.path(),
        STUDIO_PREVIEW_PLUGIN_ID,
        "main",
        SERVICE_ID,
        true,
    )
    .unwrap();
    for declared in [None, Some("trusted"), Some("unrestricted")] {
        for requested in [Sandbox, Trusted, Unrestricted] {
            let error = decide_service_policy(
                root.path(),
                &caller(STUDIO_PREVIEW_PLUGIN_ID),
                &service_manifest(declared),
                requested,
            )
            .unwrap_err();
            assert_preview_denied(&error);
        }
    }
}

/// broker 入口（`invoke_inner` 带 service_id 的分支调的 `invoke_service`）。
#[tokio::test]
async fn broker_service_entry_rejects_the_preview_before_spawning() {
    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), None);
    link_caller(root.path(), PLUGIN_A);
    link_caller(root.path(), STUDIO_PREVIEW_PLUGIN_ID);
    let broker = test_broker(root.path());

    let official = service_request(caller(PLUGIN_A), Sandbox, UNDECLARED_METHOD);
    let error = broker
        .invoke_service(
            &official,
            SERVICE_ID,
            json!({}),
            json!({}),
            &OnceLock::new(),
        )
        .await
        .unwrap_err();
    assert_eq!(error, METHOD_NOT_DECLARED);

    let preview = service_request(caller(STUDIO_PREVIEW_PLUGIN_ID), Sandbox, UNDECLARED_METHOD);
    let effective = OnceLock::new();
    let error = broker
        .invoke_service(&preview, SERVICE_ID, json!({}), json!({}), &effective)
        .await
        .unwrap_err();
    assert_preview_denied(&error);
    assert!(effective.get().is_none());
    assert!(!broker.global.has_process_slot(SANDBOX_KEY).await);
    assert!(!broker.global.has_process_slot(UNRESTRICTED_KEY).await);
}

// Worker 内部调用（`host.service.invoke` → `invoke_declared_service`）的同一断言在
// `global_worker/manager/policy_tests.rs::worker_host_service_invoke_rejects_the_preview_before_spawning`，
// 放在 manager 下是为了让 `invoke_declared_service` 保持 `pub(super)`。
