//! 切账号当场清：旧账号（甲）的预览数据当场清干净；新账号（乙）与同 id 正式插件不受影响；
//! 某一步失败时其余步骤照做、只报清理错误不报未停，残留由甲下次登录时的清扫兜底。
//! 切账号函数本身（`state::account_switch`）依赖完整 AppState，这里只测它调用的新方法与清扫。

use std::path::Path;
use std::time::Duration;

use tokio::time::timeout;

use super::preview_tests::Fixture;
use super::service::{
    lock_wait_exceeds_threshold, AccountSwitchPurge, PluginStudioService,
    ACCOUNT_SWITCH_LOCK_WAIT_WARN, STUDIO_PREVIEW_FAILED,
};
use super::sweep::sweep_residue;
use super::teardown::{preview_cache_root, FAIL_NEXT_ROW_PURGE};
use super::teardown_tests::{assert_formal_intact, count, data_root, seed};
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::registry_preview_anchor::anchor_preview_at;
use crate::storage::db::user_schema::open_user_db;

/// 持锁方不放锁时，等锁的一方在这段时间内不应完成。
const LOCK_WAIT_PROBE: Duration = Duration::from_millis(100);
/// 预览可能留下保留 id 行的表；种数据时每张各一行。
const PREVIEW_TABLES: [&str; 7] = [
    "plugin_kv",
    "plugin_blob",
    "plugin_agent_request",
    "plugin_worker_grant",
    "plugin_worker_resolution",
    "plugin_worker_runtime",
    "plugin_worker_audit",
];

/// `seed` 之外再给保留 id 补齐 Blob 行、Agent 请求行与 Worker 运行 / 解析行。
fn seed_rest(fixture: &Fixture) {
    let conn = open_user_db(fixture.user_root.path()).expect("db");
    for sql in [
        "INSERT INTO plugin_blob(plugin_id,workspace_id,blob_id,media_type,filename,\
         size_bytes,created_at) VALUES(?1,'main','seeded','text/plain',NULL,4,1)",
        "INSERT INTO plugin_agent_request(request_id,plugin_id,workspace_id,instance_id,\
         status,created_at,updated_at) VALUES('request',?1,'main','instance','pending',1,1)",
        "INSERT INTO plugin_worker_runtime(plugin_id,plugin_version,worker_id,state,\
         updated_at) VALUES(?1,'1.0.0','main','stopped',1)",
        "INSERT INTO plugin_worker_resolution(plugin_id,plugin_version,worker_id,service_id,\
         required,status,resolved_at) VALUES(?1,'1.0.0','main','service',1,'missing',1)",
    ] {
        conn.execute(sql, [STUDIO_PREVIEW_PLUGIN_ID])
            .expect("seed row");
    }
}

/// 一个账号在没有活动预览时留下的全套残留（模拟崩溃）：锚点、各表行、数据目录、解包目录。
pub(super) async fn account_with_residue() -> Fixture {
    let fixture = Fixture::new().await;
    anchor_preview_at(fixture.user_root.path()).expect("anchor");
    seed(&fixture);
    seed_rest(&fixture);
    let package = preview_cache_root(fixture.user_root.path())
        .join("grant")
        .join("epoch")
        .join("package");
    std::fs::create_dir_all(&package).expect("unpacked package");
    fixture
}

pub(super) async fn purge(fixture: &Fixture) -> AccountSwitchPurge {
    let user_root = fixture.user_root.path();
    let data = data_root(fixture);
    fixture
        .service
        .purge_for_account_switch(user_root, &data)
        .await
}

fn assert_clean_outcome(outcome: &AccountSwitchPurge) {
    assert!(outcome.preview_stopped);
    assert!(
        outcome.residue_error.is_none(),
        "{:?}",
        outcome.residue_error
    );
    assert!(outcome.failed_steps.is_empty());
    assert!(outcome.active_preview_error().is_none());
}

pub(super) fn assert_purged(fixture: &Fixture) {
    for table in PREVIEW_TABLES {
        assert_eq!(
            count(fixture, table, STUDIO_PREVIEW_PLUGIN_ID),
            0,
            "{table}"
        );
    }
    let anchor = fixture
        .registry()
        .get(STUDIO_PREVIEW_PLUGIN_ID)
        .expect("get");
    assert!(anchor.is_none(), "锚点行应被删除");
    assert!(!data_root(fixture).join(STUDIO_PREVIEW_PLUGIN_ID).exists());
    assert!(!preview_cache_root(fixture.user_root.path()).exists());
}

fn assert_untouched(fixture: &Fixture) {
    for table in PREVIEW_TABLES {
        assert_eq!(
            count(fixture, table, STUDIO_PREVIEW_PLUGIN_ID),
            1,
            "{table}"
        );
    }
    let anchor = fixture
        .registry()
        .get(STUDIO_PREVIEW_PLUGIN_ID)
        .expect("get");
    assert!(anchor.is_some());
    assert!(data_root(fixture).join(STUDIO_PREVIEW_PLUGIN_ID).is_dir());
    assert!(preview_cache_root(fixture.user_root.path()).is_dir());
    assert_formal_intact(fixture);
}

#[tokio::test]
async fn switching_away_purges_an_active_preview_of_the_old_account() {
    let jia = Fixture::new().await;
    let session = jia.start().await.expect("start preview");
    seed(&jia);
    seed_rest(&jia);
    let yi = account_with_residue().await;

    assert_clean_outcome(&purge(&jia).await);

    assert_purged(&jia);
    assert!(!Path::new(&session.epoch_root).exists());
    assert!(jia.service.preview_status().await.is_none());
    assert_formal_intact(&jia);
    assert_untouched(&yi);
}

#[tokio::test]
async fn switching_away_purges_residue_without_an_active_preview() {
    let jia = account_with_residue().await;
    let yi = account_with_residue().await;
    assert!(jia.service.preview_status().await.is_none());

    assert_clean_outcome(&purge(&jia).await);

    assert_purged(&jia);
    assert_formal_intact(&jia);
    assert_untouched(&yi);
}

/// 切回甲：清过之后读注册表（`list` / `get`）不会给保留 id 重新写出授权行。
#[tokio::test]
async fn switching_back_finds_no_grants_for_the_reserved_id() {
    let jia = account_with_residue().await;
    assert_clean_outcome(&purge(&jia).await);

    let registry = jia.registry();
    assert!(registry
        .list()
        .expect("list")
        .iter()
        .all(|record| record.plugin_id != STUDIO_PREVIEW_PLUGIN_ID));
    assert!(registry
        .get(STUDIO_PREVIEW_PLUGIN_ID)
        .expect("get")
        .is_none());
    assert_eq!(
        count(&jia, "plugin_worker_grant", STUDIO_PREVIEW_PLUGIN_ID),
        0
    );
}

/// 库行清理被注入失败：新方法报「预览已停 + 有清理错误」（切换不因此失败），
/// 锚点、数据目录、缓存根照样清掉；没有外键的 Worker 表行留下，等甲下次登录时的清扫清零。
#[tokio::test]
async fn a_failed_step_is_reported_and_the_next_login_sweep_finishes_the_job() {
    let jia = account_with_residue().await;
    FAIL_NEXT_ROW_PURGE.with(|flag| flag.set(true));

    let outcome = purge(&jia).await;
    assert!(outcome.preview_stopped);
    assert!(outcome.active_preview_error().is_none());
    let error = outcome.residue_error.expect("injected failure");
    assert!(error.starts_with(STUDIO_PREVIEW_FAILED));
    assert!(jia.service.preview_status().await.is_none());
    let anchor = jia.registry().get(STUDIO_PREVIEW_PLUGIN_ID).expect("get");
    assert!(anchor.is_none());
    assert!(!data_root(&jia).join(STUDIO_PREVIEW_PLUGIN_ID).exists());
    assert!(!preview_cache_root(jia.user_root.path()).exists());
    assert_eq!(
        count(&jia, "plugin_worker_grant", STUDIO_PREVIEW_PLUGIN_ID),
        1
    );

    let next_login = PluginStudioService::default();
    sweep_residue(&next_login, jia.user_root.path(), &data_root(&jia)).await;
    assert_purged(&jia);
    assert_formal_intact(&jia);
}

/// 活动预览的停止清理失败：登记与会话已摘掉，报「预览已停 + 有清理错误」，切换不因此失败；
/// 随后的整账号清理照做，残留当场清零。
#[tokio::test]
async fn a_failed_stop_cleanup_still_reports_the_preview_stopped() {
    let jia = Fixture::new().await;
    jia.start().await.expect("start preview");
    seed(&jia);
    seed_rest(&jia);
    FAIL_NEXT_ROW_PURGE.with(|flag| flag.set(true));

    let outcome = purge(&jia).await;
    assert!(outcome.preview_stopped);
    assert!(outcome.active_preview_error().is_none());
    let error = outcome.residue_error.expect("injected failure");
    assert!(error.starts_with(STUDIO_PREVIEW_FAILED));
    assert!(jia.service.preview_status().await.is_none());
    assert_purged(&jia);
    assert_formal_intact(&jia);
}

/// 与启动预览、崩溃清扫共用生命周期锁：锁被占着时新方法等待，什么都不删。
#[tokio::test]
async fn purging_waits_for_the_lifecycle_lock() {
    let jia = account_with_residue().await;
    let user_root = jia.user_root.path();
    let data = data_root(&jia);
    let lifecycle = jia.service.lock_lifecycle().await;

    let purging = jia.service.purge_for_account_switch(user_root, &data);
    tokio::pin!(purging);
    let early = timeout(LOCK_WAIT_PROBE, purging.as_mut()).await;
    assert!(early.is_err(), "持锁期间清理不能完成");
    assert_untouched(&jia);

    drop(lifecycle);
    assert_clean_outcome(&purging.await);
    assert_purged(&jia);
}

/// 「预览没停掉」在真实流程里造不出来（停止先摘登记与会话），这里只验证结果到切换错误的映射。
#[test]
fn only_a_still_active_preview_fails_the_switch() {
    let active = AccountSwitchPurge {
        preview_stopped: false,
        residue_error: None,
        failed_steps: Vec::new(),
    };
    let error = active.active_preview_error().expect("still active");
    assert!(error.starts_with(STUDIO_PREVIEW_FAILED));
    let residue_only = AccountSwitchPurge {
        preview_stopped: true,
        residue_error: Some(STUDIO_PREVIEW_FAILED.to_owned()),
        failed_steps: vec!["preview_rows"],
    };
    assert!(residue_only.active_preview_error().is_none());
}

/// 切账号等锁时长刚好等于阈值仍记 info，超过阈值才记 warn。
#[test]
fn lock_wait_warns_only_beyond_the_threshold() {
    assert!(!lock_wait_exceeds_threshold(Duration::ZERO));
    assert!(!lock_wait_exceeds_threshold(ACCOUNT_SWITCH_LOCK_WAIT_WARN));
    let beyond = ACCOUNT_SWITCH_LOCK_WAIT_WARN + Duration::from_millis(1);
    assert!(lock_wait_exceeds_threshold(beyond));
}
