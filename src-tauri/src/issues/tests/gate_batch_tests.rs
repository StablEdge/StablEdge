//! Q-49 Q2-D 批量判定：`/secure/issue/exec-gates` 每一项与逐条 `/secure/issue/exec-gate` 的回包逐字相同
//! （无库 / 外部任务未放开 / 已放开 / 本地任务 × 各种 thread × 全部动作）；参数错误整批 400；
//! 库忙时整批拒绝且只等一次锁。

use super::exec_cap_tests::{constrained_users, external_issue, release};
use super::fixtures::{create, db, AGENT};
use super::gate_lock_fixtures::hold_wal_exclusive;
use crate::issues::codes::{ISSUE_EXEC_CAP_DENIED, ISSUE_GATE_STORE_BUSY};
use crate::issues::exec_cap::ExecCategory;
use crate::issues::gate_read::{probe_attempts, GATE_PATIENCE};
use crate::issues::indirect_gate::IndirectAction;
use crate::security::error::SecurityError;
use crate::security::server::routes::exec_gates::{
    batch_request, decide_batch, EXEC_GATES_MAX_ACTIONS,
};
use crate::security::server::routes::issue_exec_gate::{decide, request};
use std::path::Path;

/// 与 `exec_cap_tests::constrained_users` 登记的无关会话同名。
const UNRELATED: &str = "thread-unrelated";
/// user.db 里没有的会话：归属链查不清。
const GHOST: &str = "thread-ghost";

const THREADS: [Option<&str>; 5] = [Some(AGENT), Some(UNRELATED), Some(GHOST), None, Some("  ")];

/// 间接执行动作与封顶类别 wire 值的并集（去重，`script_path` 等两边都有）。
fn all_actions() -> Vec<&'static str> {
    let mut actions: Vec<&'static str> = IndirectAction::ALL.iter().map(|a| a.as_str()).collect();
    for category in ExecCategory::ALL {
        if !actions.contains(&category.as_str()) {
            actions.push(category.as_str());
        }
    }
    actions
}

async fn assert_batch_matches_single(root: &Path, scene: &str) {
    let actions = all_actions();
    for thread in THREADS {
        let batch = decide_batch(root.to_path_buf(), batch_request(thread, &actions))
            .await
            .unwrap();
        assert_eq!(batch.len(), actions.len(), "{scene} {thread:?}");
        for action in &actions {
            let single = decide(root.to_path_buf(), request(thread, action))
                .await
                .unwrap();
            assert_eq!(
                batch.get(action),
                Some(&single),
                "{scene} thread={thread:?} action={action}"
            );
        }
    }
}

#[tokio::test]
async fn batch_matches_single_without_store() {
    let dir = tempfile::tempdir().unwrap();
    assert_batch_matches_single(dir.path(), "no store").await;
}

#[tokio::test]
async fn batch_matches_single_on_external_issue() {
    let (dir, mut conn) = db();
    external_issue(&mut conn);
    drop(conn);
    constrained_users(dir.path());
    assert_batch_matches_single(dir.path(), "external capped").await;
}

#[tokio::test]
async fn batch_matches_single_on_released_external_issue() {
    let (dir, mut conn) = db();
    let (intake_id, issue_id) = external_issue(&mut conn);
    release(&conn, &intake_id, &issue_id);
    drop(conn);
    constrained_users(dir.path());
    assert_batch_matches_single(dir.path(), "external released").await;
}

#[tokio::test]
async fn batch_matches_single_on_local_issue() {
    let (dir, mut conn) = db();
    create(&mut conn);
    drop(conn);
    constrained_users(dir.path());
    assert_batch_matches_single(dir.path(), "local issue").await;
}

#[tokio::test]
async fn bad_batches_are_rejected_whole() {
    let dir = tempfile::tempdir().unwrap();
    let too_many = vec!["oneshot"; EXEC_GATES_MAX_ACTIONS + 1];
    let cases: [&[&str]; 5] = [
        &[],
        &too_many,
        &["oneshot", "oneshot"],
        &["oneshot", " oneshot "],
        &["oneshot", "shell"],
    ];
    for actions in cases {
        let found = decide_batch(
            dir.path().to_path_buf(),
            batch_request(Some(AGENT), actions),
        )
        .await;
        assert!(
            matches!(found, Err(SecurityError::Validation(_))),
            "{actions:?}"
        );
    }
    let all = all_actions();
    assert!(all.len() <= EXEC_GATES_MAX_ACTIONS);
    let ok = decide_batch(dir.path().to_path_buf(), batch_request(Some(AGENT), &all)).await;
    assert!(ok.is_ok());
}

/// 库被锁占着：整批拒绝、每项都带忙码，且整批只等一轮锁（不是每项各等一轮）。
/// 库保持默认的 WAL，按排它锁模式独占库文件造忙：这里验的是批量对「读库忙」的处理，与忙从哪来无关；
/// 普通 `BEGIN EXCLUSIVE` 在 WAL 下挡不住读方，会一路走到归属链判定。
#[tokio::test]
async fn busy_store_denies_whole_batch_waiting_once() {
    let (dir, mut conn) = db();
    create(&mut conn);
    drop(conn);
    let holder = hold_wal_exclusive(dir.path());
    let actions = all_actions();
    let before = probe_attempts(dir.path());
    let batch = decide_batch(
        dir.path().to_path_buf(),
        batch_request(Some(AGENT), &actions),
    )
    .await
    .unwrap();
    let probed = probe_attempts(dir.path()) - before;
    drop(holder);
    for action in &actions {
        let reply = batch.get(action).unwrap();
        assert!(!reply.allowed(), "{action}");
        assert_eq!(reply.code(), Some(ISSUE_EXEC_CAP_DENIED), "{action}");
        assert_eq!(reply.reason(), Some(ISSUE_GATE_STORE_BUSY), "{action}");
    }
    // 一轮 = 先探按 GATE_PATIENCE 试满全部次数；先探就报忙时不开库、不复探，所以正好是这些次。
    // 逐项各探一轮会是 actions.len() 倍。不再量墙钟：并行高负载下一轮可被拉长到数倍，而事后量耗时也防不了
    // 挂死（每次尝试的等待由 busy_timeout 封顶，次数由上面的计数锁死）。
    assert_eq!(probed, GATE_PATIENCE.attempts, "批量应只探一轮读锁");
}
