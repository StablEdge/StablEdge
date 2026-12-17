//! 知识库路径的账号归属规则：默认路径、旧整机共享默认路径的映射与拒绝、知识库页一次性说明的判断。
//!
//! 路径比较与旧共享目录探测在 `storage::paths_ext`；这里只把它们接到 `UserConfig` 上。

use super::UserConfig;
use std::path::{Path, PathBuf};

impl UserConfig {
    /// 当前账号的默认知识库 `<user_root>/KnowledgeBase`（见 `storage::paths_ext`）。
    pub fn default_kb_path(user_root: &Path) -> PathBuf {
        crate::storage::paths_ext::default_kb_path(user_root)
    }

    /// 持久化值是旧整机共享默认路径 `~/StablEdge/KnowledgeBase` 时，改用当前账号的默认路径。
    ///
    /// 0.4.5 起任何账号都不再默认读旧共享目录；用户自选的其他路径原样保留。只改内存值，
    /// 下次 `save` 时自然写回（加载路径保持无副作用）。返回是否改动。
    pub fn remap_legacy_shared_kb_path(&mut self, user_root: &Path) -> bool {
        if !crate::storage::paths_ext::is_current_legacy_shared_kb_path(&self.knowledge_base_path) {
            return false;
        }
        let account_default = Self::default_kb_path(user_root);
        tracing::debug!(
            account_default = %account_default.display(),
            "knowledge_base_path pointed at the retired shared default; using the account default"
        );
        self.knowledge_base_path = account_default;
        true
    }

    /// 知识库路径是否就是当前账号的默认路径（规范化比较）。
    pub fn uses_account_default_kb(&self, user_root: &Path) -> bool {
        crate::storage::paths_ext::paths_equivalent(
            &self.knowledge_base_path,
            &Self::default_kb_path(user_root),
        )
    }

    /// 知识库页一次性说明的宿主判断：本账号正用按账号默认路径，且 `legacy_dir`（旧整机共享
    /// 目录）存在且非空。只看有没有条目，不读文件内容、不列文件名；外置路径直接短路。
    pub fn should_notice_legacy_shared_kb(&self, user_root: &Path, legacy_dir: &Path) -> bool {
        self.uses_account_default_kb(user_root)
            && crate::storage::paths_ext::legacy_shared_kb_present_at(legacy_dir)
    }
}

/// 知识库目标是旧整机共享目录时的拒绝原因；IPC 层原样透给用户。
pub const LEGACY_SHARED_KB_TARGET_REJECTED: &str =
    "该目录是 0.4.5 之前所有账号共用的知识库目录，为保护账号隔离已停用，请另选一个目录";

/// 设置保存与知识库迁移的共同前置：目标不得是旧整机共享目录（见 `storage::paths_ext`）。
/// 否则保存后下次加载会被映射回账号默认路径，迁移还会删掉原账号目录里的数据。
pub fn reject_legacy_shared_kb_target(path: &Path) -> Result<(), &'static str> {
    if crate::storage::paths_ext::is_current_legacy_shared_kb_path(path) {
        return Err(LEGACY_SHARED_KB_TARGET_REJECTED);
    }
    Ok(())
}
