//! Q-60 全局服务档位：判定矩阵与逐调用方授权。
//! 这里的夹具（服务 / 插件安装、调用方）也供 `service_policy_invoke_tests.rs`、
//! `global_worker/manager/policy_tests.rs` 与 Agent 路由的服务档位用例使用。

use std::path::Path;

use rusqlite::params;
use serde_json::json;

use super::*;
use crate::plugin_worker::broker::tests::test_caller;
use crate::plugin_worker::types::WorkerCaller;
use crate::plugin_worker::types::WorkerExecutionPolicy::{Sandbox, Trusted, Unrestricted};

pub(crate) const SERVICE_ID: &str = "example.svc";
pub(crate) const SERVICE_METHOD: &str = "svc.run";
/// 服务 manifest 没声明的方法：broker 判定档位之后、拉起进程之前被 manager 拒绝。
pub(crate) const UNDECLARED_METHOD: &str = "svc.undeclared";
pub(crate) const METHOD_NOT_DECLARED: &str = "GLOBAL_WORKER_METHOD_NOT_DECLARED";
pub(crate) const PLUGIN_A: &str = "example.plugin";
pub(crate) const PLUGIN_B: &str = "example.other";
pub(crate) const UNRESTRICTED_KEY: &str = "example.svc@1.0.0#unrestricted";

pub(crate) fn service_manifest(policy: Option<&str>) -> GlobalWorkerManifest {
    let mut value = json!({
        "schema_version": 1,
        "service_id": SERVICE_ID,
        "name": "Example service",
        "version": "1.0.0",
        "api_version": "1.0.0",
        "protocol_version": "2.0",
        "entrypoint": "main.js",
        "runtime": "node",
        "methods": [SERVICE_METHOD],
        "permissions": [],
        "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_concurrency": 1 },
        "platforms": ["windows-x86_64"],
        "files": { "main.js": "0".repeat(64) },
        "publisher": "Test",
        "publisher_key_id": "test",
        "signature": ""
    });
    if let Some(policy) = policy {
        value["execution_policy"] = json!(policy);
    }
    serde_json::from_value(value).unwrap()
}

/// 写入一个已启用的服务；`policy` 为 `None` 表示 manifest 不带 `execution_policy`。
pub(crate) fn install_service(root: &Path, policy: Option<&str>) {
    open_user_db(root)
        .unwrap()
        .execute(
            "INSERT INTO global_worker_service (
                service_id, version, api_major, status, package_path,
                manifest_json, installed_at, updated_at
             ) VALUES (?1, '1.0.0', 1, 'enabled', ?2, ?3, 1, 1)",
            params![
                SERVICE_ID,
                root.to_string_lossy(),
                serde_json::to_string(&service_manifest(policy)).unwrap()
            ],
        )
        .unwrap();
}

/// 插件 manifest：唯一 Worker `main`，`required_services` 里 SERVICE_ID 登记在 `service_worker` 名下。
pub(crate) fn plugin_manifest(
    plugin_id: &str,
    isolation: &str,
    service_worker: &str,
) -> serde_json::Value {
    json!({
        "schema_version": 3,
        "plugin_id": plugin_id,
        "name": "Example",
        "version": "1.0.0",
        "minimum_app_version": "0.4.0",
        "workers": [{
            "id": "main",
            "entrypoint": "payload/workers/main.js",
            "protocol_version": "2.0",
            "isolation": isolation,
            "activation": "on_demand",
            "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 },
            "execution_policy": "sandbox"
        }],
        "required_services": [{
            "service_id": SERVICE_ID,
            "version": "^1.0",
            "worker": service_worker,
            "optional": false
        }],
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    })
}

pub(crate) fn install_plugin(root: &Path, plugin_id: &str, isolation: &str, service_worker: &str) {
    open_user_db(root)
        .unwrap()
        .execute(
            "INSERT INTO plugin_registry (
                plugin_id, version, source, status, manifest_json, package_hash,
                signature, permissions_json, installed_at, updated_at
             ) VALUES (?1, '1.0.0', 'test', 'enabled', ?2, 'hash', 'sig', '[]', 1, 1)",
            params![
                plugin_id,
                plugin_manifest(plugin_id, isolation, service_worker).to_string()
            ],
        )
        .unwrap();
}

/// 版本 `1.0.0`、Worker `main` 的调用方，插件 id 可换。
pub(crate) fn caller(plugin_id: &str) -> WorkerCaller {
    let mut caller = test_caller();
    caller.plugin_id = plugin_id.to_owned();
    caller
}

pub(crate) fn service_request(
    caller: WorkerCaller,
    policy: WorkerExecutionPolicy,
    method: &str,
) -> WorkerInvokeRequest {
    WorkerInvokeRequest {
        client_request_id: None,
        caller,
        service_id: Some(SERVICE_ID.to_owned()),
        method: method.to_owned(),
        params_json: "{}".to_owned(),
        policy,
        timeout_ms: Some(100),
    }
}

/// 只比较 `CODE:detail` 的 CODE。
pub(crate) fn code(error: &str) -> &str {
    error
        .split(ERROR_DETAIL_SEPARATOR)
        .next()
        .unwrap_or_default()
}

fn decide(
    root: &Path,
    plugin_id: &str,
    declared: Option<&str>,
    requested: WorkerExecutionPolicy,
) -> Result<WorkerExecutionPolicy, String> {
    decide_service_policy(
        root,
        &caller(plugin_id),
        &service_manifest(declared),
        requested,
    )
    .map(|decision| decision.effective)
    .map_err(|error| code(&error).to_owned())
}

/// 测试 1 / 2 / 5：未声明按 sandbox；trusted 按 sandbox 运行、不需要授权；高于声明拒绝，低于声明按声明。
#[test]
fn caller_policy_never_exceeds_the_service_declaration() {
    let root = tempfile::tempdir().unwrap();
    let exceeds = Err(PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED.to_owned());
    for (declared, requested, expected) in [
        (None, Sandbox, Ok(Sandbox)),
        (None, Trusted, exceeds.clone()),
        (None, Unrestricted, exceeds.clone()),
        (Some("sandbox"), Unrestricted, exceeds.clone()),
        (Some("trusted"), Sandbox, Ok(Sandbox)),
        (Some("trusted"), Trusted, Ok(Sandbox)),
        (Some("trusted"), Unrestricted, exceeds),
    ] {
        assert_eq!(
            decide(root.path(), PLUGIN_A, declared, requested),
            expected,
            "{declared:?}/{requested:?}"
        );
    }
}

#[test]
fn exceeding_and_ungranted_errors_name_both_sides() {
    let root = tempfile::tempdir().unwrap();
    let error = decide_service_policy(
        root.path(),
        &caller(PLUGIN_A),
        &service_manifest(None),
        Unrestricted,
    )
    .unwrap_err();
    assert_eq!(
        error,
        "PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED:service \"example.svc\" declares policy \
         \"sandbox\", got \"unrestricted\""
    );
    let error = decide_service_policy(
        root.path(),
        &caller(PLUGIN_A),
        &service_manifest(Some("unrestricted")),
        Sandbox,
    )
    .unwrap_err();
    assert_eq!(code(&error), PLUGIN_SERVICE_POLICY_NOT_GRANTED);
    assert!(error.contains("\"example.plugin\""), "{error}");
    assert!(error.contains("\"main\""), "{error}");
}

/// 测试 3 / 4 / 5：unrestricted 服务按「调用方插件 Worker + 服务」授权；低于声明的请求按 unrestricted 运行。
#[test]
fn unrestricted_service_requires_a_grant_per_caller() {
    let root = tempfile::tempdir().unwrap();
    let declared = Some("unrestricted");
    let not_granted = Err(PLUGIN_SERVICE_POLICY_NOT_GRANTED.to_owned());
    for requested in [Sandbox, Trusted, Unrestricted] {
        assert_eq!(
            decide(root.path(), PLUGIN_A, declared, requested),
            not_granted
        );
    }
    write_service_policy_grant(root.path(), PLUGIN_A, "main", SERVICE_ID, true).unwrap();
    for requested in [Sandbox, Trusted, Unrestricted] {
        assert_eq!(
            decide(root.path(), PLUGIN_A, declared, requested),
            Ok(Unrestricted)
        );
    }
    assert_eq!(
        decide(root.path(), PLUGIN_B, declared, Unrestricted),
        not_granted
    );
    let mut other_worker = caller(PLUGIN_A);
    other_worker.worker_id = "aux".to_owned();
    let manifest = service_manifest(declared);
    let error = decide_service_policy(root.path(), &other_worker, &manifest, Sandbox).unwrap_err();
    assert_eq!(code(&error), PLUGIN_SERVICE_POLICY_NOT_GRANTED);
}

#[test]
fn grant_is_scoped_to_the_service_and_revocation_takes_effect() {
    let root = tempfile::tempdir().unwrap();
    let declared = Some("unrestricted");
    write_service_policy_grant(root.path(), PLUGIN_A, "main", "example.another", true).unwrap();
    assert_eq!(
        decide(root.path(), PLUGIN_A, declared, Sandbox),
        Err(PLUGIN_SERVICE_POLICY_NOT_GRANTED.to_owned())
    );
    write_service_policy_grant(root.path(), PLUGIN_A, "main", SERVICE_ID, true).unwrap();
    assert_eq!(
        decide(root.path(), PLUGIN_A, declared, Sandbox),
        Ok(Unrestricted)
    );
    write_service_policy_grant(root.path(), PLUGIN_A, "main", SERVICE_ID, false).unwrap();
    assert_eq!(
        decide(root.path(), PLUGIN_A, declared, Sandbox),
        Err(PLUGIN_SERVICE_POLICY_NOT_GRANTED.to_owned())
    );
}

/// 插件 Worker 自己的 execution_policy 授权不能顶替服务授权。
#[test]
fn worker_execution_policy_grant_does_not_cover_the_service() {
    let root = tempfile::tempdir().unwrap();
    open_user_db(root.path())
        .unwrap()
        .execute(
            "INSERT INTO plugin_worker_grant (
                plugin_id, worker_id, permission, scope_id, policy, granted, granted_at, revoked_at
             ) VALUES (?1, 'main', 'execution_policy', '', 'unrestricted', 1, 1, NULL)",
            [PLUGIN_A],
        )
        .unwrap();
    assert_eq!(
        decide(root.path(), PLUGIN_A, Some("unrestricted"), Unrestricted),
        Err(PLUGIN_SERVICE_POLICY_NOT_GRANTED.to_owned())
    );
}
