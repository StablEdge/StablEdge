//! 写前基线：Agent 经 office-worker 写某个 Office 文件之前，先把原文件存成一份 `pre_write` 版本，
//! 版本列表里能看到并恢复到 Agent 改之前的内容。
//!
//! 只在需要时记：当前对话作用域下这个文件还没有任何版本（第一次写），或当前内容与最近一个
//! 版本的 hash 不同（用户在两次写之间手动改过）。内容相同不重复记；新建文件不记；人工保存
//! 作用域（`office-manual`）不记。

use std::path::Path;

use super::constants::{MANUAL_SAVE_THREAD_ID, PRE_WRITE_ACTION_NAME, VERSION_METADATA_SUBDIR};
use super::listing::read_records;
use super::{
    content_hash, is_office_path, record_version, version_dir_for, OfficeVersionRecord,
    OfficeVersionRecordInput,
};

/// 需要时记一份写前基线。
///
/// - `Ok(Some(_))`：记了基线；
/// - `Ok(None)`：不需要（文件不存在 / 不是 Office 文件 / 人工保存作用域 / 内容与最近版本相同）；
/// - `Err(_)`：需要记但失败了，调用方必须放弃本次写入。
pub fn record_pre_write_baseline(
    user_root: &Path,
    thread_id: &str,
    target: &Path,
    tool_name: &str,
) -> Result<Option<OfficeVersionRecord>, String> {
    if thread_id == MANUAL_SAVE_THREAD_ID || !target.is_file() || !is_office_path(target) {
        return Ok(None);
    }
    let current = content_hash(target).map_err(|e| format!("hash current failed: {e}"))?;
    if latest_hash(user_root, thread_id, target)?.as_deref() == Some(current.as_str()) {
        return Ok(None);
    }
    record_version(
        user_root,
        OfficeVersionRecordInput {
            path: target.to_string_lossy().to_string(),
            thread_id: thread_id.to_string(),
            turn_id: None,
            tool_call_id: None,
            tool_name: tool_name.to_string(),
            action_name: PRE_WRITE_ACTION_NAME.to_string(),
            before_hash: None,
        },
        true,
    )
}

/// 当前对话作用域下这个文件最近一个版本的内容 hash；元数据损坏的条目跳过。
fn latest_hash(user_root: &Path, thread_id: &str, target: &Path) -> Result<Option<String>, String> {
    let metadata_dir = version_dir_for(user_root, thread_id, target).join(VERSION_METADATA_SUBDIR);
    let records = read_records(&metadata_dir, false)?;
    // 版本号单调递增（见 `next_version_id`），比 `created_at_ms` 更能区分同一毫秒内的先后。
    Ok(records
        .into_iter()
        .max_by_key(|record| {
            record
                .version_id
                .parse::<i64>()
                .unwrap_or(record.created_at_ms)
        })
        .map(|record| record.after_hash))
}
