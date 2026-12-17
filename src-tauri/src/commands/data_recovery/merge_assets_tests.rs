//! 任务合并的降级兼容：目标 / 来源索引里有本版本读不懂的条目时逐条容错（Q136-C7）。

use super::merge::merge_source;
use super::tests::{fixture, write};
use super::RecoveryMergeOptions;
use crate::state::paths::TASKS;
use serde_json::Value;
use std::path::Path;

const TARGET_INDEX_WITH_UNKNOWN_KIND: &str = r#"[
  {"id":"task_b","name":"B","enabled":false,"schedule":null,"updatedAt":"2026-01-01T00:00:00Z"},
  {"id":"task_future","name":"F","enabled":true,
   "schedule":{"kind":"weekly","expr":"mon@09:00","timezone":"UTC"},"updatedAt":"2026-03-03T00:00:00Z"}
]"#;

const SOURCE_INDEX_WITH_BAD_ROW: &str = r#"[
  {"id":"task_a","name":"A","enabled":false,"schedule":null,"updatedAt":"2026-02-02T00:00:00Z"},
  {"id":"task_bad","name":"X","enabled":"yes","schedule":null,"updatedAt":"t"}
]"#;

fn tasks_only() -> RecoveryMergeOptions {
    RecoveryMergeOptions {
        conversations: false,
        skills: false,
        tasks: true,
        comprehensive: false,
    }
}

fn index_rows(tasks: &Path) -> Vec<Value> {
    serde_json::from_str(&std::fs::read_to_string(tasks.join("index.json")).unwrap()).unwrap()
}

#[test]
fn target_unknown_kind_is_kept_and_merge_succeeds() {
    let fx = fixture();
    let tasks = fx.current_root.join(TASKS);
    write(&tasks.join("index.json"), TARGET_INDEX_WITH_UNKNOWN_KIND);

    let report = merge_source(&fx.source_root, &fx.current_root, tasks_only()).unwrap();
    assert_eq!(report.tasks.imported, 1, "{:?}", report.warnings);
    assert_eq!(report.tasks.failed, 0);

    let rows = index_rows(&tasks);
    let ids: Vec<&str> = rows.iter().map(|r| r["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["task_a", "task_b", "task_future"]);
    assert_eq!(rows[2]["schedule"]["kind"], "weekly", "未知条目原样保留");
    assert_eq!(rows[2]["schedule"]["expr"], "mon@09:00");
}

#[test]
fn source_bad_row_is_skipped_without_failing_others() {
    let fx = fixture();
    write(
        &fx.source_root.join(TASKS).join("index.json"),
        SOURCE_INDEX_WITH_BAD_ROW,
    );

    let report = merge_source(&fx.source_root, &fx.current_root, tasks_only()).unwrap();
    assert_eq!(report.tasks.imported, 1, "{:?}", report.warnings);
    assert_eq!(report.tasks.failed, 0);
    let rows = index_rows(&fx.current_root.join(TASKS));
    assert!(
        rows.iter().all(|r| r["id"] != "task_bad"),
        "来源坏条目不进目标索引"
    );
}

#[test]
fn target_non_array_index_still_fails_merge() {
    let fx = fixture();
    let tasks = fx.current_root.join(TASKS);
    write(&tasks.join("index.json"), "not json");

    let report = merge_source(&fx.source_root, &fx.current_root, tasks_only()).unwrap();
    assert_eq!(report.tasks.imported, 0);
    assert_eq!(report.tasks.failed, 1);
    assert_eq!(
        std::fs::read_to_string(tasks.join("index.json")).unwrap(),
        "not json",
        "顶层坏掉时不改写目标索引"
    );
}
