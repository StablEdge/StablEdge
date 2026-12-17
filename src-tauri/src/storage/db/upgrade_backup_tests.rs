use super::*;
use crate::storage::db::constants::USER_DB_FILE;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use crate::storage::db::user_schema::USER_SCHEMA_VERSION;
use tempfile::tempdir;

const LEGACY_CONTENT: &str = r#"[{"id":"u1","seqNo":1,"segType":"user","content":"hello"}]"#;

/// 用当前代码建库再退回 v48 形态：去掉逐段行表，正文放回旧整段行。
fn v48_user_root() -> tempfile::TempDir {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute_batch(&format!(
        "DROP TABLE segment_row;
         INSERT INTO thread (id, title, meta_json, updated_at) VALUES ('t', '', '{{}}', '1');
         INSERT INTO segment (id, thread_id, content_json, created_at)
             VALUES ('s', 't', '{LEGACY_CONTENT}', '1');
         UPDATE app_meta SET value = '48' WHERE key = 'schema_version';"
    ))
    .unwrap();
    drop(conn);
    let _ = std::fs::remove_dir_all(dir.path().join(UPGRADE_BACKUPS_DIR));
    dir
}

fn raw_version(user_root: &Path) -> u32 {
    read_schema_version(&Connection::open(user_root.join(USER_DB_FILE)).unwrap()).unwrap()
}

fn entry(created_at_ms: i64, launches: u32) -> BackupEntry {
    BackupEntry {
        file: format!("user.db.v48-to-v49.{created_at_ms}.bak"),
        from_version: 48,
        to_version: 49,
        created_at_ms,
        launches,
    }
}

#[test]
fn only_upgrades_through_a_conversion_version_need_a_backup() {
    assert!(needs_backup(48, 49, &[49]));
    assert!(needs_backup(14, 49, &[49]));
    assert!(!needs_backup(0, 49, &[49]));
    assert!(!needs_backup(49, 50, &[49]));
    assert!(!needs_backup(40, 48, &[49]));
}

#[test]
fn upgrade_keeps_a_snapshot_of_the_original_database() {
    let root = v48_user_root();
    let conn = open_user_db(root.path()).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);

    let dir = root.path().join(UPGRADE_BACKUPS_DIR);
    let entries = read_manifest(&dir);
    assert_eq!(entries.len(), 1);
    assert_eq!(
        (entries[0].from_version, entries[0].to_version),
        (48, USER_SCHEMA_VERSION)
    );
    assert_eq!(
        entries[0].launches, 0,
        "the upgrading process must not count itself"
    );

    let snapshot = Connection::open(dir.join(&entries[0].file)).unwrap();
    assert_eq!(read_schema_version(&snapshot).unwrap(), 48);
    let content: String = snapshot
        .query_row(
            "SELECT content_json FROM segment WHERE thread_id = 't'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(content, LEGACY_CONTENT);

    drop(conn);
    open_user_db(root.path()).unwrap();
    assert_eq!(read_manifest(&dir)[0].launches, 0);
}

#[test]
fn snapshot_failure_leaves_the_database_on_its_old_version() {
    let root = v48_user_root();
    std::fs::write(root.path().join(UPGRADE_BACKUPS_DIR), "not a directory").unwrap();
    let error = open_user_db(root.path()).expect_err("upgrade must stop without a snapshot");
    assert!(
        error.to_string().contains("UPGRADE_BACKUP_FAILED"),
        "{error}"
    );
    assert_eq!(raw_version(root.path()), 48);
}

#[test]
fn snapshot_is_removed_only_after_enough_launches_and_days() {
    let dir = tempdir().unwrap();
    let created = 1_000_000;
    let fresh = entry(created, 0);
    std::fs::write(dir.path().join(&fresh.file), "backup").unwrap();
    write_manifest(dir.path(), std::slice::from_ref(&fresh)).unwrap();

    let long_after = created + KEEP_MS + 1;
    record_launch_at(dir.path(), long_after).unwrap();
    record_launch_at(dir.path(), long_after).unwrap();
    assert_eq!(read_manifest(dir.path())[0].launches, 2);
    assert!(
        dir.path().join(&fresh.file).exists(),
        "two launches are not enough"
    );

    let soon = created + KEEP_MS - 1;
    write_manifest(dir.path(), &[entry(created, 5)]).unwrap();
    record_launch_at(dir.path(), soon).unwrap();
    assert!(
        dir.path().join(&fresh.file).exists(),
        "seven days have not passed"
    );

    record_launch_at(dir.path(), long_after).unwrap();
    assert!(!dir.path().join(&fresh.file).exists());
    assert!(read_manifest(dir.path()).is_empty());
}

#[test]
fn data_recovery_copies_upgrade_without_a_snapshot() {
    let root = v48_user_root();
    crate::storage::db::open_user_db_copy(root.path()).unwrap();
    assert_eq!(raw_version(root.path()), USER_SCHEMA_VERSION);
    assert!(!root.path().join(UPGRADE_BACKUPS_DIR).exists());
}

#[test]
fn memory_layering_upgrade_from_v49_keeps_a_snapshot() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute_batch("UPDATE app_meta SET value = '49' WHERE key = 'schema_version';")
        .unwrap();
    drop(conn);
    let _ = std::fs::remove_dir_all(dir.path().join(UPGRADE_BACKUPS_DIR));

    open_user_db(dir.path()).unwrap();

    let entries = read_manifest(&dir.path().join(UPGRADE_BACKUPS_DIR));
    assert_eq!(entries.len(), 1);
    assert_eq!(
        (entries[0].from_version, entries[0].to_version),
        (49, USER_SCHEMA_VERSION)
    );
}
