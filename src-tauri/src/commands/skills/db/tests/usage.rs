//! 使用计数批量记账：单事务、重复名各计一次、不存在静默跳过、锁释放后成功。
use super::super::commands::record_usage_batch;
use super::*;
use tempfile::tempdir;

fn use_count(root: &std::path::Path, name: &str) -> i64 {
    find_skill_by_name(root, name).unwrap().unwrap().use_count
}

#[test]
fn batch_counts_each_name_and_skips_unknown() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    upsert_skill(root, mk_row("a")).unwrap();
    upsert_skill(root, mk_row("b")).unwrap();
    let names = ["a", "b", "a", "missing"].map(String::from);
    record_usage_batch(root, &names).unwrap();
    assert_eq!(use_count(root, "a"), 2);
    assert_eq!(use_count(root, "b"), 1);
    assert!(find_skill_by_name(root, "missing").unwrap().is_none());
    assert!(find_skill_by_name(root, "a")
        .unwrap()
        .unwrap()
        .last_used_at
        .is_some());
}

#[test]
fn batch_waits_for_concurrent_writer_then_succeeds() {
    let dir = tempdir().unwrap();
    let root = dir.path().to_path_buf();
    upsert_skill(&root, mk_row("busy")).unwrap();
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
    record_usage_batch(&root, &["busy".to_string()]).unwrap();
    holder.join().unwrap();
    assert_eq!(use_count(&root, "busy"), 1);
}
