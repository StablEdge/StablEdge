//! 会话分叉：`thread_fork`。
//!
//! 把父对话截至某个已完成 assistant 回合的全部 segment（含压缩标记）复制成一条新对话，
//! 新对话从同一段历史继续，互不影响。复制的是父对话持久化的原样 segment：正文、
//! `modelContent`、压缩摘要逐字节不变，只改写归属字段（`threadId`、segment id）与指向
//! 父对话 `in/` 的图片附件路径——这样新对话重建出的历史前缀与父对话一致。
//!
//! 不复制：子代理实例、终端、浏览器作用域、插件绑定、待审批、渠道绑定、`out/` 产出。
//! 拒绝：渠道对话、隐藏（子代理）对话、任务构建对话。

use std::path::Path;

use serde_json::Value;

use crate::commands::file_manager::manifest::thread_in_dir;
use crate::ipc::constants::events;

use super::io::copy_dir_recursive;
use super::thread_db;
use super::types::{default_cache_epoch, ThreadInfo};

// Tauri command 只在 GUI 宿主编译；分叉主体（[`fork_thread`]）、缓存亲和键等常驻。
#[cfg(feature = "gui")]
mod command;
mod fork;
#[cfg(feature = "gui")]
pub use command::*;
pub(crate) use fork::fork_thread;

pub(super) const CHANNEL_THREAD_PREFIX: &str = "channel-";
pub(super) const TASK_BUILDER_MODE_SIGNATURE: &str = "agent:task_builder";

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadForkRequest {
    pub parent_thread_id: String,
    pub new_thread_id: String,
    /// 分叉点：父对话中一个 assistant 回合的 `turnId`；该回合及之前的内容被复制。
    pub anchor_turn_id: String,
    pub title: String,
    /// 新对话在独立 git 工作树里继续（只支持绑定单个本地 git 项目的对话）。
    #[serde(default)]
    pub worktree: bool,
}

/// 按分叉点截取并改写后的 segment 列表。
#[derive(Debug)]
pub(super) struct ForkedSegments {
    pub data: String,
    pub msg_count: i64,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum ForkError {
    Parse(String),
    AnchorNotFound,
}

impl std::fmt::Display for ForkError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Parse(e) => write!(f, "parent segments unreadable: {e}"),
            Self::AnchorNotFound => f.write_str("anchor turn not found in parent thread"),
        }
    }
}

pub(super) fn seq_no(segment: &Value) -> i64 {
    segment.get("seqNo").and_then(Value::as_i64).unwrap_or(0)
}

/// 父对话 `in/` 下的路径换成子对话 `in/` 下的同名文件；其他路径原样返回。
fn rebase_in_path(path: &str, parent_id: &str, child_id: &str) -> Option<String> {
    ['\\', '/'].into_iter().find_map(|sep| {
        let from = format!("{sep}{parent_id}{sep}in{sep}");
        path.contains(&from)
            .then(|| path.replacen(&from, &format!("{sep}{child_id}{sep}in{sep}"), 1))
    })
}

fn rebase_image_attachments(metadata: &mut Value, parent_id: &str, child_id: &str) {
    for key in ["imageAttachments", "image_attachments"] {
        let Some(items) = metadata.get_mut(key).and_then(Value::as_array_mut) else {
            continue;
        };
        for item in items {
            let Some(path) = item.get_mut("path") else {
                continue;
            };
            if let Some(rebased) = path
                .as_str()
                .and_then(|p| rebase_in_path(p, parent_id, child_id))
            {
                *path = Value::String(rebased);
            }
        }
    }
}

pub(super) fn fork_segments(
    raw: &str,
    parent_id: &str,
    child_id: &str,
    anchor_turn_id: &str,
) -> Result<ForkedSegments, ForkError> {
    let mut segments: Vec<Value> =
        serde_json::from_str(raw).map_err(|e| ForkError::Parse(e.to_string()))?;
    segments.sort_by_key(seq_no);
    let cutoff = segments
        .iter()
        .filter(|s| {
            s.get("turnId").and_then(Value::as_str) == Some(anchor_turn_id)
                && s.get("role").and_then(Value::as_str) == Some("assistant")
        })
        .map(seq_no)
        .max()
        .ok_or(ForkError::AnchorNotFound)?;

    let id_prefix = format!("seg-{parent_id}-");
    let mut kept = Vec::new();
    for mut segment in segments.into_iter().filter(|s| seq_no(s) <= cutoff) {
        let Some(obj) = segment.as_object_mut() else {
            continue;
        };
        obj.insert("threadId".into(), Value::String(child_id.to_owned()));
        if let Some(rest) = obj
            .get("id")
            .and_then(Value::as_str)
            .and_then(|id| id.strip_prefix(&id_prefix))
        {
            let id = format!("seg-{child_id}-{rest}");
            obj.insert("id".into(), Value::String(id));
        }
        if let Some(metadata) = obj.get_mut("metadata") {
            rebase_image_attachments(metadata, parent_id, child_id);
        }
        kept.push(segment);
    }
    let msg_count = kept
        .iter()
        .filter(|s| {
            s.get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| !id.is_empty())
        })
        .count() as i64;
    let data = serde_json::to_string(&kept).map_err(|e| ForkError::Parse(e.to_string()))?;
    Ok(ForkedSegments { data, msg_count })
}

/// 复制父对话的输入附件目录；manifest 里的路径一并改指子对话。
pub(super) fn copy_input_attachments(
    conversations_dir: &Path,
    parent_id: &str,
    child_id: &str,
) -> std::io::Result<()> {
    let src = thread_in_dir(conversations_dir, parent_id);
    if !src.is_dir() {
        return Ok(());
    }
    let dst = thread_in_dir(conversations_dir, child_id);
    copy_dir_recursive(&src, &dst)?;
    let manifest = dst.join("manifest.json");
    if let Ok(raw) = std::fs::read_to_string(&manifest) {
        let mut rewritten = raw;
        for sep in ["\\\\", "/"] {
            rewritten = rewritten.replace(
                &format!("{sep}{parent_id}{sep}in{sep}"),
                &format!("{sep}{child_id}{sep}in{sep}"),
            );
        }
        std::fs::write(&manifest, rewritten)?;
    }
    Ok(())
}

pub(super) fn is_hidden(conn: &rusqlite::Connection, id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COALESCE(is_hidden, 0) FROM thread WHERE id = ?1",
        [id],
        |row| row.get::<_, i64>(0),
    )
    .map(|v| v != 0)
}

pub(super) fn notify_forked(thread: &ThreadInfo) {
    let parent = thread
        .forked_from
        .as_ref()
        .map_or("", |origin| origin.thread_id.as_str());
    let _ = crate::host::emit(
        events::THREAD_FORKED,
        serde_json::json!({"thread_id": thread.id, "parent_thread_id": parent}),
    );
}

/// 分叉对话请求 provider 缓存时借用的父对话身份 `(parent_thread_id, parent_cache_epoch)`。
///
/// 只在子对话仍处于继承来的 epoch 1 时生效：一旦子对话压缩或推进 epoch，
/// 它的前缀已不再是父对话的前缀，借用父对话的亲和键没有意义。
pub(crate) fn fork_cache_affinity(
    conn: &rusqlite::Connection,
    thread_id: &str,
    request_cache_epoch: u64,
) -> rusqlite::Result<Option<(String, u64)>> {
    if request_cache_epoch > default_cache_epoch() {
        return Ok(None);
    }
    let Some(thread) = thread_db::get_thread(conn, thread_id)? else {
        return Ok(None);
    };
    if thread.cache_epoch > default_cache_epoch() {
        return Ok(None);
    }
    // 没有分叉点的来源（不带记忆的子执行线转成的对话）不含父对话前缀，借父对话的键只会白白错过。
    Ok(thread
        .forked_from
        .filter(|origin| !origin.anchor_turn_id.is_empty())
        .map(|origin| {
            (
                origin.thread_id,
                origin.cache_epoch.max(default_cache_epoch()),
            )
        }))
}

#[cfg(test)]
#[path = "thread_fork_tests.rs"]
mod tests;
