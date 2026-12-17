//! 同步去重：内容未变不写库、`installed_at` 保留首次值、内容变化刷新 `updated_at`。
use super::*;
use rusqlite::Connection;
use tempfile::tempdir;

/// 远古时间戳：先把行改成它，再看 upsert 是否改写（避免依赖毫秒时钟前进）。
const ANCIENT_MS: i64 = 1;

/// 别的连接视角下的库版本号：只有真的有提交写入时才会变化。
fn data_version(observer: &Connection) -> i64 {
    observer
        .query_row("PRAGMA data_version", [], |row| row.get(0))
        .unwrap()
}

fn row_of(root: &std::path::Path, name: &str) -> SkillRow {
    find_skill_by_name(root, name).unwrap().unwrap()
}

#[test]
fn unchanged_skill_is_not_written() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    upsert_skill(root, mk_row("steady")).unwrap();
    let before = row_of(root, "steady");
    let observer = open_skill_conn(root).unwrap();
    let version = data_version(&observer);

    let outcome = upsert_skill_outcome(root, mk_row("steady")).unwrap();

    assert!(!outcome.written, "内容未变不应写库");
    assert_eq!(outcome.row, before);
    assert_eq!(data_version(&observer), version, "未发生任何提交写入");
}

#[test]
fn installed_at_keeps_first_value_across_syncs() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let mut first = mk_row("installed");
    first.installed_at = ANCIENT_MS;
    upsert_skill(root, first).unwrap();

    // sidecar 全量拉取每次都把 installed_at 填成"现在"。
    let mut resync = mk_row("installed");
    resync.installed_at = chrono::Utc::now().timestamp_millis();
    resync.description = "changed so the row is rewritten".to_string();
    let outcome = upsert_skill_outcome(root, resync).unwrap();

    assert!(outcome.written);
    assert_eq!(outcome.row.installed_at, ANCIENT_MS);
    assert_eq!(row_of(root, "installed").installed_at, ANCIENT_MS);
}

#[test]
fn legacy_zero_installed_at_is_backfilled_once() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    upsert_skill(root, mk_row("legacy")).unwrap();
    open_skill_conn(root)
        .unwrap()
        .execute(
            "UPDATE skill_registry SET installed_at = 0 WHERE name = 'legacy'",
            [],
        )
        .unwrap();
    let filled = upsert_skill_outcome(root, mk_row("legacy")).unwrap();
    assert!(filled.written);
    assert!(filled.row.installed_at > 0);
    let again = upsert_skill_outcome(root, mk_row("legacy")).unwrap();
    assert!(!again.written, "补齐后再次同步不再写库");
}

#[test]
fn content_change_refreshes_updated_at() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    upsert_skill(root, mk_row("evolving")).unwrap();
    open_skill_conn(root)
        .unwrap()
        .execute(
            "UPDATE skill_registry SET updated_at = ?1 WHERE name = 'evolving'",
            [ANCIENT_MS],
        )
        .unwrap();

    let mut changed = mk_row("evolving");
    changed.description = "new description".to_string();
    let outcome = upsert_skill_outcome(root, changed).unwrap();

    assert!(outcome.written);
    let stored = row_of(root, "evolving");
    assert_eq!(stored.description, "new description");
    assert!(
        stored.updated_at > ANCIENT_MS,
        "内容变化必须刷新 updated_at"
    );
}

#[test]
fn dir_hash_change_refreshes_updated_at_and_same_hash_skips() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let skill_dir = root.join("hashed");
    std::fs::create_dir_all(&skill_dir).unwrap();
    write_fixture(&skill_dir);
    let mut row = mk_row("hashed");
    row.source_path = skill_dir.to_string_lossy().to_string();
    upsert_skill(root, row.clone()).unwrap();
    assert!(!upsert_skill_outcome(root, row.clone()).unwrap().written);

    open_skill_conn(root)
        .unwrap()
        .execute(
            "UPDATE skill_registry SET updated_at = ?1 WHERE name = 'hashed'",
            [ANCIENT_MS],
        )
        .unwrap();
    std::fs::write(skill_dir.join("SKILL.md"), b"alpha v2").unwrap();
    let outcome = upsert_skill_outcome(root, row).unwrap();
    assert!(outcome.written);
    assert_ne!(outcome.row.dir_hash, FIXTURE_HASH);
    assert!(outcome.row.updated_at > ANCIENT_MS);
}

/// 另一连接持有写事务时，upsert 走 IMMEDIATE 等锁，释放后成功（不报 BUSY_SNAPSHOT）。
#[test]
fn upsert_waits_for_concurrent_writer() {
    let dir = tempdir().unwrap();
    let root = dir.path().to_path_buf();
    upsert_skill(&root, mk_row("contended")).unwrap();
    let holder_root = root.clone();
    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let holder = std::thread::spawn(move || {
        let conn = open_skill_conn(&holder_root).unwrap();
        conn.execute_batch("BEGIN IMMEDIATE").unwrap();
        locked_tx.send(()).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(150));
        conn.execute_batch("COMMIT").unwrap();
    });
    locked_rx.recv().unwrap();
    let mut changed = mk_row("contended");
    changed.description = "written after lock release".to_string();
    let outcome = upsert_skill_outcome(&root, changed).unwrap();
    holder.join().unwrap();
    assert!(outcome.written);
    assert_eq!(
        row_of(&root, "contended").description,
        "written after lock release"
    );
}

/// stale 清理：已标过同样原因的行不再重复写（不刷 updated_at）。
#[test]
fn stale_mark_is_not_rewritten_when_reason_unchanged() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let broken_dir = root.join("skills").join("broken");
    std::fs::create_dir_all(&broken_dir).unwrap();
    std::fs::write(broken_dir.join("SKILL.md"), "---\nname: [\n---\n").unwrap();
    let mut broken = mk_row("broken");
    broken.source_path = broken_dir.to_string_lossy().to_string();
    upsert_skill(root, broken).unwrap();
    let keep = std::collections::HashSet::new();
    remove_stale_sidecar_rows(root, &keep).unwrap();
    let observer = open_skill_conn(root).unwrap();
    let version = data_version(&observer);
    assert_eq!(remove_stale_sidecar_rows(root, &keep).unwrap(), 0);
    assert_eq!(data_version(&observer), version);
    assert_eq!(row_of(root, "broken").sync_error, SYNC_ERROR_NOT_DISCOVERED);
}
