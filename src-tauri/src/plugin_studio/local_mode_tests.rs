//! 预览的本电脑模式勾选（8-2）：校验报告列出可勾的 Worker；启动时只记下预览包里存在且
//! 推导为本电脑模式的 id；缺省不勾；登记作废、预览停止后一律关闭；全程不写授权表。

use std::fs;
use std::sync::Arc;

use serde_json::json;

use super::broker::validate;
use super::preview_tests::{grant_rows, Fixture};
use super::service::StudioPreviewSession;
use super::tests::{build_studio_project, studio_project_with};
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::workspace::PreviewBinding;

const PROJECT_ID: &str = "com.example.studio-preview";
/// `isolation: dev_unrestricted`，推导为本电脑模式。
pub(super) const LOCAL_WORKER: &str = "local";
/// `isolation: sandboxed_plugin`，按沙箱运行，不能勾本电脑模式。
pub(super) const BOXED_WORKER: &str = "boxed";
/// 预览包里没有的 Worker。
pub(super) const GHOST_WORKER: &str = "ghost";
const ISOLATION_LOCAL: &str = "dev_unrestricted";
const ISOLATION_BOXED: &str = "sandboxed_plugin";
const WORKER_DIR: &str = "worker";
const WORKER_SOURCE: &[u8] = b"export default {};";
const WORKERS: [(&str, &str); 2] = [
    (LOCAL_WORKER, ISOLATION_LOCAL),
    (BOXED_WORKER, ISOLATION_BOXED),
];

/// 带两个 Worker 的创作工程：[`LOCAL_WORKER`] 是本电脑模式，[`BOXED_WORKER`] 是沙箱。
pub(super) fn worker_project() -> tempfile::TempDir {
    let project = build_studio_project(PROJECT_ID, None);
    let worker_dir = project.path().join("payload").join(WORKER_DIR);
    fs::create_dir_all(&worker_dir).expect("worker directory");
    let manifest_path = project.path().join("plugin.json");
    let bytes = fs::read(&manifest_path).expect("read manifest");
    let mut manifest: serde_json::Value = serde_json::from_slice(&bytes).expect("manifest json");
    let mut workers = Vec::new();
    for (worker_id, isolation) in WORKERS {
        let file = format!("{worker_id}.js");
        fs::write(worker_dir.join(&file), WORKER_SOURCE).expect("worker entrypoint");
        workers.push(json!({
            "id": worker_id,
            "entrypoint": format!("payload/{WORKER_DIR}/{file}"),
            "protocol_version": "2.0",
            "isolation": isolation,
            "activation": "on_demand",
            "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 }
        }));
    }
    manifest["workers"] = json!(workers);
    let bytes = serde_json::to_vec_pretty(&manifest).expect("manifest bytes");
    fs::write(&manifest_path, bytes).expect("write manifest");
    project
}

pub(super) fn ids(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_owned()).collect()
}

async fn started(local_mode: &[&str]) -> (Fixture, StudioPreviewSession, Arc<PreviewBinding>) {
    let fixture = Fixture::with_project(worker_project()).await;
    let session = fixture
        .start_with(&ids(local_mode))
        .await
        .expect("start preview");
    let binding = fixture
        .workspace
        .preview_binding_for_instance(&Fixture::instance_id(&session))
        .expect("live preview binding");
    (fixture, session, binding)
}

#[tokio::test]
async fn validation_lists_only_the_local_mode_workers() {
    let fixture = Fixture::with_project(worker_project()).await;
    let report = validate(&fixture.service, &fixture.key).await;
    assert!(report.valid, "{:?}", report.issues);
    assert_eq!(report.local_mode_workers, Some(ids(&[LOCAL_WORKER])));

    let reserved = studio_project_with(STUDIO_PREVIEW_PLUGIN_ID);
    let invalid = Fixture::with_project(reserved).await;
    let report = validate(&invalid.service, &invalid.key).await;
    assert!(!report.valid);
    assert_eq!(report.local_mode_workers, Some(Vec::new()));
}

/// 前端传来的 id 只是请求：预览包里没有的、按沙箱运行的都不记。
#[tokio::test]
async fn only_packaged_local_mode_workers_are_recorded() {
    let (_fixture, _session, binding) = started(&[LOCAL_WORKER, BOXED_WORKER, GHOST_WORKER]).await;
    assert!(binding.local_mode_enabled(LOCAL_WORKER));
    assert!(!binding.local_mode_enabled(BOXED_WORKER));
    assert!(!binding.local_mode_enabled(GHOST_WORKER));
    assert_eq!(
        binding.enable_local_mode(&ids(&[GHOST_WORKER])),
        ids(&[LOCAL_WORKER])
    );
}

#[tokio::test]
async fn local_mode_is_off_unless_ticked() {
    let (_fixture, _session, binding) = started(&[]).await;
    assert!(!binding.local_mode_enabled(LOCAL_WORKER));
    assert!(!binding.local_mode_enabled(BOXED_WORKER));
}

#[tokio::test]
async fn a_revoked_binding_accepts_no_local_mode() {
    let (_fixture, _session, binding) = started(&[]).await;
    binding.revoke();
    assert!(binding.enable_local_mode(&ids(&[LOCAL_WORKER])).is_empty());
    assert!(!binding.local_mode_enabled(LOCAL_WORKER));
}

/// 勾选只进本次登记：保留 id 与真实 id 名下都不出现 `plugin_worker_grant` 行。
#[tokio::test]
async fn local_mode_writes_no_worker_grant_rows() {
    let (fixture, _session, binding) = started(&[LOCAL_WORKER]).await;
    assert!(binding.local_mode_enabled(LOCAL_WORKER));
    let user_root = fixture.user_root.path();
    assert_eq!(grant_rows(user_root, STUDIO_PREVIEW_PLUGIN_ID), 0);
    assert_eq!(grant_rows(user_root, PROJECT_ID), 0);
}

#[tokio::test]
async fn stopping_the_preview_turns_local_mode_off() {
    let (fixture, _session, binding) = started(&[LOCAL_WORKER]).await;
    assert!(binding.local_mode_enabled(LOCAL_WORKER));
    assert!(fixture.service.stop_preview().await.expect("stop preview"));
    assert!(!binding.local_mode_enabled(LOCAL_WORKER));
}
