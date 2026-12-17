//! cache_epoch 只增不减回归：前端 `thread_update`（压缩回写、其他窗口的旧 store）与整行
//! `upsert_thread`（拿着旧 ThreadInfo 回写）都不能把 Host 已提交的 epoch 写回旧值。
use super::*;
use crate::security::server::routes::cache_boundary::commit_json_for_tests;
use crate::storage::db::open_user_db;
use std::sync::{Arc, Barrier};
use tempfile::tempdir;

const THREAD: &str = "t";
const COMMITTED: u64 = 81;
const STALE: u64 = 79;
/// 并发用例里 cache boundary 连续提交的轮数；另一个线程同时做同样多轮的 meta 读改写。
const RACE_ROUNDS: u64 = 60;
const MODEL_KEY: &str = "model_key";

fn epoch(conn: &Connection) -> u64 {
    get_thread(conn, THREAD).unwrap().unwrap().cache_epoch
}

fn set_epoch(conn: &Connection, value: u64) {
    let patch = ThreadUpdatePatch {
        cache_epoch: Some(value),
        ..ThreadUpdatePatch::default()
    };
    update_thread(conn, THREAD, patch).unwrap();
}

#[test]
fn update_thread_with_a_lower_epoch_keeps_the_stored_one() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    save_messages(&conn, THREAD, "[]", 0).unwrap();
    set_epoch(&conn, COMMITTED);

    set_epoch(&conn, STALE);

    assert_eq!(epoch(&conn), COMMITTED);
}

#[test]
fn update_thread_still_advances_the_epoch() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    save_messages(&conn, THREAD, "[]", 0).unwrap();
    set_epoch(&conn, STALE);

    set_epoch(&conn, COMMITTED);

    assert_eq!(epoch(&conn), COMMITTED);
}

#[test]
fn upsert_with_a_stale_thread_snapshot_does_not_roll_back() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    save_messages(&conn, THREAD, "[]", 0).unwrap();
    set_epoch(&conn, STALE);
    let stale = get_thread(&conn, THREAD).unwrap().unwrap();
    set_epoch(&conn, COMMITTED);

    upsert_thread(&conn, &stale).unwrap();

    assert_eq!(epoch(&conn), COMMITTED);
}

fn boundary(expected: u64) -> Value {
    let fp = |ch: char| format!("sha256:{}", ch.to_string().repeat(64));
    serde_json::json!({
        "thread_id": THREAD,
        "expected_epoch": expected,
        "final_epoch": expected + 1,
        "snapshot": {
            "system_fingerprint": fp('a'), "tools_fingerprint": fp('b'),
            "history_prefix_fingerprint": fp('c'), "model_fingerprint": fp('d'),
            "request_options_fingerprint": fp('e'), "scope_fingerprint": fp('f'),
            "instruction_snapshot_fingerprint": fp('1'), "mode_signature": "agent:lite",
            "structure_fingerprint": fp('2'), "message_count": expected,
        },
    })
}

/// cache boundary 提交不再排对话写队：同时发生的 meta 读改写（渠道 / Agent 记模型、改标题）
/// 不能拿读到的旧 meta 把刚提交的 epoch 写回去。写回了，下一次严格 CAS 就会 409。
#[test]
fn concurrent_meta_writes_never_roll_back_a_committed_boundary() {
    let root = tempdir().unwrap();
    save_messages(&open_user_db(root.path()).unwrap(), THREAD, "[]", 0).unwrap();
    let gate = Arc::new(Barrier::new(2));
    let (path, start) = (root.path().to_path_buf(), Arc::clone(&gate));
    let writer = std::thread::spawn(move || {
        let conn = open_user_db(&path).unwrap();
        start.wait();
        for round in 0..RACE_ROUNDS {
            modify_thread_meta(&conn, THREAD, |meta| {
                meta.insert(MODEL_KEY.to_owned(), Value::from(round));
            })
            .unwrap();
            let patch = ThreadUpdatePatch {
                title: Some(format!("title-{round}")),
                cache_epoch: Some(default_cache_epoch()),
                ..ThreadUpdatePatch::default()
            };
            update_thread_retrying(&conn, THREAD, patch).unwrap();
        }
    });
    gate.wait();
    for expected in 1..=RACE_ROUNDS {
        let committed = commit_json_for_tests(root.path(), boundary(expected));
        assert_eq!(
            committed.expect("strict CAS must see its own epoch"),
            expected + 1
        );
    }
    writer.join().unwrap();

    let conn = open_user_db(root.path()).unwrap();
    assert_eq!(epoch(&conn), RACE_ROUNDS + 1);
    let meta = super::super::thread_meta(&conn, THREAD).unwrap();
    assert_eq!(meta[MODEL_KEY], RACE_ROUNDS - 1);
    assert_eq!(meta["cache_snapshot"]["message_count"], RACE_ROUNDS);
}

#[test]
fn modify_thread_meta_keeps_the_other_keys() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    save_messages(&conn, THREAD, "[]", 0).unwrap();
    set_epoch(&conn, COMMITTED);

    modify_thread_meta(&conn, THREAD, |meta| {
        meta.insert(MODEL_KEY.to_owned(), Value::from("m"));
    })
    .unwrap();

    assert_eq!(epoch(&conn), COMMITTED);
    assert_eq!(
        super::super::thread_meta(&conn, THREAD).unwrap()[MODEL_KEY],
        "m"
    );
}

#[test]
fn monotonic_cache_epoch_falls_back_to_the_default_floor() {
    let empty = super::super::JsonMap::new();
    assert_eq!(monotonic_cache_epoch(&empty, 0), default_cache_epoch());
    let mut stored = super::super::JsonMap::new();
    stored.insert(
        super::super::CACHE_EPOCH_META_KEY.to_owned(),
        Value::from(COMMITTED),
    );
    assert_eq!(monotonic_cache_epoch(&stored, STALE), COMMITTED);
    assert_eq!(monotonic_cache_epoch(&stored, COMMITTED + 1), COMMITTED + 1);
}
