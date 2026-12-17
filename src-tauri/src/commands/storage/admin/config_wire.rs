//! 图形版保存设置的线上形状 ↔ `settings_core` 补丁：[`patch_from_request`] 把 `SaveConfigRequest`
//! 转成 [`UserConfigPatch`]，[`to_wire`] 把结构化错误转回改造前的 `STORAGE_OP_FAILED` 与中文提示
//! （设置页按 `message` 原文展示，线上形状不变）。

use std::path::PathBuf;

use super::super::types::{codes, storage_err, SaveConfigRequest};
use crate::commands::error::SerializableError;
use crate::security::user_config::AccessScope;
use crate::settings_core::user_config::{
    fields, InvalidReason, UserConfigPatch, UserConfigPatchError,
};

const LOG_TARGET: &str = "stabledge::storage_admin";

/// 命令名，也是落盘失败时 `message` 的前缀（`storage_user_config_save.<step>: <原因>`）。
pub(super) const OP: &str = "storage_user_config_save";

/// `SaveConfigRequest.access_scope` 里表示完全访问的取值，其余一律按受限处理（与改造前一致）。
const ACCESS_SCOPE_FULL: &str = "full";

const MSG_AI_RUNTIME_BUDGET_RANGE: &str = "AI 运行时存储预算必须在 512 MiB 到 1 TiB 之间";
const MSG_BLOB_ITEM_RANGE: &str = "插件 Blob 单文件上限必须在 1 MiB 到 256 MiB 之间";
const MSG_BLOB_TOTAL_RANGE: &str = "插件 Blob 总量上限必须在 64 MiB 到 8 GiB 之间";
const MSG_BLOB_TOTAL_BELOW_ITEM: &str = "插件 Blob 总量上限不得小于单文件上限";
/// 改造前不校验保留天数；现在只在值变了时按 1–365 校验（设置页步进器本来就夹在这个区间）。
const MSG_RETENTION_RANGE: &str = "产出保留天数必须在 1 到 365 天之间";
/// 兜底：`settings_core` 新增了越界字段而这里还没配文案。
const MSG_VALUE_OUT_OF_RANGE: &str = "设置值超出允许范围";

/// 必填字段转成 `Some`（图形版每次整份提交），可选字段原样透传（`None` = 沿用宿主现有值）。
pub(super) fn patch_from_request(request: SaveConfigRequest) -> UserConfigPatch {
    let access_scope = if request.access_scope == ACCESS_SCOPE_FULL {
        AccessScope::Full
    } else {
        AccessScope::Restricted
    };
    UserConfigPatch {
        access_scope: Some(access_scope),
        agent_reads_user_terminal_logs: request.agent_reads_user_terminal_logs,
        cli_unattended_profile: request.cli_unattended_profile,
        prompt_overrides: request.prompt_overrides,
        output_retention_days: Some(request.output_retention_days),
        ai_runtime_budget_bytes: Some(request.ai_runtime_budget_bytes),
        knowledge_base_path: Some(PathBuf::from(request.knowledge_base_path)),
        setup_completed: Some(request.setup_completed),
        allow_unsigned_plugins: request.allow_unsigned_plugins,
        plugin_studio_enabled: request.plugin_studio_enabled,
        plugin_blob_item_limit_bytes: request.plugin_blob_item_limit_bytes,
        plugin_blob_total_limit_bytes: request.plugin_blob_total_limit_bytes,
    }
}

fn range_message(field: &str) -> &'static str {
    match field {
        fields::AI_RUNTIME_BUDGET_BYTES => MSG_AI_RUNTIME_BUDGET_RANGE,
        fields::PLUGIN_BLOB_ITEM_LIMIT_BYTES => MSG_BLOB_ITEM_RANGE,
        fields::PLUGIN_BLOB_TOTAL_LIMIT_BYTES => MSG_BLOB_TOTAL_RANGE,
        fields::OUTPUT_RETENTION_DAYS => MSG_RETENTION_RANGE,
        _ => MSG_VALUE_OUT_OF_RANGE,
    }
}

/// 结构化错误 → 改造前的 IPC 错误。日志只记字段名与区间，不记提示词等内容。
pub(super) fn to_wire(error: UserConfigPatchError) -> SerializableError {
    match error {
        UserConfigPatchError::OutOfRange { field, min, max } => {
            tracing::warn!(target: LOG_TARGET, field, min, max, "user config value out of range");
            SerializableError::new(codes::STORAGE_OP_FAILED, range_message(field))
        }
        UserConfigPatchError::Invalid { field, reason } => {
            tracing::warn!(target: LOG_TARGET, field, "user config value rejected");
            let message = match reason {
                InvalidReason::BlobTotalBelowItem => MSG_BLOB_TOTAL_BELOW_ITEM.to_owned(),
                InvalidReason::PromptOverride(reason)
                | InvalidReason::LegacySharedKbTarget(reason) => reason,
            };
            SerializableError::new(codes::STORAGE_OP_FAILED, message)
        }
        UserConfigPatchError::Storage { step, detail } => {
            storage_err(&format!("{OP}.{step}"), detail)
        }
    }
}

#[cfg(test)]
#[path = "config_wire_tests.rs"]
mod tests;
