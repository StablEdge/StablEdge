//! `settings_core` 的结构化错误 → §90 的桥错误（带 `message_key`、`field`、`min`/`max` 等平铺字段）。
//! 落盘失败的底层原因只进宿主日志（可能含路径），不进应答。

use serde_json::{json, Value};

use crate::settings_core::general::GeneralError;
use crate::settings_core::user_config::{InvalidReason, UserConfigPatchError};
use crate::thread_access_scope::write::WriteError as ScopeWriteError;
use crate::thread_safety::write::WriteError as ConfirmationError;
use crate::tui_bridge::protocol::settings::codes::SETTINGS_UNAVAILABLE;
use crate::tui_bridge::protocol::BridgeError;
use crate::tui_bridge::protocol_settings_write::{codes, fields};
use crate::tui_bridge::settings::keys::SETTINGS_UNAVAILABLE as UNAVAILABLE_KEY;
use crate::tui_bridge::text::localized;
use crate::tui_bridge::LOG_TARGET;

/// 文案键（`tui.json` 的 `bridge.settings.*`）。
pub(in crate::tui_bridge) mod keys {
    pub const CONFIRM_LOOSEN: &str = "tui:bridge.settings.confirmLoosen";
    pub const HOST_ONLY: &str = "tui:bridge.settings.hostOnly";
    pub const INVALID: &str = "tui:bridge.settings.invalid";
    pub const OUT_OF_RANGE: &str = "tui:bridge.settings.outOfRange";
    pub const PARTIAL: &str = "tui:bridge.settings.partial";
    pub const STALE: &str = "tui:bridge.settings.stale";
    pub const WRITE_FAILED: &str = "tui:bridge.settings.writeFailed";
}

/// 文案插值参数名。
const PARAM_FIELD: &str = "field";
const PARAM_MIN: &str = "min";
const PARAM_MAX: &str = "max";

/// Blob 总量小于单文件（`detail`）。
const DETAIL_BLOB_TOTAL_BELOW_ITEM: &str = "total limit is below the item limit";
/// 对话不存在（`detail`）。
const DETAIL_THREAD_NOT_FOUND: &str = "thread not found";

/// 宿主或 sidecar 还没就绪（沿用只读设置的 §81 码）。
pub(super) fn unavailable() -> BridgeError {
    localized(SETTINGS_UNAVAILABLE, UNAVAILABLE_KEY, &[])
}

pub(super) fn out_of_range(field: &str, min: u64, max: u64) -> BridgeError {
    let (min_text, max_text) = (min.to_string(), max.to_string());
    localized(
        codes::SETTINGS_OUT_OF_RANGE,
        keys::OUT_OF_RANGE,
        &[
            (PARAM_FIELD, field),
            (PARAM_MIN, &min_text),
            (PARAM_MAX, &max_text),
        ],
    )
    .with_field(fields::FIELD, field)
    .with_field(fields::MIN, min)
    .with_field(fields::MAX, max)
}

pub(super) fn invalid(field: &str, detail: &str) -> BridgeError {
    localized(
        codes::SETTINGS_INVALID,
        keys::INVALID,
        &[(PARAM_FIELD, field)],
    )
    .with_field(fields::FIELD, field)
    .with_field(fields::DETAIL, detail)
}

pub(super) fn write_failed() -> BridgeError {
    localized(codes::SETTINGS_WRITE_FAILED, keys::WRITE_FAILED, &[])
}

/// 带了 `base` 但当前值不同：`current` 是这个 section 当前的应答形状。
pub(super) fn stale(current: Value) -> BridgeError {
    localized(codes::SETTINGS_STALE, keys::STALE, &[]).with_field(fields::CURRENT, current)
}

pub(super) fn host_only(field: &str) -> BridgeError {
    localized(codes::SETTINGS_HOST_ONLY, keys::HOST_ONLY, &[]).with_field(fields::FIELD, field)
}

/// 跨存储写到一半失败：`applied` 已写好，`failed` 那一项没写成（`code` 是它本来的错误码）。
pub(super) fn partial(applied: &[&str], failed_field: &str, failed: &BridgeError) -> BridgeError {
    localized(codes::SETTINGS_PARTIAL, keys::PARTIAL, &[])
        .with_field(fields::APPLIED, json!(applied))
        .with_field(
            fields::FAILED,
            json!({ fields::FIELD: failed_field, fields::CODE: failed.code }),
        )
}

/// `settings_core::general` 的错误。`Stale` 由各 section 自己拼当前值，这里按整份 `data` 回。
pub(super) fn from_general(error: GeneralError) -> BridgeError {
    match error {
        GeneralError::Unavailable(reason) => {
            tracing::debug!(target: LOG_TARGET, %reason, "general settings unavailable");
            unavailable()
        }
        GeneralError::HostOnly { field } => host_only(field),
        GeneralError::OutOfRange { field, min, max } => out_of_range(field, min, max),
        GeneralError::Invalid { field, detail } => invalid(&field, &detail),
        GeneralError::Stale { current } => stale(current),
        GeneralError::Storage(reason) => {
            tracing::warn!(target: LOG_TARGET, %reason, "general settings persist failed");
            write_failed()
        }
    }
}

/// `settings_core::user_config::apply_patch` 的错误。
pub(super) fn from_user_config(error: UserConfigPatchError) -> BridgeError {
    match error {
        UserConfigPatchError::OutOfRange { field, min, max } => out_of_range(field, min, max),
        UserConfigPatchError::Invalid { field, reason } => {
            let detail = match &reason {
                InvalidReason::BlobTotalBelowItem => DETAIL_BLOB_TOTAL_BELOW_ITEM,
                InvalidReason::PromptOverride(text) | InvalidReason::LegacySharedKbTarget(text) => {
                    text.as_str()
                }
            };
            invalid(field, detail)
        }
        UserConfigPatchError::Storage { step, detail } => {
            tracing::warn!(target: LOG_TARGET, step, %detail, "user config persist failed");
            write_failed()
        }
    }
}

/// 执行确认开关（`thread_safety::global::set_global`）的错误：PUT sidecar 失败按没就绪回。
pub(super) fn from_confirmation(error: ConfirmationError) -> BridgeError {
    match error {
        ConfirmationError::Global(reason) => {
            tracing::warn!(target: LOG_TARGET, %reason, "confirmation toggle not written");
            unavailable()
        }
        ConfirmationError::Storage(reason) => {
            tracing::warn!(target: LOG_TARGET, %reason, "confirmation revision persist failed");
            write_failed()
        }
    }
}

/// 单对话访问范围（`thread_access_scope::write`）的错误。
pub(super) fn from_thread_scope(error: ScopeWriteError) -> BridgeError {
    match error {
        ScopeWriteError::NotFound => invalid(fields::THREAD_ID, DETAIL_THREAD_NOT_FOUND),
        ScopeWriteError::Storage(reason) => {
            tracing::warn!(target: LOG_TARGET, %reason, "thread access scope persist failed");
            write_failed()
        }
    }
}

#[cfg(test)]
#[path = "errors_tests.rs"]
mod tests;
