//! 宿主专用方法的 broker 拦截：只有 origin=host 能调 `host_only_methods` 里的方法。

use super::tests::{test_broker, test_caller};
use super::*;
use crate::plugin_worker::codes::PLUGIN_WORKER_HOST_ONLY_METHOD;
use crate::plugin_worker::types::WorkerCallerOrigin;

const HOST_ONLY_MANIFEST: &str = r#"{
    "schema_version": 3,
    "workers": [{
        "id": "main",
        "entrypoint": "payload/workers/main.js",
        "isolation": "sandboxed_plugin",
        "resource_limits": { "memory_mb": 128, "cpu_percent": 10 },
        "host_only_methods": ["control.turn_end", "control.resume", "control.status"]
    }]
}"#;

fn install(root: &std::path::Path) {
    open_user_db(root)
        .unwrap()
        .execute(
            "INSERT INTO plugin_registry (
                plugin_id, version, source, status, manifest_json, package_hash,
                signature, permissions_json, installed_at, updated_at
             ) VALUES ('example.plugin','1.0.0','test','enabled',?1,'hash','sig','[]',1,1)",
            [HOST_ONLY_MANIFEST],
        )
        .unwrap();
}

fn request(method: &str, origin: WorkerCallerOrigin) -> WorkerInvokeRequest {
    let mut caller = test_caller();
    caller.origin = origin;
    WorkerInvokeRequest {
        client_request_id: None,
        caller,
        service_id: None,
        method: method.into(),
        params_json: "{}".into(),
        policy: WorkerExecutionPolicy::Sandbox,
        timeout_ms: Some(100),
    }
}

#[test]
fn host_only_method_is_rejected_for_every_non_host_origin() {
    let root = tempfile::tempdir().unwrap();
    let broker = test_broker(root.path());
    install(root.path());
    for origin in [
        WorkerCallerOrigin::Agent,
        WorkerCallerOrigin::Surface,
        WorkerCallerOrigin::Channel,
        WorkerCallerOrigin::Event,
        WorkerCallerOrigin::Trigger,
    ] {
        for method in ["control.turn_end", "control.resume", "control.status"] {
            assert_eq!(
                broker
                    .validate_declaration(&request(method, origin))
                    .err()
                    .as_deref(),
                Some(PLUGIN_WORKER_HOST_ONLY_METHOD),
                "{origin:?} 调 {method} 应被拒"
            );
        }
    }
}

#[test]
fn host_origin_passes_and_ordinary_methods_stay_open() {
    let root = tempfile::tempdir().unwrap();
    let broker = test_broker(root.path());
    install(root.path());
    assert!(broker
        .validate_declaration(&request("control.resume", WorkerCallerOrigin::Host))
        .is_ok());
    for origin in [WorkerCallerOrigin::Agent, WorkerCallerOrigin::Surface] {
        assert!(broker
            .validate_declaration(&request("pc.click", origin))
            .is_ok());
    }
}

#[tokio::test]
async fn full_invoke_path_reports_host_only_code_before_spawning() {
    let root = tempfile::tempdir().unwrap();
    let broker = test_broker(root.path());
    install(root.path());
    assert_eq!(
        broker
            .invoke(request("control.turn_end", WorkerCallerOrigin::Agent))
            .await
            .unwrap_err(),
        PLUGIN_WORKER_HOST_ONLY_METHOD
    );
}
