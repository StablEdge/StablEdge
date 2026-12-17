//! 增量保存 / 隐藏线程对对话索引 `conversation_visible_fts` 的影响。
//!
//! 「不碰索引」用哨兵行判断：手工插一行与正文不一致的 FTS 行，只要保存路径执行过按段或
//! 按线程的 DELETE，哨兵就会消失。

use super::*;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

const SENTINEL: &str = "sentinelstale";
/// 测试里同步校验映射表用的批大小。
const RECONCILE_BATCH: i64 = 16;

fn thread(id: &str) -> ThreadInfo {
    ThreadInfo {
        id: id.into(),
        title: id.into(),
        created_at: 1,
        updated_at: 2,
        is_pinned: false,
        msg_count: 0,
        token_count: 0,
        summary: None,
        workspace_uuid: None,
        cache_epoch: default_cache_epoch(),
        history_trim_fingerprint: String::new(),
        structure_fingerprint: String::new(),
        scope_fingerprint: String::new(),
        model_config_fingerprint: String::new(),
        cache_boundary_pending: None,
        usage_segment_id: None,
        mode_signature: None,
        forked_from: None,
        archived_at: None,
    }
}

fn seg(id: &str, seq: i64, seg_type: &str, content: &str) -> serde_json::Value {
    serde_json::json!({
        "id": id, "seqNo": seq, "createdAt": seq, "segType": seg_type, "content": content
    })
}

fn save(conn: &Connection, thread_id: &str, segments: &[serde_json::Value]) -> i64 {
    let json = serde_json::to_string(segments).unwrap();
    save_messages_if_revision(conn, thread_id, &json, segments.len() as i64, None)
        .unwrap()
        .unwrap()
}

fn patch(
    conn: &Connection,
    thread_id: &str,
    upserts: &[serde_json::Value],
    removed: &[&str],
    revision: i64,
) -> i64 {
    let removed: Vec<String> = removed.iter().map(|id| id.to_string()).collect();
    match patch_messages_if_revision(conn, thread_id, upserts, &removed, revision).unwrap() {
        PatchOutcome::Saved(next) => next,
        other => panic!("unexpected {other:?}"),
    }
}

fn plant_sentinel(conn: &Connection, thread_id: &str, segment_id: &str) {
    conn.execute(
        "INSERT INTO conversation_visible_fts (thread_id, segment_id, workspace_uuid, role, content)
         VALUES (?1, ?2, '', 'user', ?3)",
        params![thread_id, segment_id, SENTINEL],
    )
    .unwrap();
}

fn fts_rows(conn: &Connection, thread_id: &str) -> Vec<(String, String)> {
    let mut statement = conn
        .prepare(
            "SELECT segment_id, content FROM conversation_visible_fts
             WHERE thread_id = ?1 ORDER BY segment_id, content",
        )
        .unwrap();
    statement
        .query_map([thread_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn fts_total(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM conversation_visible_fts", [], |row| {
        row.get(0)
    })
    .unwrap()
}

fn hit_threads(conn: &Connection, query: &str) -> Vec<String> {
    crate::recall::conversation::search(conn, None, query, 20, None, None)
        .unwrap()
        .into_iter()
        .map(|hit| hit.thread_id)
        .collect()
}

#[test]
fn hidden_thread_saves_and_patches_never_touch_the_index() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    upsert_thread(&conn, &thread("sub")).unwrap();
    set_thread_hidden(&conn, "sub", true).unwrap();
    let revision = save(&conn, "sub", &[seg("u1", 1, "user", "hiddenneedle")]);
    plant_sentinel(&conn, "sub", "u1");
    let before = fts_total(&conn);

    let revision = patch(
        &conn,
        "sub",
        &[seg("u1", 1, "user", "changedneedle")],
        &[],
        revision,
    );
    save(&conn, "sub", &[seg("u1", 1, "user", "fullneedle")]);

    assert!(revision > 0);
    assert_eq!(fts_total(&conn), before);
    assert_eq!(
        fts_rows(&conn, "sub"),
        vec![("u1".to_string(), SENTINEL.to_string())]
    );
}

#[test]
fn streaming_and_tool_only_patches_skip_the_index() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    upsert_thread(&conn, &thread("live")).unwrap();
    let revision = save(
        &conn,
        "live",
        &[
            seg("u1", 1, "user", "question"),
            seg("s1", 2, "assistant_streaming", "partial"),
            seg("t1", 3, "tool_call", "call"),
        ],
    );
    // 正文里 s1 是流式段，本不该有索引行；哨兵还在就说明没有执行按段 DELETE。
    plant_sentinel(&conn, "live", "s1");
    let before = fts_total(&conn);

    let revision = patch(
        &conn,
        "live",
        &[
            seg("s1", 2, "assistant_streaming", "partial longer"),
            seg("t2", 4, "tool_result", "result"),
        ],
        &[],
        revision,
    );
    patch(&conn, "live", &[], &["t1"], revision);

    assert_eq!(fts_total(&conn), before);
    assert_eq!(
        fts_rows(&conn, "live"),
        vec![
            ("s1".to_string(), SENTINEL.to_string()),
            ("u1".to_string(), "question".to_string()),
        ]
    );
}

#[test]
fn editing_a_visible_segment_replaces_its_index_row() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    upsert_thread(&conn, &thread("edit")).unwrap();
    let revision = save(&conn, "edit", &[seg("a1", 1, "assistant_final", "oldword")]);
    assert_eq!(hit_threads(&conn, "oldword"), vec!["edit".to_string()]);

    patch(
        &conn,
        "edit",
        &[seg("a1", 1, "assistant_final", "newword")],
        &[],
        revision,
    );

    assert!(hit_threads(&conn, "oldword").is_empty());
    assert_eq!(hit_threads(&conn, "newword"), vec!["edit".to_string()]);
    assert_eq!(
        fts_rows(&conn, "edit"),
        vec![("a1".to_string(), "newword".to_string())]
    );
}

#[test]
fn removing_a_visible_segment_drops_its_index_row() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    upsert_thread(&conn, &thread("drop")).unwrap();
    let revision = save(
        &conn,
        "drop",
        &[
            seg("u1", 1, "user", "keepword"),
            seg("u2", 2, "user", "goneword"),
        ],
    );

    patch(&conn, "drop", &[], &["u2"], revision);

    assert!(hit_threads(&conn, "goneword").is_empty());
    assert_eq!(hit_threads(&conn, "keepword"), vec!["drop".to_string()]);
}

#[test]
fn visible_segment_turned_streaming_loses_its_index_row() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    upsert_thread(&conn, &thread("regress")).unwrap();
    let revision = save(
        &conn,
        "regress",
        &[seg("a1", 1, "assistant_final", "finalword")],
    );

    patch(
        &conn,
        "regress",
        &[seg("a1", 1, "assistant_streaming", "finalword again")],
        &[],
        revision,
    );

    assert!(fts_rows(&conn, "regress").is_empty());
    assert!(hit_threads(&conn, "finalword").is_empty());
}

/// 映射校验通过后，增量保存按 rowid 删：没有映射的同段哨兵行保留（整表扫会删掉它）。
#[test]
fn mapped_patch_deletes_by_rowid_and_leaves_unmapped_rows_alone() {
    use crate::recall::fts_key::{self, Mode};
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    upsert_thread(&conn, &thread("live")).unwrap();
    upsert_thread(&conn, &thread("other")).unwrap();
    let revision = save(
        &conn,
        "live",
        &[
            seg("u1", 1, "user", "question"),
            seg("a1", 2, "assistant_final", "answer"),
        ],
    );
    save(&conn, "other", &[seg("a1", 1, "assistant_final", "answer")]);
    fts_key::reconcile_now(&conn, RECONCILE_BATCH).unwrap();
    assert_eq!(fts_key::mode(&conn), Mode::Mapped);
    plant_sentinel(&conn, "live", "a1");

    patch(
        &conn,
        "live",
        &[seg("a1", 2, "assistant_final", "answer2")],
        &[],
        revision,
    );

    assert_eq!(
        fts_rows(&conn, "live"),
        vec![
            ("a1".to_string(), "answer2".to_string()),
            ("a1".to_string(), SENTINEL.to_string()),
            ("u1".to_string(), "question".to_string()),
        ]
    );
    assert_eq!(
        fts_rows(&conn, "other"),
        vec![("a1".to_string(), "answer".to_string())]
    );
    assert_eq!(fts_key::mode(&conn), Mode::Mapped);
}

#[test]
fn hiding_a_thread_clears_only_its_own_index_rows() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    upsert_thread(&conn, &thread("goes-hidden")).unwrap();
    upsert_thread(&conn, &thread("stays")).unwrap();
    save(&conn, "goes-hidden", &[seg("u1", 1, "user", "sharedword")]);
    save(&conn, "stays", &[seg("u1", 1, "user", "sharedword")]);

    set_thread_hidden(&conn, "goes-hidden", true).unwrap();

    assert!(fts_rows(&conn, "goes-hidden").is_empty());
    assert_eq!(
        fts_rows(&conn, "stays"),
        vec![("u1".to_string(), "sharedword".to_string())]
    );
    assert_eq!(hit_threads(&conn, "sharedword"), vec!["stays".to_string()]);
}
