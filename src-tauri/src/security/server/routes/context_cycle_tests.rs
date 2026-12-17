use super::*;
use serde_json::json;
use tempfile::tempdir;

fn insert_thread(root: &std::path::Path, id: &str) {
    let conn = open_user_db(root).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden) \
         VALUES (?1, '', '{}', '1', 1, 0)",
        [id],
    )
    .unwrap();
}

fn request(expected: &str, cycle: Value) -> ContextCycleCommitRequest {
    serde_json::from_value(json!({
        "thread_id": "t1",
        "expected_cycle_id": expected,
        "cycle": cycle,
    }))
    .unwrap()
}

fn valid_cycle(id: &str) -> Value {
    json!({
        "cycle_id": id,
        "anchor": format!("sha256:{}", "a".repeat(64)),
        "snapshot": "<project_instructions>…</project_instructions>",
        "baseline": {"plugins": "sha256:p"},
        "started_at_ms": 7,
    })
}

#[tokio::test]
async fn read_does_not_queue_behind_the_conversation_write_lock() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "t1");
    let account = crate::state::AccountScope::new(crate::state::AccountScopeSnapshot {
        principal_key: "p".to_string(),
        user_root: root.path().to_path_buf(),
        ..Default::default()
    });
    let lock = tokio::sync::Mutex::new(());
    let _held = lock.lock().await;

    let read_task = read_in_current_scope(&account, READ_TASK, |user_root| read(user_root, "t1"));
    let result = tokio::time::timeout(std::time::Duration::from_secs(2), read_task)
        .await
        .expect("context cycle read must not wait for the conversation lock")
        .unwrap();
    assert!(result.cycle.is_none());
}

#[test]
fn commit_then_read_round_trips_the_cycle() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "t1");
    assert!(read(root.path(), "t1").unwrap().cycle.is_none());

    let response = commit(root.path(), &request("", valid_cycle("c1"))).unwrap();
    assert!(response.committed);
    assert_eq!(response.cycle_id, "c1");

    let cycle = read(root.path(), "t1").unwrap().cycle.unwrap();
    assert_eq!(
        serde_json::to_value(cycle).unwrap(),
        valid_cycle("c1"),
        "baseline 以对象形式往返"
    );
}

#[test]
fn stale_expected_cycle_is_a_conflict() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "t1");
    commit(root.path(), &request("", valid_cycle("c1"))).unwrap();

    assert!(matches!(
        commit(root.path(), &request("", valid_cycle("c2"))),
        Err(SecurityError::Conflict(_))
    ));
    commit(root.path(), &request("c1", valid_cycle("c2"))).unwrap();
    assert_eq!(
        read(root.path(), "t1").unwrap().cycle.unwrap().cycle_id,
        "c2"
    );
}

#[test]
fn missing_thread_is_not_found() {
    let root = tempdir().unwrap();
    assert!(matches!(
        commit(root.path(), &request("", valid_cycle("c1"))),
        Err(SecurityError::PathNotFound(_))
    ));
}

#[test]
fn rejects_malformed_cycles_before_touching_the_database() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "t1");
    let mut bad_anchor = valid_cycle("c1");
    bad_anchor["anchor"] = json!("not-a-hash");
    let mut empty_id = valid_cycle(" ");
    empty_id["anchor"] = json!("");
    let mut huge = valid_cycle("c1");
    huge["snapshot"] = json!("x".repeat(MAX_SNAPSHOT_BYTES + 1));

    for cycle in [bad_anchor, empty_id, huge] {
        assert!(matches!(
            commit(root.path(), &request("", cycle)),
            Err(SecurityError::Validation(_))
        ));
    }
    assert!(read(root.path(), "t1").unwrap().cycle.is_none());
    assert!(matches!(
        read(root.path(), " "),
        Err(SecurityError::Validation(_))
    ));
}
