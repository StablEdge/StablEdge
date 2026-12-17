//! 每个设置页变化点经 [`events::publish`] 正好加一次版本号、正好广播一次（W2 即时生效）。
//! 版本号与发布记录在测试里按线程计（见 `events.rs`），`#[tokio::test]` 默认单线程运行时，
//! 收口函数在测试线程上调用，所以这里能断言精确值。
//!
//! 运行中的两种情形需要真实 MCP 进程，复用冒烟夹具，未设置 `SE_MCP_SMOKE_PYTHON` 时跳过。

use super::events;
use super::service::McpService;
use super::smoke_support::{new_service, setup, smoke_python};
use super::snapshot;
use super::types::{McpServerDraft, McpServerStatus};
use crate::ipc::constants::events::{MCP_CATALOG_CHANGED, MCP_SERVER_STATUS};

const MISSING_ID: &str = "missing-server";
const ONE_STEP: u64 = 1;

fn draft(name: &str) -> McpServerDraft {
    let mut draft = McpServerDraft::named(name);
    draft.command = Some("node".into());
    draft
}

/// 重置本线程的发布记录，返回当前版本号。
fn mark() -> u64 {
    events::take_published();
    events::catalog_version()
}

/// 自 `before` 起正好发布了一次 `event`，版本号正好加一。
fn assert_one(before: u64, event: &str) {
    let after = before + ONE_STEP;
    assert_eq!(events::catalog_version(), after);
    assert_eq!(events::take_published(), vec![(event, after)]);
}

fn assert_none(before: u64) {
    assert_eq!(events::catalog_version(), before);
    assert_eq!(events::take_published(), vec![]);
}

async fn created(service: &McpService, name: &str) -> String {
    let detail = service.upsert_server(None, draft(name)).await.unwrap();
    detail.record.id
}

#[tokio::test]
async fn adding_a_server_publishes_once() {
    let root = tempfile::tempdir().unwrap();
    let service = new_service(root.path());
    let before = mark();
    let detail = service.upsert_server(None, draft("add")).await.unwrap();
    assert_eq!(detail.summary.status, McpServerStatus::Disabled);
    assert_one(before, MCP_SERVER_STATUS);
}

#[tokio::test]
async fn editing_without_fingerprint_change_publishes_once() {
    let root = tempfile::tempdir().unwrap();
    let service = new_service(root.path());
    let id = created(&service, "edit").await;
    let mut edited = draft("edit");
    edited.description = Some("only the description".into());
    let before = mark();
    service.upsert_server(Some(id), edited).await.unwrap();
    assert_one(before, MCP_SERVER_STATUS);
}

#[tokio::test]
async fn editing_the_launch_fingerprint_publishes_once() {
    let root = tempfile::tempdir().unwrap();
    let service = new_service(root.path());
    let id = created(&service, "relaunch").await;
    let mut edited = draft("relaunch");
    edited.args = vec!["--changed".into()];
    let before = mark();
    service.upsert_server(Some(id), edited).await.unwrap();
    assert_one(before, MCP_SERVER_STATUS);
}

#[tokio::test]
async fn enabling_publishes_once() {
    let root = tempfile::tempdir().unwrap();
    let service = new_service(root.path());
    let id = created(&service, "on").await;
    let before = mark();
    let view = service.set_enabled(id, true).await.unwrap();
    assert!(view.enabled);
    assert_one(before, MCP_SERVER_STATUS);
}

#[tokio::test]
async fn disabling_a_never_started_server_publishes_once() {
    let root = tempfile::tempdir().unwrap();
    let service = new_service(root.path());
    let id = created(&service, "off").await;
    service.set_enabled(id.clone(), true).await.unwrap();
    let before = mark();
    let view = service.set_enabled(id, false).await.unwrap();
    assert_eq!(view.status, McpServerStatus::Disabled);
    assert_one(before, MCP_SERVER_STATUS);
}

#[tokio::test]
async fn deleting_a_never_started_server_publishes_once_and_leaves_no_runtime() {
    let root = tempfile::tempdir().unwrap();
    let service = new_service(root.path());
    let id = created(&service, "gone").await;
    let before = mark();
    assert!(service.delete_server(id.clone()).await.unwrap());
    assert_one(before, MCP_SERVER_STATUS);
    assert!(service.runtime_status(&id).is_none());
}

/// 写库失败（id 不存在）：返回错误，不停进程、不加版本号、不广播。
#[tokio::test]
async fn failed_writes_do_not_publish() {
    let root = tempfile::tempdir().unwrap();
    let service = new_service(root.path());
    for enabled in [true, false] {
        let before = mark();
        assert!(service
            .set_enabled(MISSING_ID.into(), enabled)
            .await
            .is_err());
        assert_none(before);
    }
    let before = mark();
    assert!(!service.delete_server(MISSING_ID.into()).await.unwrap());
    assert_none(before);
    assert!(service.runtime_status(MISSING_ID).is_none());
}

#[tokio::test]
async fn trusting_and_revoking_publish_once_each() {
    let root = tempfile::tempdir().unwrap();
    let service = new_service(root.path());
    let id = created(&service, "trust").await;
    let card = service.get_server(id.clone()).await.unwrap().trust_card;
    let before = mark();
    service
        .trust_server(id.clone(), card.fingerprint)
        .await
        .unwrap();
    assert_one(before, MCP_SERVER_STATUS);
    let before = mark();
    service.revoke_trust(id).await.unwrap();
    assert_one(before, MCP_SERVER_STATUS);
}

#[tokio::test]
async fn catalog_sync_publishes_once_only_when_something_changed() {
    let root = tempfile::tempdir().unwrap();
    let service = new_service(root.path());
    let before = mark();
    service.announce_sync("s1", &[], &snapshot::SyncOutcome::default());
    assert_none(before);
    let outcome = snapshot::SyncOutcome {
        new: vec!["read".into()],
        ..snapshot::SyncOutcome::default()
    };
    let before = mark();
    service.announce_sync("s1", &[], &outcome);
    assert_one(before, MCP_CATALOG_CHANGED);
}

/// 首次拉到目录（全部直接确认，没有 new）也要广播一次，工具页和 @ 列表才会刷新。
#[tokio::test]
async fn first_catalog_listing_publishes_once() {
    let root = tempfile::tempdir().unwrap();
    let service = new_service(root.path());
    let outcome = snapshot::SyncOutcome {
        initial: true,
        ..snapshot::SyncOutcome::default()
    };
    let before = mark();
    service.announce_sync("s1", &[], &outcome);
    assert_one(before, MCP_CATALOG_CHANGED);
}

#[tokio::test]
#[ignore = "needs SE_MCP_SMOKE_PYTHON (real MCP process)"]
async fn disabling_a_running_server_publishes_once() {
    let Some(python) = smoke_python() else { return };
    let smoke = setup(&python).await;
    let before = mark();
    let view = smoke
        .service
        .set_enabled(smoke.server_id.clone(), false)
        .await
        .unwrap();
    assert_eq!(view.status, McpServerStatus::Disabled);
    assert_one(before, MCP_SERVER_STATUS);
}

#[tokio::test]
#[ignore = "needs SE_MCP_SMOKE_PYTHON (real MCP process)"]
async fn deleting_a_running_server_publishes_once() {
    let Some(python) = smoke_python() else { return };
    let smoke = setup(&python).await;
    let before = mark();
    assert!(smoke
        .service
        .delete_server(smoke.server_id.clone())
        .await
        .unwrap());
    assert_one(before, MCP_SERVER_STATUS);
    assert!(smoke.service.runtime_status(&smoke.server_id).is_none());
}
