//! 确认审计（8-3）：每个被接受的本电脑模式 Worker 一行、挂在确认专用 id 与确认层级下；
//! 「控制电脑」5 分钟内有调用时换 status；写入后裁剪到上限且不碰别的行；停止预览后还在；
//! 写不进去就不开本电脑模式；确认专用 id 打包被拒。

use std::path::{Path, PathBuf};

use super::*;
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::pack::{PackError, PluginPackService};
use crate::plugin_studio::local_mode_tests::{
    ids, worker_project, BOXED_WORKER, GHOST_WORKER, LOCAL_WORKER,
};
use crate::plugin_studio::preview_tests::Fixture;
use crate::plugin_studio::tests::studio_project_with;
use crate::plugin_worker::broker::tests::{preview_worker_manifest, test_broker};

/// `list_audit` 的条数上限，足够装下全部确认行。
const LIST_LIMIT: u32 = 500;
/// 裁剪用例里比上限多写的行数。
const EXTRA_ROWS: u32 = 5;
const PC_CONTROL_VERSION: &str = "1.0.0";
const PC_CONTROL_WORKER: &str = "main";
const PC_CONTROL_METHOD: &str = "pc.status";
const ONE_MINUTE_MS: i64 = 60 * 1000;
/// 失败用例：`preview_worker_manifest` 里唯一的 Worker，isolation 取 [`ISOLATION_LOCAL`]。
const BROKER_FIXTURE_WORKER: &str = "main";
const ISOLATION_LOCAL: &str = "dev_unrestricted";
const FAILURE_PLUGIN_ID: &str = "com.example.confirm-failure";
const FAILURE_EPOCH: &str = "epoch-failure";
const BLOCKED_FILE: &str = "blocked";
const PACKAGE_DIR: &str = "package";
const DATA_DIR: &str = "data";
const TRIM_EPOCH: &str = "epoch-trim";

fn confirm_rows(user_root: &Path) -> Vec<WorkerAuditRecord> {
    test_broker(user_root)
        .list_audit(Some(STUDIO_PREVIEW_CONFIRM_PLUGIN_ID), LIST_LIMIT)
        .expect("confirm rows")
}

fn rows_of(user_root: &Path, plugin_id: &str) -> usize {
    test_broker(user_root)
        .list_audit(Some(plugin_id), LIST_LIMIT)
        .expect("audit rows")
        .len()
}

fn audit_row(plugin_id: &str, layer: WorkerLayer, created_at: i64) -> WorkerAuditRecord {
    WorkerAuditRecord {
        audit_id: uuid::Uuid::new_v4().to_string(),
        request_id: uuid::Uuid::new_v4().to_string(),
        plugin_id: plugin_id.to_owned(),
        plugin_version: Some(PC_CONTROL_VERSION.to_owned()),
        worker_id: Some(PC_CONTROL_WORKER.to_owned()),
        worker_instance_id: None,
        service_id: None,
        layer,
        method: PC_CONTROL_METHOD.to_owned(),
        policy: WorkerExecutionPolicy::Unrestricted,
        status: CONFIRM_STATUS_ALLOWED.to_owned(),
        error_code: None,
        duration_ms: 0,
        created_at,
    }
}

fn confirm_row(created_at: i64) -> WorkerAuditRecord {
    audit_row(
        STUDIO_PREVIEW_CONFIRM_PLUGIN_ID,
        WorkerLayer::StudioPreviewConfirm,
        created_at,
    )
}

fn worker_binding(root: &Path, user_root: PathBuf) -> PreviewBinding {
    let manifest = preview_worker_manifest(FAILURE_PLUGIN_ID, ISOLATION_LOCAL);
    PreviewBinding::new(
        manifest,
        root.join(PACKAGE_DIR),
        user_root,
        root.join(DATA_DIR),
    )
}

fn pc_control_call(user_root: &Path, created_at: i64) {
    let row = audit_row(PC_CONTROL_PLUGIN_ID, WorkerLayer::Plugin, created_at);
    audit::record(user_root, &row).expect("pc-control audit row");
}

#[tokio::test]
async fn each_accepted_worker_gets_one_confirm_row() {
    let fixture = Fixture::with_project(worker_project()).await;
    let ticked = ids(&[LOCAL_WORKER, BOXED_WORKER, GHOST_WORKER]);
    let session = fixture.start_with(&ticked).await.expect("start preview");
    let user_root = fixture.user_root.path();
    let rows = confirm_rows(user_root);
    assert_eq!(rows.len(), 1);
    let row = &rows[0];
    assert_eq!(row.worker_id.as_deref(), Some(LOCAL_WORKER));
    assert_eq!(row.layer, WorkerLayer::StudioPreviewConfirm);
    assert_eq!(row.policy, WorkerExecutionPolicy::Unrestricted);
    assert_eq!(row.method, CONFIRM_METHOD);
    assert_eq!(row.status, CONFIRM_STATUS_ALLOWED);
    assert_eq!(row.request_id, session.epoch);
    let version = Some(session.version.as_str());
    assert_eq!(row.plugin_version.as_deref(), version);
    assert_eq!(rows_of(user_root, STUDIO_PREVIEW_PLUGIN_ID), 0);
}

#[tokio::test]
async fn nothing_accepted_writes_no_confirm_row() {
    let fixture = Fixture::with_project(worker_project()).await;
    fixture.start_with(&[]).await.expect("start preview");
    let ticked = ids(&[BOXED_WORKER, GHOST_WORKER]);
    fixture.start_with(&ticked).await.expect("restart preview");
    assert!(confirm_rows(fixture.user_root.path()).is_empty());
}

#[tokio::test]
async fn a_recent_pc_control_call_marks_the_confirm_row() {
    let fixture = Fixture::with_project(worker_project()).await;
    let now = chrono::Utc::now().timestamp_millis();
    pc_control_call(fixture.user_root.path(), now - ONE_MINUTE_MS);
    let ticked = ids(&[LOCAL_WORKER]);
    fixture.start_with(&ticked).await.expect("start preview");
    let rows = confirm_rows(fixture.user_root.path());
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].status, CONFIRM_STATUS_ALLOWED_PC_CONTROL_ACTIVE);
}

#[test]
fn the_pc_control_window_ends_at_its_edge() {
    let root = tempfile::tempdir().expect("root");
    let active = |now: i64| pc_control_active(root.path(), now).expect("query");
    let called_at = ONE_MINUTE_MS;
    assert!(!active(called_at));
    pc_control_call(root.path(), called_at);
    let edge = called_at + PC_CONTROL_ACTIVE_WINDOW_MS;
    assert!(active(called_at));
    assert!(active(edge));
    assert!(!active(edge + 1));
}

#[tokio::test]
async fn confirm_rows_survive_stopping_and_restarting_the_preview() {
    let fixture = Fixture::with_project(worker_project()).await;
    let ticked = ids(&[LOCAL_WORKER]);
    fixture.start_with(&ticked).await.expect("start preview");
    assert!(fixture.service.stop_preview().await.expect("stop preview"));
    assert_eq!(confirm_rows(fixture.user_root.path()).len(), 1);
    fixture.start_with(&[]).await.expect("restart preview");
    assert!(fixture.service.stop_preview().await.expect("stop again"));
    assert_eq!(confirm_rows(fixture.user_root.path()).len(), 1);
}

/// 写入后只留最新的 [`CONFIRM_ROWS_KEPT`] 条确认行；别的插件的行不动。
#[tokio::test]
async fn trimming_keeps_the_newest_confirm_rows_only() {
    let fixture = Fixture::with_project(worker_project()).await;
    let session = fixture.start_with(&[]).await.expect("start preview");
    let user_root = fixture.user_root.path();
    pc_control_call(user_root, 0);
    let total = CONFIRM_ROWS_KEPT + EXTRA_ROWS;
    for index in 0..total {
        let row = confirm_row(i64::from(index));
        audit::record(user_root, &row).expect("old confirm row");
    }
    let binding = fixture
        .workspace
        .preview_binding_for_instance(&Fixture::instance_id(&session))
        .expect("live preview binding");
    let now = chrono::Utc::now().timestamp_millis();
    let opened = confirm_local_mode(&binding, TRIM_EPOCH, &ids(&[LOCAL_WORKER]), now);
    assert_eq!(opened, ids(&[LOCAL_WORKER]));

    let rows = confirm_rows(user_root);
    assert_eq!(rows.len(), CONFIRM_ROWS_KEPT as usize);
    assert_eq!(rows[0].request_id, TRIM_EPOCH);
    let oldest = rows.iter().map(|row| row.created_at).min();
    assert_eq!(oldest, Some(i64::from(EXTRA_ROWS + 1)));
    assert_eq!(rows_of(user_root, PC_CONTROL_PLUGIN_ID), 1);
}

/// 确认行写不进去（用户目录是个文件，开库失败）就不开本电脑模式；对照组目录正常时打开。
#[test]
fn a_failed_confirm_write_keeps_local_mode_off() {
    let root = tempfile::tempdir().expect("root");
    let blocked = root.path().join(BLOCKED_FILE);
    std::fs::write(&blocked, b"not a directory").expect("blocking file");
    let requested = ids(&[BROKER_FIXTURE_WORKER]);

    let failing = worker_binding(root.path(), blocked);
    let opened = confirm_local_mode(&failing, FAILURE_EPOCH, &requested, 0);
    assert!(opened.is_empty());
    assert!(!failing.local_mode_enabled(BROKER_FIXTURE_WORKER));

    let working = worker_binding(root.path(), root.path().to_path_buf());
    let opened = confirm_local_mode(&working, FAILURE_EPOCH, &requested, 0);
    assert_eq!(opened, requested);
    assert!(working.local_mode_enabled(BROKER_FIXTURE_WORKER));
}

#[test]
fn packing_rejects_the_confirm_id() {
    let project = studio_project_with(STUDIO_PREVIEW_CONFIRM_PLUGIN_ID);
    let key = ed25519_dalek::SigningKey::from_bytes(&[7; 32]);
    let result = PluginPackService.build(project.path(), &key);
    assert!(matches!(
        result,
        Err(PackError::Manifest(
            crate::plugin::manifest::ManifestError::InvalidField("plugin_id")
        ))
    ));
}
