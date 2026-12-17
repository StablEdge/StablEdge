use std::path::Path;

use super::*;

fn write(path: &Path, body: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, body).unwrap();
}

fn layout(root: &Path) {
    write(&root.join("t1/out/2026-01-01/a.txt"), "aaaa");
    write(&root.join("t1/out/2026-01-01/b.txt"), "bb");
    write(&root.join("t1/out/2026-03-01/c.txt"), "c");
    write(&root.join("t1/out/manifest.json"), "{}");
    write(&root.join("t2/out/2025-12-31/d.txt"), "ddd");
    write(&root.join("t3/in/2020-01-01/x.txt"), "not an output");
}

#[test]
fn cutoff_is_today_minus_retention() {
    let today = chrono::NaiveDate::from_ymd_opt(2026, 3, 1).unwrap();
    assert_eq!(cutoff_date(today, 30), "2026-01-30");
    assert_eq!(cutoff_date(today, 0), "2026-03-01");
}

#[test]
fn plan_lists_only_expired_date_dirs_without_deleting() {
    let tmp = tempfile::tempdir().unwrap();
    layout(tmp.path());
    let plan = plan_blocking(tmp.path(), 30, "2026-02-01");
    let listed: Vec<(&str, &str)> = plan
        .items
        .iter()
        .map(|item| (item.thread_id.as_str(), item.date.as_str()))
        .collect();
    assert_eq!(listed, vec![("t1", "2026-01-01"), ("t2", "2025-12-31")]);
    assert_eq!(plan.dirs, 2);
    assert_eq!(plan.files, 3);
    assert_eq!(plan.bytes, 9);
    assert_eq!(plan.retention_days, 30);
    assert!(tmp.path().join("t1/out/2026-01-01/a.txt").exists());
}

#[test]
fn missing_conversations_dir_is_an_empty_plan() {
    let tmp = tempfile::tempdir().unwrap();
    let plan = plan_blocking(&tmp.path().join("none"), 7, "2026-01-01");
    assert!(plan.items.is_empty());
    assert_eq!(plan.cutoff_date, "2026-01-01");
}

#[test]
fn apply_deletes_listed_dirs_and_keeps_newer_ones() {
    let tmp = tempfile::tempdir().unwrap();
    layout(tmp.path());
    let plan = plan_blocking(tmp.path(), 30, "2026-02-01");
    let result = apply_blocking(&plan);
    assert_eq!(result.deleted_dirs, 2);
    assert_eq!(result.deleted_files, 3);
    assert_eq!(result.failed_dirs, 0);
    assert_eq!(result.cutoff_date, "2026-02-01");
    assert!(!tmp.path().join("t1/out/2026-01-01").exists());
    assert!(tmp.path().join("t1/out/2026-03-01/c.txt").exists());
    assert!(tmp.path().join("t1/out/manifest.json").exists());
}

#[test]
fn a_failing_dir_is_skipped_and_counted_while_others_are_deleted() {
    let tmp = tempfile::tempdir().unwrap();
    layout(tmp.path());
    let mut plan = plan_blocking(tmp.path(), 30, "2026-02-01");
    // 故障注入：清单里插一项删不掉的（目录已不存在，remove_dir_all 报 NotFound）。
    plan.items.insert(
        0,
        CleanupItem {
            thread_id: "gone".into(),
            date: "2020-01-01".into(),
            path: tmp.path().join("gone/out/2020-01-01"),
            files: 5,
            bytes: 0,
        },
    );
    let result = apply_blocking(&plan);
    assert_eq!(result.failed_dirs, 1);
    assert_eq!(result.deleted_dirs, 2);
    assert_eq!(result.deleted_files, 3);
}
