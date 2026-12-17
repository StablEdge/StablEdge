//! 崩溃后清扫：新进程（没有活动预览）收掉上次残留；有活动预览时不动。

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use tokio::time::timeout;

use super::preview_tests::Fixture;
use super::service::{PluginStudioService, StudioPreviewSession};
use super::sweep::sweep_residue;
use super::teardown::preview_cache_root;
use super::teardown_tests::{assert_cleaned, assert_formal_intact, count, data_root, seed};
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::registry_preview_anchor::{anchor_preview_at, preview_anchor_manifest};
use crate::plugin::workspace::PreviewBinding;

/// 持锁方不放锁时，等锁的一方在这段时间内不应完成。
const LOCK_WAIT_PROBE: Duration = Duration::from_millis(100);

#[tokio::test]
async fn a_fresh_process_sweeps_the_crashed_preview() {
    let fixture = Fixture::new().await;
    let session = fixture.start().await.expect("start preview");
    seed(&fixture);

    // 模拟崩溃后重启：新进程的服务里没有任何活动预览。
    let restarted = PluginStudioService::default();
    let user_root = fixture.user_root.path();
    sweep_residue(&restarted, user_root, &data_root(&fixture)).await;

    assert_cleaned(&fixture, &session);
    assert!(!preview_cache_root(user_root).exists());
    assert_formal_intact(&fixture);
}

#[tokio::test]
async fn an_active_preview_is_left_alone() {
    let fixture = Fixture::new().await;
    let session = fixture.start().await.expect("start preview");
    seed(&fixture);

    let user_root = fixture.user_root.path();
    sweep_residue(&fixture.service, user_root, &data_root(&fixture)).await;

    assert!(Path::new(&session.epoch_root).is_dir());
    assert_eq!(count(&fixture, "plugin_kv", STUDIO_PREVIEW_PLUGIN_ID), 1);
    let anchor = fixture
        .registry()
        .get(STUDIO_PREVIEW_PLUGIN_ID)
        .expect("get");
    assert!(anchor.is_some());
    assert_formal_intact(&fixture);
}

/// 启动预览时顺带清掉其他 grant 留下的旧 epoch。
#[tokio::test]
async fn starting_a_preview_sweeps_stale_epochs() {
    let fixture = Fixture::new().await;
    let stale = preview_cache_root(fixture.user_root.path())
        .join("old-grant")
        .join("old-epoch");
    std::fs::create_dir_all(&stale).expect("stale epoch");
    std::fs::write(stale.join("preview.seplugin"), b"stale").expect("stale file");

    let session = fixture.start().await.expect("start preview");
    assert!(!stale.exists());
    assert!(Path::new(&session.epoch_root).is_dir());
}

fn assert_residue_kept(fixture: &Fixture, epoch_root: &Path) {
    let anchor = fixture
        .registry()
        .get(STUDIO_PREVIEW_PLUGIN_ID)
        .expect("get");
    assert!(anchor.is_some(), "锚点行应保留");
    assert_eq!(count(fixture, "plugin_kv", STUDIO_PREVIEW_PLUGIN_ID), 1);
    assert!(data_root(fixture).join(STUDIO_PREVIEW_PLUGIN_ID).is_dir());
    assert!(epoch_root.is_dir());
}

/// 一次启动正持锁进行（锚点、数据、epoch 都已写下，尚未登记）时，清扫必须等锁；
/// 放锁前启动已登记，清扫拿到锁后看到活动预览，什么都不删。
#[tokio::test]
async fn sweep_waits_for_an_in_flight_start() {
    let fixture = Fixture::new().await;
    let user_root = fixture.user_root.path();
    let data = data_root(&fixture);
    let lifecycle = fixture.service.lock_lifecycle().await;
    anchor_preview_at(user_root).expect("anchor");
    seed(&fixture);
    let epoch_root = preview_cache_root(user_root).join("grant").join("epoch");
    std::fs::create_dir_all(&epoch_root).expect("epoch");

    let sweep = sweep_residue(&fixture.service, user_root, &data);
    tokio::pin!(sweep);
    let early = timeout(LOCK_WAIT_PROBE, sweep.as_mut()).await;
    assert!(early.is_err(), "持锁期间清扫不能完成");
    assert_residue_kept(&fixture, &epoch_root);

    let session = StudioPreviewSession {
        epoch: "epoch".into(),
        grant_id: "grant".into(),
        plugin_id: "com.example.studio-preview".into(),
        version: "1.0.0".into(),
        package_path: String::new(),
        epoch_root: epoch_root.to_string_lossy().into_owned(),
        started_at: 0,
        dev_installed: false,
        dev_install_path: None,
        workspace_session: None,
        granted_capabilities: None,
        i18n: None,
    };
    let binding = Arc::new(PreviewBinding::new(
        preview_anchor_manifest(),
        epoch_root.clone(),
        user_root.to_path_buf(),
        data.clone(),
    ));
    fixture.service.set_preview(session, binding).await;
    drop(lifecycle);
    sweep.await;
    assert_residue_kept(&fixture, &epoch_root);
}

/// 停止清理同样等锁：持锁期间预览原样保留，放锁后才收干净。
#[tokio::test]
async fn stop_waits_for_the_lifecycle_lock() {
    let fixture = Fixture::new().await;
    let session = fixture.start().await.expect("start preview");
    seed(&fixture);
    let lifecycle = fixture.service.lock_lifecycle().await;

    let stop = fixture.service.stop_preview();
    tokio::pin!(stop);
    let early = timeout(LOCK_WAIT_PROBE, stop.as_mut()).await;
    assert!(early.is_err(), "持锁期间停止不能完成");
    assert_residue_kept(&fixture, Path::new(&session.epoch_root));

    drop(lifecycle);
    assert!(stop.await.expect("stop"));
    assert_cleaned(&fixture, &session);
    assert_formal_intact(&fixture);
}

/// 没有任何残留时清扫是空操作，不报错也不留目录。
#[tokio::test]
async fn sweeping_a_clean_account_is_a_no_op() {
    let fixture = Fixture::new().await;
    let user_root = fixture.user_root.path();
    sweep_residue(&fixture.service, user_root, &data_root(&fixture)).await;
    assert!(!preview_cache_root(user_root).exists());
    assert!(!data_root(&fixture).join(STUDIO_PREVIEW_PLUGIN_ID).exists());
    let anchor = fixture
        .registry()
        .get(STUDIO_PREVIEW_PLUGIN_ID)
        .expect("get");
    assert!(anchor.is_none());
}
