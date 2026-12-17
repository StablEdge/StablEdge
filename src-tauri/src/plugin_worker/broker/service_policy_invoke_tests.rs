//! Q-60 全局服务档位经 broker 入口的用例（未授权的调用方拿不到进程、审计记生效档、
//! required_services 的 worker 校验），以及授予前校验与 manifest 字段。能走到
//! `GlobalWorkerManager::invoke` 的用例都调一个服务没声明的方法，在拉起进程之前停下。

use serde_json::json;

use super::tests::{
    caller, code, install_plugin, install_service, plugin_manifest, service_manifest,
    service_request, METHOD_NOT_DECLARED, PLUGIN_A, PLUGIN_B, SERVICE_ID, SERVICE_METHOD,
    UNDECLARED_METHOD, UNRESTRICTED_KEY,
};
use super::*;
use crate::plugin_worker::broker::tests::test_broker;
use crate::plugin_worker::types::WorkerExecutionPolicy::{Sandbox, Trusted, Unrestricted};

/// 测试 4：B 未授权调用 A 已授权的服务——在拿到进程槽位之前就被拒，unrestricted 池里没有 B 的进程。
#[tokio::test]
async fn ungranted_caller_is_rejected_before_reaching_the_process_pool() {
    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), Some("unrestricted"));
    install_plugin(root.path(), PLUGIN_A, "sandboxed_plugin", "main");
    install_plugin(root.path(), PLUGIN_B, "sandboxed_plugin", "main");
    write_service_policy_grant(root.path(), PLUGIN_A, "main", SERVICE_ID, true).unwrap();
    let broker = test_broker(root.path());

    let error = broker
        .invoke(service_request(caller(PLUGIN_B), Sandbox, SERVICE_METHOD))
        .await
        .unwrap_err();

    assert_eq!(code(&error), PLUGIN_SERVICE_POLICY_NOT_GRANTED);
    assert!(!broker.global.has_process_slot(UNRESTRICTED_KEY).await);
    assert!(!broker.global.has_process_slot("example.svc@1.0.0").await);
}

/// 测试 10：审计 `policy` 写生效档（声明 trusted 记 sandbox；低于声明的请求记 unrestricted）。
#[tokio::test]
async fn audit_records_the_effective_policy() {
    for (declared, requested, effective) in [
        (Some("trusted"), Trusted, Sandbox),
        (None, Sandbox, Sandbox),
        (Some("unrestricted"), Sandbox, Unrestricted),
    ] {
        let root = tempfile::tempdir().unwrap();
        install_service(root.path(), declared);
        install_plugin(root.path(), PLUGIN_A, "sandboxed_plugin", "main");
        write_service_policy_grant(root.path(), PLUGIN_A, "main", SERVICE_ID, true).unwrap();
        let broker = test_broker(root.path());

        let request = service_request(caller(PLUGIN_A), requested, UNDECLARED_METHOD);
        let error = broker.invoke(request).await.unwrap_err();

        assert_eq!(error, METHOD_NOT_DECLARED, "{declared:?}");
        let audit = broker.list_audit(Some(PLUGIN_A), 10).unwrap();
        assert_eq!(audit.len(), 1);
        assert_eq!(audit[0].policy, effective, "{declared:?}/{requested:?}");
        assert_eq!(audit[0].service_id.as_deref(), Some(SERVICE_ID));
    }
}

/// 拒绝时没有生效档，审计保留调用方请求的档位与带 detail 的拒绝码。
#[tokio::test]
async fn rejected_service_call_keeps_the_requested_policy_in_audit() {
    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), None);
    install_plugin(root.path(), PLUGIN_A, "dev_unrestricted", "main");
    let broker = test_broker(root.path());

    let request = service_request(caller(PLUGIN_A), Unrestricted, SERVICE_METHOD);
    let error = broker.invoke(request).await.unwrap_err();

    assert_eq!(code(&error), PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED);
    let audit = broker.list_audit(Some(PLUGIN_A), 10).unwrap();
    assert_eq!(audit[0].policy, Unrestricted);
    assert_eq!(audit[0].error_code.as_deref(), Some(error.as_str()));
}

/// 带 `service_id` 的调用不再检查调用方 Worker 自己的放宽档授权：档位只由服务声明判定。
#[tokio::test]
async fn service_call_does_not_borrow_the_caller_worker_policy() {
    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), Some("trusted"));
    install_plugin(root.path(), PLUGIN_A, "dev_unrestricted", "main");
    let broker = test_broker(root.path());

    let request = service_request(caller(PLUGIN_A), Trusted, UNDECLARED_METHOD);
    let error = broker.invoke(request).await.unwrap_err();

    assert_eq!(error, METHOD_NOT_DECLARED);
}

/// 测试 11：required_services 里该服务登记在别的 Worker 名下，Rust 侧拒绝。
#[tokio::test]
async fn service_declared_for_another_worker_is_rejected() {
    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), None);
    install_plugin(root.path(), PLUGIN_A, "sandboxed_plugin", "aux");
    let broker = test_broker(root.path());

    let request = service_request(caller(PLUGIN_A), Sandbox, UNDECLARED_METHOD);
    let error = broker.invoke(request).await.unwrap_err();

    assert_eq!(error, "PLUGIN_WORKER_SERVICE_NOT_DECLARED");
}

#[test]
fn only_declared_unrestricted_services_can_be_granted() {
    let root = tempfile::tempdir().unwrap();
    let manifest: PluginManifest =
        serde_json::from_value(plugin_manifest(PLUGIN_A, "sandboxed_plugin", "main")).unwrap();
    assert!(ensure_service_policy_grantable(&manifest, "main", SERVICE_ID, true).is_ok());
    assert_eq!(
        ensure_service_policy_grantable(&manifest, "main", SERVICE_ID, false),
        Err("PLUGIN_WORKER_POLICY_NOT_REQUESTED")
    );
    for (worker_id, service_id) in [("aux", SERVICE_ID), ("main", "example.another")] {
        assert_eq!(
            ensure_service_policy_grantable(&manifest, worker_id, service_id, true),
            Err("PLUGIN_WORKER_SERVICE_NOT_DECLARED")
        );
    }

    assert!(!service_declares_unrestricted(root.path(), SERVICE_ID).unwrap());
    install_service(root.path(), Some("trusted"));
    assert!(!service_declares_unrestricted(root.path(), SERVICE_ID).unwrap());
    let unrestricted = tempfile::tempdir().unwrap();
    install_service(unrestricted.path(), Some("unrestricted"));
    assert!(service_declares_unrestricted(unrestricted.path(), SERVICE_ID).unwrap());
}

/// 手机放宽安全档前的拦截名单也算上调用 unrestricted 服务的授权。
#[test]
fn service_grant_counts_as_an_unrestricted_plugin() {
    let root = tempfile::tempdir().unwrap();
    write_service_policy_grant(root.path(), PLUGIN_A, "main", SERVICE_ID, true).unwrap();
    let ids = crate::plugin::worker_policy_grants::unrestricted_plugin_ids(root.path()).unwrap();
    assert_eq!(ids, vec![PLUGIN_A.to_owned()]);
    write_service_policy_grant(root.path(), PLUGIN_A, "main", SERVICE_ID, false).unwrap();
    let ids = crate::plugin::worker_policy_grants::unrestricted_plugin_ids(root.path()).unwrap();
    assert!(ids.is_empty());
}

/// 没声明档位的服务 manifest 序列化后不出现 `execution_policy`（旧签名载荷不变）；声明了就原样往返。
#[test]
fn manifest_omits_an_undeclared_execution_policy() {
    let undeclared = serde_json::to_value(service_manifest(None)).unwrap();
    assert!(undeclared.get("execution_policy").is_none());
    let declared = serde_json::to_value(service_manifest(Some("unrestricted"))).unwrap();
    assert_eq!(declared["execution_policy"], json!("unrestricted"));
    let parsed: GlobalWorkerManifest = serde_json::from_value(declared).unwrap();
    assert_eq!(parsed.execution_policy, Some(Unrestricted));
    assert_eq!(declared_service_policy(&service_manifest(None)), Sandbox);
}
