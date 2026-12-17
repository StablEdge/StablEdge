//! 崩溃记账与重拉：同一个死进程只记一次、重拉成功路径不变、新进程再崩照常计数、
//! 隔离不会被「已记过」标记绕过；以及全局服务启停（`apply_enabled`）对槽位和预算的处理。
//!
//! 进程用 `WorkerProcess::exiting_for_test`（很快自行退出的测试二进制），不起真 Worker；
//! 插件 Worker 的用例 `global_service` 传 `None`，隔离时不写库。

use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use rusqlite::params;

use super::super::process::WorkerProcess;
use super::super::tests::scoped_manager;
use crate::global_worker::codes::{CRASH_BUDGET, PLUGIN_WORKER_QUARANTINED};
use crate::plugin_worker::broker::service_policy::tests::{
    install_service, SERVICE_ID, UNRESTRICTED_KEY,
};
use crate::storage::db::user_schema::open_user_db;

const KEY: &str = "plugin:com.example@1.0.0:main";
const SPAWN_FAILED: &str = "TEST_SPAWN_FAILED";
const RESPAWNED_TOKEN: &str = "respawned";
/// 重拉失败的连续调用次数：超过预算，能看出没有每次都记账。
const FAILING_CALLS: usize = CRASH_BUDGET + 2;
/// 达到预算后的连续调用次数：第二次起仍要拿到隔离错误。
const QUARANTINED_CALLS: usize = 2;
/// `install_service` 写入的版本。
const SERVICE_VERSION: &str = "1.0.0";
const SANDBOX_KEY: &str = "example.svc@1.0.0";
const OTHER_VERSION_KEY: &str = "example.svc@2.0.0";
const STATUS_ENABLED: &str = "enabled";
const STATUS_DISABLED: &str = "installed_disabled";
const STATUS_QUARANTINED: &str = "quarantined";
const EXIT_POLL: Duration = Duration::from_millis(20);
const EXIT_DEADLINE: Duration = Duration::from_secs(10);

fn service_status(root: &Path) -> String {
    open_user_db(root)
        .unwrap()
        .query_row(
            "SELECT status FROM global_worker_service WHERE service_id=?1 AND version=?2",
            params![SERVICE_ID, SERVICE_VERSION],
            |row| row.get(0),
        )
        .unwrap()
}

async fn wait_exited(process: &mut WorkerProcess) {
    let deadline = Instant::now() + EXIT_DEADLINE;
    while !process.has_exited().expect("try_wait") {
        assert!(Instant::now() < deadline, "test child did not exit");
        tokio::time::sleep(EXIT_POLL).await;
    }
}

async fn exited_process() -> WorkerProcess {
    let mut process = WorkerProcess::exiting_for_test();
    wait_exited(&mut process).await;
    process
}

fn tagged_process() -> WorkerProcess {
    let mut process = WorkerProcess::exiting_for_test();
    process.handshake_token = RESPAWNED_TOKEN.to_owned();
    process
}

async fn respawn_ok() -> Result<WorkerProcess, String> {
    Ok(tagged_process())
}

async fn respawn_failed() -> Result<WorkerProcess, String> {
    Err(SPAWN_FAILED.to_owned())
}

#[tokio::test]
async fn dead_process_with_failing_respawn_counts_one_crash() {
    let dir = tempfile::tempdir().unwrap();
    let manager = scoped_manager(dir.path());
    let mut process = exited_process().await;
    let attempts = AtomicUsize::new(0);
    let counter = &attempts;

    for _ in 0..FAILING_CALLS {
        let result = manager
            .revive_if_exited(&mut process, KEY, None, move || {
                counter.fetch_add(1, Ordering::SeqCst);
                respawn_failed()
            })
            .await;
        assert_eq!(
            result,
            Err(SPAWN_FAILED.to_owned()),
            "respawn error is returned as is"
        );
    }

    assert_eq!(
        attempts.load(Ordering::SeqCst),
        FAILING_CALLS,
        "every call still respawns"
    );
    assert_eq!(manager.crash_count_for_test(KEY).await, 1);
    assert!(process.crash_recorded);
}

#[tokio::test]
async fn successful_respawn_replaces_the_dead_process() {
    let dir = tempfile::tempdir().unwrap();
    let manager = scoped_manager(dir.path());
    let mut process = exited_process().await;

    manager
        .revive_if_exited(&mut process, KEY, None, respawn_ok)
        .await
        .expect("respawn succeeds under budget");

    assert_eq!(
        process.handshake_token, RESPAWNED_TOKEN,
        "slot holds the new process"
    );
    assert!(!process.crash_recorded, "a fresh process starts unrecorded");
    assert_eq!(manager.crash_count_for_test(KEY).await, 1);
}

#[tokio::test]
async fn respawned_process_crashing_again_is_counted() {
    let dir = tempfile::tempdir().unwrap();
    let manager = scoped_manager(dir.path());
    let mut process = exited_process().await;

    let failed = manager
        .revive_if_exited(&mut process, KEY, None, respawn_failed)
        .await;
    assert_eq!(failed, Err(SPAWN_FAILED.to_owned()));
    manager
        .revive_if_exited(&mut process, KEY, None, respawn_ok)
        .await
        .expect("retry respawns without counting again");
    assert_eq!(manager.crash_count_for_test(KEY).await, 1);

    wait_exited(&mut process).await;
    manager
        .revive_if_exited(&mut process, KEY, None, respawn_ok)
        .await
        .expect("second crash is still under budget");
    assert_eq!(manager.crash_count_for_test(KEY).await, 2);
}

/// 标记只在记账成功后打上：达到预算时不重拉，之后再调用仍拿到隔离错误。
#[tokio::test]
async fn quarantine_is_not_bypassed_by_the_recorded_flag() {
    let dir = tempfile::tempdir().unwrap();
    let manager = scoped_manager(dir.path());
    for _ in 0..(CRASH_BUDGET - 1) {
        manager.record_crash(KEY, None, "").await.unwrap();
    }
    let mut process = exited_process().await;
    let attempts = AtomicUsize::new(0);
    let counter = &attempts;

    for _ in 0..QUARANTINED_CALLS {
        let error = manager
            .revive_if_exited(&mut process, KEY, None, move || {
                counter.fetch_add(1, Ordering::SeqCst);
                respawn_ok()
            })
            .await
            .expect_err("budget exhausted");
        assert!(error.starts_with(PLUGIN_WORKER_QUARANTINED), "{error}");
    }

    assert_eq!(
        attempts.load(Ordering::SeqCst),
        0,
        "quarantined worker is not respawned"
    );
    assert!(!process.crash_recorded);
}

/// 隔离后设为启用：库里回到 enabled，两档槽位里的死进程都被摘掉、预算清零；
/// 同服务其他版本的槽位和账不动。
#[tokio::test]
async fn enabling_after_quarantine_clears_budget_and_dead_slots() {
    let dir = tempfile::tempdir().unwrap();
    let manager = scoped_manager(dir.path());
    install_service(dir.path(), None);
    let service = Some((SERVICE_ID, SERVICE_VERSION));
    for slot in [SANDBOX_KEY, UNRESTRICTED_KEY, OTHER_VERSION_KEY] {
        manager.insert_idle_process_for_test(slot).await;
    }
    for _ in 0..(CRASH_BUDGET - 1) {
        manager
            .record_crash(SANDBOX_KEY, service, "")
            .await
            .unwrap();
    }
    manager
        .record_crash(SANDBOX_KEY, service, "")
        .await
        .expect_err("budget exhausted quarantines");
    assert_eq!(service_status(dir.path()), STATUS_QUARANTINED);
    manager
        .record_crash(UNRESTRICTED_KEY, None, "")
        .await
        .unwrap();
    manager
        .record_crash(OTHER_VERSION_KEY, None, "")
        .await
        .unwrap();

    manager
        .apply_enabled(SERVICE_ID, SERVICE_VERSION, true)
        .await
        .expect("enable a quarantined service");

    assert_eq!(service_status(dir.path()), STATUS_ENABLED);
    for slot in [SANDBOX_KEY, UNRESTRICTED_KEY] {
        assert!(
            !manager.has_process_slot(slot).await,
            "dead process left the slot"
        );
        assert_eq!(manager.crash_count_for_test(slot).await, 0);
    }
    assert!(manager.has_process_slot(OTHER_VERSION_KEY).await);
    assert_eq!(manager.crash_count_for_test(OTHER_VERSION_KEY).await, 1);
}

/// 设为停用保持原样：写库、摘槽位，但不清预算。
#[tokio::test]
async fn disabling_stops_the_service_but_keeps_the_budget() {
    let dir = tempfile::tempdir().unwrap();
    let manager = scoped_manager(dir.path());
    install_service(dir.path(), None);
    manager.insert_idle_process_for_test(SANDBOX_KEY).await;
    manager.record_crash(SANDBOX_KEY, None, "").await.unwrap();

    manager
        .apply_enabled(SERVICE_ID, SERVICE_VERSION, false)
        .await
        .expect("disable an enabled service");

    assert_eq!(service_status(dir.path()), STATUS_DISABLED);
    assert!(!manager.has_process_slot(SANDBOX_KEY).await);
    assert_eq!(manager.crash_count_for_test(SANDBOX_KEY).await, 1);
}
