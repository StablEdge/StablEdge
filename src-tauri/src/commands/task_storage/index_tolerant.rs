//! `tasks/index.json` 逐条容错读写。
//!
//! 整份 `Vec<TaskIndexEntry>` 反序列化时，一条坏行（比如未来版本写入的未知
//! schedule kind）会让所有任务不可见、调度整体停摆；持锁写路径更糟——整份
//! quarantine 成空列表，其余任务从列表里消失。这里改成逐条解析：坏条目 warn 后跳过，
//! 写回时原样保留，不改数据格式。只有顶层都不是 JSON 数组时才交回调用方按旧逻辑处理。

use std::path::Path;

use serde_json::Value;

use super::io::write_json_pretty;
use super::types::{TaskIndexEntry, TaskScheduleKind};

/// 索引条目的 id 字段名（坏条目按它与写入的任务去重）。
const INDEX_ID_FIELD: &str = "id";
/// 索引条目里调度对象的字段名，以及其中 kind 的字段名（只用于日志取值）。
const INDEX_SCHEDULE_FIELD: &str = "schedule";
const SCHEDULE_KIND_FIELD: &str = "kind";
/// 跳过原因码：调度 kind 是本版本不认识的值（多为新版本写入）。
const SKIP_REASON_UNKNOWN_KIND: &str = "unknown_schedule_kind";
/// 跳过原因码：其他字段缺失或类型不对。
const SKIP_REASON_INVALID_ENTRY: &str = "invalid_entry";

/// 解析后的索引：可识别条目 + 原样保留的坏条目。
#[derive(Default)]
pub(crate) struct TaskIndexDoc {
    pub entries: Vec<TaskIndexEntry>,
    preserved: Vec<Value>,
}

impl TaskIndexDoc {
    pub fn from_entries(entries: Vec<TaskIndexEntry>) -> Self {
        Self {
            entries,
            preserved: Vec::new(),
        }
    }

    /// 从索引里摘除某任务（可识别条目和同 id 的坏条目一起摘）。
    pub fn remove_id(&mut self, task_id: &str) {
        self.entries.retain(|entry| entry.id != task_id);
        self.preserved
            .retain(|value| value.get(INDEX_ID_FIELD).and_then(Value::as_str) != Some(task_id));
    }

    /// 索引里是否已有该 id（包括原样保留、本版本读不懂的条目）。
    pub fn contains_id(&self, task_id: &str) -> bool {
        self.entries.iter().any(|entry| entry.id == task_id)
            || self
                .preserved
                .iter()
                .any(|value| value.get(INDEX_ID_FIELD).and_then(Value::as_str) == Some(task_id))
    }
}

/// 读 + 逐条解析；文件缺失 / 为空 → 空索引；顶层不是 JSON 数组 → `Ok(None)`。
pub(crate) fn read_index_doc(path: &Path) -> Result<Option<TaskIndexDoc>, String> {
    if !path.exists() {
        return Ok(Some(TaskIndexDoc::default()));
    }
    let raw = std::fs::read_to_string(path).map_err(|e| format!("读取失败: {e}"))?;
    Ok(parse_index_doc(&raw))
}

pub(super) fn parse_index_doc(raw: &str) -> Option<TaskIndexDoc> {
    if raw.trim().is_empty() {
        return Some(TaskIndexDoc::default());
    }
    let Ok(Value::Array(rows)) = serde_json::from_str::<Value>(raw) else {
        return None;
    };
    let mut doc = TaskIndexDoc::default();
    for row in rows {
        match serde_json::from_value::<TaskIndexEntry>(row.clone()) {
            Ok(entry) => doc.entries.push(entry),
            Err(_) => {
                log_skipped_row(&row);
                doc.preserved.push(row);
            }
        }
    }
    Some(doc)
}

/// 结构化 warn：只记 id、kind 和原因码。serde 的错误文本会带出字段值，不写进日志。
fn log_skipped_row(row: &Value) {
    let entry_id = row.get(INDEX_ID_FIELD).and_then(Value::as_str);
    let kind = row
        .get(INDEX_SCHEDULE_FIELD)
        .and_then(|schedule| schedule.get(SCHEDULE_KIND_FIELD));
    // tracing 宏展开时会 `use tracing::field::Value`，宏内的 `Value` 会被它遮蔽，取值放在宏外。
    let kind_label = kind.and_then(Value::as_str).unwrap_or_default();
    tracing::warn!(
        entry_id = entry_id.unwrap_or_default(),
        kind = kind_label,
        reason = skip_reason(kind),
        "task_index.entry_skipped"
    );
}

fn skip_reason(kind: Option<&Value>) -> &'static str {
    match kind {
        Some(kind @ Value::String(_))
            if serde_json::from_value::<TaskScheduleKind>(kind.clone()).is_err() =>
        {
            SKIP_REASON_UNKNOWN_KIND
        }
        _ => SKIP_REASON_INVALID_ENTRY,
    }
}

/// 写回：可识别条目在前，坏条目原样追加在后。
pub(crate) fn write_index_doc(path: &Path, doc: &TaskIndexDoc) -> Result<(), String> {
    let mut rows = Vec::with_capacity(doc.entries.len() + doc.preserved.len());
    for entry in &doc.entries {
        rows.push(serde_json::to_value(entry).map_err(|e| format!("序列化失败: {e}"))?);
    }
    rows.extend(doc.preserved.iter().cloned());
    write_json_pretty(path, &rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIXED: &str = r#"[
        {"id":"ok_1","name":"a","enabled":true,
         "schedule":{"kind":"daily","expr":"09:00","timezone":"UTC"},"updatedAt":"t"},
        {"id":"future","name":"f","enabled":true,
         "schedule":{"kind":"weekly","expr":"mon@09:00","timezone":"UTC"},"updatedAt":"t"},
        {"id":"ok_2","name":"b","enabled":false,"schedule":null,"updatedAt":"t"}
    ]"#;

    #[test]
    fn bad_entry_is_skipped_not_fatal() {
        let doc = parse_index_doc(MIXED).expect("顶层是数组");
        let ids: Vec<_> = doc.entries.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, vec!["ok_1", "ok_2"]);
        assert_eq!(doc.preserved.len(), 1);
    }

    #[test]
    fn non_array_falls_back_to_caller() {
        assert!(parse_index_doc("{\"oops\":1}").is_none());
        assert!(parse_index_doc("not json").is_none());
        assert!(parse_index_doc("  ").expect("空文件").entries.is_empty());
    }

    #[test]
    fn write_back_preserves_bad_entry_and_remove_id_drops_it() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("index.json");
        std::fs::write(&path, MIXED).unwrap();

        let mut doc = read_index_doc(&path).unwrap().unwrap();
        doc.remove_id("ok_1");
        write_index_doc(&path, &doc).unwrap();
        let rows: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).expect("写回仍是数组");
        let ids: Vec<_> = rows.iter().map(|r| r["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["ok_2", "future"]);
        assert_eq!(rows[1]["schedule"]["kind"], "weekly", "坏条目原样保留");

        let mut doc = read_index_doc(&path).unwrap().unwrap();
        doc.remove_id("future");
        write_index_doc(&path, &doc).unwrap();
        let rows: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(rows.len(), 1);
    }

    fn read_rows(path: &Path) -> Vec<Value> {
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).expect("写回仍是数组")
    }

    #[test]
    fn unknown_kind_survives_plain_write_back() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("index.json");
        std::fs::write(&path, MIXED).unwrap();

        let doc = read_index_doc(&path).unwrap().unwrap();
        assert_eq!(doc.entries.len(), 2, "其余两条正常加载");
        write_index_doc(&path, &doc).unwrap();
        let rows = read_rows(&path);
        assert_eq!(rows.len(), 3);
        let future = rows
            .iter()
            .find(|r| r["id"] == "future")
            .expect("未知 kind 条目还在");
        assert_eq!(future["schedule"]["kind"], "weekly");
        assert_eq!(
            future["schedule"]["expr"], "mon@09:00",
            "原样保留，字段不丢"
        );
    }

    #[test]
    fn single_corrupt_field_skips_only_that_entry() {
        let raw = r#"[
            {"id":"ok_1","name":"a","enabled":true,"schedule":null,"updatedAt":"t"},
            {"id":"broken","name":"b","enabled":"yes","schedule":null,"updatedAt":"t"},
            {"id":"ok_2","name":"c","enabled":false,"schedule":null,"updatedAt":"t"}
        ]"#;
        let doc = parse_index_doc(raw).expect("顶层是数组");
        let ids: Vec<_> = doc.entries.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, vec!["ok_1", "ok_2"]);
        assert_eq!(doc.preserved.len(), 1);
        assert_eq!(doc.preserved[0]["id"], "broken");
    }

    #[test]
    fn skip_reason_distinguishes_unknown_kind() {
        let unknown = Value::String("weekly".into());
        let known = Value::String("daily".into());
        assert_eq!(skip_reason(Some(&unknown)), SKIP_REASON_UNKNOWN_KIND);
        assert_eq!(skip_reason(Some(&known)), SKIP_REASON_INVALID_ENTRY);
        assert_eq!(skip_reason(Some(&Value::Null)), SKIP_REASON_INVALID_ENTRY);
        assert_eq!(skip_reason(None), SKIP_REASON_INVALID_ENTRY);
    }

    #[test]
    fn non_json_file_still_quarantined_under_lock() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(super::super::layout::fs_layout::TASK_INDEX);
        std::fs::write(&path, "not json at all").unwrap();

        let lock = tokio::sync::Mutex::new(());
        let guard = lock.try_lock().expect("无竞争");
        let doc = super::super::definitions::read_task_index_under_lock(&guard, dir.path())
            .expect("quarantine 成功后按空索引继续");
        assert!(doc.entries.is_empty() && doc.preserved.is_empty());
        assert!(!path.exists(), "坏文件已搬走");
        let backups = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().contains(".corrupt."))
            .count();
        assert_eq!(backups, 1, "原文留在 .corrupt.<ms>.bak");
    }

    #[test]
    fn missing_file_is_empty_index() {
        let dir = tempfile::tempdir().expect("tempdir");
        let doc = read_index_doc(&dir.path().join("index.json"))
            .unwrap()
            .unwrap();
        assert!(doc.entries.is_empty() && doc.preserved.is_empty());
    }
}
