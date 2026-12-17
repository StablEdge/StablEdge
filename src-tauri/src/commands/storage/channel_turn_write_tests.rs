//! 渠道按段写入：与改动前"读整条 → merge_turn → 整段保存"读回一致；旧格式退回整段保存；
//! 本轮没变时不写；另一连接持写锁时等到锁释放后写成。
use super::*;
use crate::storage::db::open_user_db;
use serde_json::json;
use std::path::Path;
use std::time::Duration;
use tempfile::{tempdir, TempDir};

const THREAD: &str = "channel-test-abc";
const TURN: &str = "turn-assistant-1";
/// 持锁时长：远小于 busy_timeout，写入应等到锁释放后成功。
const HOLD_LOCK_FOR: Duration = Duration::from_millis(150);

struct Pair {
    new_dir: TempDir,
    new: Connection,
    _old_dir: TempDir,
    old: Connection,
}

fn pair() -> Pair {
    let (new_dir, old_dir) = (tempdir().unwrap(), tempdir().unwrap());
    let pair = Pair {
        new: open_user_db(new_dir.path()).unwrap(),
        new_dir,
        old: open_user_db(old_dir.path()).unwrap(),
        _old_dir: old_dir,
    };
    for conn in [&pair.new, &pair.old] {
        thread_db::save_messages(conn, THREAD, "[]", 0).unwrap();
    }
    pair
}

/// 两边写入同样的段（用增量保存追加，段内容逐字节相同）。
fn seed(pair: &Pair, segments: &[Value]) {
    for conn in [&pair.new, &pair.old] {
        let revision = thread_content::revision(conn, THREAD).unwrap();
        let outcome =
            thread_db::patch_messages_retrying(conn, THREAD, segments, &[], revision).unwrap();
        assert!(matches!(outcome, PatchOutcome::Saved(_)));
    }
}

fn user_segment(seq: i64, turn: &str, content: &str) -> Value {
    json!({
        "id": format!("seg-{THREAD}-{seq}"), "threadId": THREAD, "turnId": turn, "seqNo": seq,
        "createdAt": seq, "role": "user", "segType": "user", "content": content,
    })
}

/// 改动前的整轮重写。
fn old_replace(conn: &Connection, turn_id: &str, segments: &[TurnSegment]) {
    let raw = thread_db::load_messages(conn, THREAD).unwrap();
    let existing: Vec<Value> = serde_json::from_str(&raw).unwrap_or_default();
    let merged = merge_turn(existing, THREAD, turn_id, segments);
    let count = i64::try_from(merged.len()).unwrap();
    thread_db::save_messages(
        conn,
        THREAD,
        &serde_json::to_string(&merged).unwrap(),
        count,
    )
    .unwrap();
}

fn read(conn: &Connection) -> Option<String> {
    thread_content::read(conn, THREAD).unwrap()
}

fn replace_both(pair: &Pair, turn_id: &str, segments: &[TurnSegment]) {
    replace_turn(&pair.new, THREAD, turn_id, segments).unwrap();
    old_replace(&pair.old, turn_id, segments);
    assert_eq!(read(&pair.new), read(&pair.old));
}

fn grown(segments: &[TurnSegment], suffix: &str) -> Vec<TurnSegment> {
    segments
        .iter()
        .cloned()
        .map(|mut segment| {
            segment.content.push_str(suffix);
            segment
        })
        .collect()
}

#[test]
fn turn_rewrites_read_back_like_merge_turn_and_a_whole_save() {
    let pair = pair();
    seed(&pair, &[user_segment(1, "turn-user-1", "first question")]);
    let first = vec![
        TurnSegment::text("thinking", "think".into()),
        TurnSegment::text("assistant_final", "ans".into()),
    ];
    replace_both(&pair, TURN, &first);
    // 边长边写：同样的段正文变长。
    let longer = grown(&first, " more");
    replace_both(&pair, TURN, &longer);
    // 轮中送达：本轮被切成 root / -steer-1 / -run-1。
    let mut steered = longer.clone();
    steered.insert(
        1,
        TurnSegment::user("steer".into(), json!({"modelContent": "steer"})),
    );
    replace_both(&pair, TURN, &steered);
    // 跑这一轮时对面又说了一句（序号排在本轮之后），本轮随后变短。
    seed(&pair, &[user_segment(9, "turn-user-2", "second question")]);
    replace_both(&pair, TURN, &steered[2..]);
    // 另一轮不受影响。
    replace_both(&pair, "turn-assistant-2", &first);
}

#[test]
fn a_turn_id_that_only_shares_a_prefix_is_another_turn() {
    let pair = pair();
    seed(&pair, &[user_segment(1, "turn-assistant-10", "other turn")]);
    let segments = [TurnSegment::text("assistant_final", "answer".into())];
    replace_both(&pair, "turn-assistant-1", &segments);
    replace_both(&pair, "turn-assistant-1", &grown(&segments, "!"));
    assert!(read(&pair.new).unwrap().contains("other turn"));
}

#[test]
fn a_segment_stored_after_the_turn_keeps_the_merge_order() {
    let pair = pair();
    let segments = vec![
        TurnSegment::text("thinking", "think".into()),
        TurnSegment::text("assistant_final", "ans".into()),
    ];
    replace_both(&pair, TURN, &segments);
    // 序号比本轮小、却存在本轮之后的段：按 id 原位改写会和 merge_turn 的顺序不同。
    seed(&pair, &[user_segment(0, "turn-user-1", "late but earlier")]);
    replace_both(&pair, TURN, &grown(&segments, "!"));
    let merged: Vec<Value> = serde_json::from_str(&read(&pair.new).unwrap()).unwrap();
    assert_eq!(merged[0]["content"], "late but earlier");
}

#[test]
fn an_unchanged_turn_is_not_written_again() {
    let pair = pair();
    let segments = [TurnSegment::text("assistant_final", "answer".into())];
    seed(&pair, &[user_segment(1, "turn-user-1", "question")]);
    replace_turn(&pair.new, THREAD, TURN, &segments).unwrap();
    let revision = thread_content::revision(&pair.new, THREAD).unwrap();
    replace_turn(&pair.new, THREAD, TURN, &segments).unwrap();
    assert_eq!(
        thread_content::revision(&pair.new, THREAD).unwrap(),
        revision
    );
}

#[test]
fn inbound_appends_after_the_largest_seq() {
    let pair = pair();
    seed(&pair, &[user_segment(4, "turn-user-1", "seeded")]);
    append_segment(&pair.new, THREAD, "user", "user", "hello").unwrap();
    append_segment(&pair.new, THREAD, "user", "user", "again").unwrap();
    let segments: Vec<Value> = serde_json::from_str(&read(&pair.new).unwrap()).unwrap();
    let seqs: Vec<i64> = segments
        .iter()
        .filter_map(|s| s["seqNo"].as_i64())
        .collect();
    assert_eq!(seqs, [4, 5, 6]);
    assert_eq!(segments[2]["content"], "again");
    assert_eq!(segments[2]["id"], format!("seg-{THREAD}-6"));
}

#[test]
fn legacy_threads_fall_back_to_a_whole_save() {
    let pair = pair();
    let legacy = serde_json::to_string(&[user_segment(3, "turn-user-1", "legacy")]).unwrap();
    for conn in [&pair.new, &pair.old] {
        conn.execute(
            "INSERT INTO segment (id, thread_id, content_json, created_at) VALUES (?1, ?1, ?2, '1')",
            params![THREAD, legacy],
        )
        .unwrap();
    }
    let segments = [TurnSegment::text("assistant_final", "answer".into())];
    replace_both(&pair, TURN, &segments);
    let merged: Vec<Value> = serde_json::from_str(&read(&pair.new).unwrap()).unwrap();
    assert_eq!(merged.len(), 2);
    append_segment(&pair.new, THREAD, "user", "user", "after").unwrap();
    assert!(read(&pair.new).unwrap().contains("after"));
}

/// 起一个线程用独立连接持有写锁 `HOLD_LOCK_FOR`，返回时锁已拿到。
fn hold_write_lock(root: &Path) -> std::thread::JoinHandle<()> {
    let root = root.to_path_buf();
    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let holder = std::thread::spawn(move || {
        let conn = open_user_db(&root).unwrap();
        conn.execute_batch("BEGIN IMMEDIATE").unwrap();
        locked_tx.send(()).unwrap();
        std::thread::sleep(HOLD_LOCK_FOR);
        conn.execute_batch("COMMIT").unwrap();
    });
    locked_rx.recv().unwrap();
    holder
}

#[test]
fn writes_wait_for_a_concurrent_writer() {
    let pair = pair();
    let holder = hold_write_lock(pair.new_dir.path());
    append_segment(&pair.new, THREAD, "user", "user", "while locked").unwrap();
    let segments = [TurnSegment::text("assistant_final", "answer".into())];
    replace_turn(&pair.new, THREAD, TURN, &segments).unwrap();
    holder.join().unwrap();
    let content = read(&pair.new).unwrap();
    assert!(content.contains("while locked") && content.contains("answer"));
}
