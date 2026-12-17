//! 数据找回整文件替换 `issues.db` 的两条路（回滚目标快照、目标缺库时整库放入）：
//! 替换后本进程的「已迁移」标记作废，下次开库重新迁移；任务库是 WAL，替换时旧的
//! `-wal` / `-shm` 一并清掉，不会被重放到换进来的库上（Q-49）。

use super::independent::merge_independent_databases;
use super::merge::{create_target_snapshot, restore_target_snapshot};
use super::RecoveryMergeReport;
use crate::issues::constants::ISSUES_DB_FILE;
use crate::issues::store;
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use tempfile::tempdir;

const SIDECAR_SUFFIXES: [&str; 2] = ["-wal", "-shm"];
const PROBE_SET_SQL: &str = "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('wal_probe', ?1)";
const PROBE_GET_SQL: &str = "SELECT value FROM app_meta WHERE key = 'wal_probe'";

fn issues_input() -> Vec<PathBuf> {
    vec![PathBuf::from(ISSUES_DB_FILE)]
}

fn sidecar(root: &Path, suffix: &str) -> PathBuf {
    root.join(format!("{ISSUES_DB_FILE}{suffix}"))
}

fn set_probe(conn: &Connection, value: &str) {
    conn.execute(PROBE_SET_SQL, [value]).unwrap();
}

fn probe(root: &Path) -> String {
    store::open(root)
        .unwrap()
        .query_row(PROBE_GET_SQL, [], |row| row.get(0))
        .unwrap()
}

/// 开着一个不 checkpoint 的连接写入 `value`，读下此刻的 `-wal` / `-shm` 字节再关连接：
/// 返回的就是进程崩溃时会留下的伴随文件。
fn crash_residue(root: &Path, value: &str) -> Vec<(PathBuf, Vec<u8>)> {
    let conn = store::open(root).unwrap();
    conn.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
    set_probe(&conn, value);
    let residue = SIDECAR_SUFFIXES
        .iter()
        .map(|suffix| {
            let path = sidecar(root, suffix);
            let bytes = std::fs::read(&path).unwrap();
            (path, bytes)
        })
        .collect();
    drop(conn);
    residue
}

fn put_back(residue: &[(PathBuf, Vec<u8>)]) {
    for (path, bytes) in residue {
        std::fs::write(path, bytes).unwrap();
    }
}

fn assert_no_sidecars(root: &Path) {
    for suffix in SIDECAR_SUFFIXES {
        assert!(!sidecar(root, suffix).exists(), "残留 {suffix}");
    }
}

#[test]
fn restoring_target_snapshot_makes_issues_db_migrate_again() {
    let root = tempdir().unwrap();
    let target = root.path().join("target");
    let snapshot = root.path().join("snapshot");
    std::fs::create_dir_all(&target).unwrap();
    drop(store::open(&target).unwrap());
    assert_eq!(store::migrate_runs(&target), 1);

    let inputs = issues_input();
    create_target_snapshot(&target, &snapshot, &inputs).unwrap();
    drop(store::open(&target).unwrap());
    assert_eq!(store::migrate_runs(&target), 1, "做快照不影响标记");

    restore_target_snapshot(&target, &snapshot, &inputs).unwrap();
    drop(store::open(&target).unwrap());
    assert_eq!(store::migrate_runs(&target), 2, "换回快照后重新迁移");
}

#[test]
fn copying_issues_db_into_missing_target_makes_it_migrate_again() {
    let root = tempdir().unwrap();
    let source = root.path().join("source");
    let target = root.path().join("target");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::create_dir_all(&target).unwrap();
    drop(store::open(&source).unwrap());
    drop(store::open(&target).unwrap());
    std::fs::remove_file(target.join(ISSUES_DB_FILE)).unwrap();
    assert_eq!(store::migrate_runs(&target), 1);

    let relative = PathBuf::from(ISSUES_DB_FILE);
    let mut report = RecoveryMergeReport::default();
    merge_independent_databases(&source, &target, &[&relative], None, &mut report);
    assert_eq!(report.conversations.imported, 1, "{:?}", report.warnings);

    drop(store::open(&target).unwrap());
    assert_eq!(store::migrate_runs(&target), 2, "整库放入后重新迁移");
}

/// 回滚目标快照：快照经只读连接 `VACUUM INTO` 拿到 WAL 里的写入；换回时目标旁残留的
/// `-wal` / `-shm`（崩溃留下的、属于换出去的那份库）一并删掉，换回来的是快照内容。
#[test]
fn restoring_target_snapshot_drops_stale_issues_wal_and_shm() {
    let root = tempdir().unwrap();
    let target = root.path().join("target");
    let snapshot = root.path().join("snapshot");
    std::fs::create_dir_all(&target).unwrap();
    let inputs = issues_input();

    let conn = store::open(&target).unwrap();
    conn.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
    set_probe(&conn, "snapshotted");
    create_target_snapshot(&target, &snapshot, &inputs).unwrap();
    drop(conn);
    let residue = crash_residue(&target, "after-snapshot");
    put_back(&residue);

    restore_target_snapshot(&target, &snapshot, &inputs).unwrap();
    assert_no_sidecars(&target);
    assert_eq!(probe(&target), "snapshotted");
}

/// 目标缺库、整库放入：先删掉旧库残留的 `-wal` / `-shm`，放进来的是源库内容。
#[test]
fn copying_into_missing_target_drops_stale_issues_wal_and_shm() {
    let root = tempdir().unwrap();
    let source = root.path().join("source");
    let target = root.path().join("target");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::create_dir_all(&target).unwrap();
    let source_conn = store::open(&source).unwrap();
    set_probe(&source_conn, "from-source");
    drop(source_conn);
    let residue = crash_residue(&target, "stale-target");
    std::fs::remove_file(target.join(ISSUES_DB_FILE)).unwrap();
    put_back(&residue);

    let relative = PathBuf::from(ISSUES_DB_FILE);
    let mut report = RecoveryMergeReport::default();
    merge_independent_databases(&source, &target, &[&relative], None, &mut report);
    assert_eq!(report.conversations.imported, 1, "{:?}", report.warnings);
    assert_no_sidecars(&target);
    assert_eq!(probe(&target), "from-source");
}
