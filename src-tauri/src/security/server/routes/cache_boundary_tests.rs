use super::*;
use crate::storage::db::open_user_db;
use std::sync::{Arc, Barrier};
use tempfile::tempdir;

fn hash(ch: char) -> String {
    format!("sha256:{}", ch.to_string().repeat(64))
}

fn request(thread_id: &str, expected_epoch: u64, final_epoch: u64) -> CacheBoundaryCommitRequest {
    CacheBoundaryCommitRequest {
        thread_id: thread_id.to_string(),
        expected_epoch,
        final_epoch,
        snapshot: CacheSnapshotPayload {
            system_fingerprint: hash('a'),
            tools_fingerprint: hash('b'),
            history_prefix_fingerprint: hash('c'),
            model_fingerprint: hash('d'),
            request_options_fingerprint: hash('e'),
            scope_fingerprint: hash('f'),
            instruction_snapshot_fingerprint: hash('1'),
            mode_signature: "agent:lite".to_string(),
            structure_fingerprint: hash('2'),
            model_config_fingerprint: hash('3'),
            message_count: 2,
            tool_round_count: 0,
            skill_system_chars: 120,
            skill_tool_message_chars: 80,
            duplicate_skill_count: 1,
        },
        catch_up: false,
    }
}

fn catch_up(thread_id: &str, expected_epoch: u64, final_epoch: u64) -> CacheBoundaryCommitRequest {
    CacheBoundaryCommitRequest {
        catch_up: true,
        ..request(thread_id, expected_epoch, final_epoch)
    }
}

fn stored_epoch(root: &std::path::Path, id: &str) -> u64 {
    read(root, id).unwrap().cache_epoch
}

fn insert_thread(root: &std::path::Path, id: &str) {
    let conn = open_user_db(root).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden) \
         VALUES (?1, '', '{\"cache_epoch\":1}', '1', 1, 0)",
        [id],
    )
    .unwrap();
}

#[test]
fn persists_epoch_and_snapshot_atomically() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "thread-1");
    let result = commit(root.path(), request("thread-1", 1, 2)).unwrap();
    assert_eq!(result.cache_epoch, 2);
    let conn = open_user_db(root.path()).unwrap();
    let raw: String = conn
        .query_row(
            "SELECT meta_json FROM thread WHERE id='thread-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let meta: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(meta["cache_epoch"], 2);
    assert_eq!(meta["cache_snapshot"]["mode_signature"], "agent:lite");
    assert_eq!(meta["cache_snapshot"]["skill_system_chars"], 120);
    assert_eq!(meta["cache_snapshot"]["skill_tool_message_chars"], 80);
    assert_eq!(meta["cache_snapshot"]["duplicate_skill_count"], 1);
}

#[test]
fn rejects_stale_epoch_without_writing() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "thread-1");
    assert!(matches!(
        commit(root.path(), request("thread-1", 2, 3)),
        Err(CommitError::Conflict {
            stored_epoch: 1,
            ..
        })
    ));
    assert_eq!(stored_epoch(root.path(), "thread-1"), 1);
}

#[test]
fn conflict_response_carries_the_stored_epoch() {
    // 409 带上事务里读到的已存 epoch，sidecar 不必再排队读一次；状态、type、message 与以前一致。
    let root = tempdir().unwrap();
    insert_thread(root.path(), "thread-1");
    commit(root.path(), catch_up("thread-1", 1, 800)).unwrap();
    let error = commit(root.path(), request("thread-1", 802, 802)).unwrap_err();
    let (status, body) = error.parts();
    assert_eq!(status, axum::http::StatusCode::CONFLICT);
    assert_eq!(body["success"], false);
    assert_eq!(body["error"]["type"], "Conflict");
    assert_eq!(body["error"][rules::STORED_EPOCH_FIELD], 800);
    let message = body["error"]["message"].as_str().unwrap();
    assert!(message.contains("cache epoch CAS failed: expected 802, stored 800"));
}

#[test]
fn non_conflict_errors_keep_the_plain_gateway_body() {
    let root = tempdir().unwrap();
    let error = commit(root.path(), request("missing", 1, 2)).unwrap_err();
    let (status, body) = error.parts();
    assert_eq!(status, axum::http::StatusCode::NOT_FOUND);
    assert!(body["error"].get(rules::STORED_EPOCH_FIELD).is_none());
}

#[test]
fn repeated_epoch_only_accepts_the_identical_snapshot() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "thread-1");
    let first = request("thread-1", 1, 2);
    commit(root.path(), first).unwrap();

    commit(root.path(), request("thread-1", 1, 2)).expect("identical retry");

    let mut different = request("thread-1", 1, 2);
    different.snapshot.skill_tool_message_chars += 1;
    assert!(matches!(
        commit(root.path(), different),
        Err(CommitError::Conflict {
            stored_epoch: 2,
            ..
        })
    ));
}

#[test]
fn concurrent_same_epoch_commits_cannot_both_persist_different_snapshots() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "thread-1");
    let root_path = root.path().to_path_buf();
    let barrier = Arc::new(Barrier::new(2));
    let handles = [120, 121].map(|skill_chars| {
        let path = root_path.clone();
        let gate = Arc::clone(&barrier);
        std::thread::spawn(move || {
            let mut req = request("thread-1", 1, 2);
            req.snapshot.skill_system_chars = skill_chars;
            gate.wait();
            commit(&path, req)
        })
    });

    let results = handles.map(|handle| handle.join().unwrap());
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|result| matches!(result, Err(CommitError::Conflict { .. })))
            .count(),
        1
    );
}

#[test]
fn reads_authoritative_epoch_snapshot_and_pending_boundary() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "thread-1");
    commit(root.path(), request("thread-1", 1, 2)).unwrap();
    let conn = open_user_db(root.path()).unwrap();
    conn.execute(
        "UPDATE thread SET meta_json=json_set(meta_json, '$.cache_boundary_pending', ?2) \
         WHERE id=?1",
        rusqlite::params!["thread-1", r#"{"reason":"withdraw","baseCacheEpoch":1}"#,],
    )
    .unwrap();

    let result = read(root.path(), "thread-1").unwrap();
    assert_eq!(result.cache_epoch, 2);
    assert_eq!(result.structure_fingerprint, hash('2'));
    assert!(result.cache_snapshot.is_some());
    assert_eq!(
        result.cache_boundary_pending.as_deref(),
        Some(r#"{"reason":"withdraw","baseCacheEpoch":1}"#)
    );
}

#[test]
fn reads_thread_whose_mode_signature_was_never_written() {
    // 渠道 runner 建的 thread 从不经过桌面路径的 mode_signature 落库，这一列是 NULL。
    // 曾经按 String 取，于是每一轮渠道对话都在 prepare_invocation 里以 500 崩掉。
    let root = tempdir().unwrap();
    insert_thread(root.path(), "channel:abc");

    let result = read(root.path(), "channel:abc").unwrap();

    assert_eq!(result.mode_signature, "");
    assert_eq!(result.cache_epoch, 1);
    assert!(result.cache_snapshot.is_none());
}

#[test]
fn catch_up_advances_a_lagging_host_past_the_expected_epoch() {
    // 降级提交没写进 Host：Host 停在 1，Sidecar 已把 3 发给 DAB，这轮要落 4。
    let root = tempdir().unwrap();
    insert_thread(root.path(), "thread-1");
    let result = commit(root.path(), catch_up("thread-1", 3, 4)).unwrap();
    assert_eq!(result.cache_epoch, 4);
    assert_eq!(stored_epoch(root.path(), "thread-1"), 4);
}

#[test]
fn catch_up_jumps_to_next_free_epoch_from_dab() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "thread-1");
    commit(root.path(), catch_up("thread-1", 1, 5)).unwrap();
    assert_eq!(stored_epoch(root.path(), "thread-1"), 5);
}

#[test]
fn catch_up_never_moves_the_stored_epoch_backwards() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "thread-1");
    commit(root.path(), catch_up("thread-1", 1, 5)).unwrap();
    assert!(matches!(
        commit(root.path(), catch_up("thread-1", 3, 4)),
        Err(CommitError::Conflict {
            stored_epoch: 5,
            ..
        })
    ));
    assert_eq!(stored_epoch(root.path(), "thread-1"), 5);
}

#[test]
fn catch_up_same_epoch_only_accepts_the_identical_snapshot() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "thread-1");
    commit(root.path(), catch_up("thread-1", 1, 5)).unwrap();
    let again = commit(root.path(), catch_up("thread-1", 4, 5)).expect("idempotent retry");
    assert_eq!(again.cache_epoch, 5);

    let mut different = catch_up("thread-1", 4, 5);
    different.snapshot.structure_fingerprint = hash('9');
    assert!(matches!(
        commit(root.path(), different),
        Err(CommitError::Conflict { .. })
    ));
    assert_eq!(stored_epoch(root.path(), "thread-1"), 5);
}

#[test]
fn non_catch_up_commit_still_rejects_multi_step_jumps() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "thread-1");
    assert!(matches!(
        commit(root.path(), request("thread-1", 1, 5)),
        Err(CommitError::Gateway(SecurityError::Validation(_)))
    ));
    assert!(matches!(
        commit(root.path(), catch_up("thread-1", 5, 4)),
        Err(CommitError::Gateway(SecurityError::Validation(_)))
    ));
    assert_eq!(stored_epoch(root.path(), "thread-1"), 1);
}

#[tokio::test]
async fn read_does_not_queue_behind_the_conversation_write_lock() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "thread-1");
    let account = crate::state::AccountScope::new(crate::state::AccountScopeSnapshot {
        principal_key: "p".to_string(),
        user_root: root.path().to_path_buf(),
        ..Default::default()
    });
    let lock = tokio::sync::Mutex::new(());
    let _held = lock.lock().await;

    let read_task =
        read_in_current_scope(&account, READ_TASK, |user_root| read(user_root, "thread-1"));
    let result = tokio::time::timeout(std::time::Duration::from_secs(2), read_task)
        .await
        .expect("cache boundary read must not wait for the conversation lock")
        .unwrap();
    assert_eq!(result.cache_epoch, 1);
}
