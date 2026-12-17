//! 应用批次：集成分支的改动逐个文件写进执行根目录，写前快照记进主对话的「本对话改动」并登记为一批，
//! 用户可以整批或逐个撤销（[`crate::edit_cache::undo_batch`]）。git 项目（`apply.rs`）与影子仓库
//! （`shadow_flow.rs`）共用。

use std::path::Path;

use crate::edit_cache::{self, EditBatch};

use super::super::{WorktreeError, ERROR_GIT_FAILED};
use super::now_ms;

const BATCH_ID_PREFIX: &str = "apply-";

/// 写一个文件（或删除），前后内容交给改动汇总。
pub(super) async fn write_one(
    user_root: &Path,
    thread_id: &str,
    batch_id: Option<&str>,
    target: &Path,
    content: Option<Vec<u8>>,
) -> Result<(), WorktreeError> {
    let io_error = |e: std::io::Error| {
        WorktreeError::new(
            ERROR_GIT_FAILED,
            format!("写入 {} 失败: {e}", target.display()),
        )
    };
    let before = tokio::fs::read(target).await.unwrap_or_default();
    if let Some(batch_id) = batch_id {
        let (root, thread, batch, path) = (
            user_root.to_path_buf(),
            thread_id.to_string(),
            batch_id.to_string(),
            target.to_path_buf(),
        );
        tokio::task::spawn_blocking(move || {
            edit_cache::snapshot_for_batch(&root, &thread, &batch, &path)
        })
        .await
        .map_err(|e| io_error(std::io::Error::other(e.to_string())))?
        .map_err(io_error)?;
    }
    let after = match content {
        Some(bytes) => {
            if let Some(parent) = target.parent() {
                tokio::fs::create_dir_all(parent).await.map_err(io_error)?;
            }
            tokio::fs::write(target, &bytes).await.map_err(io_error)?;
            bytes
        }
        None => {
            match tokio::fs::remove_file(target).await {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(io_error(e)),
                _ => {}
            }
            Vec::new()
        }
    };
    if batch_id.is_some() {
        if let Err(error) =
            edit_cache::record_write_churn_async(user_root, thread_id, target, before, after).await
        {
            tracing::warn!(%error, "apply churn not recorded");
        }
    }
    Ok(())
}

/// 不提交时的应用批次 id。
pub(super) fn new_batch_id() -> String {
    format!("{BATCH_ID_PREFIX}{}", now_ms())
}

/// 批次登记进「本对话改动」。
pub(super) fn record_batch(user_root: &Path, thread_id: &str, id: &str, label: &str) {
    let batch = EditBatch {
        id: id.to_string(),
        label: label.to_string(),
        created_at_ms: now_ms(),
        paths: Vec::new(),
    };
    if let Err(error) = edit_cache::record_batch(user_root, thread_id, &batch) {
        tracing::warn!(%error, "apply batch not recorded");
    }
}
