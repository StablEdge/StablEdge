//! 图形版线上形状不变：请求映射成补丁、错误码与中文提示和改造前逐字一致。

use serde_json::json;
use tempfile::tempdir;

use super::*;
use crate::security::user_config::{
    UserConfig, AI_RUNTIME_BUDGET_MAX_BYTES, AI_RUNTIME_BUDGET_MIN_BYTES,
    PLUGIN_BLOB_ITEM_MAX_BYTES, PLUGIN_BLOB_ITEM_MIN_BYTES, PLUGIN_BLOB_TOTAL_MAX_BYTES,
    PLUGIN_BLOB_TOTAL_MIN_BYTES,
};
use crate::settings_core::user_config::{merge, steps};

/// 改造前 `storage_user_config_save` 的原文，逐字对照。
const LEGACY_CODE: &str = "STORAGE_OP_FAILED";
const LEGACY_AI_BUDGET: &str = "AI 运行时存储预算必须在 512 MiB 到 1 TiB 之间";
const LEGACY_BLOB_ITEM: &str = "插件 Blob 单文件上限必须在 1 MiB 到 256 MiB 之间";
const LEGACY_BLOB_TOTAL: &str = "插件 Blob 总量上限必须在 64 MiB 到 8 GiB 之间";
const LEGACY_BLOB_BELOW: &str = "插件 Blob 总量上限不得小于单文件上限";

fn request(extra: serde_json::Value) -> SaveConfigRequest {
    let mut raw = json!({
        "knowledge_base_path": "kb",
        "access_scope": "restricted",
        "setup_completed": true,
    });
    if let (Some(target), Some(extra)) = (raw.as_object_mut(), extra.as_object()) {
        target.extend(extra.clone());
    }
    serde_json::from_value(raw).expect("request")
}

fn wire_error(existing: &UserConfig, extra: serde_json::Value) -> SerializableError {
    let error = merge(existing, patch_from_request(request(extra)))
        .err()
        .expect("must be rejected");
    to_wire(error)
}

#[test]
fn required_fields_become_some_and_optional_ones_pass_through() {
    let patch = patch_from_request(request(json!({})));
    assert_eq!(patch.access_scope, Some(AccessScope::Restricted));
    assert_eq!(patch.knowledge_base_path, Some(PathBuf::from("kb")));
    assert_eq!(patch.setup_completed, Some(true));
    assert_eq!(patch.output_retention_days, Some(30));
    assert_eq!(
        patch.ai_runtime_budget_bytes,
        Some(UserConfig::default_ai_runtime_budget_bytes())
    );
    assert_eq!(patch.plugin_blob_item_limit_bytes, None);
    assert_eq!(patch.plugin_blob_total_limit_bytes, None);
    assert_eq!(patch.allow_unsigned_plugins, None);
    assert_eq!(patch.plugin_studio_enabled, None);
    assert_eq!(patch.agent_reads_user_terminal_logs, None);
    assert!(patch.prompt_overrides.is_none());
}

#[test]
fn only_full_means_full_access() {
    for (raw, expected) in [
        ("full", AccessScope::Full),
        ("restricted", AccessScope::Restricted),
        ("anything", AccessScope::Restricted),
    ] {
        let patch = patch_from_request(request(json!({ "access_scope": raw })));
        assert_eq!(patch.access_scope, Some(expected));
    }
}

#[test]
fn range_errors_keep_the_legacy_code_and_text() {
    let tmp = tempdir().expect("tempdir");
    let existing = UserConfig::default_config(tmp.path());
    let cases = [
        (
            json!({ "ai_runtime_budget_bytes": AI_RUNTIME_BUDGET_MIN_BYTES - 1 }),
            LEGACY_AI_BUDGET,
        ),
        (
            json!({ "ai_runtime_budget_bytes": AI_RUNTIME_BUDGET_MAX_BYTES + 1 }),
            LEGACY_AI_BUDGET,
        ),
        (
            json!({ "plugin_blob_item_limit_bytes": PLUGIN_BLOB_ITEM_MIN_BYTES - 1 }),
            LEGACY_BLOB_ITEM,
        ),
        (
            json!({ "plugin_blob_item_limit_bytes": PLUGIN_BLOB_ITEM_MAX_BYTES + 1 }),
            LEGACY_BLOB_ITEM,
        ),
        (
            json!({ "plugin_blob_total_limit_bytes": PLUGIN_BLOB_TOTAL_MIN_BYTES - 1 }),
            LEGACY_BLOB_TOTAL,
        ),
        (
            json!({ "plugin_blob_total_limit_bytes": PLUGIN_BLOB_TOTAL_MAX_BYTES + 1 }),
            LEGACY_BLOB_TOTAL,
        ),
        (
            json!({
                "plugin_blob_item_limit_bytes": PLUGIN_BLOB_ITEM_MAX_BYTES,
                "plugin_blob_total_limit_bytes": PLUGIN_BLOB_TOTAL_MIN_BYTES,
            }),
            LEGACY_BLOB_BELOW,
        ),
    ];
    for (extra, message) in cases {
        let error = wire_error(&existing, extra);
        assert_eq!(error.code, LEGACY_CODE);
        assert_eq!(error.message, message);
        assert!(!error.retryable);
    }
}

#[test]
fn retention_out_of_range_gets_its_own_text() {
    let tmp = tempdir().expect("tempdir");
    let existing = UserConfig::default_config(tmp.path());
    let error = wire_error(&existing, json!({ "output_retention_days": 0 }));
    assert_eq!(error.code, LEGACY_CODE);
    assert_eq!(error.message, MSG_RETENTION_RANGE);
}

#[test]
fn string_reasons_pass_through_unchanged() {
    for reason in [
        InvalidReason::PromptOverride("duplicate prompt override pipeline/slot".to_owned()),
        InvalidReason::LegacySharedKbTarget("legacy target".to_owned()),
    ] {
        let expected = match &reason {
            InvalidReason::PromptOverride(text) | InvalidReason::LegacySharedKbTarget(text) => {
                text.clone()
            }
            InvalidReason::BlobTotalBelowItem => unreachable!(),
        };
        let error = to_wire(UserConfigPatchError::Invalid {
            field: fields::PROMPT_OVERRIDES,
            reason,
        });
        assert_eq!(error.code, LEGACY_CODE);
        assert_eq!(error.message, expected);
    }
}

#[test]
fn storage_failures_keep_the_op_step_prefix() {
    let error = to_wire(UserConfigPatchError::Storage {
        step: steps::SAVE,
        detail: "Write user_config error: disk full".to_owned(),
    });
    assert_eq!(error.code, LEGACY_CODE);
    assert_eq!(
        error.message,
        "storage_user_config_save.save: Write user_config error: disk full"
    );
}
