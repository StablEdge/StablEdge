use super::*;
use std::time::Duration;
use tempfile::tempdir;

/// 另一连接持有写锁的时长：远小于 busy_timeout，验证"等锁后成功"。
const HOLD_LOCK_FOR: Duration = Duration::from_millis(150);

/// 另起线程用独立连接持有 user.db 写锁 `HOLD_LOCK_FOR` 后提交；`write` 为真时期间改一行，
/// 让提交后的库版本前进（先读后写的延迟事务会因此拿到过期快照）。返回时锁已拿住。
fn hold_user_db_write_lock(root: &std::path::Path, write: bool) -> std::thread::JoinHandle<()> {
    let root = root.to_path_buf();
    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let holder = std::thread::spawn(move || {
        let conn = open_user_db(&root).unwrap();
        conn.execute_batch("BEGIN IMMEDIATE").unwrap();
        if write {
            conn.execute(
                "UPDATE thread SET title = 'Renamed' WHERE id = 'parent'",
                [],
            )
            .unwrap();
        }
        locked_tx.send(()).unwrap();
        std::thread::sleep(HOLD_LOCK_FOR);
        conn.execute_batch("COMMIT").unwrap();
    });
    locked_rx.recv().unwrap();
    holder
}

fn request(action: &str) -> SubagentStateRequest {
    SubagentStateRequest {
        action: action.into(),
        parent_thread_id: "parent".into(),
        instance_id: "writer".into(),
        agent_name: "operator".into(),
        capability: "operable".into(),
        child_thread_id: "subagent-instance-1".into(),
        run_id: "run-1".into(),
        expected_revision: None,
        lease_ms: None,
        state: Value::Null,
        routing: json!({}),
        model_key: "model".into(),
        rules_fingerprint: "rules".into(),
        cache_epoch: Some(1),
        structure_fingerprint: String::new(),
        owner_epoch: String::new(),
    }
}

pub(super) fn with_parent() -> tempfile::TempDir {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at)
         VALUES ('parent', 'Parent', '{}', '1')",
        [],
    )
    .unwrap();
    dir
}

pub(super) fn owned(action: &str, epoch: &str, worker: &str) -> SubagentStateRequest {
    SubagentStateRequest {
        owner_epoch: epoch.into(),
        run_id: format!("{epoch}{RUN_OWNER_SEPARATOR}{worker}"),
        ..request(action)
    }
}

fn listed_status(dir: &std::path::Path, epoch: &str) -> String {
    let listed = execute(
        dir,
        SubagentStateRequest {
            instance_id: String::new(),
            owner_epoch: epoch.into(),
            ..request("list")
        },
    )
    .unwrap();
    listed.instances.unwrap()[0]["status"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn lease_from_previous_sidecar_process_is_released() {
    let dir = with_parent();
    execute(dir.path(), owned("acquire", "old", "w1")).unwrap();
    // 旧进程崩溃：新进程的任何请求都先释放它的租约。
    assert_eq!(listed_status(dir.path(), "new"), "failed");
    let reset = execute(dir.path(), owned("reset", "new", "")).unwrap();
    assert!(reset.instance.unwrap()["active_run_id"].is_null());
    execute(dir.path(), owned("acquire", "new", "w2")).unwrap();
}

#[test]
fn legacy_run_id_without_epoch_is_released() {
    let dir = with_parent();
    // 升级前的 sidecar 留下的 run_id 没有 epoch 前缀。
    execute(dir.path(), request("acquire")).unwrap();
    execute(dir.path(), owned("reset", "new", "")).unwrap();
}

#[test]
fn lease_of_current_process_stays_running() {
    let dir = with_parent();
    execute(dir.path(), owned("acquire", "cur", "w1")).unwrap();
    assert_eq!(listed_status(dir.path(), "cur"), "running");
    assert!(matches!(
        execute(dir.path(), owned("reset", "cur", "")),
        Err(SecurityError::Conflict(_))
    ));
    assert!(matches!(
        execute(dir.path(), owned("acquire", "cur", "w2")),
        Err(SecurityError::Conflict(_))
    ));
    let mut commit = owned("commit", "cur", "w1");
    commit.expected_revision = Some(0);
    execute(dir.path(), commit).unwrap();
}

/// 同一 run_id 再次 acquire 返回 Ok，并且续期租约：lease_until 严格变大。
/// 首次用最短租约、重试用默认租约，同一毫秒内完成两次请求也能比出大小。
#[test]
fn acquire_same_run_id_renews_the_lease() {
    let dir = with_parent();
    let short = SubagentStateRequest {
        lease_ms: Some(10_000),
        ..owned("acquire", "cur", "w1")
    };
    let first = execute(dir.path(), short).unwrap().instance.unwrap();
    let before = first["lease_until"].as_i64().unwrap();
    let again = execute(dir.path(), owned("acquire", "cur", "w1"))
        .unwrap()
        .instance
        .unwrap();
    assert_eq!(again["status"], "running");
    assert_eq!(
        again["active_run_id"],
        format!("cur{RUN_OWNER_SEPARATOR}w1")
    );
    assert!(again["lease_until"].as_i64().unwrap() > before);
}

/// 租约过期后，别的 run_id 能拿到实例；过期前仍然冲突。
#[test]
fn expired_lease_can_be_taken_by_another_run() {
    let dir = with_parent();
    execute(dir.path(), owned("acquire", "cur", "w1")).unwrap();
    assert!(matches!(
        execute(dir.path(), owned("acquire", "cur", "w2")),
        Err(SecurityError::Conflict(_))
    ));
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "UPDATE subagent_instance SET lease_until = 0 WHERE instance_id = 'writer'",
        [],
    )
    .unwrap();
    drop(conn);
    let taken = execute(dir.path(), owned("acquire", "cur", "w2")).unwrap();
    let instance = taken.instance.unwrap();
    assert_eq!(instance["status"], "running");
    assert_eq!(
        instance["active_run_id"],
        format!("cur{RUN_OWNER_SEPARATOR}w2")
    );
}

/// 释放孤儿租约撞上 `database is locked`：退避重试后成功，旧租约照样释放。
#[test]
fn orphan_sweep_retries_after_busy_then_releases() {
    let dir = with_parent();
    execute(dir.path(), owned("acquire", "old", "w1")).unwrap();
    sweep::forced::busy_times(crate::storage::db::busy::BUSY_RETRY_MAX_ATTEMPTS - 1);
    assert_eq!(listed_status(dir.path(), "new"), "failed");
    assert_eq!(sweep::forced::remaining(), 0);
}

/// 重试用尽：只记 warn，这次派发照常进行（新实例拿到租约），旧租约留到下次请求再清。
#[test]
fn orphan_sweep_exhausted_does_not_block_dispatch() {
    let dir = with_parent();
    execute(dir.path(), owned("acquire", "old", "w1")).unwrap();
    sweep::forced::busy_times(crate::storage::db::busy::BUSY_RETRY_MAX_ATTEMPTS);
    // child_thread_id 有 UNIQUE 约束：另一个实例必须用自己的子对话，否则 INSERT OR IGNORE 静默跳过。
    let fresh = SubagentStateRequest {
        instance_id: "reviewer".into(),
        child_thread_id: "subagent-instance-2".into(),
        ..owned("acquire", "new", "w2")
    };
    let acquired = execute(dir.path(), fresh).unwrap();
    assert_eq!(acquired.instance.unwrap()["status"], "running");
    assert_eq!(sweep::forced::remaining(), 0);
    // 下一次请求不再撞锁，旧进程的租约被释放；新进程自己的租约不动。
    let listed = execute(
        dir.path(),
        SubagentStateRequest {
            instance_id: String::new(),
            ..owned("list", "new", "")
        },
    )
    .unwrap();
    let statuses: Vec<String> = listed
        .instances
        .unwrap()
        .iter()
        .map(|row| row["status"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(statuses, ["running", "failed"]);
}

#[test]
fn request_without_epoch_does_not_sweep() {
    let dir = with_parent();
    execute(dir.path(), owned("acquire", "cur", "w1")).unwrap();
    assert_eq!(listed_status(dir.path(), ""), "running");
}

/// 另一连接持有写锁时，acquire 在 busy_timeout 内等到锁释放后成功。
#[test]
fn acquire_waits_for_a_held_write_lock() {
    let dir = with_parent();
    let holder = hold_user_db_write_lock(dir.path(), false);
    let acquired = execute(dir.path(), owned("acquire", "cur", "w1")).unwrap();
    holder.join().unwrap();
    assert_eq!(acquired.instance.unwrap()["status"], "running");
}

/// 回归：事务先读（父对话校验、reset 的运行态检查）后写。别的连接在本事务开始后提交了写入，
/// 延迟事务已持读快照再升级写锁时不走 busy_timeout，立即返回 BUSY / BUSY_SNAPSHOT；
/// IMMEDIATE 在开头等锁，读到的就是最新快照。
#[test]
fn read_then_write_does_not_hit_busy_snapshot() {
    let dir = with_parent();
    execute(dir.path(), owned("acquire", "old", "w1")).unwrap();
    let holder = hold_user_db_write_lock(dir.path(), true);
    let reset = execute(dir.path(), owned("reset", "new", ""));
    holder.join().unwrap();
    let instance = reset.unwrap().instance.unwrap();
    assert!(instance["active_run_id"].is_null());
    let conn = open_user_db(dir.path()).unwrap();
    let title: String = conn
        .query_row("SELECT title FROM thread WHERE id = 'parent'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(title, "Renamed");
}

#[test]
fn lease_and_checkpoint_use_cas() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at)
         VALUES ('parent', 'Parent', '{}', '1')",
        [],
    )
    .unwrap();
    drop(conn);

    let acquired = execute(dir.path(), request("acquire")).unwrap();
    assert_eq!(acquired.instance.unwrap()["revision"], 0);
    // 同一 run_id 再次 acquire（5xx 后重试）幂等成功；别的 run_id 撞上租约仍是 Conflict。
    let again = execute(dir.path(), request("acquire")).unwrap();
    assert_eq!(again.instance.unwrap()["active_run_id"], "run-1");
    let other = SubagentStateRequest {
        run_id: "run-2".into(),
        ..request("acquire")
    };
    assert!(matches!(
        execute(dir.path(), other),
        Err(SecurityError::Conflict(_))
    ));

    let mut commit_request = request("commit");
    commit_request.expected_revision = Some(0);
    commit_request.state = json!({"messages": [{"type": "human"}]});
    commit_request.routing = json!({"last_task": "edit"});
    let committed = execute(dir.path(), commit_request).unwrap();
    assert_eq!(committed.instance.unwrap()["revision"], 1);

    let mut stale = request("commit");
    stale.expected_revision = Some(0);
    assert!(matches!(
        execute(dir.path(), stale),
        Err(SecurityError::Conflict(_))
    ));

    let listed = execute(
        dir.path(),
        SubagentStateRequest {
            instance_id: String::new(),
            ..request("list")
        },
    )
    .unwrap();
    assert_eq!(listed.instances.unwrap().len(), 1);

    let reset = execute(dir.path(), request("reset")).unwrap();
    let instance = reset.instance.unwrap();
    assert_eq!(instance["revision"], 2);
    assert!(instance["state"].is_null());
}
