//! `skill_sync_*` 域命令实现：
//!
//! - [`skill_sync_now`]：跑一轮"Sidecar → 本地 `skill_registry` 合并 + 企业 Skill 清单对账
//!   触发"（阶段 D 起不再访问远端市场接口）。
//! - [`skill_sync_from_sidecar`]：单向从 sidecar 内置 skills API 拉到本机
//!   `skill_registry` 表（用于本地安装后同步）。
//!
//! 离线兜底 / 清理纪律 / 原子替换三条产品语义详见 [`super`] 模块顶部。

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::skills::sidecar_pull::{notify_sidecar_reload, pull_sidecar_skills_to_db};
use crate::commands::skills::types::{codes, sync_err, SyncResult};
use crate::state::AppState;
#[cfg(feature = "gui")]
use tauri::State;

/// 从本机 sidecar 的 `/api/v1/skills/` 端点把 skill 列表合并到本地
/// `skill_registry` 表；返回本轮实际 upsert 成功的条数。
///
/// 与 [`skill_sync_now`] 的区别：本命令是**单向 local ← sidecar** 补齐，
/// 不触碰远端 marketplace、不清理孤儿条目；用于"本地安装技能后 / agent
/// stream 完成后"快速把新 skill 同步进注册表。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_sync_from_sidecar(state: State<'_, AppState>) -> CommandResult<u32> {
    let generation = {
        let p = state.sidecar_generation.read().await;
        p.ok_or_else(|| {
            SerializableError::retryable(
                codes::SYNC_OP_FAILED,
                "skill_sync_from_sidecar.sidecar_generation: Sidecar 尚未就绪",
            )
        })?
    };

    let synced = pull_sidecar_skills_to_db(generation, &state.user_root())
        .await
        .map_err(|e| sync_err("skill_sync_from_sidecar.pull", e))?;
    tracing::info!("skill_sync_from_sidecar: {} skills synced to DB", synced);
    Ok(synced)
}

/// 跑一轮 skill 注册表同步。
///
/// 本命令不访问远端，只做本地对账：
///
/// 1. `pull_sidecar_skills_to_db`：把 Sidecar 已加载的 skill 合并进本地 `skill_registry`；
/// 2. 团队版触发一轮企业 Skill 清单对账（非企业账号内部跳过；Me 没有这一步）；
/// 3. `notify_sidecar_reload`。
///
/// 返回 `offline=false`；`synced` 为本轮 upsert 的条数，`installed/removed` 恒为 0（市场增量
/// 下载与孤儿清理由 `skill_marketplace_*` 单独承担）。Sidecar 未就绪时返回
/// `offline=true`，前端沿用离线横幅语义，不报错。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_sync_now(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<SyncResult> {
    let generation = { *state.sidecar_generation.read().await };
    let Some(generation) = generation else {
        tracing::info!("skill_sync_now: Sidecar 尚未就绪，本轮按离线处理");
        return Ok(SyncResult {
            synced: 0,
            installed: 0,
            removed: 0,
            offline: true,
        });
    };

    let synced = pull_sidecar_skills_to_db(generation, &state.user_root())
        .await
        .map_err(|e| sync_err("skill_sync_now.pull", e))?;

    // 阶段 D：本机非内置 Skill 清单对账到 UB（去抖、后台、失败只记日志）。只属于团队版。
    super::team_inventory::schedule(&app);

    notify_sidecar_reload(&state).await;

    tracing::info!("skill_sync_now: synced={}", synced);

    Ok(SyncResult {
        synced,
        installed: 0,
        removed: 0,
        offline: false,
    })
}
