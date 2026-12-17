//! Q-60 全局服务进程按档位分池：池键、spawn 前断言、调用方归属记录，以及 Worker 内
//! `host.service.invoke`（`invoke_declared_service`）走同一套档位判定并检查 `revoked_at`。

use rusqlite::params;
use serde_json::{json, Value};

use super::service_tier::{ensure_service_policy, service_pool_key, service_spawn_spec};
use super::tests::scoped_manager;
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin_worker::broker::service_policy::tests::{
    caller, code, install_service, service_manifest, METHOD_NOT_DECLARED, PLUGIN_A, PLUGIN_B,
    SERVICE_ID, SERVICE_METHOD, UNDECLARED_METHOD, UNRESTRICTED_KEY,
};
use crate::plugin_worker::broker::service_policy::write_service_policy_grant;
use crate::plugin_worker::codes::{
    PLUGIN_SERVICE_POLICY_NOT_GRANTED, PLUGIN_SERVICE_POLICY_SPAWN_MISMATCH,
    PLUGIN_WORKER_PERMISSION_DENIED, STUDIO_PREVIEW_UNAVAILABLE,
};
use crate::plugin_worker::types::WorkerExecutionPolicy::{Sandbox, Trusted, Unrestricted};
use crate::storage::db::user_schema::open_user_db;

const SANDBOX_KEY: &str = "example.svc@1.0.0";

fn caller_json(plugin_id: &str) -> Value {
    serde_json::to_value(caller(plugin_id)).unwrap()
}

fn owner(plugin_id: &str) -> (String, String) {
    (plugin_id.to_owned(), "main".to_owned())
}

/// Worker `main` 解析到 SERVICE_ID 1.0.0，并有 `service.invoke` 授权；`revoked` 时只写 revoked_at
/// （granted 仍为 1），专门验证授权检查看 `revoked_at`。
fn link_caller(root: &std::path::Path, plugin_id: &str, revoked: bool) {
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
         ) VALUES (?1, 'main', 'service.invoke', '{}', 'sandbox', 1, 1, ?2)",
        params![plugin_id, revoked.then_some(2_i64)],
    )
    .unwrap();
}

/// 测试 6：同一服务的 sandbox 档与 unrestricted 档池键不同，不会复用对方的进程。
#[test]
fn sandbox_and_unrestricted_never_share_a_pool_key() {
    let sandbox = service_manifest(None);
    let unrestricted = service_manifest(Some("unrestricted"));
    assert_eq!(service_pool_key(&sandbox, Sandbox), SANDBOX_KEY);
    assert_eq!(
        service_pool_key(&unrestricted, Unrestricted),
        UNRESTRICTED_KEY
    );
}

/// 测试 2：声明 trusted 的服务与 sandbox 服务的 spawn 参数、池键完全相同。
#[test]
fn trusted_service_spawns_exactly_like_sandbox() {
    let trusted = service_manifest(Some("trusted"));
    let sandbox = service_manifest(None);
    assert_eq!(
        service_spawn_spec(&trusted, Sandbox),
        service_spawn_spec(&sandbox, Sandbox)
    );
    assert_eq!(
        service_spawn_spec(&trusted, Sandbox).unwrap().policy,
        Sandbox
    );
    assert_eq!(
        service_pool_key(&trusted, Sandbox),
        service_pool_key(&sandbox, Sandbox)
    );
}

/// 防御 ① / 测试 8：spawn（含崩溃后重拉，同走 `spawn_service`）前档位必须等于声明对应的运行档。
#[test]
fn spawn_policy_must_match_the_declaration() {
    for (declared, policy) in [
        (None, Unrestricted),
        (None, Trusted),
        (Some("trusted"), Trusted),
        (Some("trusted"), Unrestricted),
        (Some("unrestricted"), Sandbox),
        (Some("unrestricted"), Trusted),
    ] {
        let error = ensure_service_policy(&service_manifest(declared), policy).unwrap_err();
        assert!(
            error.starts_with(PLUGIN_SERVICE_POLICY_SPAWN_MISMATCH),
            "{declared:?}/{policy:?}: {error}"
        );
        assert!(service_spawn_spec(&service_manifest(declared), policy).is_err());
    }
    let spec = service_spawn_spec(&service_manifest(Some("unrestricted")), Unrestricted).unwrap();
    assert_eq!(spec.policy, Unrestricted);
    assert_eq!(spec.sandbox_id, "service.example.svc");
}

/// manager 收到与声明不符的档位：在占池位和 spawn 之前拒绝，两档池里都没有进程。
#[tokio::test]
async fn invoke_with_a_mismatched_policy_never_spawns() {
    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), None);
    let manager = scoped_manager(root.path());

    let error = manager
        .invoke(
            SERVICE_ID,
            1,
            SERVICE_METHOD,
            json!({}),
            caller_json(PLUGIN_A),
            None,
            Unrestricted,
        )
        .await
        .unwrap_err();

    assert!(
        error.starts_with(PLUGIN_SERVICE_POLICY_SPAWN_MISMATCH),
        "{error}"
    );
    assert!(!manager.has_process_slot(UNRESTRICTED_KEY).await);
    assert!(!manager.has_process_slot(SANDBOX_KEY).await);
    assert!(manager.service_owners.callers(UNRESTRICTED_KEY).is_empty());
}

/// 防御 ② / 测试 7：撤销 A 时，B 仍是已授权调用方，进程保留；最后一个调用方撤销后才交出池键去停。
#[test]
fn releasing_a_caller_only_empties_keys_nobody_else_uses() {
    let root = tempfile::tempdir().unwrap();
    let manager = scoped_manager(root.path());
    let manifest = service_manifest(Some("unrestricted"));
    for plugin_id in [PLUGIN_A, PLUGIN_B] {
        let key = manager
            .service_slot_key(&manifest, Unrestricted, &caller_json(plugin_id))
            .unwrap();
        assert_eq!(key, UNRESTRICTED_KEY);
    }
    let owners = &manager.service_owners;
    assert_eq!(
        owners.callers(UNRESTRICTED_KEY),
        vec![owner(PLUGIN_B), owner(PLUGIN_A)]
    );

    assert!(owners
        .release(Some(SERVICE_ID), PLUGIN_A, Some("main"))
        .is_empty());
    assert_eq!(owners.callers(UNRESTRICTED_KEY), vec![owner(PLUGIN_B)]);
    assert!(owners
        .release(Some("example.another"), PLUGIN_B, None)
        .is_empty());
    assert!(owners
        .release(Some(SERVICE_ID), PLUGIN_B, Some("aux"))
        .is_empty());
    assert_eq!(
        owners.release(Some(SERVICE_ID), PLUGIN_B, Some("main")),
        vec![UNRESTRICTED_KEY.to_owned()]
    );
    assert!(owners.callers(UNRESTRICTED_KEY).is_empty());
}

/// sandbox 档不记归属；插件停用 / 重装（不限服务与 Worker）清掉该插件的全部归属；停进程即忘记。
#[tokio::test]
async fn owners_follow_plugin_lifecycle_and_process_stops() {
    let root = tempfile::tempdir().unwrap();
    let manager = scoped_manager(root.path());
    let key = manager
        .service_slot_key(&service_manifest(None), Sandbox, &caller_json(PLUGIN_A))
        .unwrap();
    assert_eq!(key, SANDBOX_KEY);
    assert!(manager.service_owners.callers(SANDBOX_KEY).is_empty());

    let manifest = service_manifest(Some("unrestricted"));
    let caller_a = caller_json(PLUGIN_A);
    manager
        .service_slot_key(&manifest, Unrestricted, &caller_a)
        .unwrap();
    manager.release_service_caller(None, PLUGIN_A, None).await;
    assert!(manager.service_owners.callers(UNRESTRICTED_KEY).is_empty());

    manager
        .service_slot_key(&manifest, Unrestricted, &caller_a)
        .unwrap();
    manager.stop_service(SERVICE_ID, "1.0.0").await;
    assert!(manager.service_owners.callers(UNRESTRICTED_KEY).is_empty());

    manager
        .service_slot_key(&manifest, Unrestricted, &caller_a)
        .unwrap();
    manager.stop_all().await;
    assert!(manager.service_owners.callers(UNRESTRICTED_KEY).is_empty());
}

/// 防御 ③ / 测试 9：`service.invoke` 授权行 revoked_at 非空即拒绝，即使 granted 仍为 1。
#[tokio::test]
async fn host_service_invoke_rejects_a_revoked_grant() {
    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), None);
    link_caller(root.path(), PLUGIN_A, true);
    let manager = scoped_manager(root.path());

    let error = manager
        .invoke_declared_service(&caller(PLUGIN_A), SERVICE_ID, UNDECLARED_METHOD, json!({}))
        .await
        .unwrap_err();

    assert_eq!(error, "PLUGIN_WORKER_PERMISSION_DENIED");
}

/// 测试 9：Worker 内部调用与 broker 同一判定——sandbox 服务直接按 sandbox 走到方法校验；
/// unrestricted 服务没有逐调用方授权就拒绝，授权后放行，撤销后再拒。
#[tokio::test]
async fn host_service_invoke_uses_the_same_policy_decision() {
    let sandbox = tempfile::tempdir().unwrap();
    install_service(sandbox.path(), Some("trusted"));
    link_caller(sandbox.path(), PLUGIN_A, false);
    let error = scoped_manager(sandbox.path())
        .invoke_declared_service(&caller(PLUGIN_A), SERVICE_ID, UNDECLARED_METHOD, json!({}))
        .await
        .unwrap_err();
    assert_eq!(error, METHOD_NOT_DECLARED);

    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), Some("unrestricted"));
    link_caller(root.path(), PLUGIN_A, false);
    let manager = scoped_manager(root.path());
    let caller_a = caller(PLUGIN_A);
    for (granted, expected) in [
        (None, PLUGIN_SERVICE_POLICY_NOT_GRANTED),
        (Some(true), METHOD_NOT_DECLARED),
        (Some(false), PLUGIN_SERVICE_POLICY_NOT_GRANTED),
    ] {
        if let Some(granted) = granted {
            write_service_policy_grant(root.path(), PLUGIN_A, "main", SERVICE_ID, granted).unwrap();
        }
        let error = manager
            .invoke_declared_service(&caller_a, SERVICE_ID, UNDECLARED_METHOD, json!({}))
            .await
            .unwrap_err();
        assert!(error.starts_with(expected), "{granted:?}: {error}");
    }
}

/// 工作室预览的 Worker 内部调用（`host.service.invoke` → `invoke_declared_service`）：
/// 解析行、`service.invoke` 与逐调用方档位授权都写齐，仍在查表之前被拒，服务进程池里没有进程。
/// 从 `plugin_worker/broker/service_policy_preview_tests.rs` 挪来，`invoke_declared_service`
/// 因此只需 `pub(super)`。
#[tokio::test]
async fn worker_host_service_invoke_rejects_the_preview_before_spawning() {
    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), Some("unrestricted"));
    link_caller(root.path(), STUDIO_PREVIEW_PLUGIN_ID, false);
    write_service_policy_grant(
        root.path(),
        STUDIO_PREVIEW_PLUGIN_ID,
        "main",
        SERVICE_ID,
        true,
    )
    .unwrap();
    let manager = scoped_manager(root.path());

    let error = manager
        .invoke_declared_service(
            &caller(STUDIO_PREVIEW_PLUGIN_ID),
            SERVICE_ID,
            UNDECLARED_METHOD,
            json!({}),
        )
        .await
        .unwrap_err();

    assert_eq!(code(&error), PLUGIN_WORKER_PERMISSION_DENIED, "{error}");
    assert!(error.ends_with(STUDIO_PREVIEW_UNAVAILABLE), "{error}");
    assert!(!manager.has_process_slot(SANDBOX_KEY).await);
    assert!(!manager.has_process_slot(UNRESTRICTED_KEY).await);
}
