//! 映射表：按 rowid 删除、退回整表扫的条件、后台校验与回填。
//!
//! 测试里不起后台线程，状态停在「校验中」直到显式调 [`reconcile_now`]。

use super::*;
use crate::recall::conversation::{delete_thread_index, reindex_thread, SegmentReindex};
use crate::storage::db::conversation_fts_key::{
    RUNTIME_KEY_CONVERSATION_FTS_KEY_TOKEN, TABLE_CONVERSATION_FTS_KEY,
};
use crate::storage::db::{open_user_db, runtime_set, thread_content};
use serde_json::{json, Value};
use tempfile::{tempdir, TempDir};

const SMALL_BATCH: i64 = 3;
const FULL_BATCH: i64 = reconcile::RECONCILE_BATCH_ROWS;

type Row = (i64, String, String);

fn db() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    (dir, conn)
}

fn add_thread(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden)
         VALUES (?1, ?1, '{}', '100', 100, 0)",
        [id],
    )
    .unwrap();
}

fn seg(id: &str, seq: i64, seg_type: &str, content: &str) -> Value {
    json!({"id": id, "seqNo": seq, "createdAt": seq, "segType": seg_type, "content": content})
}

/// 完整保存：写正文并整份重建索引（与 `save_messages` 同序）。
fn save(conn: &Connection, thread_id: &str, segments: &[Value]) {
    let data = serde_json::to_string(segments).unwrap();
    thread_content::write(conn, thread_id, &data).unwrap();
    reindex_thread(conn, thread_id, None, &data).unwrap();
}

/// 增量保存：与 `patch_messages_if_revision` 同序（先生成计划，再改正文，再更新索引）。
fn patch(conn: &Connection, thread_id: &str, upserts: &[Value], removed: &[&str]) {
    let removed: Vec<String> = removed.iter().map(|id| id.to_string()).collect();
    let plan = SegmentReindex::before_patch(conn, thread_id, upserts, &removed).unwrap();
    thread_content::patch(conn, thread_id, upserts, &removed)
        .unwrap()
        .unwrap();
    plan.apply(conn, thread_id, None, upserts, &removed)
        .unwrap();
}

/// 模拟旧版本：直接写 FTS，不写映射。
fn legacy_insert(conn: &Connection, thread_id: &str, segment_id: &str, content: &str) {
    conn.execute(
        "INSERT INTO conversation_visible_fts (thread_id, segment_id, workspace_uuid, role, content)
         VALUES (?1, ?2, '', 'user', ?3)",
        params![thread_id, segment_id, content],
    )
    .unwrap();
}

fn rows(conn: &Connection, sql: &str) -> Vec<Row> {
    let mut statement = conn.prepare(sql).unwrap();
    let mapped = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap();
    mapped.collect::<rusqlite::Result<_>>().unwrap()
}

fn fts(conn: &Connection) -> Vec<Row> {
    rows(
        conn,
        "SELECT rowid, thread_id, segment_id FROM conversation_visible_fts
         WHERE typeof(thread_id) = 'text' AND typeof(segment_id) = 'text' ORDER BY rowid",
    )
}

fn mapping(conn: &Connection) -> Vec<Row> {
    rows(
        conn,
        "SELECT fts_rowid, thread_id, segment_id FROM conversation_visible_fts_key
         ORDER BY fts_rowid",
    )
}

fn contents(conn: &Connection, thread_id: &str) -> Vec<(String, String)> {
    let mut statement = conn
        .prepare(
            "SELECT segment_id, content FROM conversation_visible_fts
             WHERE thread_id = ?1 ORDER BY segment_id, content",
        )
        .unwrap();
    let mapped = statement
        .query_map([thread_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap();
    mapped.collect::<rusqlite::Result<_>>().unwrap()
}

fn pairs(items: &[(&str, &str)]) -> Vec<(String, String)> {
    items
        .iter()
        .map(|(a, b)| (a.to_string(), b.to_string()))
        .collect()
}

fn rowid_of(conn: &Connection, thread_id: &str, segment_id: &str) -> i64 {
    conn.query_row(
        "SELECT rowid FROM conversation_visible_fts WHERE thread_id = ?1 AND segment_id = ?2",
        params![thread_id, segment_id],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn every_index_write_keeps_the_mapping_identical_to_fts() {
    let (_dir, conn) = db();
    add_thread(&conn, "t1");
    add_thread(&conn, "t2");
    save(
        &conn,
        "t1",
        &[
            seg("u1", 1, "user", "alpha"),
            seg("a1", 2, "assistant_final", "beta"),
        ],
    );
    save(&conn, "t2", &[seg("u1", 1, "user", "gamma")]);
    assert_eq!(fts(&conn).len(), 3);
    assert_eq!(mapping(&conn), fts(&conn));

    save(&conn, "t1", &[seg("u1", 1, "user", "alpha2")]);
    patch(
        &conn,
        "t2",
        &[seg("a9", 2, "assistant_final", "delta")],
        &["u1"],
    );
    assert_eq!(mapping(&conn), fts(&conn));

    delete_thread_index(&conn, "t1").unwrap();
    assert!(contents(&conn, "t1").is_empty());
    assert_eq!(mapping(&conn), fts(&conn));
}

#[test]
fn mapped_patch_deletes_only_the_rowids_of_its_own_segments() {
    let (_dir, conn) = db();
    add_thread(&conn, "t1");
    add_thread(&conn, "t2");
    save(
        &conn,
        "t1",
        &[
            seg("u1", 1, "user", "alpha"),
            seg("a1", 2, "assistant_final", "beta"),
        ],
    );
    save(&conn, "t2", &[seg("a1", 1, "assistant_final", "beta")]);
    reconcile_now(&conn, FULL_BATCH).unwrap();
    assert_eq!(mode(&conn), Mode::Mapped);
    // 没有映射的同段行：整表扫会删掉它，按 rowid 删不会，借此证明走的是 rowid。
    legacy_insert(&conn, "t1", "a1", "sentinel");

    patch(
        &conn,
        "t1",
        &[seg("a1", 2, "assistant_final", "gamma")],
        &[],
    );

    assert_eq!(
        contents(&conn, "t1"),
        pairs(&[("a1", "gamma"), ("a1", "sentinel"), ("u1", "alpha")])
    );
    assert_eq!(contents(&conn, "t2"), pairs(&[("a1", "beta")]));
    assert_eq!(mode(&conn), Mode::Mapped);

    let stats = reconcile_now(&conn, FULL_BATCH).unwrap();
    assert_eq!(stats.repaired_batches, 1);
    assert_eq!(mapping(&conn), fts(&conn));
}

#[test]
fn legacy_writes_without_mapping_fall_back_to_scans_until_reconciled() {
    let (_dir, conn) = db();
    add_thread(&conn, "t0");
    add_thread(&conn, "t1");
    save(&conn, "t0", &[seg("x1", 1, "user", "other")]);
    save(
        &conn,
        "t1",
        &[
            seg("a1", 1, "assistant_final", "old"),
            seg("a2", 2, "user", "two"),
        ],
    );
    reconcile_now(&conn, FULL_BATCH).unwrap();

    // 旧版本整份重建 t1：整表扫删除后重新插入（rowid 被复用但段对不上），不碰映射。
    conn.execute(
        "DELETE FROM conversation_visible_fts WHERE thread_id = 't1'",
        [],
    )
    .unwrap();
    legacy_insert(&conn, "t1", "a2", "legacyword");
    legacy_insert(&conn, "t1", "a1", "oldversion");
    assert_ne!(mapping(&conn), fts(&conn));

    // 重启：校验完成前一律整表扫，删除结果照样正确。
    forget(&conn);
    assert_eq!(mode(&conn), Mode::Scan);
    patch(
        &conn,
        "t1",
        &[seg("a1", 1, "assistant_final", "fresh")],
        &[],
    );
    assert_eq!(
        contents(&conn, "t1"),
        pairs(&[("a1", "fresh"), ("a2", "legacyword")])
    );

    let stats = reconcile_now(&conn, SMALL_BATCH).unwrap();
    assert!(stats.repaired_batches >= 1);
    assert_eq!(mapping(&conn), fts(&conn));
    assert_eq!(mode(&conn), Mode::Mapped);

    patch(&conn, "t1", &[], &["a2"]);
    assert_eq!(contents(&conn, "t1"), pairs(&[("a1", "fresh")]));
    assert_eq!(contents(&conn, "t0"), pairs(&[("x1", "other")]));
    assert_eq!(mapping(&conn), fts(&conn));
}

#[test]
fn mapping_pointing_at_another_threads_row_never_deletes_it() {
    let (_dir, conn) = db();
    add_thread(&conn, "t1");
    add_thread(&conn, "t2");
    save(&conn, "t1", &[seg("a1", 1, "assistant_final", "one")]);
    save(&conn, "t2", &[seg("b1", 1, "assistant_final", "two")]);
    reconcile_now(&conn, FULL_BATCH).unwrap();
    let foreign = rowid_of(&conn, "t2", "b1");
    conn.execute(
        "DELETE FROM conversation_visible_fts_key WHERE fts_rowid = ?1",
        [foreign],
    )
    .unwrap();
    conn.execute(
        "UPDATE conversation_visible_fts_key SET fts_rowid = ?1 WHERE thread_id = 't1'",
        [foreign],
    )
    .unwrap();
    assert_eq!(mode(&conn), Mode::Mapped);

    patch(&conn, "t1", &[seg("a1", 1, "assistant_final", "uno")], &[]);
    assert_eq!(contents(&conn, "t1"), pairs(&[("a1", "uno")]));
    assert_eq!(contents(&conn, "t2"), pairs(&[("b1", "two")]));
    assert_eq!(mode(&conn), Mode::Scan);

    delete_thread_index(&conn, "t1").unwrap();
    assert_eq!(contents(&conn, "t2"), pairs(&[("b1", "two")]));
    reconcile_now(&conn, FULL_BATCH).unwrap();
    assert_eq!(mapping(&conn), fts(&conn));
}

#[test]
fn reconcile_backfills_across_batch_boundaries() {
    for total in [2 * SMALL_BATCH, 2 * SMALL_BATCH + 1] {
        let (_dir, conn) = db();
        // 段 id 不是文本的行不进映射，也不影响分批。
        conn.execute(
            "INSERT INTO conversation_visible_fts (thread_id, segment_id, workspace_uuid, role, content)
             VALUES ('t0', NULL, '', 'user', 'orphan')",
            [],
        )
        .unwrap();
        for index in 0..total {
            legacy_insert(
                &conn,
                &format!("t{}", index % 2),
                &format!("s{index}"),
                "body",
            );
        }
        // 指向已不存在的 FTS 行的映射：最后一批的区间延伸到 i64::MAX，会被清掉。
        conn.execute(
            "INSERT INTO conversation_visible_fts_key (fts_rowid, thread_id, segment_id)
             VALUES (?1, 'gone', 'gone')",
            [i64::MAX - 1],
        )
        .unwrap();

        let stats = reconcile_now(&conn, SMALL_BATCH).unwrap();
        assert_eq!(stats.scanned, usize::try_from(total).unwrap());
        assert_eq!(stats.batches, 3, "total = {total}");
        assert_eq!(stats.repaired_batches, 3, "total = {total}");
        assert_eq!(mapping(&conn), fts(&conn));

        let again = reconcile_now(&conn, SMALL_BATCH).unwrap();
        assert_eq!(again.repaired_batches, 0);
    }
}

#[test]
fn reopening_a_db_without_the_key_table_recreates_and_backfills_it() {
    let dir = tempdir().unwrap();
    {
        let conn = open_user_db(dir.path()).unwrap();
        add_thread(&conn, "t1");
        save(
            &conn,
            "t1",
            &[
                seg("u1", 1, "user", "kept"),
                seg("a1", 2, "assistant_final", "too"),
            ],
        );
        // 回到 v64 的样子：库里只有 FTS，没有映射表。
        conn.execute_batch(&format!("DROP TABLE {TABLE_CONVERSATION_FTS_KEY};"))
            .unwrap();
        forget(&conn);
    }

    let conn = open_user_db(dir.path()).unwrap();
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [TABLE_CONVERSATION_FTS_KEY],
            |row| row.get(0),
        )
        .unwrap();
    assert!(exists);
    assert!(mapping(&conn).is_empty());
    assert_eq!(mode(&conn), Mode::Scan);

    reconcile_now(&conn, FULL_BATCH).unwrap();
    assert_eq!(fts(&conn).len(), 2);
    assert_eq!(mapping(&conn), fts(&conn));
    assert_eq!(mode(&conn), Mode::Mapped);
}

#[test]
fn replaced_db_with_another_token_falls_back_to_scans() {
    let (_dir, conn) = db();
    add_thread(&conn, "t1");
    save(&conn, "t1", &[seg("u1", 1, "user", "word")]);
    reconcile_now(&conn, FULL_BATCH).unwrap();
    assert_eq!(mode(&conn), Mode::Mapped);

    runtime_set(
        &conn,
        RUNTIME_KEY_CONVERSATION_FTS_KEY_TOKEN,
        "restored-copy",
    )
    .unwrap();
    assert_eq!(mode(&conn), Mode::Scan);
    assert_eq!(mode(&conn), Mode::Scan);

    reconcile_now(&conn, FULL_BATCH).unwrap();
    assert_eq!(mode(&conn), Mode::Mapped);
}

#[test]
fn background_run_reconciles_on_its_own_connection() {
    let (_dir, conn) = db();
    add_thread(&conn, "t1");
    save(&conn, "t1", &[seg("u1", 1, "user", "word")]);
    conn.execute("DELETE FROM conversation_visible_fts_key", [])
        .unwrap();
    assert_eq!(mode(&conn), Mode::Scan);

    reconcile::run(&db_path(&conn).unwrap());

    assert_eq!(mode(&conn), Mode::Mapped);
    assert_eq!(mapping(&conn), fts(&conn));
}

#[test]
fn in_memory_databases_never_use_the_mapping() {
    let conn = Connection::open_in_memory().unwrap();
    assert_eq!(mode(&conn), Mode::ScanOnly);
}
