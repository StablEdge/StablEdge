//! 切账号清理没清干净时的残留标记：只写在旧账号（甲）自己的 `cache/` 下、内容不含路径；
//! 甲下次登录的清扫全部成功后删掉标记，清扫仍失败则保留；清干净时不写、并删掉旧标记。

use super::account_switch_tests::{account_with_residue, assert_purged, purge};
use super::preview_tests::Fixture;
use super::residue_marker::{marker_path, pending_preview_residue};
use super::service::{PluginStudioService, STUDIO_PREVIEW_FAILED};
use super::sweep::sweep_residue;
use super::teardown::FAIL_NEXT_ROW_PURGE;
use super::teardown_tests::{count, data_root, seed};
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;

/// 注入失败的那一步（库行）的固定名。
const ROWS_STEP: &str = "preview_rows";

fn fail_next_row_purge() {
    FAIL_NEXT_ROW_PURGE.with(|flag| flag.set(true));
}

/// 模拟甲下次登录：新的服务实例（没有活动预览）对甲的目录跑一次清扫。
async fn next_login_sweep(fixture: &Fixture) {
    let next_login = PluginStudioService::default();
    sweep_residue(&next_login, fixture.user_root.path(), &data_root(fixture)).await;
}

#[tokio::test]
async fn failed_purge_marks_only_the_old_account_and_next_login_clears_it() {
    let jia = account_with_residue().await;
    let yi = account_with_residue().await;
    fail_next_row_purge();

    let outcome = purge(&jia).await;
    assert!(outcome.preview_stopped);
    assert!(outcome.active_preview_error().is_none());
    assert_eq!(outcome.failed_steps, [ROWS_STEP]);
    assert!(outcome.residue_error.is_some());

    let marker = pending_preview_residue(jia.user_root.path()).expect("marker on jia");
    assert_eq!(marker.failed_steps, [ROWS_STEP]);
    assert!(marker.recorded_at_ms > 0);
    let path = marker_path(jia.user_root.path());
    assert!(path.starts_with(jia.user_root.path()));
    let raw = std::fs::read_to_string(&path).expect("marker text");
    let root_text = jia.user_root.path().to_string_lossy().into_owned();
    assert!(!raw.contains(&root_text));
    assert!(!raw.contains('/') && !raw.contains('\\'), "{raw}");
    assert!(!raw.contains(STUDIO_PREVIEW_FAILED), "{raw}");
    assert_eq!(pending_preview_residue(yi.user_root.path()), None);
    assert!(!marker_path(yi.user_root.path()).exists());

    next_login_sweep(&jia).await;
    assert_purged(&jia);
    assert_eq!(pending_preview_residue(jia.user_root.path()), None);
    assert!(!path.exists());
}

#[tokio::test]
async fn a_failed_sweep_keeps_the_marker_until_a_clean_one() {
    let jia = account_with_residue().await;
    fail_next_row_purge();
    purge(&jia).await;
    assert!(pending_preview_residue(jia.user_root.path()).is_some());

    fail_next_row_purge();
    next_login_sweep(&jia).await;
    assert!(pending_preview_residue(jia.user_root.path()).is_some());
    assert_eq!(
        count(&jia, "plugin_worker_grant", STUDIO_PREVIEW_PLUGIN_ID),
        1
    );

    next_login_sweep(&jia).await;
    assert_purged(&jia);
    assert_eq!(pending_preview_residue(jia.user_root.path()), None);
}

#[tokio::test]
async fn a_clean_purge_writes_no_marker_and_drops_a_stale_one() {
    let jia = account_with_residue().await;
    purge(&jia).await;
    assert_eq!(pending_preview_residue(jia.user_root.path()), None);

    let again = account_with_residue().await;
    fail_next_row_purge();
    purge(&again).await;
    assert!(pending_preview_residue(again.user_root.path()).is_some());
    let outcome = purge(&again).await;
    assert!(outcome.residue_error.is_none());
    assert_purged(&again);
    assert_eq!(pending_preview_residue(again.user_root.path()), None);
}

/// 只有停止那一段失败：紧接着的整账号清理已清掉同一批数据，不留标记。
#[tokio::test]
async fn a_failed_stop_cleanup_alone_leaves_no_marker() {
    let jia = Fixture::new().await;
    jia.start().await.expect("start preview");
    seed(&jia);
    fail_next_row_purge();

    let outcome = purge(&jia).await;
    assert!(outcome.residue_error.is_some());
    assert_purged(&jia);
    assert_eq!(pending_preview_residue(jia.user_root.path()), None);
}

/// 有活动预览时清扫什么都不删，标记也留着。
#[tokio::test]
async fn sweeping_with_an_active_preview_keeps_the_marker() {
    let jia = Fixture::new().await;
    jia.start().await.expect("start preview");
    let path = marker_path(jia.user_root.path());
    std::fs::create_dir_all(path.parent().expect("cache dir")).expect("cache dir");
    std::fs::write(
        &path,
        br#"{"recorded_at_ms":1,"failed_steps":["preview_rows"]}"#,
    )
    .expect("marker");

    sweep_residue(&jia.service, jia.user_root.path(), &data_root(&jia)).await;
    let marker = pending_preview_residue(jia.user_root.path()).expect("marker kept");
    assert_eq!(marker.failed_steps, [ROWS_STEP]);
}
