//! 预览默认授予随生命周期失效：停止、重新预览、切账号、关创作模式（`revoke`）之后，
//! 旧登记的授予集合为空、再授予也进不去，旧会话调存储报会话过期。

use std::sync::Arc;

use serde_json::json;

use super::preview_grants::{PERMISSION_STORAGE_KV, PREVIEW_SUPPORTED_CAPABILITIES};
use super::preview_tests::Fixture;
use super::service::StudioPreviewSession;
use super::tests::build_studio_project;
use crate::plugin::host_permissions::HOST_WORKER_ID;
use crate::plugin::workspace::{PluginWorkspaceError, PluginWorkspaceKvRequest, PreviewBinding};

#[path = "preview_renewal_lifecycle_tests.rs"]
mod renewal;

const PROJECT_ID: &str = "com.example.studio-preview";
const UI_WORKSPACE: &str = "ui.workspace";
const KV_KEY: &str = "draft";

async fn started() -> (Fixture, StudioPreviewSession, Arc<PreviewBinding>) {
    let requested = json!([{ "permission": PERMISSION_STORAGE_KV, "worker": HOST_WORKER_ID }]);
    let project = build_studio_project(PROJECT_ID, Some(requested));
    let fixture = Fixture::with_project(project).await;
    let session = fixture.start().await.expect("start preview");
    let expected = vec![PERMISSION_STORAGE_KV.to_owned(), UI_WORKSPACE.to_owned()];
    assert_eq!(session.granted_capabilities, Some(expected));
    let binding = live_binding(&fixture, &session);
    assert!(binding.allows(PERMISSION_STORAGE_KV));
    assert_eq!(kv_get(&fixture, &session).expect("kv get"), None);
    (fixture, session, binding)
}

fn live_binding(fixture: &Fixture, session: &StudioPreviewSession) -> Arc<PreviewBinding> {
    fixture
        .workspace
        .preview_binding_for_instance(&Fixture::instance_id(session))
        .expect("live preview binding")
}

fn kv_get(
    fixture: &Fixture,
    session: &StudioPreviewSession,
) -> Result<Option<String>, PluginWorkspaceError> {
    fixture.workspace.kv_get(&PluginWorkspaceKvRequest {
        instance_id: Fixture::instance_id(session),
        key: KV_KEY.to_owned(),
    })
}

fn assert_grants_gone(fixture: &Fixture, session: &StudioPreviewSession, old: &PreviewBinding) {
    assert!(old.is_revoked());
    assert!(!old.allows(PERMISSION_STORAGE_KV));
    assert!(old.grant(PREVIEW_SUPPORTED_CAPABILITIES).is_empty());
    assert!(matches!(
        kv_get(fixture, session),
        Err(PluginWorkspaceError::SessionExpired)
    ));
}

#[tokio::test]
async fn stopping_the_preview_empties_its_grants() {
    let (fixture, session, binding) = started().await;
    assert!(fixture.service.stop_preview().await.expect("stop"));
    assert_grants_gone(&fixture, &session, &binding);
}

#[tokio::test]
async fn restarting_the_preview_empties_the_old_grants() {
    let (fixture, session, binding) = started().await;
    let restarted = fixture.start().await.expect("restart preview");
    assert_grants_gone(&fixture, &session, &binding);
    assert!(live_binding(&fixture, &restarted).allows(PERMISSION_STORAGE_KV));
}

#[tokio::test]
async fn switching_accounts_empties_the_grants() {
    let (fixture, session, binding) = started().await;
    let data_root = fixture.workspace.preview_data_root();
    let purge = fixture
        .service
        .purge_for_account_switch(fixture.user_root.path(), &data_root)
        .await;
    assert!(purge.preview_stopped);
    assert_grants_gone(&fixture, &session, &binding);
}

/// 关创作模式（`storage_user_config_save` 关掉开关时调 `revoke`）后授予清空。
#[tokio::test]
async fn turning_studio_off_empties_the_grants() {
    let (fixture, session, binding) = started().await;
    assert!(fixture.service.revoke().await);
    assert_grants_gone(&fixture, &session, &binding);
}
