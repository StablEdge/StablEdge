//! 停预览（`preview_stop.rs`）：保留 id 名下的进程槽位（各版本）、文件令牌、进行中调用都被
//! 收掉，正式插件（含与预览包同真实 id 的）的不动；同版本连续开两次预览，第二次复用不到
//! 第一次的进程。进程槽位用 `insert_idle_process_for_test` 放的立即退出的子进程模拟。

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use futures_util::future::{AbortHandle, Abortable, Aborted};

use super::super::{plugin_worker_key, InflightRequest};
use super::*;
use crate::plugin_worker::broker::tests::{
    open_worker_preview, preview_worker_manifest, preview_worker_request, test_broker,
    test_broker_with_workspace, test_caller, PREVIEW_VERSION, RUNTIME_UNSUPPORTED,
};
use crate::plugin_worker::types::{WorkerCaller, WorkerExecutionPolicy};

const REAL_PLUGIN_ID: &str = "com.example.preview-worker";
const OFFICIAL_VERSION: &str = "1.0.0";
/// 上一次预览的包版本：按前缀停，旧版本的键也要一起带走。
const EARLIER_PREVIEW_VERSION: &str = "1.2.2";
const SANDBOXED_ISOLATION: &str = "sandboxed_plugin";
const PREVIEW_REQUEST_ID: &str = "preview-request";
const OFFICIAL_REQUEST_ID: &str = "official-request";
const PROBE_FILE: &str = "probe.txt";
const PROBE_BYTES: &[u8] = b"probe";
const TOKEN_TTL: Duration = Duration::from_secs(60);
const TOKEN_BYTE_BUDGET: u64 = 1024;
const TOKEN_EPOCH: u64 = 0;
const FILE_TOKEN_INVALID: &str = "PLUGIN_WORKER_FILE_TOKEN_INVALID";
const PLUGIN_WORKER_BINDING_INVALID: &str = "PLUGIN_WORKER_BINDING_INVALID";

fn preview_caller() -> WorkerCaller {
    let mut caller = test_caller();
    caller.plugin_id = STUDIO_PREVIEW_PLUGIN_ID.to_owned();
    caller.plugin_version = PREVIEW_VERSION.to_owned();
    caller
}

/// 与预览包同真实 id 的正式插件 Worker。
fn official_caller() -> WorkerCaller {
    let mut caller = test_caller();
    caller.plugin_id = REAL_PLUGIN_ID.to_owned();
    caller.plugin_version = OFFICIAL_VERSION.to_owned();
    caller
}

fn key_of(caller: &WorkerCaller) -> String {
    plugin_worker_key(&caller.plugin_id, &caller.plugin_version, &caller.worker_id)
}

/// 在 broker 里登记一个挂起的调用，返回它的可中止 future：被中止后立即返回 `Err(Aborted)`。
async fn park_inflight(
    broker: &HostWorkerBroker,
    request_id: &str,
    key: String,
) -> Abortable<std::future::Pending<()>> {
    let (abort, registration) = AbortHandle::new_pair();
    broker.inflight.lock().await.insert(
        request_id.to_owned(),
        InflightRequest {
            abort,
            target: InflightTarget::Plugin(key),
        },
    );
    Abortable::new(std::future::pending(), registration)
}

async fn issue_token(broker: &HostWorkerBroker, caller: &WorkerCaller, root: &Path) -> String {
    broker
        .tokens()
        .issue_file(
            caller,
            root.to_path_buf(),
            TOKEN_TTL,
            TOKEN_BYTE_BUDGET,
            TOKEN_EPOCH,
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn stop_clears_only_the_preview_runtime() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join(PROBE_FILE), PROBE_BYTES).unwrap();
    let broker = test_broker(root.path());
    let preview = preview_caller();
    let mut earlier = preview_caller();
    earlier.plugin_version = EARLIER_PREVIEW_VERSION.to_owned();
    let official = official_caller();
    for caller in [&preview, &earlier, &official] {
        broker
            .global
            .insert_idle_process_for_test(&key_of(caller))
            .await;
    }
    let preview_token = issue_token(&broker, &preview, root.path()).await;
    let official_token = issue_token(&broker, &official, root.path()).await;
    let preview_call = park_inflight(&broker, PREVIEW_REQUEST_ID, key_of(&preview)).await;
    let _official_call = park_inflight(&broker, OFFICIAL_REQUEST_ID, key_of(&official)).await;

    broker.stop_preview_workers().await;

    for caller in [&preview, &earlier] {
        assert!(!broker.global.has_process_slot(&key_of(caller)).await);
    }
    assert!(broker.global.has_process_slot(&key_of(&official)).await);
    let tokens = broker.tokens();
    assert_eq!(
        tokens
            .stat_file(&preview, &preview_token, PROBE_FILE)
            .await
            .unwrap_err(),
        FILE_TOKEN_INVALID
    );
    assert!(tokens
        .stat_file(&official, &official_token, PROBE_FILE)
        .await
        .is_ok());
    assert_eq!(preview_call.await, Err(Aborted));
    let inflight = broker.inflight.lock().await;
    assert!(!inflight.contains_key(PREVIEW_REQUEST_ID));
    assert!(inflight.contains_key(OFFICIAL_REQUEST_ID));
}

/// 同版本连续开两次预览：两次的进程键相同（键里没有 epoch）。按停止路径的顺序收掉第一次
/// 之后，第二次预览面对的是空槽位，只能重新拉起，复用不到第一次的进程。
#[tokio::test]
async fn second_preview_of_the_same_version_does_not_reuse_the_first_process() {
    let root = tempfile::tempdir().unwrap();
    let (broker, workspace) = test_broker_with_workspace(root.path());
    let manifest = preview_worker_manifest(REAL_PLUGIN_ID, SANDBOXED_ISOLATION);
    let (first, first_instance) = open_worker_preview(&workspace, root.path(), manifest.clone());
    let key = key_of(&preview_caller());
    broker.global.insert_idle_process_for_test(&key).await;
    assert!(broker.global.has_process_slot(&key).await);

    // 与 `close_preview_workspace` 之后 `stop_preview` 同序：摘会话、停 Worker、作废登记。
    workspace.close(&first_instance);
    broker.stop_preview_workers().await;
    first.revoke();

    let (second, second_instance) = open_worker_preview(&workspace, root.path(), manifest);
    assert_ne!(first_instance, second_instance);
    assert!(!Arc::ptr_eq(&first, &second));
    assert_eq!(second.manifest().version, PREVIEW_VERSION);
    assert_eq!(key_of(&preview_caller()), key);
    assert!(!broker.global.has_process_slot(&key).await);

    let stale = preview_worker_request(&first_instance, WorkerExecutionPolicy::Sandbox);
    assert_eq!(
        broker.invoke(stale).await.unwrap_err(),
        PLUGIN_WORKER_BINDING_INVALID
    );
    let fresh = preview_worker_request(&second_instance, WorkerExecutionPolicy::Sandbox);
    assert_eq!(broker.invoke(fresh).await.unwrap_err(), RUNTIME_UNSUPPORTED);
    assert!(!broker.global.has_process_slot(&key).await);
}
