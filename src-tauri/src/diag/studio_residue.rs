//! 日志包里的「插件工作室预览残留」摘要（Q457 8-7）。
//!
//! 只读当前账号 `cache/` 下的残留标记（`plugin_studio::pending_preview_residue`），写成包内
//! 一个小 JSON；不清理标记、不新增命令。只收状态、毫秒时间戳与固定步骤名，不写路径、
//! 账号标识或错误原文：标记反序列化只认这两个字段，步骤名不是 snake_case 固定名的一律丢弃，
//! 防止被改坏的标记带出别的内容。读不出标记只记成「读取失败」，不让打包失败。

use std::path::Path;

use serde::Serialize;

use super::constants::{
    ENTRY_STUDIO_PREVIEW_RESIDUE, RESIDUE_MAX_STEPS, RESIDUE_STATUS_NONE, RESIDUE_STATUS_PENDING,
    RESIDUE_STATUS_READ_FAILED, RESIDUE_STEP_NAME_MAX_BYTES, RESIDUE_SUMMARY_NONE,
    RESIDUE_SUMMARY_PENDING, RESIDUE_SUMMARY_READ_FAILED,
};
use crate::plugin_studio::{pending_preview_residue, PreviewResidueMarker};

/// 包内条目内容。
#[derive(Debug, PartialEq, Eq, Serialize)]
struct ResidueSummary {
    status: &'static str,
    summary: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    recorded_at_ms: Option<i64>,
    failed_steps: Vec<String>,
}

/// 有账号目录时返回 `(包内条目名, JSON 文本)`；`user_root` 为 `None` 时不写这一项。
pub(super) fn residue_entry(user_root: Option<&Path>) -> Option<(String, String)> {
    let summary = summarize(pending_preview_residue(user_root?));
    let json = serde_json::to_string_pretty(&summary).ok()?;
    Some((ENTRY_STUDIO_PREVIEW_RESIDUE.to_string(), json))
}

fn summarize(marker: Option<PreviewResidueMarker>) -> ResidueSummary {
    match marker {
        None => ResidueSummary {
            status: RESIDUE_STATUS_NONE,
            summary: RESIDUE_SUMMARY_NONE,
            recorded_at_ms: None,
            failed_steps: Vec::new(),
        },
        // 标记在但读不出时 `pending_preview_residue` 返回空默认值；正常写出的标记时间戳总为正。
        Some(marker) if marker == PreviewResidueMarker::default() => ResidueSummary {
            status: RESIDUE_STATUS_READ_FAILED,
            summary: RESIDUE_SUMMARY_READ_FAILED,
            recorded_at_ms: None,
            failed_steps: Vec::new(),
        },
        Some(marker) => ResidueSummary {
            status: RESIDUE_STATUS_PENDING,
            summary: RESIDUE_SUMMARY_PENDING,
            recorded_at_ms: Some(marker.recorded_at_ms),
            failed_steps: safe_steps(marker.failed_steps),
        },
    }
}

/// 只保留形如 `preview_rows` 的固定步骤名，并限制条数。
fn safe_steps(steps: Vec<String>) -> Vec<String> {
    steps
        .into_iter()
        .filter(|step| is_step_name(step))
        .take(RESIDUE_MAX_STEPS)
        .collect()
}

fn is_step_name(step: &str) -> bool {
    !step.is_empty()
        && step.len() <= RESIDUE_STEP_NAME_MAX_BYTES
        && step
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    /// 与 `plugin_studio::residue_marker` 的标记文件名一致（那边是 `pub(super)`，这里按
    /// 字面值写；文件名改了，这组用例会因读不到标记而失败，提醒两边同步）。
    const MARKER_FILE: &str = "studio-preview-residue.json";

    pub(crate) fn write_marker(user_root: &Path, body: &[u8]) {
        let cache = user_root.join(crate::state::paths::CACHE);
        std::fs::create_dir_all(&cache).expect("cache dir");
        std::fs::write(cache.join(MARKER_FILE), body).expect("marker");
    }

    pub(crate) fn pending_marker() -> Vec<u8> {
        let marker = serde_json::json!({
            "recorded_at_ms": 1_700_000_000_000_i64,
            "failed_steps": ["preview_rows", "preview_anchor"],
        });
        serde_json::to_vec(&marker).expect("marker json")
    }

    fn entry_json(user_root: &Path) -> serde_json::Value {
        let (name, text) = residue_entry(Some(user_root)).expect("entry");
        assert_eq!(name, ENTRY_STUDIO_PREVIEW_RESIDUE);
        serde_json::from_str(&text).expect("entry json")
    }

    #[test]
    fn pending_marker_is_reported_with_its_fields() {
        let root = tempfile::tempdir().expect("root");
        write_marker(root.path(), &pending_marker());
        let json = entry_json(root.path());
        assert_eq!(json["status"], RESIDUE_STATUS_PENDING);
        assert_eq!(json["summary"], RESIDUE_SUMMARY_PENDING);
        assert_eq!(json["recorded_at_ms"], 1_700_000_000_000_i64);
        assert_eq!(
            json["failed_steps"],
            serde_json::json!(["preview_rows", "preview_anchor"])
        );
    }

    #[test]
    fn missing_marker_reports_none() {
        let root = tempfile::tempdir().expect("root");
        let json = entry_json(root.path());
        assert_eq!(json["status"], RESIDUE_STATUS_NONE);
        assert_eq!(json["summary"], RESIDUE_SUMMARY_NONE);
        assert!(json.get("recorded_at_ms").is_none());
        assert_eq!(json["failed_steps"], serde_json::json!([]));
    }

    #[test]
    fn no_user_root_skips_the_entry() {
        assert_eq!(residue_entry(None), None);
    }

    #[test]
    fn unreadable_marker_reports_read_failed() {
        let garbled = tempfile::tempdir().expect("root");
        write_marker(garbled.path(), b"not json");
        let json = entry_json(garbled.path());
        assert_eq!(json["status"], RESIDUE_STATUS_READ_FAILED);
        assert_eq!(json["summary"], RESIDUE_SUMMARY_READ_FAILED);

        // 标记路径被目录占住：读文件报错（非 NotFound），同样记成读取失败。
        let blocked = tempfile::tempdir().expect("root");
        let cache = blocked.path().join(crate::state::paths::CACHE);
        std::fs::create_dir_all(cache.join(MARKER_FILE)).expect("dir at marker path");
        let json = entry_json(blocked.path());
        assert_eq!(json["status"], RESIDUE_STATUS_READ_FAILED);
    }

    #[test]
    fn entry_never_carries_paths_or_foreign_step_text() {
        let root = tempfile::tempdir().expect("root");
        let root_text = root.path().to_string_lossy().into_owned();
        let marker = serde_json::json!({
            "recorded_at_ms": 1_700_000_000_000_i64,
            "failed_steps": ["preview_rows", "C:\\Users\\alice\\x", "/home/alice/.cfg", "a b"],
            "path": root_text,
        });
        write_marker(root.path(), &serde_json::to_vec(&marker).expect("json"));
        let (_, text) = residue_entry(Some(root.path())).expect("entry");
        assert!(!text.contains(&root_text), "{text}");
        assert!(!text.contains(&root_text.replace('\\', "\\\\")), "{text}");
        for leaked in ["alice", "Users", "home", "\"path\""] {
            assert!(!text.contains(leaked), "{leaked} leaked: {text}");
        }
        let json: serde_json::Value = serde_json::from_str(&text).expect("entry json");
        assert_eq!(json["failed_steps"], serde_json::json!(["preview_rows"]));
    }
}
