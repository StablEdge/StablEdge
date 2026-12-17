use super::*;
use crate::security::user_config::UserConfig;

const EARLIER: i64 = 1;
const LATER: i64 = 2;

fn item(pipeline: PromptPipeline, content: &str, enabled: bool) -> PromptOverride {
    PromptOverride {
        schema_version: SCHEMA_VERSION,
        pipeline,
        slot: PromptSlot::Role,
        content: content.to_owned(),
        enabled,
        updated_at: EARLIER,
    }
}

#[test]
fn replaced_only_touches_the_given_pipeline() {
    let all = vec![
        item(PromptPipeline::Chat, "chat", true),
        item(PromptPipeline::Agent, "agent", true),
    ];
    let next = replaced(&all, PromptPipeline::Agent, "new", false, LATER);
    assert_eq!(next.len(), 2);
    assert_eq!(next[0], all[0]);
    let agent = next
        .iter()
        .find(|entry| entry.pipeline == PromptPipeline::Agent);
    assert_eq!(agent.map(|entry| entry.content.as_str()), Some("new"));
    assert_eq!(agent.map(|entry| entry.enabled), Some(false));
    assert_eq!(agent.map(|entry| entry.updated_at), Some(LATER));
}

#[test]
fn empty_content_deletes_the_entry() {
    let all = vec![
        item(PromptPipeline::Chat, "chat", true),
        item(PromptPipeline::Agent, "agent", true),
    ];
    let next = replaced(&all, PromptPipeline::Chat, "", true, LATER);
    assert_eq!(next, vec![all[1].clone()]);
    // 本来没有的管线删一次也不出错。
    assert_eq!(
        replaced(&next, PromptPipeline::Complex, "", true, LATER),
        next
    );
}

#[test]
fn new_pipelines_still_land_in_the_ext_field() {
    let all = vec![item(PromptPipeline::Chat, "chat", true)];
    let next = replaced(&all, PromptPipeline::SubagentOperator, "op", true, LATER);
    let (legacy, ext) = UserConfig::split_prompt_overrides(next).unwrap_or_default();
    assert_eq!(legacy, all);
    assert_eq!(ext.len(), 1);
    assert_eq!(ext[0].pipeline, PromptPipeline::SubagentOperator);
}

#[test]
fn shape_orders_items_by_pipeline_and_lists_all_pipelines() {
    let all = vec![
        item(PromptPipeline::SubagentOperator, "op", false),
        item(PromptPipeline::Chat, "chat", true),
    ];
    let body = shape(&all);
    assert_eq!(body[fields::ITEMS][0][fields::PIPELINE], "chat");
    assert_eq!(
        body[fields::ITEMS][1][fields::PIPELINE],
        "subagent_operator"
    );
    assert_eq!(body[fields::ITEMS][1][fields::ENABLED], false);
    assert_eq!(
        body[fields::PIPELINES],
        serde_json::json!(["chat", "agent", "complex", "subagent", "subagent_operator"])
    );
    assert_eq!(body[fields::MAX_CHARS], PROMPT_OVERRIDE_MAX_CHARS);
}

#[test]
fn item_of_is_the_base_shape() {
    let all = vec![item(PromptPipeline::Agent, "agent", true)];
    assert_eq!(
        item_of(&all, PromptPipeline::Agent),
        serde_json::json!({"content": "agent", "enabled": true})
    );
    assert!(item_of(&all, PromptPipeline::Chat).is_null());
}
