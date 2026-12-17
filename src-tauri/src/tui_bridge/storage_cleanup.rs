//! `storage.cleanup.preview` / `storage.cleanup.run`：清过期产出与无主影子仓库（N15、M17）；`storage.budget.set`：
//! 改保留天数与 AI 运行预算。
//!
//! 清理不接受客户端传来的清单：预览只数不删，执行时宿主当场重算一遍再删（产出按当时的保留天数，影子仓库持锁
//! 重新判定）。两类都删了就回不来，确认卡要求照抄 `confirm_text`（产出是截止日期，影子仓库是个数），清单变了
//! 照抄的文字就对不上，用户按新确认卡重来。保留天数与预算走 `apply_patch`（图形版保存设置同一条），它自己发
//! `settings_changed`，桥不重复发。

use serde_json::{json, Map, Value};

use super::names::{cleanup_kinds, kinds, params};
use super::{check_confirm_text, confirm_card, confirmed, host_ctx, service_error, text_keys};
use crate::commands::file_manager::agent_output_core::{self, CleanupPlan};
use crate::git_worktree::sandbox::{self, ShadowOrphans};
use crate::git_worktree::WorktreeError;
use crate::settings_core::user_config::fields::{AI_RUNTIME_BUDGET_BYTES, OUTPUT_RETENTION_DAYS};
use crate::settings_core::user_config::{apply_patch, UserConfigPatch, UserConfigPatchError};
use crate::settings_core::SettingsInitiator;
use crate::tui_bridge::manage::{bad_param, notify_changed, to_json, write_guard};
use crate::tui_bridge::protocol::{required_str, BridgeError, BridgeResult};
use crate::tui_bridge::protocol_settings_write::codes as settings_codes;
use crate::tui_bridge::text::localized;

/// 账号写保护用的操作名。
const OP_CLEANUP: &str = "tui_storage_cleanup";
const OP_BUDGET: &str = "tui_storage_budget_set";
/// 确认卡里放清单概要的字段名。
const FIELD_SUMMARY: &str = "summary";
const FIELD_CONFIRM_TEXT: &str = "confirm_text";
/// §90 错误对象的字段名。
const FIELD_FIELD: &str = "field";
const FIELD_MIN: &str = "min";
const FIELD_MAX: &str = "max";

/// 影子仓库的错误：码与说明原样透传。
fn worktree_error(error: WorktreeError) -> BridgeError {
    BridgeError::new(error.code, error.message)
}

/// 产出清单的线上形状：清单本身 + 要照抄的截止日期。
pub(super) fn outputs_view(plan: &CleanupPlan) -> Value {
    let mut view = to_json(plan);
    view[FIELD_CONFIRM_TEXT] = Value::from(plan.cutoff_date.as_str());
    view
}

/// 影子仓库候选的线上形状（只给个数与字节数，不给 key 与路径）+ 要照抄的个数。
pub(super) fn orphans_view(found: &ShadowOrphans) -> Value {
    json!({
        "count": found.items.len(),
        "total_bytes": found.total_bytes(),
        "failed_count": found.failed_count,
        "failed_bytes": found.failed_bytes,
        "gone_count": found.gone_count,
        "gone_bytes": found.gone_bytes,
        FIELD_CONFIRM_TEXT: found.items.len().to_string(),
    })
}

/// `kinds` 参数：不给算全部；给了必须是已知种类的非空数组。
pub(super) fn requested_kinds(params: &Value) -> Result<Vec<&'static str>, BridgeError> {
    let Some(raw) = params.get(params::KINDS).filter(|value| !value.is_null()) else {
        return Ok(cleanup_kinds::ALL.to_vec());
    };
    let items = raw
        .as_array()
        .filter(|items| !items.is_empty())
        .ok_or_else(|| bad_param(params::KINDS))?;
    items
        .iter()
        .map(|item| {
            item.as_str()
                .and_then(known_kind)
                .ok_or_else(|| bad_param(params::KINDS))
        })
        .collect()
}

fn known_kind(raw: &str) -> Option<&'static str> {
    cleanup_kinds::ALL.into_iter().find(|kind| *kind == raw)
}

async fn scan_orphans() -> Result<ShadowOrphans, BridgeError> {
    let state = crate::host::app_state();
    sandbox::shadow_orphans_scan(&state.user_root())
        .await
        .map_err(worktree_error)
}

pub(super) async fn preview(params: &Value) -> BridgeResult {
    let state = crate::host::app_state();
    let mut body = Map::new();
    for kind in requested_kinds(params)? {
        let view = if kind == cleanup_kinds::OUTPUTS {
            let plan = agent_output_core::preview(state)
                .await
                .map_err(service_error)?;
            outputs_view(&plan)
        } else {
            orphans_view(&scan_orphans().await?)
        };
        body.insert(kind.to_owned(), view);
    }
    Ok(Value::Object(body))
}

pub(super) async fn run(params: &Value) -> BridgeResult {
    let kind =
        known_kind(required_str(params, params::KIND)?).ok_or_else(|| bad_param(params::KIND))?;
    let state = crate::host::app_state();
    let result = if kind == cleanup_kinds::OUTPUTS {
        let plan = agent_output_core::preview(state)
            .await
            .map_err(service_error)?;
        if !plan.items.is_empty() {
            let count = plan.dirs.to_string();
            let prompt = [
                ("count", count.as_str()),
                ("date", plan.cutoff_date.as_str()),
            ];
            confirm_or_check(
                params,
                text_keys::CLEANUP_OUTPUTS_CONFIRM,
                &prompt,
                outputs_view(&plan),
                &plan.cutoff_date,
            )?;
        }
        let _scope = write_guard(state, OP_CLEANUP).await?;
        to_json(&agent_output_core::run(state).await.map_err(service_error)?)
    } else {
        let found = scan_orphans().await?;
        if !found.items.is_empty() {
            let count = found.items.len().to_string();
            let prompt = [("count", count.as_str())];
            confirm_or_check(
                params,
                text_keys::CLEANUP_ORPHANS_CONFIRM,
                &prompt,
                orphans_view(&found),
                &count,
            )?;
        }
        let _scope = write_guard(state, OP_CLEANUP).await?;
        let cleaned = sandbox::shadow_orphans_clean(&state.user_root())
            .await
            .map_err(worktree_error)?;
        json!({
            "removed": cleaned.removed,
            "freed_bytes": cleaned.freed_bytes,
            "failed": cleaned.failed,
        })
    };
    notify_changed(kinds::STORAGE, Some(kind));
    Ok(result)
}

/// 没确认回确认卡；确认了核对照抄的文字。
fn confirm_or_check(
    params: &Value,
    prompt: &str,
    prompt_params: &[(&str, &str)],
    summary: Value,
    expected: &str,
) -> Result<(), BridgeError> {
    if !confirmed(params) {
        return Err(confirm_card(
            prompt,
            prompt_params,
            FIELD_SUMMARY,
            summary,
            Some(expected),
        ));
    }
    check_confirm_text(params, expected)
}

/// 非负整数参数：没给为 `None`，给了但不是非负整数回 §90 的 `SETTINGS_INVALID`。
fn optional_u64(params: &Value, field: &'static str) -> Result<Option<u64>, BridgeError> {
    match params.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value.as_u64().map(Some).ok_or_else(|| invalid(field)),
    }
}

fn invalid(field: &str) -> BridgeError {
    localized(
        settings_codes::SETTINGS_INVALID,
        text_keys::SETTINGS_INVALID,
        &[(FIELD_FIELD, field)],
    )
    .with_field(FIELD_FIELD, field)
}

/// `apply_patch` 的结构化错误 → §90 三码（文案键与 `settings.*.set` 共用）。
pub(super) fn patch_error(error: UserConfigPatchError) -> BridgeError {
    match error {
        UserConfigPatchError::OutOfRange { field, min, max } => {
            let (min_text, max_text) = (min.to_string(), max.to_string());
            localized(
                settings_codes::SETTINGS_OUT_OF_RANGE,
                text_keys::SETTINGS_OUT_OF_RANGE,
                &[
                    (FIELD_FIELD, field),
                    (FIELD_MIN, &min_text),
                    (FIELD_MAX, &max_text),
                ],
            )
            .with_field(FIELD_FIELD, field)
            .with_field(FIELD_MIN, min)
            .with_field(FIELD_MAX, max)
        }
        UserConfigPatchError::Invalid { field, reason } => {
            tracing::warn!(field, ?reason, "tui storage.budget.set rejected");
            invalid(field)
        }
        UserConfigPatchError::Storage { step, detail } => {
            tracing::warn!(step, %detail, "tui storage.budget.set write failed");
            localized(
                settings_codes::SETTINGS_WRITE_FAILED,
                text_keys::SETTINGS_WRITE_FAILED,
                &[],
            )
        }
    }
}

pub(super) async fn budget_set(params: &Value) -> BridgeResult {
    let retention = optional_u64(params, OUTPUT_RETENTION_DAYS)?;
    let budget = optional_u64(params, AI_RUNTIME_BUDGET_BYTES)?;
    if retention.is_none() && budget.is_none() {
        return Err(bad_param(OUTPUT_RETENTION_DAYS));
    }
    let patch = UserConfigPatch {
        // 超出 u32 的天数压到 u32::MAX，交给 apply_patch 按范围报越界。
        output_retention_days: retention.map(|days| u32::try_from(days).unwrap_or(u32::MAX)),
        ai_runtime_budget_bytes: budget,
        ..UserConfigPatch::default()
    };
    let state = crate::host::app_state();
    let ctx = host_ctx()?;
    let _scope = write_guard(state, OP_BUDGET).await?;
    let saved = apply_patch(ctx, patch, SettingsInitiator::Terminal)
        .await
        .map_err(patch_error)?;
    Ok(json!({
        OUTPUT_RETENTION_DAYS: saved.output_retention_days,
        AI_RUNTIME_BUDGET_BYTES: saved.ai_runtime_budget_bytes,
    }))
}
