//! 子代理工作区回收策略（方案 C N11）：回收天数、单项目磁盘上限、影子仓库提醒阈值，落在
//! `worktrees/sandboxes/gc-policy.json`（`git_worktree::sandbox::gc_policy`）。影子仓库排除规则在
//! sidecar 通用设置里，走 [`super::general::patch`]，不归这里。
//!
//! [`apply_gc_policy`] 是部分更新：上下限沿用 `gc_policy` 的常量，值没变就不写盘、不通知；写成功后发
//! `settings_changed(subagent_ws)`，再照图形版保存的做法按新设置回收一次空闲槽位（失败只记日志，设置已保存）。
//! 调用方负责持账号写锁。图形版的 `subagent_sandbox_policy_set` 暂未改走这里（写后不通知终端，见报告）。

use std::path::Path;

use super::{notify, SettingsInitiator, LOG_TARGET};
use crate::git_worktree::sandbox::{
    self, SandboxGcPolicy, MAX_IDLE_DAYS, MAX_REPO_GB, MIN_IDLE_DAYS, MIN_REPO_GB,
};
use crate::host::context::HostContext;
use crate::tui_bridge::protocol_settings_write::sections;

/// 字段名（终端协议与 `settings_changed.fields`）。
pub(crate) mod fields {
    pub(crate) const IDLE_DAYS: &str = "idle_days";
    pub(crate) const MAX_REPO_GB: &str = "max_repo_gb";
    pub(crate) const SHADOW_WARN_GB: &str = "shadow_warn_gb";
}

/// 三个数的闭区间（两个 GB 字段为 `null` 表示不限 / 不提醒）。
pub(crate) const LIMITS: [(&str, u32, u32); 3] = [
    (fields::IDLE_DAYS, MIN_IDLE_DAYS, MAX_IDLE_DAYS),
    (fields::MAX_REPO_GB, MIN_REPO_GB, MAX_REPO_GB),
    (fields::SHADOW_WARN_GB, MIN_REPO_GB, MAX_REPO_GB),
];

/// 部分更新：外层 `None` = 不改；两个 GB 字段内层 `None` = 不限 / 不提醒。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct GcPolicyPatch {
    pub(crate) idle_days: Option<u64>,
    pub(crate) max_repo_gb: Option<Option<u64>>,
    pub(crate) shadow_warn_gb: Option<Option<u64>>,
}

impl GcPolicyPatch {
    pub(crate) fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    /// 补丁里带的字段（按 [`LIMITS`] 的顺序）。
    pub(crate) fn fields(&self) -> Vec<&'static str> {
        let carried = [
            self.idle_days.is_some(),
            self.max_repo_gb.is_some(),
            self.shadow_warn_gb.is_some(),
        ];
        LIMITS
            .iter()
            .zip(carried)
            .filter_map(|((field, _, _), carried)| carried.then_some(*field))
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SubagentWsError {
    OutOfRange {
        field: &'static str,
        min: u64,
        max: u64,
    },
    /// 写设置文件失败：底层原因（可能含路径，只进日志）。
    Storage(String),
}

/// 当前回收策略（文件不在或无效时为默认值）。
pub(crate) fn read_gc_policy(user_root: &Path) -> SandboxGcPolicy {
    sandbox::gc_policy_load(user_root)
}

fn in_range(field: &'static str, value: u64) -> Result<u32, SubagentWsError> {
    let (min, max) = LIMITS
        .iter()
        .find(|(name, _, _)| *name == field)
        .map_or((0, 0), |(_, min, max)| (*min, *max));
    let out_of_range = SubagentWsError::OutOfRange {
        field,
        min: u64::from(min),
        max: u64::from(max),
    };
    let value = u32::try_from(value).map_err(|_| out_of_range.clone())?;
    if (min..=max).contains(&value) {
        Ok(value)
    } else {
        Err(out_of_range)
    }
}

fn optional(field: &'static str, value: Option<u64>) -> Result<Option<u32>, SubagentWsError> {
    value.map(|value| in_range(field, value)).transpose()
}

/// 合并补丁、查范围、找出真变了的字段（纯函数）。
pub(crate) fn merge(
    current: &SandboxGcPolicy,
    patch: &GcPolicyPatch,
) -> Result<(SandboxGcPolicy, Vec<&'static str>), SubagentWsError> {
    let mut next = *current;
    if let Some(days) = patch.idle_days {
        next.idle_days = in_range(fields::IDLE_DAYS, days)?;
    }
    if let Some(cap) = patch.max_repo_gb {
        next.max_repo_gb = optional(fields::MAX_REPO_GB, cap)?;
    }
    if let Some(warn) = patch.shadow_warn_gb {
        next.shadow_warn_gb = optional(fields::SHADOW_WARN_GB, warn)?;
    }
    let pairs = [
        (fields::IDLE_DAYS, current.idle_days != next.idle_days),
        (fields::MAX_REPO_GB, current.max_repo_gb != next.max_repo_gb),
        (
            fields::SHADOW_WARN_GB,
            current.shadow_warn_gb != next.shadow_warn_gb,
        ),
    ];
    let changed = pairs
        .iter()
        .filter_map(|(field, changed)| changed.then_some(*field))
        .collect();
    Ok((next, changed))
}

/// 部分更新回收策略并落盘，回写入后的策略。
pub(crate) async fn apply_gc_policy(
    ctx: &HostContext,
    user_root: &Path,
    patch: &GcPolicyPatch,
    initiator: SettingsInitiator,
) -> Result<SandboxGcPolicy, SubagentWsError> {
    let current = read_gc_policy(user_root);
    if patch.is_empty() {
        return Ok(current);
    }
    let (next, changed) = merge(&current, patch)?;
    if changed.is_empty() {
        return Ok(current);
    }
    let saved = sandbox::gc_policy_save(user_root, next)
        .map_err(|error| SubagentWsError::Storage(error.message))?;
    notify::changed(ctx, sections::SUBAGENT_WS, &changed, initiator);
    if let Err(error) = sandbox::gc(user_root).await {
        tracing::warn!(target: LOG_TARGET, code = error.code, "sandbox gc after policy change failed");
    }
    Ok(saved)
}

#[cfg(test)]
#[path = "subagent_ws_tests.rs"]
mod tests;
