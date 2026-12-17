//! 版本恢复：覆盖当前文件前，先把当前内容存成一份 `pre_restore` 版本，恢复可以撤回。

use std::path::{Path, PathBuf};

use super::constants::{
    DEFAULT_MAX_OFFICE_VERSIONS, OFFICE_VERSION_TOOL_NAME, PRE_RESTORE_ACTION_NAME,
    SNAPSHOT_FILE_EXT, VERSION_SNAPSHOTS_SUBDIR,
};
use super::{
    content_hash, prune_versions, record_version, version_dir_for, OfficeVersionRecordInput,
    OfficeVersionRestoreResponse,
};

pub fn restore_version(
    user_root: &Path,
    thread_id: &str,
    path: &str,
    version_id: &str,
) -> Result<OfficeVersionRestoreResponse, String> {
    let target = PathBuf::from(path);
    let dir = version_dir_for(user_root, thread_id, &target);
    let snapshot = dir
        .join(VERSION_SNAPSHOTS_SUBDIR)
        .join(format!("{version_id}.{SNAPSHOT_FILE_EXT}"));
    if !snapshot.exists() {
        return Ok(OfficeVersionRestoreResponse {
            restored: false,
            pre_restore_version_id: None,
        });
    }
    // 快照失败就不覆盖：宁可恢复不了，也不能把当前内容丢掉。
    let pre_restore_version_id = snapshot_before_restore(user_root, thread_id, path, &snapshot)?;
    std::fs::copy(&snapshot, &target).map_err(|e| format!("restore copy failed: {e}"))?;
    // 先恢复再裁剪：裁剪放在前面可能把正要恢复的最旧快照删掉。
    prune_versions(&dir, DEFAULT_MAX_OFFICE_VERSIONS);
    Ok(OfficeVersionRestoreResponse {
        restored: true,
        pre_restore_version_id,
    })
}

/// 当前文件存在且和目标快照不同时记一份 `pre_restore`；内容相同（重复恢复）不重复记。
fn snapshot_before_restore(
    user_root: &Path,
    thread_id: &str,
    path: &str,
    snapshot: &Path,
) -> Result<Option<String>, String> {
    let target = Path::new(path);
    if !target.is_file() {
        return Ok(None);
    }
    let current = content_hash(target).map_err(|e| format!("hash current failed: {e}"))?;
    let restoring = content_hash(snapshot).map_err(|e| format!("hash snapshot failed: {e}"))?;
    if current == restoring {
        return Ok(None);
    }
    let record = record_version(
        user_root,
        OfficeVersionRecordInput {
            path: path.to_string(),
            thread_id: thread_id.to_string(),
            turn_id: None,
            tool_call_id: None,
            tool_name: OFFICE_VERSION_TOOL_NAME.to_string(),
            action_name: PRE_RESTORE_ACTION_NAME.to_string(),
            before_hash: None,
        },
        false,
    )
    .map_err(|e| format!("pre-restore snapshot failed: {e}"))?;
    Ok(record.map(|record| record.version_id))
}
