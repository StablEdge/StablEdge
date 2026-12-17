//! `UserConfigPatch` 的契约：只改带来的字段、越界报准区间、校验顺序与改造前一致、按 section 通知。
//! `apply_patch` 要整份 `AppState`，这里测它的三段纯逻辑（`merge`、`changed_sections`、`persist`）。

use tempfile::tempdir;

use super::*;
use crate::prompt::generated_contract::{PromptPipeline, PromptSlot, SCHEMA_VERSION};
use crate::tui_bridge::protocol_settings_write::sections;

const MIB: u64 = 1024 * 1024;

fn base(user_root: &Path) -> UserConfig {
    let mut config = UserConfig::default_config(user_root);
    config.setup_completed = true;
    config
}

fn addition(pipeline: PromptPipeline, content: &str) -> PromptOverride {
    PromptOverride {
        schema_version: SCHEMA_VERSION,
        pipeline,
        slot: PromptSlot::Role,
        content: content.to_owned(),
        enabled: true,
        updated_at: 1,
    }
}

fn merged(existing: &UserConfig, patch: UserConfigPatch) -> UserConfig {
    merge(existing, patch).map(|m| m.config).expect("merge")
}

fn merge_err(existing: &UserConfig, patch: UserConfigPatch) -> UserConfigPatchError {
    merge(existing, patch).err().expect("merge should fail")
}

fn out_of_range(field: &'static str, min: u64, max: u64) -> UserConfigPatchError {
    UserConfigPatchError::OutOfRange { field, min, max }
}

#[test]
fn empty_patch_changes_nothing() {
    let tmp = tempdir().expect("tempdir");
    let existing = base(tmp.path());
    let next = merged(&existing, UserConfigPatch::default());
    assert_eq!(
        serde_json::to_value(&next).expect("serialize"),
        serde_json::to_value(&existing).expect("serialize")
    );
    assert!(changed_sections(&existing, &next).is_empty());
}

#[test]
fn partial_patch_changes_only_carried_fields() {
    let tmp = tempdir().expect("tempdir");
    let mut existing = base(tmp.path());
    existing.resident_plugin_ids = vec!["kept".to_owned()];
    let patch = UserConfigPatch {
        agent_reads_user_terminal_logs: Some(false),
        output_retention_days: Some(7),
        ..UserConfigPatch::default()
    };
    let next = merged(&existing, patch);

    let mut expected = serde_json::to_value(&existing).expect("serialize");
    expected[fields::AGENT_READS_USER_TERMINAL_LOGS] = false.into();
    expected[fields::OUTPUT_RETENTION_DAYS] = 7.into();
    assert_eq!(serde_json::to_value(&next).expect("serialize"), expected);
}

#[test]
fn every_range_reports_its_own_bounds() {
    let tmp = tempdir().expect("tempdir");
    let existing = base(tmp.path());
    let ai = (AI_RUNTIME_BUDGET_MIN_BYTES, AI_RUNTIME_BUDGET_MAX_BYTES);
    for budget in [ai.0 - 1, ai.1 + 1] {
        let patch = UserConfigPatch {
            ai_runtime_budget_bytes: Some(budget),
            ..UserConfigPatch::default()
        };
        assert_eq!(
            merge_err(&existing, patch),
            out_of_range(fields::AI_RUNTIME_BUDGET_BYTES, ai.0, ai.1)
        );
    }
    let item = (PLUGIN_BLOB_ITEM_MIN_BYTES, PLUGIN_BLOB_ITEM_MAX_BYTES);
    for bytes in [item.0 - 1, item.1 + 1] {
        let patch = UserConfigPatch {
            plugin_blob_item_limit_bytes: Some(bytes),
            ..UserConfigPatch::default()
        };
        assert_eq!(
            merge_err(&existing, patch),
            out_of_range(fields::PLUGIN_BLOB_ITEM_LIMIT_BYTES, item.0, item.1)
        );
    }
    let total = (PLUGIN_BLOB_TOTAL_MIN_BYTES, PLUGIN_BLOB_TOTAL_MAX_BYTES);
    for bytes in [total.0 - 1, total.1 + 1] {
        let patch = UserConfigPatch {
            plugin_blob_total_limit_bytes: Some(bytes),
            ..UserConfigPatch::default()
        };
        assert_eq!(
            merge_err(&existing, patch),
            out_of_range(fields::PLUGIN_BLOB_TOTAL_LIMIT_BYTES, total.0, total.1)
        );
    }
    let days = (
        u64::from(OUTPUT_RETENTION_MIN_DAYS),
        u64::from(OUTPUT_RETENTION_MAX_DAYS),
    );
    for value in [OUTPUT_RETENTION_MIN_DAYS - 1, OUTPUT_RETENTION_MAX_DAYS + 1] {
        let patch = UserConfigPatch {
            output_retention_days: Some(value),
            ..UserConfigPatch::default()
        };
        assert_eq!(
            merge_err(&existing, patch),
            out_of_range(fields::OUTPUT_RETENTION_DAYS, days.0, days.1)
        );
    }
}

#[test]
fn range_edges_are_inclusive() {
    let tmp = tempdir().expect("tempdir");
    let existing = base(tmp.path());
    for (budget, days) in [
        (AI_RUNTIME_BUDGET_MIN_BYTES, OUTPUT_RETENTION_MIN_DAYS),
        (AI_RUNTIME_BUDGET_MAX_BYTES, OUTPUT_RETENTION_MAX_DAYS),
    ] {
        let patch = UserConfigPatch {
            ai_runtime_budget_bytes: Some(budget),
            output_retention_days: Some(days),
            ..UserConfigPatch::default()
        };
        let next = merged(&existing, patch);
        assert_eq!(next.ai_runtime_budget_bytes, budget);
        assert_eq!(next.output_retention_days, days);
    }
}

#[test]
fn unchanged_legacy_retention_does_not_block_other_fields() {
    let tmp = tempdir().expect("tempdir");
    let mut existing = base(tmp.path());
    existing.output_retention_days = OUTPUT_RETENTION_MAX_DAYS + 1;
    let patch = UserConfigPatch {
        output_retention_days: Some(existing.output_retention_days),
        allow_unsigned_plugins: Some(false),
        ..UserConfigPatch::default()
    };
    let next = merged(&existing, patch);
    assert!(!next.allow_unsigned_plugins);
    assert_eq!(next.output_retention_days, existing.output_retention_days);
}

#[test]
fn blob_total_below_item_is_invalid_on_total() {
    let tmp = tempdir().expect("tempdir");
    let existing = base(tmp.path());
    let patch = UserConfigPatch {
        plugin_blob_item_limit_bytes: Some(PLUGIN_BLOB_ITEM_MAX_BYTES),
        plugin_blob_total_limit_bytes: Some(PLUGIN_BLOB_TOTAL_MIN_BYTES),
        ..UserConfigPatch::default()
    };
    assert_eq!(
        merge_err(&existing, patch),
        UserConfigPatchError::Invalid {
            field: fields::PLUGIN_BLOB_TOTAL_LIMIT_BYTES,
            reason: InvalidReason::BlobTotalBelowItem,
        }
    );
}

#[test]
fn bad_prompts_and_legacy_kb_are_invalid() {
    let tmp = tempdir().expect("tempdir");
    let existing = base(tmp.path());
    let duplicate = addition(PromptPipeline::Agent, "same slot");
    let patch = UserConfigPatch {
        prompt_overrides: Some(vec![duplicate.clone(), duplicate]),
        ..UserConfigPatch::default()
    };
    assert!(matches!(
        merge_err(&existing, patch),
        UserConfigPatchError::Invalid {
            field: fields::PROMPT_OVERRIDES,
            reason: InvalidReason::PromptOverride(_),
        }
    ));
    let patch = UserConfigPatch {
        knowledge_base_path: Some(crate::storage::paths_ext::legacy_shared_kb_path()),
        ..UserConfigPatch::default()
    };
    assert!(matches!(
        merge_err(&existing, patch),
        UserConfigPatchError::Invalid {
            field: fields::KNOWLEDGE_BASE_PATH,
            reason: InvalidReason::LegacySharedKbTarget(_),
        }
    ));
}

#[test]
fn checks_run_in_the_original_order() {
    let tmp = tempdir().expect("tempdir");
    let existing = base(tmp.path());
    let patch = UserConfigPatch {
        ai_runtime_budget_bytes: Some(0),
        plugin_blob_item_limit_bytes: Some(0),
        output_retention_days: Some(0),
        ..UserConfigPatch::default()
    };
    assert!(matches!(
        merge_err(&existing, patch),
        UserConfigPatchError::OutOfRange {
            field: fields::AI_RUNTIME_BUDGET_BYTES,
            ..
        }
    ));
}

#[test]
fn prompts_survive_a_patch_without_them() {
    let tmp = tempdir().expect("tempdir");
    let mut existing = base(tmp.path());
    let all = vec![
        addition(PromptPipeline::Agent, "agent"),
        addition(PromptPipeline::SubagentOperator, "operator"),
    ];
    (existing.prompt_overrides, existing.prompt_overrides_ext) =
        UserConfig::split_prompt_overrides(all.clone()).expect("valid");
    let patch = UserConfigPatch {
        access_scope: Some(AccessScope::Full),
        ..UserConfigPatch::default()
    };
    assert_eq!(merged(&existing, patch).all_prompt_overrides(), all);
}

#[test]
fn changes_are_grouped_by_section_in_fixed_order() {
    let tmp = tempdir().expect("tempdir");
    let existing = base(tmp.path());
    let patch = UserConfigPatch {
        output_retention_days: Some(9),
        plugin_blob_item_limit_bytes: Some(2 * MIB),
        prompt_overrides: Some(vec![addition(PromptPipeline::Agent, "extra")]),
        access_scope: Some(AccessScope::Full),
        ..UserConfigPatch::default()
    };
    let next = merged(&existing, patch);
    assert_eq!(
        changed_sections(&existing, &next),
        vec![
            (sections::SAFETY, vec![fields::ACCESS_SCOPE]),
            (sections::PROMPT_SUPPLEMENT, vec![fields::PROMPT_OVERRIDES]),
            (
                sections::STORAGE,
                vec![
                    fields::OUTPUT_RETENTION_DAYS,
                    fields::PLUGIN_BLOB_ITEM_LIMIT_BYTES
                ]
            ),
        ]
    );
}

#[test]
fn initial_setup_follows_the_stored_flag() {
    let tmp = tempdir().expect("tempdir");
    let fresh = UserConfig::default_config(tmp.path());
    let patch = UserConfigPatch {
        setup_completed: Some(true),
        ..UserConfigPatch::default()
    };
    assert!(merge(&fresh, patch.clone()).expect("merge").initial_setup);
    assert!(
        !merge(&base(tmp.path()), patch)
            .expect("merge")
            .initial_setup
    );
}

#[test]
fn persist_bootstraps_kb_and_round_trips() {
    let tmp = tempdir().expect("tempdir");
    let mut config = base(tmp.path());
    config.output_retention_days = 11;
    persist(&config, true, tmp.path()).expect("persist");
    assert!(config.knowledge_base_path.is_dir());
    let loaded = UserConfig::load_strict(tmp.path()).expect("load");
    assert_eq!(loaded.output_retention_days, 11);
    assert!(loaded.setup_completed);
}

#[test]
fn persist_refuses_to_recreate_an_offline_external_kb() {
    let tmp = tempdir().expect("tempdir");
    let mut config = base(tmp.path());
    config.knowledge_base_path = tmp.path().join("offline").join("kb");
    let err = persist(&config, false, tmp.path()).expect_err("must fail");
    assert!(matches!(
        err,
        UserConfigPatchError::Storage {
            step: steps::ENSURE_DIRECTORIES,
            ..
        }
    ));
    assert!(!config.knowledge_base_path.exists());
}
