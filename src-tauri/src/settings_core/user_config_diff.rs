//! 写入前后两份 `UserConfig` 差在哪：决定发哪几条 `settings_changed`。

use super::fields;
use crate::security::user_config::UserConfig;
use crate::tui_bridge::protocol_settings_write::sections;

fn names_of(flags: &[(&'static str, bool)]) -> Vec<&'static str> {
    flags
        .iter()
        .filter_map(|(name, changed)| changed.then_some(*name))
        .collect()
}

/// 按 safety → prompt_supplement → storage 的固定顺序，只列有变化的 section 和其中变了的字段。
/// 补丁字段以外的 `UserConfig` 字段不归这里管（各自的写入函数自己通知）。
pub(crate) fn changed_sections(
    old: &UserConfig,
    new: &UserConfig,
) -> Vec<(&'static str, Vec<&'static str>)> {
    let safety = names_of(&[
        (fields::ACCESS_SCOPE, old.access_scope != new.access_scope),
        (
            fields::AGENT_READS_USER_TERMINAL_LOGS,
            old.agent_reads_user_terminal_logs != new.agent_reads_user_terminal_logs,
        ),
        (
            fields::CLI_UNATTENDED_PROFILE,
            old.cli_unattended_profile != new.cli_unattended_profile,
        ),
    ]);
    let prompts = names_of(&[(
        fields::PROMPT_OVERRIDES,
        old.all_prompt_overrides() != new.all_prompt_overrides(),
    )]);
    let storage = names_of(&[
        (
            fields::OUTPUT_RETENTION_DAYS,
            old.output_retention_days != new.output_retention_days,
        ),
        (
            fields::AI_RUNTIME_BUDGET_BYTES,
            old.ai_runtime_budget_bytes != new.ai_runtime_budget_bytes,
        ),
        (
            fields::KNOWLEDGE_BASE_PATH,
            old.knowledge_base_path != new.knowledge_base_path,
        ),
        (
            fields::SETUP_COMPLETED,
            old.setup_completed != new.setup_completed,
        ),
        (
            fields::ALLOW_UNSIGNED_PLUGINS,
            old.allow_unsigned_plugins != new.allow_unsigned_plugins,
        ),
        (
            fields::PLUGIN_STUDIO_ENABLED,
            old.plugin_studio_enabled != new.plugin_studio_enabled,
        ),
        (
            fields::PLUGIN_BLOB_ITEM_LIMIT_BYTES,
            old.plugin_blob_item_limit_bytes != new.plugin_blob_item_limit_bytes,
        ),
        (
            fields::PLUGIN_BLOB_TOTAL_LIMIT_BYTES,
            old.plugin_blob_total_limit_bytes != new.plugin_blob_total_limit_bytes,
        ),
    ]);
    [
        (sections::SAFETY, safety),
        (sections::PROMPT_SUPPLEMENT, prompts),
        (sections::STORAGE, storage),
    ]
    .into_iter()
    .filter(|(_, names)| !names.is_empty())
    .collect()
}
