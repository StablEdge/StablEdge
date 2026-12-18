//! GUI 完整保存：校验、计数、差量写和索引共用同一个数组，BUSY 重试不重新解析。
use super::{timed, workspace_of, Connection, Value};
use crate::recall::conversation::conversation_index::reindex_segments;

pub(super) fn index(
    tx: &Connection,
    id: &str,
    segments: &[Value],
    count: i64,
) -> rusqlite::Result<()> {
    timed("reindex", id, count, || {
        let workspace = workspace_of(tx, id)?;
        reindex_segments(tx, id, workspace.as_deref(), segments)
    })
}

#[cfg(feature = "gui")]
pub(in crate::commands::storage) fn save_parsed_retrying(
    db: &Connection,
    id: &str,
    segments: &[Value],
    count: i64,
    expected: Option<i64>,
) -> rusqlite::Result<Option<i64>> {
    super::timed_retrying("thread_messages_save", id, count, || {
        super::immediate_with_retry(db, |tx| {
            if let Some(revision) = expected {
                if super::thread_content::revision(tx, id)? != revision {
                    return Ok(None);
                }
            }
            super::ensure_thread_row(tx, id, count)?;
            super::write_and_reindex(tx, id, segments, count).map(Some)
        })
    })
}

#[cfg(all(test, feature = "gui"))]
#[test]
fn parsed_save_rejects_stale_revision_before_writing_or_reindexing() {
    use crate::storage::db::{open_user_db, thread_content};
    use serde_json::json;

    let dir = tempfile::tempdir().unwrap();
    let db = open_user_db(dir.path()).unwrap();
    let first = [json!({"id":"u","seqNo":1,"segType":"user","content":"before"})];
    let next = [json!({"id":"u","seqNo":1,"segType":"user","content":"after"})];
    let save = |rows: &[Value], expected| {
        save_parsed_retrying(&db, "t", rows, rows.len() as i64, expected).unwrap()
    };
    let revision = save(&first, Some(0)).unwrap();
    let updated = save(&next, Some(revision)).unwrap();
    assert!(updated > revision);
    assert_eq!(save(&first, Some(revision)), None);
    assert_eq!(thread_content::revision(&db, "t").unwrap(), updated);
    assert_eq!(
        thread_content::read(&db, "t").unwrap().unwrap(),
        serde_json::to_string(&next).unwrap()
    );
    let indexed: String = db.query_row(
        "SELECT content FROM conversation_visible_fts WHERE thread_id = 't' AND segment_id = 'u'",
        [], |row| row.get(0),
    ).unwrap();
    assert_eq!(indexed, "after");
}
