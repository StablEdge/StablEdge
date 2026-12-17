use super::*;
use serde_json::json;

/// v48 形态的最小库：只有迁移会碰到的表。
fn legacy_db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        r"
CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE thread (id TEXT PRIMARY KEY, title TEXT);
CREATE TABLE segment (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, content_json TEXT NOT NULL, created_at TEXT NOT NULL
);
",
    )
    .unwrap();
    conn
}

fn add_legacy(conn: &Connection, thread_id: &str, content: &str) {
    conn.execute(
        "INSERT INTO thread (id, title) VALUES (?1, '')",
        [thread_id],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO segment (id, thread_id, content_json, created_at) VALUES (?1, ?1, ?2, '1')",
        params![thread_id, content],
    )
    .unwrap();
}

fn legacy_count(conn: &Connection, thread_id: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM segment WHERE thread_id = ?1",
        [thread_id],
        |row| row.get(0),
    )
    .unwrap()
}

fn row_count(conn: &Connection, thread_id: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM segment_row WHERE thread_id = ?1",
        [thread_id],
        |row| row.get(0),
    )
    .unwrap()
}

fn segment(id: &str, seq: i64, created: i64, content: &str) -> Value {
    json!({
        "id": id, "threadId": "t", "turnId": "turn", "seqNo": seq, "createdAt": created,
        "role": "assistant", "segType": "assistant_final", "content": content,
        "nested": {"z": 1, "a": [1.5, null, "x"]}
    })
}

fn parsed(conn: &Connection, thread_id: &str) -> Vec<Value> {
    serde_json::from_str(&read(conn, thread_id).unwrap().unwrap()).unwrap()
}

#[test]
fn migration_converts_every_thread_and_round_trips_exactly() {
    let conn = legacy_db();
    let original = vec![
        segment("a", 1, 10, "first"),
        segment("b", 2, 5, "same seq, earlier"),
        segment("c", 2, 7, "same seq, later"),
        segment("d", 3, 1, "unicode 中文 \"quoted\" \\ \n"),
    ];
    add_legacy(&conn, "t", &serde_json::to_string(&original).unwrap());
    add_legacy(&conn, "empty", "[]");

    migrate_v48_to_v49(&conn).unwrap();

    assert_eq!(parsed(&conn, "t"), original);
    assert_eq!(row_count(&conn, "t"), 4);
    assert_eq!(legacy_count(&conn, "t"), 0);
    assert_eq!(read(&conn, "empty").unwrap(), None);
    assert_eq!(legacy_count(&conn, "empty"), 0);
    assert_eq!(
        super::super::migration::read_schema_version(&conn).unwrap(),
        49
    );
}

#[test]
fn migration_keeps_content_it_cannot_reproduce_byte_for_byte_readable() {
    let conn = legacy_db();
    add_legacy(&conn, "broken", "{not json");
    add_legacy(&conn, "object", r#"{"id":"x"}"#);
    // 旧数据未按序号排序：逐段行按序号读出会改变顺序，转换不成立，必须原样保留。
    let unsorted = r#"[{"id":"b","seqNo":2},{"id":"a","seqNo":1}]"#;
    add_legacy(&conn, "unsorted", unsorted);

    migrate_v48_to_v49(&conn).unwrap();

    assert_eq!(read(&conn, "broken").unwrap().as_deref(), Some("{not json"));
    assert_eq!(
        read(&conn, "object").unwrap().as_deref(),
        Some(r#"{"id":"x"}"#)
    );
    assert_eq!(read(&conn, "unsorted").unwrap().as_deref(), Some(unsorted));
    for id in ["broken", "object", "unsorted"] {
        assert_eq!(row_count(&conn, id), 0, "{id}");
        assert_eq!(legacy_count(&conn, id), 1, "{id}");
    }
}

#[test]
fn migration_rolls_back_as_a_whole_when_it_fails() {
    let conn = legacy_db();
    add_legacy(&conn, "t", r#"[{"id":"a","seqNo":1}]"#);
    // 没有 app_meta 表，版本号写入失败：此前建的表和转换都必须回滚。
    conn.execute_batch("DROP TABLE app_meta").unwrap();

    assert!(migrate_v48_to_v49(&conn).is_err());

    assert!(!table_exists(&conn, TABLE_SEGMENT_ROW).unwrap());
    assert_eq!(legacy_count(&conn, "t"), 1);
}

#[test]
fn reads_old_databases_without_the_row_table() {
    let conn = legacy_db();
    add_legacy(&conn, "t", r#"[{"id":"a"}]"#);
    assert_eq!(
        read(&conn, "t").unwrap().as_deref(),
        Some(r#"[{"id":"a"}]"#)
    );
    assert_eq!(read(&conn, "missing").unwrap(), None);
    assert_eq!(thread_ids_with_content(&conn).unwrap(), vec!["t"]);
}

fn migrated_db() -> Connection {
    let conn = legacy_db();
    migrate_v48_to_v49(&conn).unwrap();
    conn.execute("INSERT INTO thread (id, title) VALUES ('t', '')", [])
        .unwrap();
    conn
}

#[test]
fn write_orders_by_seq_then_created_at_and_bumps_revision() {
    let conn = migrated_db();
    let before = revision(&conn, "t").unwrap();
    let segments = vec![
        segment("late", 2, 9, "x"),
        segment("first", 1, 1, "x"),
        segment("early", 2, 3, "x"),
    ];
    let saved = write_segments(&conn, "t", &segments).unwrap();
    assert!(saved > before);
    let ids: Vec<String> = parsed(&conn, "t")
        .iter()
        .map(|value| value["id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(ids, ["first", "early", "late"]);
    assert_eq!(message_count(&conn, "t").unwrap(), 3);
}

#[test]
fn write_of_non_array_content_is_stored_verbatim() {
    let conn = migrated_db();
    write_segments(&conn, "t", &[segment("a", 1, 1, "x")]).unwrap();
    write(&conn, "t", "not an array").unwrap();
    assert_eq!(read(&conn, "t").unwrap().as_deref(), Some("not an array"));
    assert_eq!(row_count(&conn, "t"), 0);
    // 再次完整写入合法数组时转回逐段行，旧格式行被清掉。
    write(&conn, "t", r#"[{"id":"a","seqNo":1}]"#).unwrap();
    assert_eq!(legacy_count(&conn, "t"), 0);
    assert_eq!(row_count(&conn, "t"), 1);
}

#[test]
fn patch_updates_in_place_appends_and_removes() {
    let conn = migrated_db();
    let first = write_segments(
        &conn,
        "t",
        &[
            segment("a", 1, 1, "a"),
            segment("b", 2, 2, "b"),
            segment("c", 3, 3, "c"),
        ],
    )
    .unwrap();

    let second = patch(
        &conn,
        "t",
        &[segment("b", 2, 2, "b edited"), segment("d", 4, 4, "d")],
        &["a".to_owned()],
    )
    .unwrap()
    .unwrap();

    assert!(second > first);
    assert_eq!(
        parsed(&conn, "t"),
        vec![
            segment("b", 2, 2, "b edited"),
            segment("c", 3, 3, "c"),
            segment("d", 4, 4, "d")
        ]
    );
    // 追加的段序号更小时也按序号读出。
    patch(&conn, "t", &[segment("z", 0, 0, "z")], &[])
        .unwrap()
        .unwrap();
    assert_eq!(parsed(&conn, "t")[0]["id"], "z");
}

#[test]
fn patch_refuses_what_it_cannot_apply_exactly() {
    let conn = migrated_db();
    write_segments(&conn, "t", &[segment("a", 1, 1, "a")]).unwrap();
    assert_eq!(
        patch(&conn, "t", &[json!({"seqNo": 2})], &[]).unwrap(),
        Err(PatchRefusal::MissingId)
    );

    conn.execute(
        "INSERT INTO segment_row (thread_id, ord, seg_id, content_json) VALUES ('t', 9, 'a', '{}')",
        [],
    )
    .unwrap();
    assert_eq!(
        patch(&conn, "t", &[segment("a", 1, 1, "x")], &[]).unwrap(),
        Err(PatchRefusal::AmbiguousId("a".to_owned()))
    );

    conn.execute("INSERT INTO thread (id, title) VALUES ('old', '')", [])
        .unwrap();
    write(&conn, "old", "not an array").unwrap();
    assert_eq!(
        patch(&conn, "old", &[segment("a", 1, 1, "x")], &[]).unwrap(),
        Err(PatchRefusal::LegacyFormat)
    );
}

/// 前端 `thinking_blocks` 段：content 是块数组 JSON 字符串（含 redacted_thinking / 仅签名块）。
const SEG_THINKING_BLOCKS: &str = "thinking_blocks";

#[test]
fn thinking_blocks_segment_with_redacted_data_round_trips_byte_for_byte() {
    let conn = migrated_db();
    // base64 填充、斜杠、加号、转义敏感字符与非 ASCII：宿主不得改动其中任何字节。
    let data = format!("EmwKAhgB/+=\\\"ü{}", "A".repeat(4096));
    let blocks = json!([
        {"type": "redacted_thinking", "data": data, "signature": "sig/+="},
        {"type": "redacted_thinking", "data": data},
        {"type": "thinking", "thinking": "", "signature": "sig/+="},
        {"type": "thinking", "signature": "sig/+="}
    ]);
    let blocks_json = serde_json::to_string(&blocks).unwrap();
    let seg = json!({
        "id": "blocks", "threadId": "t", "turnId": "turn", "seqNo": 2, "createdAt": 2,
        "role": "assistant", "segType": SEG_THINKING_BLOCKS, "content": blocks_json,
        "modelIterationId": "s:model-iteration:1"
    });
    let original = vec![segment("a", 1, 1, "answer"), seg];
    let raw = serde_json::to_string(&original).unwrap();

    write(&conn, "t", &raw).unwrap();

    assert_eq!(read(&conn, "t").unwrap().as_deref(), Some(raw.as_str()));
    let stored = &parsed(&conn, "t")[1];
    assert_eq!(stored["content"].as_str(), Some(blocks_json.as_str()));

    // 增量写入同样不改字节。
    patch(&conn, "t", &[original[1].clone()], &[])
        .unwrap()
        .unwrap();
    assert_eq!(read(&conn, "t").unwrap().as_deref(), Some(raw.as_str()));
}

#[test]
fn delete_removes_both_formats() {
    let conn = migrated_db();
    write_segments(&conn, "t", &[segment("a", 1, 1, "a")]).unwrap();
    conn.execute(
        "INSERT INTO segment (id, thread_id, content_json, created_at) VALUES ('x', 't', '[]', '1')",
        [],
    )
    .unwrap();
    delete(&conn, "t").unwrap();
    assert_eq!(read(&conn, "t").unwrap(), None);
}

fn user_dbs(dir: &std::path::Path, found: &mut Vec<std::path::PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        let path = entry.path();
        if path.is_dir() {
            user_dbs(&path, found);
        } else if path.file_name() == Some(std::ffi::OsStr::new(super::super::USER_DB_FILE)) {
            found.push(path);
        }
    }
}

fn same(before: &str, after: &str) -> bool {
    before == after
        || matches!(
            (
                serde_json::from_str::<Value>(before),
                serde_json::from_str::<Value>(after)
            ),
            (Ok(a), Ok(b)) if a == b
        )
}

/// 真实数据演练：`STABLEDGE_MIGRATION_PROBE_ROOT` 指向含 `user.db` 的目录（只读打开）。
/// 每个库复制到临时目录后走完整升级，逐对话比对升级前后读到的正文。
#[test]
#[ignore = "需要 STABLEDGE_MIGRATION_PROBE_ROOT"]
fn real_databases_read_identically_after_upgrade() {
    let root = std::env::var("STABLEDGE_MIGRATION_PROBE_ROOT").unwrap();
    let mut dbs = Vec::new();
    user_dbs(std::path::Path::new(&root), &mut dbs);
    assert!(!dbs.is_empty());
    let mut mismatches = Vec::new();
    for db in &dbs {
        let source = Connection::open_with_flags(
            db,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .unwrap();
        let version: String = source
            .query_row(
                "SELECT value FROM app_meta WHERE key = 'schema_version'",
                [],
                |row| row.get(0),
            )
            .unwrap_or_default();
        let before: Vec<(String, String)> = if table_exists(&source, "segment").unwrap() {
            let ids: Vec<String> = source
                .prepare("SELECT DISTINCT thread_id FROM segment")
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            ids.into_iter()
                .map(|id| {
                    let content = read_legacy(&source, &id).unwrap().unwrap();
                    (id, content)
                })
                .collect()
        } else {
            Vec::new()
        };
        drop(source);

        let dir = tempfile::tempdir().unwrap();
        std::fs::copy(db, dir.path().join(super::super::USER_DB_FILE)).unwrap();
        let started = std::time::Instant::now();
        let conn = match super::super::open_user_db(dir.path()) {
            Ok(conn) => conn,
            Err(error) => {
                mismatches.push(format!("{}: open failed: {error}", db.display()));
                continue;
            }
        };
        let elapsed = started.elapsed();
        let (mut bytes, mut differing) = (0usize, 0usize);
        for (id, content) in &before {
            bytes += content.len();
            match read(&conn, id).unwrap() {
                Some(after) if same(content, &after) => {}
                None if content == "[]" => {}
                other => {
                    differing += 1;
                    mismatches.push(format!(
                        "{}: thread {id} changed ({} -> {:?} bytes)",
                        db.display(),
                        content.len(),
                        other.map(|value| value.len())
                    ));
                }
            }
        }
        let rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM segment_row", [], |row| row.get(0))
            .unwrap();
        let kept: i64 = conn
            .query_row("SELECT COUNT(DISTINCT thread_id) FROM segment", [], |row| {
                row.get(0)
            })
            .unwrap();
        println!(
            "{} v{version}: threads={} bytes={bytes} rows={rows} kept_legacy={kept} differing={differing} upgrade={elapsed:?}",
            db.display(),
            before.len()
        );
    }
    assert!(mismatches.is_empty(), "{mismatches:#?}");
}
