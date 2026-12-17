//! `storage_*` 域命令实现：用户配置 + 存储面占用 + 知识库迁移。
//!
//! 4 条 IPC（保留原对外路径；业务主体在不门控的 [`admin_core`] 与 `settings_core`）：
//!
//! - [`storage_user_config_get`] / [`storage_user_config_save`]：
//!   `UserConfig` 读写；保存只做锁与 scope 校验，主体在 `settings_core::user_config::apply_patch`。
//! - [`storage_directory_size`]：任意路径递归 size（跳过 node_modules / target / .git），
//!   路径不存在返回 `{0, 0}`（保留原 wire 语义）。
//! - [`storage_overview`]：`user_root` 总体 size + 分项 + 对话数，主体在 [`admin_core::overview()`]；
//!   单个条目读不了只跳过计数，不抛 `Err`。
//! - [`storage_migrate`]：知识库 / 插件数据目录迁移，主体在 [`admin_core::migrate`]（预览、撤回、
//!   细分错误码 `STORAGE_MIGRATE_*`），所有阻塞 I/O 都在 `spawn_blocking` 里。
//!
//! 错误：兜底走 [`super::types::storage_err`] → `STORAGE_OP_FAILED`；迁移的细分码见
//! [`admin_core::codes`]，与 `src/platform/errorCodes.ts` 同名常量保持一致。

use crate::commands::error::CommandResult;
use crate::settings_core::user_config::apply_patch;
use crate::settings_core::SettingsInitiator;
use crate::state::{AccountScopeToken, AppState};
use std::path::PathBuf;
use tauri::State;

use super::admin_core::{self, MigrateKind};
use super::io::{walk_dir_size_budgeted, WalkBudget, PROJECT_ROOT_EXCLUSIONS};

mod config_wire;

use super::types::{
    storage_err, DirectorySizeInfo, MigrateResult, SaveConfigRequest, StorageOverview,
    UserConfigResponse,
};

/// 进程级 `HostContext` 还没装好时的步骤名（setup 之后才会有命令进来，正常走不到）。
const HOST_STEP: &str = "host";
/// 迁移命令名：作用域校验的操作名与错误前缀。
const MIGRATE_OP: &str = "storage_migrate";

/// 读取 `UserConfig` 快照。
#[tauri::command]
#[specta::specta]
pub async fn storage_user_config_get(
    state: State<'_, AppState>,
) -> CommandResult<UserConfigResponse> {
    let config = state.user_config.read().await;
    Ok(UserConfigResponse::from_config(&config, &state.user_root()))
}

/// 写入 `UserConfig`：薄入口，校验、落盘、副作用（含等 scope 推给 sidecar，保证提示词补充在下一轮
/// 请求前可见）与写后通知 `settings_changed` 都在 [`apply_patch`]，终端桥共用同一个函数。
/// 线上形状与报错原文不变，映射见 [`config_wire`]。
#[tauri::command]
#[specta::specta]
pub async fn storage_user_config_save(
    state: State<'_, AppState>,
    request: SaveConfigRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<UserConfigResponse> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        config_wire::OP,
    )?;
    let ctx = crate::host::context()
        .map_err(|e| storage_err(&format!("{}.{HOST_STEP}", config_wire::OP), e))?;
    let saved = apply_patch(
        ctx,
        config_wire::patch_from_request(request),
        SettingsInitiator::Desktop,
    )
    .await
    .map_err(config_wire::to_wire)?;
    Ok(UserConfigResponse::from_config(&saved, &state.user_root()))
}

/// 任意 path 的递归 size；路径不存在时返回 `{0, 0}`（见模块顶部"保留的
/// 产品语义"）。
///
/// **运行时纪律（评审轮修复 8）**：`walk_dir_size` 是同步阻塞 I/O，在
/// 海量文件目录上可能耗时数秒，直接跑在 async 上下文会占用 reactor 线
/// 程。本命令用 [`tokio::task::spawn_blocking`] 把 walk 扔到 blocking
/// 线程池，async 层只 `await` join handle。
///
/// 项目根可能大到遍历要几分钟且停不下来，所以带 [`WalkBudget::project_root`] 预算：
/// 超出就停，返回部分结果并置 `truncated`，前端显示为下限。
#[tauri::command]
#[specta::specta]
pub async fn storage_directory_size(path: String) -> CommandResult<DirectorySizeInfo> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Ok(DirectorySizeInfo {
            total_bytes: 0,
            file_count: 0,
            truncated: false,
        });
    }
    // 预算在闭包里建：计时从真正开始遍历算起，不把 blocking 线程池的排队时间算进去。
    let totals = tokio::task::spawn_blocking(move || {
        walk_dir_size_budgeted(
            &target,
            &PROJECT_ROOT_EXCLUSIONS,
            WalkBudget::project_root(),
        )
    })
    .await
    .map_err(|e| storage_err("storage_directory_size.join", e))?
    .map_err(|e| storage_err("storage_directory_size.walk", e))?;
    Ok(DirectorySizeInfo {
        total_bytes: totals.total_bytes,
        file_count: totals.file_count,
        truncated: totals.truncated,
    })
}

/// `user_root` 整体 size + 分项 size + 对话数：薄入口，主体在 [`admin_core::overview()`]（终端
/// `storage.usage` 共用）。前端缓存结果几分钟，进设置页不会每次都重新遍历。
#[tauri::command]
#[specta::specta]
pub async fn storage_overview(state: State<'_, AppState>) -> CommandResult<StorageOverview> {
    Ok(admin_core::overview(&state).await)
}

/// 知识库 / 插件数据目录迁移：薄入口，只做锁与 scope 校验，流程、撤回与错误码见
/// [`admin_core::migrate`]（终端 `storage.locations.migrate` 共用）。
///
/// 与改造前的不同：目标必须是空目录或不存在；有对话在跑时拒绝（`STORAGE_MIGRATE_BUSY`）；
/// 知识库旧目录改名成备份而不是删掉；结果不再带中文 `message`，由前端按字段拼提示。
#[tauri::command]
#[specta::specta]
pub async fn storage_migrate(
    state: State<'_, AppState>,
    storage_type: String,
    new_path: String,
    scope_token: AccountScopeToken,
) -> CommandResult<MigrateResult> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(&state, Some(&scope_token), MIGRATE_OP)?;
    let kind = MigrateKind::parse(&storage_type)?;
    let ctx =
        crate::host::context().map_err(|e| storage_err(&format!("{MIGRATE_OP}.{HOST_STEP}"), e))?;
    admin_core::migrate::apply(ctx, kind, &new_path, SettingsInitiator::Desktop).await
}
