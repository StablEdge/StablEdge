//! 目录迁移的返回结构；由 `types.rs` re-export，对外路径仍是 `storage::types::MigrateResult`。

use serde::Serialize;

/// 目录迁移的结果（图形版 `storage_migrate` 与终端 `storage.locations.migrate` 同形）。不带文案：
/// 两端按字段自己拼提示（旧目录留在原处、插件没重启等）。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct MigrateResult {
    pub success: bool,
    pub files_moved: u64,
    /// 新旧路径相同，什么都没做。
    pub unchanged: bool,
    /// 知识库旧目录改名成的备份目录（`<旧目录>.stabledge-bak-<时间>`）；插件数据迁移恒为 `None`。
    pub backup_path: Option<String>,
    /// 没能改名 / 删除、原样留在原处的旧目录（迁移本身已成功，可手动处理）。
    pub old_dir_left: Option<String>,
    /// 插件数据迁移后没能重启的插件 id。
    pub plugins_not_restarted: Vec<String>,
}
