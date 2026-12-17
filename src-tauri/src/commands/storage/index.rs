//! `conversations/index.json` 的读 / 写 / 自愈扫描。
//!
//! - [`read_index`]：优先读 `index.json`；缺失/空时退回老版 `threads.json`，
//!   再不行扫描子目录与 flat `{id}.json` 自愈。
//! - [`write_index`]：把 `Vec<ThreadInfo>` 序列化为 `pretty` JSON 落到
//!   `index.json`；调用方负责持锁串行化。
//! - [`rebuild_index`]：当 `index.json` / `threads.json` 都不可用时扫描
//!   `conversations/` 目录还原条目；产出非空时顺带回写 `index.json`。
//!
//! 持久化形状（`index.json` 字段顺序、`pretty` 格式、对老版 `threads.json`
//! 的兼容） 与 P7-4 之前完全一致；调用方位于 [`super::admin`] 与
//! [`super::conversations`]，两者都通过 `AppState::conversations_index_lock`
//! 串行化所有 mutating 段。

use std::path::{Path, PathBuf};

use super::types::{ThreadInfo, ThreadInfoStored};

pub(super) fn index_json_path(dir: &Path) -> PathBuf {
    dir.join("index.json")
}

pub(super) fn read_index(dir: &Path) -> Vec<ThreadInfo> {
    let path = index_json_path(dir);
    if path.exists() {
        let raw = std::fs::read_to_string(&path).unwrap_or_default();
        let stored: Vec<ThreadInfoStored> = serde_json::from_str(&raw).unwrap_or_default();
        if !stored.is_empty() {
            return stored.into_iter().map(ThreadInfo::from).collect();
        }
    }
    // Fallback: try old threads.json
    let old_path = dir.join("threads.json");
    if old_path.exists() {
        let raw = std::fs::read_to_string(&old_path).unwrap_or_default();
        let stored: Vec<ThreadInfoStored> = serde_json::from_str(&raw).unwrap_or_default();
        if !stored.is_empty() {
            let threads: Vec<ThreadInfo> = stored.into_iter().map(ThreadInfo::from).collect();
            let _ = write_index(dir, &threads);
            return threads;
        }
    }
    // Scan for conversation directories
    rebuild_index(dir)
}

pub(super) fn rebuild_index(dir: &Path) -> Vec<ThreadInfo> {
    let entries: Vec<_> = match std::fs::read_dir(dir) {
        Ok(rd) => rd.filter_map(|e| e.ok()).collect(),
        Err(_) => return vec![],
    };

    let mut threads = Vec::new();
    for entry in &entries {
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        if !meta.is_dir() {
            continue;
        }

        let id = entry.file_name().to_string_lossy().to_string();
        if id.starts_with('.') {
            continue;
        }

        // Check for meta.json (new container) or fall back to segments/old json
        let thread_dir = entry.path();
        let meta_path = thread_dir.join("meta.json");
        let segments_path = thread_dir.join("segments.json");

        if meta_path.exists() {
            if let Ok(raw) = std::fs::read_to_string(&meta_path) {
                if let Ok(t) = serde_json::from_str::<ThreadInfoStored>(&raw) {
                    threads.push(ThreadInfo::from(t));
                    continue;
                }
            }
        }

        if segments_path.exists() {
            let raw = std::fs::read_to_string(&segments_path).unwrap_or_default();
            let segments: Vec<serde_json::Value> = serde_json::from_str(&raw).unwrap_or_default();
            let msg_count = segments.len() as i64;
            let first_ts = segments
                .iter()
                .filter_map(|s| s.get("createdAt").and_then(|v| v.as_i64()))
                .min()
                .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
            let title = segments
                .iter()
                .find(|s| s.get("role").and_then(|v| v.as_str()) == Some("user"))
                .and_then(|s| s.get("content").and_then(|v| v.as_str()))
                .map(|c| {
                    let trimmed: String = c.chars().take(30).collect();
                    if c.chars().count() > 30 {
                        format!("{}…", trimmed)
                    } else {
                        trimmed
                    }
                })
                .unwrap_or_else(|| "恢复的对话".to_string());
            threads.push(ThreadInfo {
                id,
                title,
                created_at: first_ts,
                updated_at: first_ts,
                is_pinned: false,
                msg_count,
                token_count: 0,
                summary: None,
                workspace_uuid: None,
                cache_epoch: 1,
                history_trim_fingerprint: String::new(),
                structure_fingerprint: String::new(),
                scope_fingerprint: String::new(),
                model_config_fingerprint: String::new(),
                cache_boundary_pending: None,
                usage_segment_id: None,
                mode_signature: None,
                forked_from: None,
                archived_at: None,
            });
        }
    }

    // Also check for old-style flat {thread_id}.json files
    for entry in &entries {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.ends_with(".json") {
            continue;
        }
        if name == "index.json" || name == "threads.json" || name == "temp_files.json" {
            continue;
        }
        if name.ends_with("_outputs.json") || name.ends_with(".json.bak") {
            continue;
        }

        let thread_id = name.trim_end_matches(".json").to_string();
        if threads.iter().any(|t| t.id == thread_id) {
            continue;
        }

        let raw = std::fs::read_to_string(entry.path()).unwrap_or_default();
        let segments: Vec<serde_json::Value> = serde_json::from_str(&raw).unwrap_or_default();
        if segments.is_empty() {
            continue;
        }

        let first_ts = segments
            .iter()
            .filter_map(|s| s.get("createdAt").and_then(|v| v.as_i64()))
            .min()
            .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
        let title = segments
            .iter()
            .find(|s| s.get("role").and_then(|v| v.as_str()) == Some("user"))
            .and_then(|s| s.get("content").and_then(|v| v.as_str()))
            .map(|c| {
                let trimmed: String = c.chars().take(30).collect();
                if c.chars().count() > 30 {
                    format!("{}…", trimmed)
                } else {
                    trimmed
                }
            })
            .unwrap_or_else(|| "恢复的对话".to_string());

        threads.push(ThreadInfo {
            id: thread_id,
            title,
            created_at: first_ts,
            updated_at: first_ts,
            is_pinned: false,
            msg_count: segments.len() as i64,
            token_count: 0,
            summary: None,
            workspace_uuid: None,
            cache_epoch: 1,
            history_trim_fingerprint: String::new(),
            structure_fingerprint: String::new(),
            scope_fingerprint: String::new(),
            model_config_fingerprint: String::new(),
            cache_boundary_pending: None,
            usage_segment_id: None,
            mode_signature: None,
            forked_from: None,
            archived_at: None,
        });
    }

    if !threads.is_empty() {
        tracing::info!("Rebuilt index.json from {} conversations", threads.len());
        let _ = write_index(dir, &threads);
    }
    threads
}

pub(super) fn write_index(dir: &Path, threads: &[ThreadInfo]) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("创建目录失败: {}", e))?;
    let json =
        serde_json::to_string_pretty(threads).map_err(|e| format!("Serialize error: {}", e))?;
    std::fs::write(index_json_path(dir), json).map_err(|e| format!("写入 index.json 失败: {}", e))
}
