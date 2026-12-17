//! 待执行的内嵌浏览器 profile 迁移标记（`<config_dir>/browser-profile-migration-v1.json`）。
//!
//! 图形版选「复制到当前账号」时写下标记，下次启动由 `browser_profile::apply_pending_profile_migration`
//! 执行。标记放在 `config_dir` 下、两种宿主共用，所以重置当前账号时不论哪种宿主都要撤掉指向本账号的
//! 标记（`storage_reset_core`），免得下次图形版启动又把旧 profile 复制进刚清空的账号目录。
//! 从 `browser_profile.rs`（只在图形版编译）原样移出。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const PENDING_FILE: &str = "browser-profile-migration-v1.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PendingMigration {
    pub(crate) schema_version: u32,
    pub(crate) source: PathBuf,
    pub(crate) target: PathBuf,
}

pub(crate) fn pending_path(config_dir: &Path) -> PathBuf {
    config_dir.join(PENDING_FILE)
}

/// 标记指向 `user_root` 这个账号时删掉它；没有标记或指向别的账号时什么都不做。
pub(crate) fn cancel_pending_profile_migration(
    config_dir: &Path,
    user_root: &Path,
) -> Result<(), String> {
    let marker = pending_path(config_dir);
    if !marker.is_file() {
        return Ok(());
    }
    let raw = std::fs::read(&marker).map_err(|error| format!("read migration marker: {error}"))?;
    let pending: PendingMigration = serde_json::from_slice(&raw)
        .map_err(|error| format!("decode migration marker: {error}"))?;
    let pending_user_root = pending.target.parent().and_then(Path::parent);
    if pending_user_root == Some(user_root) {
        std::fs::remove_file(marker)
            .map_err(|error| format!("cancel pending browser profile migration: {error}"))?;
    }
    Ok(())
}
