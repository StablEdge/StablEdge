//! 差量写计划：哪些行保留、哪些段改写，何时退回整段重写；写完读回与整段重写一致。

use super::*;
use crate::storage::db::{open_user_db, thread_content};
use serde_json::json;
use tempfile::{tempdir, TempDir};

const THREAD: &str = "t1";

fn db() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden)
         VALUES (?1, ?1, '{}', '100', 100, 0)",
        [THREAD],
    )
    .unwrap();
    (dir, conn)
}

fn seg(id: &str, seq: i64, content: &str) -> Value {
    json!({"id": id, "seqNo": seq, "createdAt": seq, "segType": "user", "content": content})
}

fn data(segments: &[Value]) -> String {
    serde_json::to_string(segments).unwrap()
}

fn base() -> Vec<Value> {
    (1..=6)
        .map(|i| seg(&format!("s{i}"), i, &format!("body {i}")))
        .collect()
}

fn ids(values: &[Value]) -> Vec<&str> {
    values.iter().map(seg_id).collect()
}

fn ords(conn: &Connection) -> Vec<(String, i64)> {
    let mut statement = conn
        .prepare("SELECT seg_id, ord FROM segment_row WHERE thread_id = ?1 ORDER BY ord")
        .unwrap();
    let rows = statement
        .query_map([THREAD], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap();
    rows.collect::<rusqlite::Result<_>>().unwrap()
}

/// 用差量写把正文换成 `segments`，断言读回与直接整段写入同一数组逐字节一致。
fn diff_write_and_check(conn: &Connection, segments: &[Value]) -> SegmentWritePlan {
    let plan = plan(conn, THREAD, &data(segments))
        .unwrap()
        .expect("diff plan");
    plan.apply(conn, THREAD).unwrap();
    let (_other_dir, other) = db();
    thread_content::write(&other, THREAD, &data(segments)).unwrap();
    assert_eq!(
        thread_content::read(conn, THREAD).unwrap(),
        thread_content::read(&other, THREAD).unwrap()
    );
    plan
}

#[test]
fn tail_truncate_only_deletes_the_tail() {
    let (_dir, conn) = db();
    thread_content::write(&conn, THREAD, &data(&base())).unwrap();
    let plan = diff_write_and_check(&conn, &base()[..4]);
    assert!(plan.upserts().is_empty());
    assert_eq!(plan.removed_ids(), ["s5", "s6"]);
    assert_eq!(plan.delete_ords, [4, 5]);
}

#[test]
fn editing_one_segment_rewrites_only_that_row() {
    let (_dir, conn) = db();
    thread_content::write(&conn, THREAD, &data(&base())).unwrap();
    let mut next = base();
    next[2] = seg("s3", 3, "edited");
    let plan = diff_write_and_check(&conn, &next);
    assert_eq!(ids(plan.upserts()), ["s3"]);
    assert!(plan.removed_ids().is_empty());
    assert_eq!(plan.delete_ords, [2]);
    assert_eq!(ords(&conn)[2], ("s3".to_string(), 2));
}

#[test]
fn unchanged_content_touches_no_row_and_append_writes_only_new_rows() {
    let (_dir, conn) = db();
    thread_content::write(&conn, THREAD, &data(&base())).unwrap();
    let same = diff_write_and_check(&conn, &base());
    assert!(same.upserts().is_empty() && same.delete_ords.is_empty());

    let mut longer = base();
    longer.push(seg("s7", 7, "body 7"));
    let appended = diff_write_and_check(&conn, &longer);
    assert_eq!(ids(appended.upserts()), ["s7"]);
    assert!(appended.delete_ords.is_empty());
}

#[test]
fn middle_delete_keeps_the_gap_and_later_inserts_fill_it() {
    let (_dir, conn) = db();
    thread_content::write(&conn, THREAD, &data(&base())).unwrap();
    let mut without = base();
    without.remove(2);
    let removed = diff_write_and_check(&conn, &without);
    assert!(removed.upserts().is_empty());
    assert_eq!(removed.removed_ids(), ["s3"]);

    // 空位里插一段：放得下就不挪别的行。
    without.insert(2, seg("n1", 3, "new"));
    let filled = diff_write_and_check(&conn, &without);
    assert_eq!(ids(filled.upserts()), ["n1"]);
    assert!(filled.delete_ords.is_empty());
}

#[test]
fn ties_on_seq_and_time_keep_array_order_after_reorder_and_insert() {
    let (_dir, conn) = db();
    // 同序号同时间：读出顺序完全由 ord 决定。
    let tied: Vec<Value> = ["a", "b", "c", "d"]
        .iter()
        .map(|id| seg(id, 1, id))
        .collect();
    thread_content::write(&conn, THREAD, &data(&tied)).unwrap();
    let reordered = vec![
        tied[0].clone(),
        tied[2].clone(),
        tied[1].clone(),
        tied[3].clone(),
    ];
    diff_write_and_check(&conn, &reordered);
    // 没有空位的地方插入：后面的行跟着挪，顺序仍与数组一致。
    let mut inserted = reordered.clone();
    inserted.insert(1, seg("x", 1, "x"));
    inserted.insert(0, seg("y", 1, "y"));
    diff_write_and_check(&conn, &inserted);
    let order: Vec<String> = ords(&conn).into_iter().map(|(id, _)| id).collect();
    assert_eq!(order, ["y", "a", "x", "c", "b", "d"]);
    assert!(ords(&conn).iter().all(|(_, ord)| *ord >= 0));
}

#[test]
fn inserting_before_the_first_row_never_uses_negative_ords() {
    let (_dir, conn) = db();
    thread_content::write(&conn, THREAD, &data(&base())).unwrap();
    let mut next = base();
    next.insert(0, seg("s0", 0, "first"));
    let plan = diff_write_and_check(&conn, &next);
    // 第一行前没有空位：s0 占 0，后面的行顺次挪一位。
    assert_eq!(ids(plan.upserts()).first(), Some(&"s0"));
    assert!(ords(&conn).iter().all(|(_, ord)| *ord >= 0));
}

#[test]
fn rows_left_by_incremental_patches_are_diffed_too() {
    let (_dir, conn) = db();
    thread_content::write(&conn, THREAD, &data(&base())).unwrap();
    // 增量保存删一段、追加一段：ord 出现空洞，追加行取最大值 + 1。
    thread_content::patch(
        &conn,
        THREAD,
        &[seg("s7", 7, "body 7")],
        &["s2".to_string()],
    )
    .unwrap()
    .unwrap();
    let mut next: Vec<Value> = base().into_iter().filter(|s| seg_id(s) != "s2").collect();
    next.push(seg("s7", 7, "body 7"));
    next.truncate(4);
    let plan = diff_write_and_check(&conn, &next);
    assert!(plan.upserts().is_empty());
    assert_eq!(plan.removed_ids(), ["s6", "s7"]);
}

#[test]
fn falls_back_to_a_full_rewrite_when_ids_do_not_line_up() {
    let (_dir, conn) = db();
    // 库里还没有逐段行。
    assert!(plan(&conn, THREAD, &data(&base())).unwrap().is_none());
    thread_content::write(&conn, THREAD, &data(&base())).unwrap();
    // 不是 JSON 数组。
    assert!(plan(&conn, THREAD, "{\"x\":1}").unwrap().is_none());
    // 新数组缺 id、重复 id。
    let mut missing = base();
    missing.push(json!({"seqNo": 9, "content": "no id"}));
    assert!(plan(&conn, THREAD, &data(&missing)).unwrap().is_none());
    let mut duplicated = base();
    duplicated.push(seg("s1", 9, "again"));
    assert!(plan(&conn, THREAD, &data(&duplicated)).unwrap().is_none());
    // 库里有重复 id（旧数据）。
    let mut stored = base();
    stored.push(seg("s1", 9, "dup"));
    thread_content::write(&conn, THREAD, &data(&stored)).unwrap();
    assert!(plan(&conn, THREAD, &data(&base())).unwrap().is_none());
}

#[test]
fn legacy_format_threads_fall_back_to_a_full_rewrite() {
    let (_dir, conn) = db();
    // 正文不是数组时整段写入会存成旧格式行。
    thread_content::write(&conn, THREAD, "not json").unwrap();
    assert!(plan(&conn, THREAD, &data(&base())).unwrap().is_none());
}
