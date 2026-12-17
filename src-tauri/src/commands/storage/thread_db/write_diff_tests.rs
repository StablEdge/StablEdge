//! 完整保存改差量写的等价性回归：同一串保存分别走新路径（差量写）与旧路径（整段重写 + 整份
//! 重建索引），读回的正文、正文版本、索引行与检索结果必须完全一致。映射可信 / 不可信两种
//! 索引模式各跑一遍；另有上万段只改一段的写入量断言与耗时日志。
use super::*;
use crate::recall::conversation::search;
use crate::recall::fts_key::{self, reconcile_now, Mode};
use crate::storage::db::open_user_db;
use serde_json::json;
use std::time::Instant;
use tempfile::{tempdir, TempDir};

const THREAD: &str = "t-diff";
const RECONCILE_BATCH: i64 = 1_000;
const SEARCH_LIMIT: usize = 20;
const QUERIES: [&str; 6] = ["alpha", "beta", "gamma", "edited", "body", "tie"];
const BIG_THREAD_SEGMENTS: usize = 10_000;
/// 上万段只改一段时，差量写允许的写入行数上限（含索引与版本）；整段重写要写两万行以上。
const BIG_THREAD_MAX_DIFF_CHANGES: i64 = 1_000;
const NOT_JSON: &str = "not json";
/// 模拟从未建过索引的线程：删掉它的 FTS 行与映射行。
const DROP_THREAD_INDEX: [&str; 2] = [
    "DELETE FROM conversation_visible_fts WHERE thread_id = ?1",
    "DELETE FROM conversation_visible_fts_key WHERE thread_id = ?1",
];

struct Pair {
    _diff_dir: TempDir,
    diff: Connection,
    _full_dir: TempDir,
    full: Connection,
}

fn pair() -> Pair {
    let (diff_dir, full_dir) = (tempdir().unwrap(), tempdir().unwrap());
    Pair {
        diff: open_user_db(diff_dir.path()).unwrap(),
        _diff_dir: diff_dir,
        full: open_user_db(full_dir.path()).unwrap(),
        _full_dir: full_dir,
    }
}

fn seg(id: &str, seq: i64, seg_type: &str, content: &str) -> Value {
    json!({"id": id, "seqNo": seq, "createdAt": seq, "segType": seg_type, "content": content})
}

fn data(segments: &[Value]) -> String {
    serde_json::to_string(segments).unwrap()
}

fn count(segments: &[Value]) -> i64 {
    i64::try_from(segments.len()).unwrap()
}

/// 改动前的完整保存：整段重写正文，再整份重建索引。
fn old_full_save(conn: &Connection, data: &str, msg_count: i64) {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate).unwrap();
    ensure_thread_row(&tx, THREAD, msg_count).unwrap();
    thread_content::write(&tx, THREAD, data).unwrap();
    reindex(&tx, THREAD, data, msg_count).unwrap();
    tx.commit().unwrap();
}

fn fts_rows(conn: &Connection) -> Vec<(String, String, String, String)> {
    let mut statement = conn
        .prepare(
            "SELECT segment_id, workspace_uuid, role, content FROM conversation_visible_fts
             WHERE thread_id = ?1 ORDER BY segment_id, content",
        )
        .unwrap();
    let rows = statement
        .query_map([THREAD], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .unwrap();
    rows.collect::<rusqlite::Result<_>>().unwrap()
}

fn key_count(conn: &Connection) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM conversation_visible_fts_key WHERE thread_id = ?1",
        [THREAD],
        |row| row.get(0),
    )
    .unwrap()
}

/// 检索结果。两边的更新时间是各自保存时取的当前时间，先统一；同分命中的先后取决于 FTS
/// 行号，不属于检索语义，按内容排序后比较。
fn hits(conn: &Connection, query: &str) -> Vec<String> {
    conn.execute(
        "UPDATE thread SET updated_at = '100' WHERE id = ?1",
        [THREAD],
    )
    .unwrap();
    let mut hits: Vec<String> = search(conn, None, query, SEARCH_LIMIT, None, None)
        .unwrap()
        .iter()
        .map(|hit| format!("{hit:?}"))
        .collect();
    hits.sort();
    hits
}

fn assert_same(pair: &Pair, queries: &[&str]) {
    let (diff, full) = (&pair.diff, &pair.full);
    assert_eq!(
        thread_content::read(diff, THREAD).unwrap(),
        thread_content::read(full, THREAD).unwrap()
    );
    assert_eq!(fts_rows(diff), fts_rows(full));
    if fts_key::mode(diff) == Mode::Mapped {
        assert_eq!(
            key_count(diff),
            i64::try_from(fts_rows(diff).len()).unwrap()
        );
    }
    for query in queries {
        assert_eq!(hits(diff, query), hits(full, query), "query {query}");
    }
}

/// 两边各保存一次同样的正文并比对。正文版本取自当前时间，两边不可比，只查差量写也推进了版本。
fn step(pair: &Pair, segments: &[Value]) {
    let content = data(segments);
    let before = thread_content::revision(&pair.diff, THREAD).unwrap();
    let saved = save_messages_if_revision(&pair.diff, THREAD, &content, count(segments), None);
    assert!(saved.unwrap().is_some_and(|revision| revision > before));
    old_full_save(&pair.full, &content, count(segments));
    assert_same(pair, &QUERIES);
}

fn base() -> Vec<Value> {
    vec![
        seg("u1", 1, "user", "alpha question"),
        seg("a1", 2, "assistant_final", "beta answer"),
        seg("w1", 3, "tool", "gamma tool output"),
        seg("u2", 4, "user", "gamma follow up"),
        seg("a2", 5, "assistant_final", "body two"),
        seg("u3", 6, "user", "body three"),
    ]
}

fn start(mapped: bool) -> Pair {
    let pair = pair();
    step(&pair, &base());
    if mapped {
        reconcile_now(&pair.diff, RECONCILE_BATCH).unwrap();
        assert_eq!(fts_key::mode(&pair.diff), Mode::Mapped);
    }
    pair
}

fn run_edit_sequence(mapped: bool) {
    let pair = start(mapped);
    let mut current = base();
    // 未变化的重发。
    step(&pair, &current);
    // 改一段可见正文。
    current[1] = seg("a1", 2, "assistant_final", "beta edited answer");
    step(&pair, &current);
    // 可见段变不可见、不可见段变可见。
    current[0] = seg("u1", 1, "tool", "alpha question");
    current[2] = seg("w1", 3, "assistant_final", "gamma tool output");
    step(&pair, &current);
    // 中间删一段，再在空位插一段。
    current.remove(3);
    step(&pair, &current);
    current.insert(3, seg("n1", 4, "user", "edited insert body"));
    step(&pair, &current);
    // 同序号同时间的段换序、在没有空位处插入。
    current.extend(["x", "y", "z"].map(|id| seg(id, 9, "user", &format!("tie {id}"))));
    step(&pair, &current);
    let len = current.len();
    current.swap(len - 3, len - 1);
    current.insert(len - 2, seg("m", 9, "user", "tie middle"));
    step(&pair, &current);
    // 追加，然后撤回（截断尾部），清空，再从空写起。
    current.push(seg("a9", 10, "assistant_final", "alpha appended"));
    step(&pair, &current);
    current.truncate(4);
    step(&pair, &current);
    step(&pair, &[]);
    step(&pair, &base());
}

#[test]
fn diff_write_matches_full_rewrite_with_scan_index() {
    run_edit_sequence(false);
}

#[test]
fn diff_write_matches_full_rewrite_with_mapped_index() {
    run_edit_sequence(true);
}

#[test]
fn rows_reordered_by_incremental_patches_still_match() {
    let pair = start(true);
    let upserts = [seg("u9", 7, "user", "alpha patched")];
    let removed = ["a1".to_string()];
    for conn in [&pair.diff, &pair.full] {
        let revision = thread_content::revision(conn, THREAD).unwrap();
        let outcome = patch_messages_if_revision(conn, THREAD, &upserts, &removed, revision);
        assert!(matches!(outcome.unwrap(), PatchOutcome::Saved(_)));
    }
    let mut current: Vec<Value> = base().into_iter().filter(|s| s["id"] != "a1").collect();
    current.insert(1, upserts[0].clone());
    step(&pair, &current);
}

#[test]
fn legacy_and_id_less_threads_fall_back_to_a_full_rewrite() {
    let pair = pair();
    for conn in [&pair.diff, &pair.full] {
        old_full_save(conn, NOT_JSON, 0);
    }
    step(&pair, &base());
    let mut id_less = base();
    id_less.push(json!({"seqNo": 8, "segType": "user", "content": "alpha without id"}));
    step(&pair, &id_less);
    step(&pair, &base());
}

#[test]
fn a_thread_that_was_never_indexed_is_rebuilt_on_the_next_diff_write() {
    for mapped in [false, true] {
        let pair = start(mapped);
        // 旧会话导入绕过索引：正文在，索引行一条都没有。
        for sql in DROP_THREAD_INDEX {
            pair.diff.execute(sql, [THREAD]).unwrap();
        }
        let mut current = base();
        current[4] = seg("a2", 5, "assistant_final", "body edited");
        step(&pair, &current);
    }
}

fn total_changes(conn: &Connection) -> i64 {
    conn.query_row("SELECT total_changes()", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn ten_thousand_segments_with_one_edit_write_only_that_segment() {
    let pair = pair();
    let mut segments: Vec<Value> = (0..BIG_THREAD_SEGMENTS)
        .map(|index| {
            let seg_type = if index % 2 == 0 {
                "user"
            } else {
                "assistant_final"
            };
            let seq = i64::try_from(index).unwrap();
            seg(
                &format!("s{index}"),
                seq,
                seg_type,
                &format!("message {index}"),
            )
        })
        .collect();
    let initial = data(&segments);
    save_messages(&pair.diff, THREAD, &initial, count(&segments)).unwrap();
    old_full_save(&pair.full, &initial, count(&segments));
    reconcile_now(&pair.diff, RECONCILE_BATCH).unwrap();

    let edited = BIG_THREAD_SEGMENTS / 2;
    let seq = i64::try_from(edited).unwrap();
    segments[edited] = seg(&format!("s{edited}"), seq, "user", "needle edited");
    let next = data(&segments);
    let before = total_changes(&pair.diff);
    let started = Instant::now();
    save_messages(&pair.diff, THREAD, &next, count(&segments)).unwrap();
    let diff_elapsed = started.elapsed();
    let diff_changes = total_changes(&pair.diff) - before;
    let started = Instant::now();
    old_full_save(&pair.full, &next, count(&segments));
    let full_elapsed = started.elapsed();
    eprintln!(
        "{BIG_THREAD_SEGMENTS} segments, one edited: diff write {diff_elapsed:?} \
         ({diff_changes} row changes), full rewrite {full_elapsed:?}"
    );

    assert!(
        diff_changes < BIG_THREAD_MAX_DIFF_CHANGES,
        "diff write changed {diff_changes} rows"
    );
    // 命中数远超检索上限的词会因同分截断而不可比，这里只查改动的那段。
    assert_same(&pair, &["needle"]);
}
