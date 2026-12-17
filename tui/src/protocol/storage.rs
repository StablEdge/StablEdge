//! 存储与更新说明（`/storage`、`/changelog`，支9b）的线上常量：字面值逐字照抄宿主
//! `tui_bridge/protocol_storage.rs`，`storage/storage_tests.rs` 钉住。能力串在 [`super::host_info`]
//! （[`super::host_info::STORAGE_USAGE`] 等），宿主必须明确列出才算有。

/// 方法名。
pub mod methods {
    /// `{}` → 存储概览（`total_bytes`、各分项 `*_bytes`、`skipped_entries`、各目录路径）+
    /// `output_retention_days`、`ai_runtime_budget_bytes`、`limits`。
    pub const STORAGE_USAGE: &str = "storage.usage";
    /// `{}` → `{user_root, conversations_dir, knowledge_base_path, plugin_data_path, plugin_data_default}`。
    pub const STORAGE_LOCATIONS_GET: &str = "storage.locations.get";
    /// `{kind, path}` → `{preview_id, plan, confirm_text?}`；什么都不写。
    pub const STORAGE_LOCATIONS_MIGRATE_PREVIEW: &str = "storage.locations.migrate.preview";
    /// `{preview_id, confirm, confirm_text?}` → `{success, files_moved, unchanged, backup_path, old_dir_left,
    /// plugins_not_restarted}`。
    pub const STORAGE_LOCATIONS_MIGRATE: &str = "storage.locations.migrate";
    /// `{kinds?}` → `{outputs?, shadow_orphans?}`；只数不删。
    pub const STORAGE_CLEANUP_PREVIEW: &str = "storage.cleanup.preview";
    /// `{kind, confirm, confirm_text}`：`outputs` 回 `{deleted_dirs, deleted_files, cutoff_date, failed_dirs}`，
    /// `shadow_orphans` 回 `{removed, freed_bytes, failed}`。
    pub const STORAGE_CLEANUP_RUN: &str = "storage.cleanup.run";
    /// `{output_retention_days?, ai_runtime_budget_bytes?}` → 两项保存后的值。
    pub const STORAGE_BUDGET_SET: &str = "storage.budget.set";
    /// `{}` → `{current, items: [{version, updated_at}]}`（从新到旧）。
    pub const CHANGELOG_LIST: &str = "changelog.list";
    /// `{version?}` → `{version, updated_at, body}`；不给版本取最新一条。
    pub const CHANGELOG_GET: &str = "changelog.get";
}

/// 参数与字段名。
pub mod params {
    pub const KIND: &str = "kind";
    pub const KINDS: &str = "kinds";
    pub const PATH: &str = "path";
    pub const PREVIEW_ID: &str = "preview_id";
    pub const CONFIRM: &str = "confirm";
    pub const CONFIRM_TEXT: &str = "confirm_text";
    pub const VERSION: &str = "version";
    pub const OUTPUT_RETENTION_DAYS: &str = "output_retention_days";
    pub const AI_RUNTIME_BUDGET_BYTES: &str = "ai_runtime_budget_bytes";
}

/// 迁移的 `kind` 取值。
pub mod migrate_kinds {
    pub const KNOWLEDGE_BASE: &str = "knowledge_base";
    pub const PLUGIN_DATA: &str = "plugin_data";
}

/// 迁移预览里 `plan.old_dir_after` 的取值。
pub mod old_dir_after {
    /// 知识库旧目录改名留作备份。
    pub const BACKUP: &str = "backup";
    /// 插件数据旧目录删除。
    pub const DELETE: &str = "delete";
}

/// 清理的 `kind` 取值（也是 `manage_changed {kind: "storage"}` 的 `id`）。
pub mod cleanup_kinds {
    pub const OUTPUTS: &str = "outputs";
    pub const SHADOW_ORPHANS: &str = "shadow_orphans";
}

/// 客户端要分支处理的码（确认码不用分支：本端总是先预览、再带 `confirm: true` 发）。
pub mod codes {
    /// 迁移预览过期、找不到，或预览后数据位置变了：丢掉待确认的预览，重新预览。
    pub const MANAGE_STALE: &str = "TUI_BRIDGE_MANAGE_STALE";
}
