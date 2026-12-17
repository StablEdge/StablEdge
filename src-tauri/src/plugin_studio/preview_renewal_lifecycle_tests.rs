//! 续期过的预览会话随生命周期立即失效：停止、重新预览、切账号前的清理、关创作模式（`revoke`）
//! 之后，旧会话在续期后的有效期内照样报会话过期。续期本身与绝对上限见
//! `plugin/workspace/preview_renewal_tests.rs`。

use super::super::preview_tests::Fixture;
use super::super::service::StudioPreviewSession;
use crate::plugin::workspace::PluginWorkspaceError;

const UI_WORKSPACE: &str = "ui.workspace";

/// 启动预览，并在首个 TTL 的后半段从界面调一次，让会话续过期。返回调用时刻。
async fn renewed() -> (Fixture, StudioPreviewSession, i64) {
    let fixture = Fixture::new().await;
    let session = fixture.start().await.expect("start preview");
    let opened_expires_at = expires_at(&session);
    let now = opened_expires_at - 1;
    let renewed = use_at(&fixture, &session, now).expect("renew");
    assert!(renewed > opened_expires_at);
    (fixture, session, now)
}

fn expires_at(session: &StudioPreviewSession) -> i64 {
    let workspace = session
        .workspace_session
        .as_ref()
        .expect("workspace preview");
    workspace.expires_at
}

fn use_at(
    fixture: &Fixture,
    session: &StudioPreviewSession,
    now: i64,
) -> Result<i64, PluginWorkspaceError> {
    let instance_id = Fixture::instance_id(session);
    fixture
        .workspace
        .preview_use_at(&instance_id, UI_WORKSPACE, now)
}

fn assert_expired(fixture: &Fixture, session: &StudioPreviewSession, now: i64) {
    assert!(matches!(
        use_at(fixture, session, now),
        Err(PluginWorkspaceError::SessionExpired)
    ));
}

#[tokio::test]
async fn stopping_expires_a_renewed_session() {
    let (fixture, session, now) = renewed().await;
    assert!(fixture.service.stop_preview().await.expect("stop"));
    assert_expired(&fixture, &session, now);
}

#[tokio::test]
async fn restarting_expires_the_renewed_old_session() {
    let (fixture, session, now) = renewed().await;
    let restarted = fixture.start().await.expect("restart preview");
    assert_expired(&fixture, &session, now);
    let fresh_now = expires_at(&restarted) - 1;
    assert!(use_at(&fixture, &restarted, fresh_now).is_ok());
}

#[tokio::test]
async fn the_account_switch_purge_expires_a_renewed_session() {
    let (fixture, session, now) = renewed().await;
    let data_root = fixture.workspace.preview_data_root();
    let purge = fixture
        .service
        .purge_for_account_switch(fixture.user_root.path(), &data_root)
        .await;
    assert!(purge.preview_stopped);
    assert_expired(&fixture, &session, now);
}

/// 关创作模式（`storage_user_config_save` 关掉开关时调 `revoke`）。
#[tokio::test]
async fn turning_studio_off_expires_a_renewed_session() {
    let (fixture, session, now) = renewed().await;
    assert!(fixture.service.revoke().await);
    assert_expired(&fixture, &session, now);
}
