//! 数据找回：把其它 identity scope 目录里的账号数据安全合并进当前账号容器。
//!
//! ## 背景（0.4.0 P0-2）
//!
//! 后端账号 ID 形态变更 + 作用域解析误判，让一批用户在升级后被指到一个**空的**
//! `tenants/<tenant>/users/<hash>/`，旧数据仍原封不动躺在另一个 hash 目录里。
//! 作用域解析已修（`security::identity_scope`），但以下场景无法自愈：
//!
//! - 0.3.x 手动登出后再升级（无登录名线索，只能进新目录）；
//! - 同登录名下存在多个旧目录（解析器拒绝猜测）；
//! - 误映射期间已在错目录里产生了新对话——两边都有数据，**不能**简单用旧目录替换新目录。
//!
//! 所以这里是"合并"而不是"切换目录"：源目录只读。所有写入必须经过
//! inspect → approve → apply session；批准绑定源 fingerprint、目标 scope 与 plan hash，
//! apply 在 maintenance barrier 内先快照目标，再按依赖顺序执行并持久化 checkpoint。
//!
//! ## 归属（0.4.5 P0）
//!
//! 只允许找回**本人**目录：同 scope 租户且同后端账号 ID（`ownership`）。扫描只返回本人
//! 目录；inspect / approve / apply 在解析来源后都再校验一次，不满足返回 `SOURCE_NOT_OWNED`。
//! 其他账号、其他租户与归属不明（无后端账号 ID 标签、v0 扁平目录、未登录）一律拒绝。
//!
//! ## 合并语义
//!
//! | 数据 | 主键 | 目标缺失 | 目标已有 |
//! | --- | --- | --- | --- |
//! | 对话（`thread` + `segment` + FTS + `conversations/<id>/`） | `thread.id` | 整条导入 | 内容相同跳过；内容不同报告冲突，不覆盖 |
//! | Skill（`skills/user/<dir>/` + `skill_registry`） | 目录名（= `safe_skill_name(name)`） | 整目录复制 + 注册表行沿用源的启用态 / 自定义名 | 内容相同跳过；内容不同报告冲突，不覆盖 |
//! | 任务（`tasks/<id>/` + `index.json`） | `task_id` | 整目录复制 + 索引追加 | 跳过 |
//!
//! Workspace、binding、Memory、Output metadata 与非秘密配置使用保守 SQLite 行合并；
//! 同主键异内容一律冲突。插件 registry、插件包/运行数据目录不写入，独立 DB 在尚无
//! lifecycle adapter 时只扫描报告。
//!
//! ## 源库读取
//!
//! 源目录的 `user.db` 可能停留在任意旧 schema。为了不改动源库又能用当前列集读取，
//! 先用 `VACUUM INTO` 从只读连接做一份一致快照（含 WAL 未 checkpoint 的内容）到
//! 当前 `user_root/cache/` 下，再对快照跑正常迁移链，读完即删。扫描阶段只做轻量只读
//! 统计，不复制。
//!
//! ## 入口（方案 C 支5b）
//!
//! 本模块是宿主核心（不门控），四个入口 [`list_sources`] / [`inspect`] / [`approve`] / [`apply`]
//! 都收 `&HostContext`。图形版的 `#[tauri::command]` 薄壳在 `commands::data_recovery_commands`，
//! 纯终端经桥 `data_recovery.*`（`tui_bridge::data_recovery`）调同一套入口。

mod apply;
mod apply_domains;
mod apply_plan;
mod independent;
#[cfg(test)]
mod issues_db_tests;
mod merge;
mod merge_assets;
#[cfg(test)]
mod merge_assets_tests;
mod merge_db;
mod merge_threads;
mod ownership;
#[cfg(test)]
mod ownership_tests;
mod plan;
mod scan;
#[cfg(test)]
mod scan_tests;
mod session;
mod source;
#[cfg(test)]
mod tests;

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::{tap_data, ui_preferences};
use crate::host::context::HostContext;
use crate::state::AppState;
use crate::storage::db::USER_DB_FILE;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub use apply::*;
use independent::merge_independent_databases;
use ownership::CurrentAccount;
use plan::{merge_options_for_session, recovery_domains, recovery_inputs, recovery_plan_hash};
use session::{fingerprint_paths, RecoverySessionStore};
pub use session::{RecoveryDomain, RecoverySession, RecoverySessionState};
pub use source::*;
use source::{require_owned_session_source, resolve_owned_source};

pub mod codes;

/// 一个可找回的旧数据目录。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecoverySource {
    /// 目录绝对路径（作为 session inspect 的 `source_root` 原样回传）。
    pub root: String,
    pub tenant_id: String,
    pub user_hash: String,
    /// `system.db.identity_scope_owner` 记录的登录名（可能有多条，取最近一条）。
    pub owner_username: Option<String>,
    /// `.claimed_by_account` / `identity_scope_alias` 反查出的后端账号 ID。
    pub backend_user_id: Option<String>,
    /// 属于当前登录账号（同 scope 租户且同后端账号 ID）。扫描只返回本人目录，
    /// 所以恒为 `true`；字段保留仅为 wire 兼容。
    pub matches_current_account: bool,
    /// 是否为 P4-1 之前的扁平布局 `<config_dir>/<hash>/`。
    pub legacy_flat: bool,
    /// 可见对话数（`is_hidden = 0`）。
    pub conversation_count: u32,
    /// `skills/user/` 下含 `SKILL.md` 的目录数。
    pub skill_count: u32,
    /// `tasks/index.json` 条目数（缺索引时按含 `definition.json` 的子目录计）。
    pub task_count: u32,
    /// 最近一次对话更新时间（毫秒）。
    pub last_activity_at: Option<i64>,
    /// 源库 `app_meta.schema_version`；0 表示没有 `user.db`。
    pub schema_version: u32,
    /// 源库 schema 比当前应用新——不能合并，提示用户先升级。
    pub schema_too_new: bool,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryMergeOptions {
    pub conversations: bool,
    pub skills: bool,
    pub tasks: bool,
    #[serde(default)]
    pub comprehensive: bool,
}

#[derive(Debug, Clone, Copy, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryMergeCounter {
    pub imported: u32,
    pub updated: u32,
    pub skipped: u32,
    pub conflicted: u32,
    pub failed: u32,
}

#[derive(Debug, Clone, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryMergeReport {
    pub conversations: RecoveryMergeCounter,
    pub skills: RecoveryMergeCounter,
    pub tasks: RecoveryMergeCounter,
    /// Skill 合并后 sidecar 重载 + 注册表同步是否成功（失败时目录 watcher 会稍后补上）。
    pub skills_resynced: bool,
    /// 单条失败 / 降级的可读说明（已脱敏，不含完整路径）。
    pub warnings: Vec<String>,
}

/// Inspect a source and persist an unapproved, crash-safe recovery plan.
pub async fn inspect(
    ctx: &HostContext,
    source_root: String,
    options: RecoveryMergeOptions,
    scope_token: Option<crate::state::AccountScopeToken>,
) -> CommandResult<RecoverySession> {
    let state = ctx.state();
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        state,
        scope_token.as_ref(),
        "data_recovery_session_inspect",
    )?;
    let token = scope_token.ok_or_else(|| {
        SerializableError::new(
            crate::commands::scope_guard::SCOPE_STALE,
            "recovery inspect requires account scope token",
        )
    })?;
    let snapshot = state.account_scope_snapshot();
    let current = CurrentAccount::from_snapshot(&snapshot);
    let mut inputs = recovery_inputs(options);
    if options.comprehensive {
        for domain in crate::storage::domains::STORAGE_DOMAINS {
            let Some(relative) = domain.location.strip_prefix("<user_root>/") else {
                continue;
            };
            if domain.adapter == crate::storage::domains::AdapterKind::Sqlite
                && !relative.contains('/')
                && relative != USER_DB_FILE
            {
                inputs.push(PathBuf::from(relative));
            }
            if matches!(
                domain.id,
                "user.general_settings" | "user.web_research_prefs"
            ) {
                inputs.push(PathBuf::from(relative));
            }
        }
        inputs.sort();
        inputs.dedup();
    }
    let domains = recovery_domains(options);
    let config_dir = state.config_dir.clone();
    tokio::task::spawn_blocking(move || {
        let source =
            resolve_owned_source(&config_dir, &snapshot.user_root, &source_root, &current)?;
        if options.comprehensive {
            inputs.extend(
                merge_db::discover_output_inputs(&source)
                    .map_err(|error| SerializableError::new(codes::SOURCE_DB_UNREADABLE, error))?,
            );
            inputs.sort();
            inputs.dedup();
        }
        let fingerprint = fingerprint_paths(&source, &inputs)
            .map_err(|error| SerializableError::new(codes::SOURCE_DB_UNREADABLE, error))?;
        let plan_hash = recovery_plan_hash(&fingerprint, &token, options)
            .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?;
        let store = RecoverySessionStore::new(&config_dir);
        if let Some(session) = store
            .find_resumable(&source, &fingerprint, &token, &plan_hash)
            .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?
        {
            return Ok(session);
        }
        let session = RecoverySession::new(source, inputs, fingerprint, token, plan_hash, domains);
        store
            .persist(&session)
            .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?;
        Ok(session)
    })
    .await
    .map_err(|error| {
        SerializableError::new(codes::SESSION_FAILED, format!("inspect join: {error}"))
    })?
}

/// Approve only if source bytes, plan hash and target scope still match inspect.
pub async fn approve(
    ctx: &HostContext,
    session_id: String,
    expected_plan_hash: String,
    scope_token: Option<crate::state::AccountScopeToken>,
) -> CommandResult<RecoverySession> {
    let state = ctx.state();
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        state,
        scope_token.as_ref(),
        "data_recovery_session_approve",
    )?;
    let token = scope_token.ok_or_else(|| {
        SerializableError::new(
            crate::commands::scope_guard::SCOPE_STALE,
            "recovery approval requires account scope token",
        )
    })?;
    let config_dir = state.config_dir.clone();
    let snapshot = state.account_scope_snapshot();
    let current = CurrentAccount::from_snapshot(&snapshot);
    tokio::task::spawn_blocking(move || {
        let store = RecoverySessionStore::new(&config_dir);
        let mut session = store
            .load(&session_id)
            .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?;
        require_owned_session_source(
            &config_dir,
            &snapshot.user_root,
            &session.source_root,
            &current,
        )?;
        if session.target_scope != token || session.plan_hash != expected_plan_hash {
            return Err(SerializableError::new(
                codes::PLAN_STALE,
                "recovery target scope or plan hash changed after inspect",
            ));
        }
        let current_fingerprint =
            fingerprint_paths(&session.source_root, &session.source_inputs)
                .map_err(|error| SerializableError::new(codes::SOURCE_DB_UNREADABLE, error))?;
        if current_fingerprint != session.source_fingerprint {
            return Err(SerializableError::new(
                codes::PLAN_STALE,
                "recovery source changed after inspect",
            ));
        }
        session
            .transition(RecoverySessionState::Approved)
            .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?;
        store
            .persist(&session)
            .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?;
        Ok(session)
    })
    .await
    .map_err(|error| {
        SerializableError::new(codes::SESSION_FAILED, format!("approve join: {error}"))
    })?
}
