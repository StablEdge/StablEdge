//! 存储面的宿主主体（方案 C 支 9b：N13 存储占用、N14 数据位置），图形版 `storage_*` 命令和终端桥
//! `storage.*` 共用。不在 `gui` 门控里：纯终端宿主 `stabledge-host` 也要编。
//!
//! - [`overview()`]：`user_root` 总量 + 分项 + 对话数（统计口径见 `overview.rs`）。
//! - [`locations()`]：知识库、插件数据、对话目录等现在在哪。
//! - [`migrate`]：知识库 / 插件数据目录迁移（预览 [`migrate::plan`]、执行 [`migrate::apply`]），
//!   文件系统部分在 [`migrate_fs`]，停起插件在 [`migrate_plugins`]。
//! - [`codes`]：迁移的细分错误码（`docs/error-codes.md` §91.2）。

pub(crate) mod codes;
pub(crate) mod migrate;
mod migrate_fs;
mod migrate_plugins;
mod overview;
mod overview_walk;

use std::path::PathBuf;

use serde::Serialize;

use crate::commands::error::{CommandResult, SerializableError};
use crate::settings_core::user_config::fields;
use crate::state::AppState;

use super::thread_db;
use super::types::StorageOverview;

/// `settings_changed.fields` 里插件数据目录的字段名（= `UserConfig` 字段名；`settings_core` 的补丁不含它）。
pub(crate) const PLUGIN_DATA_PATH_FIELD: &str = "plugin_data_path";

/// 迁移哪个目录。线上值同图形版 `storage_migrate` 的 `storage_type`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum MigrateKind {
    KnowledgeBase,
    PluginData,
}

impl MigrateKind {
    pub(crate) const KNOWLEDGE_BASE: &'static str = "knowledge_base";
    pub(crate) const PLUGIN_DATA: &'static str = "plugin_data";

    /// 认不出的种类回 `STORAGE_MIGRATE_KIND_UNSUPPORTED`。
    pub(crate) fn parse(raw: &str) -> CommandResult<Self> {
        match raw {
            Self::KNOWLEDGE_BASE => Ok(Self::KnowledgeBase),
            Self::PLUGIN_DATA => Ok(Self::PluginData),
            other => Err(SerializableError::new(
                codes::STORAGE_MIGRATE_KIND_UNSUPPORTED,
                format!("storage_migrate.kind: unsupported {other:?}"),
            )),
        }
    }

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::KnowledgeBase => Self::KNOWLEDGE_BASE,
            Self::PluginData => Self::PLUGIN_DATA,
        }
    }

    /// 迁移成功后 `settings_changed` 里报的字段名。
    pub(crate) const fn field(self) -> &'static str {
        match self {
            Self::KnowledgeBase => fields::KNOWLEDGE_BASE_PATH,
            Self::PluginData => PLUGIN_DATA_PATH_FIELD,
        }
    }
}

/// 插件数据目录：没配过就是 `user_root/plugindata`。
fn plugin_data_dir(state: &AppState, configured: Option<&PathBuf>) -> PathBuf {
    configured
        .cloned()
        .unwrap_or_else(|| state.user_root().join(crate::state::paths::PLUGINDATA))
}

/// 迁移前的目录（读当前内存配置）。
pub(super) async fn old_path(state: &AppState, kind: MigrateKind) -> PathBuf {
    let config = state.user_config.read().await;
    match kind {
        MigrateKind::KnowledgeBase => config.knowledge_base_path.clone(),
        MigrateKind::PluginData => plugin_data_dir(state, config.plugin_data_path.as_ref()),
    }
}

/// 数据现在在哪（终端 `storage.locations.get`）。
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Locations {
    pub user_root: String,
    pub conversations_dir: String,
    pub knowledge_base_path: String,
    pub plugin_data_path: String,
    /// 插件数据目录没单独配过（用的是 `user_root/plugindata`）。
    pub plugin_data_default: bool,
}

pub(crate) async fn locations(state: &AppState) -> Locations {
    let config = state.user_config.read().await;
    Locations {
        user_root: state.user_root().to_string_lossy().into_owned(),
        conversations_dir: state.conversations_dir().to_string_lossy().into_owned(),
        knowledge_base_path: config.knowledge_base_path.to_string_lossy().into_owned(),
        plugin_data_path: plugin_data_dir(state, config.plugin_data_path.as_ref())
            .to_string_lossy()
            .into_owned(),
        plugin_data_default: config.plugin_data_path.is_none(),
    }
}

/// 对话数；库打不开或导入旧数据失败时记 warn 并回 0（概览不因此失败）。
fn conversations_count(state: &AppState) -> u64 {
    let user_root = state.user_root();
    let counted = crate::storage::db::open_user_db(&user_root).and_then(|conn| {
        let conversations_dir = state.conversations_dir();
        crate::storage::legacy_once::run("conversations", &conversations_dir, || {
            thread_db::ensure_legacy_imported(&conn, &conversations_dir)?;
            crate::recall::conversation::mark_index_incomplete(&user_root);
            Ok::<(), rusqlite::Error>(())
        })?;
        thread_db::list_threads(&conn).map(|threads| threads.len() as u64)
    });
    counted.unwrap_or_else(|e| {
        tracing::warn!("storage_overview.conversations_count: {}", e);
        0
    })
}

/// `user_root` 整体 size + 分项 size + 对话数。只遍历一次 `user_root`，单个条目读不了只跳过并计入
/// `skipped_entries`；遍历放在一个 `spawn_blocking` 里，join 失败才整体降级为 0。
pub(crate) async fn overview(state: &AppState) -> StorageOverview {
    let user_root = state.user_root();
    let (kb_path, plugin_data_path) = {
        let cfg = state.user_config.read().await;
        (
            cfg.knowledge_base_path.clone(),
            plugin_data_dir(state, cfg.plugin_data_path.as_ref()),
        )
    };
    let input = overview::OverviewPaths {
        user_root: user_root.clone(),
        plugin_data: plugin_data_path.clone(),
        knowledge_base: kb_path.clone(),
    };
    let sizes = match tokio::task::spawn_blocking(move || overview::compute(&input)).await {
        Ok(sizes) => sizes,
        Err(e) => {
            tracing::warn!("storage_overview.join: {}", e);
            overview::Breakdown::default()
        }
    };
    if sizes.skipped > 0 {
        tracing::warn!(
            skipped = sizes.skipped,
            "storage_overview skipped unreadable entries"
        );
    }
    StorageOverview {
        conversations_count: conversations_count(state),
        total_bytes: sizes.total,
        file_count: sizes.files,
        conversations_dir: state.conversations_dir().to_string_lossy().to_string(),
        user_root: user_root.to_string_lossy().to_string(),
        conversations_bytes: sizes.conversations,
        worktrees_bytes: sizes.worktrees,
        worktrees_git_bytes: sizes.worktrees_git,
        database_bytes: sizes.databases,
        cache_bytes: sizes.cache,
        plugin_bytes: sizes.plugins,
        plugin_data_path: plugin_data_path.to_string_lossy().to_string(),
        ai_runtime_bytes: sizes.ai_runtime,
        other_bytes: sizes.other,
        skipped_entries: sizes.skipped,
        knowledge_base_bytes: sizes.knowledge_base,
        knowledge_base_path: kb_path.to_string_lossy().to_string(),
    }
}
