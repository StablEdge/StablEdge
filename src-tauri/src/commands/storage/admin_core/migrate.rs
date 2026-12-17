//! 知识库 / 插件数据目录迁移的主流程，图形版命令 `storage_migrate` 和终端桥 `storage.locations.migrate*`
//! 共用。调用方负责持有 `account_scope_write_lock` 的读锁并校验过账号作用域令牌。
//!
//! 顺序：校验（目标空、不嵌套）→ 没有对话在跑 → 建目标 →（插件数据）停插件 → 复制并核对 → 写配置 →
//! 内存配置与 `fs_guard`（知识库）→ 推 scope（知识库，后台）→ 发 `settings_changed` →（插件数据）重启插件 →
//! 旧目录收尾（知识库改名成备份，插件数据删掉）。
//!
//! 撤回：写配置之前任何一步失败，删掉本次复制出来的内容（新建的目标整个删、原有的空目录清空），
//! 再把停掉的插件照单重启，然后回原错误；配置、内存和旧目录都没动。写配置之后只剩「重启插件」和
//! 「旧目录收尾」，它们失败不回滚，分别记进结果的 `plugins_not_restarted` / `old_dir_left`。

use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use serde::Serialize;

use crate::commands::error::{CommandResult, SerializableError, SerializableErrorDetails};
use crate::host::context::HostContext;
use crate::settings_core::{notify, SettingsInitiator};
use crate::state::AppState;
use crate::tui_bridge::protocol_settings_write::sections;

use super::super::io::walk_dir_size;
use super::super::thread_running::all_running;
use super::super::types::{storage_err, MigrateResult};
use super::migrate_fs::{self, Target};
use super::migrate_plugins::{self, PluginList};
use super::{codes, old_path, MigrateKind};

/// 同一进程同一时刻只跑一次迁移（图形版和终端可能同时点）。
static MIGRATE_LOCK: LazyLock<tokio::sync::Mutex<()>> =
    LazyLock::new(|| tokio::sync::Mutex::new(()));

/// 旧目录迁移后的去向（线上值）。
pub(crate) const OLD_DIR_BACKUP: &str = "backup";
pub(crate) const OLD_DIR_DELETE: &str = "delete";

/// 迁移预览：只读，什么都不改。`running_thread_ids` 非空时真正执行会被拒（`STORAGE_MIGRATE_BUSY`）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub(crate) struct MigratePlan {
    pub kind: &'static str,
    pub from: String,
    pub to: String,
    /// 新旧路径相同：执行时什么都不做。
    pub unchanged: bool,
    pub source_bytes: u64,
    pub source_files: u64,
    pub running_thread_ids: Vec<String>,
    /// 插件数据迁移要先停、后重启的插件 id。
    pub plugins_to_restart: Vec<String>,
    /// 旧目录的去向：[`OLD_DIR_BACKUP`]（知识库）或 [`OLD_DIR_DELETE`]（插件数据）。
    pub old_dir_after: &'static str,
}

fn old_dir_after(kind: MigrateKind) -> &'static str {
    match kind {
        MigrateKind::KnowledgeBase => OLD_DIR_BACKUP,
        MigrateKind::PluginData => OLD_DIR_DELETE,
    }
}

fn unchanged_result() -> MigrateResult {
    MigrateResult {
        success: true,
        files_moved: 0,
        unchanged: true,
        backup_path: None,
        old_dir_left: None,
        plugins_not_restarted: Vec::new(),
    }
}

/// 有对话在跑时的拒绝（带上这些对话的 id）。
pub(super) fn busy_error(running: Vec<String>) -> SerializableError {
    SerializableError::retryable(
        codes::STORAGE_MIGRATE_BUSY,
        format!("storage_migrate.busy: {} running thread(s)", running.len()),
    )
    .with_details(SerializableErrorDetails {
        running_thread_ids: Some(running),
        ..Default::default()
    })
}

/// 只读预览：校验目标、数源目录、列出在跑的对话和要重启的插件。
pub(crate) async fn plan(
    state: &AppState,
    kind: MigrateKind,
    new_path: &str,
) -> CommandResult<MigratePlan> {
    let old = old_path(state, kind).await;
    let new_dir = PathBuf::from(new_path);
    let mut plan = MigratePlan {
        kind: kind.as_str(),
        from: old.to_string_lossy().into_owned(),
        to: new_dir.to_string_lossy().into_owned(),
        unchanged: old == new_dir,
        source_bytes: 0,
        source_files: 0,
        running_thread_ids: Vec::new(),
        plugins_to_restart: Vec::new(),
        old_dir_after: old_dir_after(kind),
    };
    if plan.unchanged {
        return Ok(plan);
    }
    migrate_fs::check_target(&old, &new_dir, kind)?;
    let walk_root = old.clone();
    let (bytes, files) = tokio::task::spawn_blocking(move || {
        if walk_root.is_dir() {
            walk_dir_size(&walk_root).unwrap_or((0, 0))
        } else {
            (0, 0)
        }
    })
    .await
    .map_err(|e| storage_err("storage_migrate.plan_join", e))?;
    plan.source_bytes = bytes;
    plan.source_files = files;
    plan.running_thread_ids = all_running(state).await;
    if kind == MigrateKind::PluginData {
        plan.plugins_to_restart = migrate_plugins::enabled_plugins(state)?
            .into_iter()
            .map(|(id, _)| id)
            .collect();
    }
    Ok(plan)
}

/// 执行迁移（语义见模块文档）。
pub(crate) async fn apply(
    ctx: &HostContext,
    kind: MigrateKind,
    new_path: &str,
    initiator: SettingsInitiator,
) -> CommandResult<MigrateResult> {
    let Ok(_lock) = MIGRATE_LOCK.try_lock() else {
        return Err(SerializableError::retryable(
            codes::STORAGE_MIGRATE_IN_PROGRESS,
            "storage_migrate.lock: another migration is running",
        ));
    };
    let state = ctx.state();
    let old = old_path(state, kind).await;
    let new_dir = PathBuf::from(new_path);
    if old == new_dir {
        return Ok(unchanged_result());
    }
    migrate_fs::check_target(&old, &new_dir, kind)?;
    let running = all_running(state).await;
    if !running.is_empty() {
        return Err(busy_error(running));
    }

    let target = migrate_fs::prepare_target(&new_dir)?;
    let plugins = stop_plugins(state, kind, &target).await?;
    let moved = match migrate_fs::copy_and_verify(old.clone(), new_dir.clone()).await {
        Ok(moved) => moved,
        Err(error) => return Err(rollback(state, &target, &plugins, error).await),
    };
    if let Err(error) = save_config(state, kind, &new_dir).await {
        return Err(rollback(state, &target, &plugins, error).await);
    }

    if kind == MigrateKind::KnowledgeBase {
        spawn_scope_push(state).await;
    }
    notify::changed(ctx, sections::STORAGE, &[kind.field()], initiator);
    let plugins_not_restarted = migrate_plugins::restart(state, &plugins).await;
    let retired = migrate_fs::retire_old_dir(&old, kind).await;
    Ok(MigrateResult {
        success: true,
        files_moved: moved,
        unchanged: false,
        backup_path: retired
            .backup_path
            .map(|p| p.to_string_lossy().into_owned()),
        old_dir_left: retired.left.map(|p| p.to_string_lossy().into_owned()),
        plugins_not_restarted,
    })
}

/// 插件数据迁移前停插件；停的途中失败就撤回目标并重启已列出的插件。知识库迁移不停插件。
async fn stop_plugins(
    state: &AppState,
    kind: MigrateKind,
    target: &Target,
) -> CommandResult<PluginList> {
    if kind != MigrateKind::PluginData {
        return Ok(Vec::new());
    }
    let stopped = match migrate_plugins::stop_enabled(state).await {
        Ok(stopped) => stopped,
        Err(error) => return Err(rollback(state, target, &[], error).await),
    };
    match stopped.result {
        Ok(()) => Ok(stopped.plugins),
        Err(error) => Err(rollback(state, target, &stopped.plugins, error).await),
    }
}

/// 写配置之前失败的撤回：删本次复制的内容，重启停掉的插件，原错误照回。
async fn rollback(
    state: &AppState,
    target: &Target,
    plugins: &[(String, String)],
    error: SerializableError,
) -> SerializableError {
    let rollback_target = target.clone();
    if let Err(join) =
        tokio::task::spawn_blocking(move || migrate_fs::rollback_target(&rollback_target)).await
    {
        tracing::warn!(%join, "storage_migrate rollback join failed");
    }
    let not_restarted = migrate_plugins::restart(state, plugins).await;
    if !not_restarted.is_empty() {
        tracing::warn!(
            ?not_restarted,
            "storage_migrate rollback could not restart plugins"
        );
    }
    error
}

/// clone → save → 赋值内存 →（知识库）`fs_guard.reconfigure`。save 失败时内存与 `fs_guard` 都没动。
async fn save_config(state: &AppState, kind: MigrateKind, new_dir: &Path) -> CommandResult<()> {
    let user_root = state.user_root();
    let mut config_guard = state.user_config.write().await;
    let mut new_config = (*config_guard).clone();
    match kind {
        MigrateKind::PluginData => new_config.plugin_data_path = Some(new_dir.to_path_buf()),
        MigrateKind::KnowledgeBase => new_config.knowledge_base_path = new_dir.to_path_buf(),
    }
    new_config
        .save(&user_root)
        .map_err(|e| storage_err("storage_migrate.save_config", e))?;
    *config_guard = new_config;
    if kind == MigrateKind::KnowledgeBase {
        state
            .fs_guard
            .write()
            .await
            .reconfigure(&config_guard, &user_root);
    }
    Ok(())
}

/// 知识库路径变了，把新 scope 推给 sidecar（后台做，失败只 warn）。
async fn spawn_scope_push(state: &AppState) {
    let Some(generation) = *state.sidecar_generation.read().await else {
        return;
    };
    let config = state.user_config.clone();
    let user_root = state.user_root();
    let identity = crate::state::ScopeIdentity::from_state(state);
    tokio::spawn(async move {
        if let Err(error) =
            crate::state::push_scope_to_sidecar(generation, &config, &user_root, &identity).await
        {
            tracing::warn!("storage_migrate scope push: {}", error);
        }
    });
}

#[cfg(test)]
#[path = "migrate_tests.rs"]
mod tests;
