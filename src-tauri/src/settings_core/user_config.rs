//! `UserConfig` 的部分更新（方案 C N8w 访问范围与终端日志、N12 提示词补充、N15 保留天数与 AI 运行预算；
//! 图形版设置页的整份保存也走这里）。
//!
//! - [`merge`]：纯函数，只校验与合并，不碰磁盘；补丁里没带的字段一律沿用现有值。
//! - [`apply_patch`]：合并后落盘并按原 `storage_user_config_save` 的顺序做副作用，最后发写后通知。
//!
//! 错误只给结构（[`UserConfigPatchError`]），不带文案：图形版薄入口映射回 `STORAGE_OP_FAILED`
//! 与原来的中文提示，终端桥映射成 §90 的码和 `message_key`。

use std::fmt::Display;
use std::path::{Path, PathBuf};

use super::{notify, SettingsInitiator, LOG_TARGET};
use crate::channel::config::RemotePermission;
use crate::host::context::HostContext;
use crate::security::user_config::{
    reject_legacy_shared_kb_target, AccessScope, PromptOverride, UserConfig,
    AI_RUNTIME_BUDGET_MAX_BYTES, AI_RUNTIME_BUDGET_MIN_BYTES, PLUGIN_BLOB_ITEM_MAX_BYTES,
    PLUGIN_BLOB_ITEM_MIN_BYTES, PLUGIN_BLOB_TOTAL_MAX_BYTES, PLUGIN_BLOB_TOTAL_MIN_BYTES,
};
use crate::state::{push_scope_to_sidecar, AppState, ScopeIdentity};

#[path = "user_config_diff.rs"]
mod diff;
pub(crate) use diff::changed_sections;

/// 产出保留天数的合法区间（与设置页 `StorageOverviewSection` 的步进器一致）。
pub(crate) const OUTPUT_RETENTION_MIN_DAYS: u32 = 1;
pub(crate) const OUTPUT_RETENTION_MAX_DAYS: u32 = 365;

/// 补丁字段名（= `UserConfig` 字段名）：错误里的 `field` 和 `settings_changed.fields` 都用它。
pub(crate) mod fields {
    pub(crate) const ACCESS_SCOPE: &str = "access_scope";
    pub(crate) const AGENT_READS_USER_TERMINAL_LOGS: &str = "agent_reads_user_terminal_logs";
    pub(crate) const CLI_UNATTENDED_PROFILE: &str = "cli_unattended_profile";
    pub(crate) const PROMPT_OVERRIDES: &str = "prompt_overrides";
    pub(crate) const OUTPUT_RETENTION_DAYS: &str = "output_retention_days";
    pub(crate) const AI_RUNTIME_BUDGET_BYTES: &str = "ai_runtime_budget_bytes";
    pub(crate) const KNOWLEDGE_BASE_PATH: &str = "knowledge_base_path";
    pub(crate) const SETUP_COMPLETED: &str = "setup_completed";
    pub(crate) const ALLOW_UNSIGNED_PLUGINS: &str = "allow_unsigned_plugins";
    pub(crate) const PLUGIN_STUDIO_ENABLED: &str = "plugin_studio_enabled";
    pub(crate) const PLUGIN_BLOB_ITEM_LIMIT_BYTES: &str = "plugin_blob_item_limit_bytes";
    pub(crate) const PLUGIN_BLOB_TOTAL_LIMIT_BYTES: &str = "plugin_blob_total_limit_bytes";
}

/// 落盘失败时的步骤名（图形版拼成 `storage_user_config_save.<step>`，与改造前的报错一致）。
pub(crate) mod steps {
    pub(crate) const BOOTSTRAP_KNOWLEDGE_BASE: &str = "bootstrap_knowledge_base";
    pub(crate) const ENSURE_DIRECTORIES: &str = "ensure_directories";
    pub(crate) const SAVE: &str = "save";
}

/// `UserConfig` 的部分更新：`None` = 不改。不派生 `Debug`，免得提示词正文被整个打进日志。
///
/// 终端只开放前五个字段；知识库路径、首次设置、插件开关与 Blob 配额只给图形版薄入口用
/// （桥的 `settings.storage.set` 不接收它们）。
#[derive(Clone, Default)]
pub(crate) struct UserConfigPatch {
    pub(crate) access_scope: Option<AccessScope>,
    pub(crate) agent_reads_user_terminal_logs: Option<bool>,
    pub(crate) cli_unattended_profile: Option<RemotePermission>,
    /// 整份替换（合并后的全部管线）；`None` 沿用现有。
    pub(crate) prompt_overrides: Option<Vec<PromptOverride>>,
    pub(crate) output_retention_days: Option<u32>,
    pub(crate) ai_runtime_budget_bytes: Option<u64>,
    pub(crate) knowledge_base_path: Option<PathBuf>,
    pub(crate) setup_completed: Option<bool>,
    pub(crate) allow_unsigned_plugins: Option<bool>,
    pub(crate) plugin_studio_enabled: Option<bool>,
    pub(crate) plugin_blob_item_limit_bytes: Option<u64>,
    pub(crate) plugin_blob_total_limit_bytes: Option<u64>,
}

/// 校验不过的具体原因。字符串原因来自 `security::user_config`，不含提示词正文。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum InvalidReason {
    /// Blob 总量上限小于单文件上限。
    BlobTotalBelowItem,
    /// 提示词补充不合法（版本不对、超长、启用却为空、管线/槽位重复）。
    PromptOverride(String),
    /// 知识库指向旧版整机共享目录。
    LegacySharedKbTarget(String),
}

/// [`apply_patch`] / [`merge`] 的错误。`Storage` 出现时内存与通知都没动。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum UserConfigPatchError {
    /// 数值越界；`min`、`max` 是闭区间（保留天数也按 `u64` 报）。
    OutOfRange {
        field: &'static str,
        min: u64,
        max: u64,
    },
    Invalid {
        field: &'static str,
        reason: InvalidReason,
    },
    /// 落盘失败：`step` 见 [`steps`]，`detail` 是底层错误原文。
    Storage { step: &'static str, detail: String },
}

/// [`merge`] 的结果。
pub(crate) struct Merged {
    pub(crate) config: UserConfig,
    /// 这次是不是从「未完成首次设置」开始写（只有这时才允许新建知识库目录）。
    pub(crate) initial_setup: bool,
}

fn ensure_in_range(
    field: &'static str,
    value: u64,
    min: u64,
    max: u64,
) -> Result<(), UserConfigPatchError> {
    if (min..=max).contains(&value) {
        Ok(())
    } else {
        Err(UserConfigPatchError::OutOfRange { field, min, max })
    }
}

/// 校验并合并补丁，顺序与改造前的 `storage_user_config_save` 一致（AI 预算 → 知识库 →
/// 提示词补充 → Blob 单文件 → Blob 总量 → 总量 ≥ 单文件），保留天数排最后。
///
/// Blob 配额按合并后的值校验（与原来一样，没带也查现有值）；AI 预算只查补丁带来的值；保留天数
/// 只在补丁带来且和现有值不同时才查，免得历史上存进去的越界值让无关字段的保存一起失败。
pub(crate) fn merge(
    existing: &UserConfig,
    patch: UserConfigPatch,
) -> Result<Merged, UserConfigPatchError> {
    if let Some(budget) = patch.ai_runtime_budget_bytes {
        ensure_in_range(
            fields::AI_RUNTIME_BUDGET_BYTES,
            budget,
            AI_RUNTIME_BUDGET_MIN_BYTES,
            AI_RUNTIME_BUDGET_MAX_BYTES,
        )?;
    }
    if let Some(path) = &patch.knowledge_base_path {
        reject_legacy_shared_kb_target(path).map_err(|reason| UserConfigPatchError::Invalid {
            field: fields::KNOWLEDGE_BASE_PATH,
            reason: InvalidReason::LegacySharedKbTarget(reason.to_owned()),
        })?;
    }
    let all_prompts = patch
        .prompt_overrides
        .unwrap_or_else(|| existing.all_prompt_overrides());
    let (prompt_overrides, prompt_overrides_ext) = UserConfig::split_prompt_overrides(all_prompts)
        .map_err(|reason| UserConfigPatchError::Invalid {
            field: fields::PROMPT_OVERRIDES,
            reason: InvalidReason::PromptOverride(reason),
        })?;
    let item = patch
        .plugin_blob_item_limit_bytes
        .unwrap_or(existing.plugin_blob_item_limit_bytes);
    let total = patch
        .plugin_blob_total_limit_bytes
        .unwrap_or(existing.plugin_blob_total_limit_bytes);
    ensure_in_range(
        fields::PLUGIN_BLOB_ITEM_LIMIT_BYTES,
        item,
        PLUGIN_BLOB_ITEM_MIN_BYTES,
        PLUGIN_BLOB_ITEM_MAX_BYTES,
    )?;
    ensure_in_range(
        fields::PLUGIN_BLOB_TOTAL_LIMIT_BYTES,
        total,
        PLUGIN_BLOB_TOTAL_MIN_BYTES,
        PLUGIN_BLOB_TOTAL_MAX_BYTES,
    )?;
    if total < item {
        return Err(UserConfigPatchError::Invalid {
            field: fields::PLUGIN_BLOB_TOTAL_LIMIT_BYTES,
            reason: InvalidReason::BlobTotalBelowItem,
        });
    }
    let retention = patch
        .output_retention_days
        .unwrap_or(existing.output_retention_days);
    if retention != existing.output_retention_days {
        ensure_in_range(
            fields::OUTPUT_RETENTION_DAYS,
            u64::from(retention),
            u64::from(OUTPUT_RETENTION_MIN_DAYS),
            u64::from(OUTPUT_RETENTION_MAX_DAYS),
        )?;
    }

    let config = UserConfig {
        knowledge_base_path: patch
            .knowledge_base_path
            .unwrap_or_else(|| existing.knowledge_base_path.clone()),
        access_scope: patch
            .access_scope
            .unwrap_or_else(|| existing.access_scope.clone()),
        setup_completed: patch.setup_completed.unwrap_or(existing.setup_completed),
        output_retention_days: retention,
        ai_runtime_budget_bytes: patch
            .ai_runtime_budget_bytes
            .unwrap_or(existing.ai_runtime_budget_bytes),
        plugin_blob_item_limit_bytes: item,
        plugin_blob_total_limit_bytes: total,
        allow_unsigned_plugins: patch
            .allow_unsigned_plugins
            .unwrap_or(existing.allow_unsigned_plugins),
        prompt_overrides,
        prompt_overrides_ext,
        plugin_studio_enabled: patch
            .plugin_studio_enabled
            .unwrap_or(existing.plugin_studio_enabled),
        agent_reads_user_terminal_logs: patch
            .agent_reads_user_terminal_logs
            .unwrap_or(existing.agent_reads_user_terminal_logs),
        cli_unattended_profile: patch
            .cli_unattended_profile
            .unwrap_or(existing.cli_unattended_profile),
        ..existing.clone()
    };
    Ok(Merged {
        config,
        initial_setup: !existing.setup_completed,
    })
}

fn storage_error(step: &'static str, detail: impl Display) -> UserConfigPatchError {
    UserConfigPatchError::Storage {
        step,
        detail: detail.to_string(),
    }
}

/// 建目录并写 user.db（不碰内存里的配置）。
fn persist(
    config: &UserConfig,
    initial_setup: bool,
    user_root: &Path,
) -> Result<(), UserConfigPatchError> {
    // The onboarding picker selects a parent and intentionally creates its KnowledgeBase child.
    // Only the transition from an unconfigured account may create it; an already-persisted
    // external path that goes offline must never be recreated as an empty replacement.
    if initial_setup && !config.knowledge_base_path.exists() {
        std::fs::create_dir_all(&config.knowledge_base_path)
            .map_err(|e| storage_error(steps::BOOTSTRAP_KNOWLEDGE_BASE, e))?;
    }
    config
        .ensure_directories(user_root)
        .map_err(|e| storage_error(steps::ENSURE_DIRECTORIES, e))?;
    config
        .save(user_root)
        .map_err(|e| storage_error(steps::SAVE, e))
}

/// 把新配置推给 sidecar（等它推完，提示词补充在下一轮请求前就可见）；失败只记 warn。
async fn push_scope(state: &AppState) {
    let generation = *state.sidecar_generation.read().await;
    let Some(generation) = generation else {
        return;
    };
    let identity = ScopeIdentity::from_state(state);
    let user_root = state.user_root();
    if let Err(error) =
        push_scope_to_sidecar(generation, &state.user_config, &user_root, &identity).await
    {
        tracing::warn!(target: LOG_TARGET, %error, "user config scope push failed");
    }
}

/// 部分更新 `UserConfig`，图形版命令和终端桥共用。返回写入后的整份配置。
///
/// 调用方负责：持有 `state.account_scope_write_lock` 的读锁、校验过账号 scope 令牌（切号途中不许写）。
///
/// 成功后的副作用与改造前的 `storage_user_config_save` 同序：建知识库目录（仅首次设置）→
/// `ensure_directories` → 写 user.db → `fs_guard.reconfigure` → 替换内存配置 →
/// `invalidate_blob_limits` → 创作模式关着就关预览并撤销 → 推 scope 给 sidecar（失败只 warn）→
/// 每个有变化的 section 发一次 [`notify::changed`]（什么都没变就不发）。
/// 落盘失败时内存、fs_guard 和通知都不动。
pub(crate) async fn apply_patch(
    ctx: &HostContext,
    patch: UserConfigPatch,
    initiator: SettingsInitiator,
) -> Result<UserConfig, UserConfigPatchError> {
    let state = ctx.state();
    let user_root = state.user_root();
    let (merged, changed) = {
        let existing = state.user_config.read().await;
        let merged = merge(&existing, patch)?;
        let changed = changed_sections(&existing, &merged.config);
        (merged, changed)
    };
    let Merged {
        config,
        initial_setup,
    } = merged;
    persist(&config, initial_setup, &user_root)?;

    state
        .fs_guard
        .write()
        .await
        .reconfigure(&config, &user_root);
    let saved = config.clone();
    {
        let mut current = state.user_config.write().await;
        *current = config;
        state.plugin_workspace.invalidate_blob_limits();
    }
    if !saved.plugin_studio_enabled {
        crate::plugin_studio::close_preview_workspace(state).await;
        state.plugin_studio.revoke().await;
    }
    push_scope(state).await;

    for (section, names) in &changed {
        notify::changed(ctx, section, names, initiator);
    }
    Ok(saved)
}

#[cfg(test)]
#[path = "user_config_tests.rs"]
mod tests;
