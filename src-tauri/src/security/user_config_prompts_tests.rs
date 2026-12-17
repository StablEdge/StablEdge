//! 提示词补充分两个字段落盘、宽容读取（0.4.6 S8）。

use super::*;
use crate::prompt::generated_contract::{PromptPipeline, PromptSlot};
use tempfile::tempdir;

fn addition(pipeline: PromptPipeline, content: &str) -> PromptOverride {
    PromptOverride {
        schema_version: PROMPT_SCHEMA_VERSION,
        pipeline,
        slot: PromptSlot::Role,
        content: content.to_string(),
        enabled: true,
        updated_at: 1,
    }
}

#[test]
fn new_pipelines_are_stored_apart_and_merged_back() {
    let tmp = tempdir().expect("tempdir");
    let all = vec![
        addition(PromptPipeline::Agent, "agent"),
        addition(PromptPipeline::SubagentOperator, "operator"),
    ];
    let mut cfg = UserConfig::default_config(tmp.path());
    (cfg.prompt_overrides, cfg.prompt_overrides_ext) =
        UserConfig::split_prompt_overrides(all.clone()).expect("valid");

    let raw = serde_json::to_value(&cfg).expect("serialize");
    assert_eq!(raw["prompt_overrides"].as_array().map(Vec::len), Some(1));
    assert_eq!(raw["prompt_overrides"][0]["pipeline"], "agent");
    assert_eq!(
        raw["prompt_overrides_ext"][0]["pipeline"],
        "subagent_operator"
    );

    cfg.save(tmp.path()).expect("save");
    let loaded = UserConfig::load_strict(tmp.path()).expect("load");
    assert_eq!(loaded.all_prompt_overrides(), all);
}

#[test]
fn old_format_without_ext_still_loads() {
    let tmp = tempdir().expect("tempdir");
    let mut raw = serde_json::to_value(UserConfig::default_config(tmp.path())).expect("serialize");
    let obj = raw.as_object_mut().expect("object");
    obj.remove("prompt_overrides_ext");
    obj.insert(
        "prompt_overrides".into(),
        serde_json::to_value(vec![addition(PromptPipeline::Chat, "chat")]).expect("value"),
    );
    let cfg: UserConfig = serde_json::from_value(raw).expect("old format parses");
    assert!(cfg.prompt_overrides_ext.is_empty());
    assert_eq!(
        cfg.all_prompt_overrides(),
        vec![addition(PromptPipeline::Chat, "chat")]
    );
}

#[test]
fn unknown_pipelines_are_skipped_instead_of_failing_the_whole_config() {
    let tmp = tempdir().expect("tempdir");
    let mut raw = serde_json::to_value(UserConfig::default_config(tmp.path())).expect("serialize");
    let mut future = serde_json::to_value(addition(PromptPipeline::Agent, "future")).expect("v");
    future["pipeline"] = "from_a_newer_version".into();
    let known = serde_json::to_value(addition(PromptPipeline::Agent, "agent")).expect("v");
    raw["prompt_overrides"] = serde_json::json!([future.clone(), known]);
    raw["prompt_overrides_ext"] = serde_json::json!([future]);
    let cfg: UserConfig = serde_json::from_value(raw).expect("unknown pipeline is skipped");
    assert_eq!(
        cfg.all_prompt_overrides(),
        vec![addition(PromptPipeline::Agent, "agent")]
    );
}
