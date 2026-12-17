use super::*;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

fn db() -> (tempfile::TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    (dir, conn)
}

#[test]
fn append_returns_thread_scoped_entry_with_prefixed_id() {
    let (_dir, mut conn) = db();
    let entry = append(&mut conn, "a", "  合并只允许 domode→internal  ").unwrap();
    assert!(entry.id.starts_with(THREAD_MEMORY_ID_PREFIX));
    assert_eq!(entry.scope, THREAD_MEMORY_SCOPE);
    assert_eq!(entry.text, "合并只允许 domode→internal");
    assert_eq!(entry.revision, 1);
    assert_eq!(list(&conn, "a").unwrap(), vec![entry]);
}

#[test]
fn other_conversations_cannot_see_or_change_entries() {
    let (_dir, mut conn) = db();
    let entry = append(&mut conn, "a", "只在 a 成立").unwrap();
    assert!(list(&conn, "b").unwrap().is_empty());
    assert_eq!(
        update(&mut conn, "b", &entry.id, 1, "改掉").unwrap(),
        ThreadMemoryChange::NotFound
    );
    assert_eq!(
        forget(&mut conn, "b", &entry.id, 1).unwrap(),
        ThreadMemoryChange::NotFound
    );
    assert_eq!(list(&conn, "a").unwrap()[0].text, "只在 a 成立");
}

#[test]
fn empty_text_is_rejected() {
    let (_dir, mut conn) = db();
    let error = append(&mut conn, "a", "   ").unwrap_err();
    assert!(error.starts_with(THREAD_MEMORY_TEXT_INVALID));
}

#[test]
fn entry_count_limit_returns_budget_error() {
    let (_dir, mut conn) = db();
    for index in 0..THREAD_MEMORY_MAX_ENTRIES {
        append(&mut conn, "a", &format!("条目 {index}")).unwrap();
    }
    let error = append(&mut conn, "a", "再来一条").unwrap_err();
    assert!(error.starts_with(THREAD_MEMORY_BUDGET_EXCEEDED), "{error}");
    assert!(error.contains(&format!("entries {}", THREAD_MEMORY_MAX_ENTRIES + 1)));
    assert_eq!(list(&conn, "a").unwrap().len(), THREAD_MEMORY_MAX_ENTRIES);
    // 另一个对话有自己的额度。
    append(&mut conn, "b", "不受 a 影响").unwrap();
}

#[test]
fn total_char_limit_counts_characters_and_excludes_the_edited_entry() {
    let (_dir, mut conn) = db();
    let half = "记".repeat(THREAD_MEMORY_MAX_TOTAL_CHARS / 2);
    let first = append(&mut conn, "a", &half).unwrap();
    append(&mut conn, "a", &half).unwrap();
    let error = append(&mut conn, "a", "多").unwrap_err();
    assert!(error.starts_with(THREAD_MEMORY_BUDGET_EXCEEDED), "{error}");
    // 改写自己时不重复计入旧正文。
    let same_size = "忆".repeat(THREAD_MEMORY_MAX_TOTAL_CHARS / 2);
    assert!(matches!(
        update(&mut conn, "a", &first.id, 1, &same_size).unwrap(),
        ThreadMemoryChange::Applied(_)
    ));
    let error = update(&mut conn, "a", &first.id, 2, &format!("{same_size}多")).unwrap_err();
    assert!(error.starts_with(THREAD_MEMORY_BUDGET_EXCEEDED), "{error}");
}

#[test]
fn update_and_forget_use_revision_cas() {
    let (_dir, mut conn) = db();
    let entry = append(&mut conn, "a", "第一版").unwrap();
    let ThreadMemoryChange::Applied(updated) =
        update(&mut conn, "a", &entry.id, 1, "第二版").unwrap()
    else {
        panic!("update applied");
    };
    assert_eq!((updated.revision, updated.text.as_str()), (2, "第二版"));
    assert_eq!(
        update(&mut conn, "a", &entry.id, 1, "过期").unwrap(),
        ThreadMemoryChange::Conflict { actual_revision: 2 }
    );
    assert_eq!(
        forget(&mut conn, "a", &entry.id, 1).unwrap(),
        ThreadMemoryChange::Conflict { actual_revision: 2 }
    );
    let ThreadMemoryChange::Applied(forgotten) = forget(&mut conn, "a", &entry.id, 2).unwrap()
    else {
        panic!("forget applied");
    };
    assert_eq!(forgotten.text, "第二版");
    assert!(list(&conn, "a").unwrap().is_empty());
}
