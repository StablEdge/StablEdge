//! `settings.prompt_supplement.get/set`（N12）：各管线 role 槽的系统提示词补充，存在 `UserConfig`，写走
//! `settings_core::user_config::apply_patch`（和图形版设置页同一个函数：校验、落盘、推 scope、写后通知）。
//!
//! set 只替换指定管线这一条，别的管线原样保留（与图形版 `PromptOverrideSection` 的写法一致）：内容去掉
//! 首尾空白后为空就是删掉这条。提示词正文不进日志，也不进错误对象。

use serde_json::{json, Value};

use super::{bad_param, errors, state};
use crate::host::context::HostContext;
use crate::prompt::generated_contract::{PromptPipeline, PromptSlot, SCHEMA_VERSION};
use crate::security::user_config::{PromptOverride, PROMPT_OVERRIDE_MAX_CHARS};
use crate::settings_core::user_config::{apply_patch, UserConfigPatch};
use crate::settings_core::SettingsInitiator;
use crate::tui_bridge::protocol::{required_str, BridgeResult};
use crate::tui_bridge::protocol_settings_write::{fields, methods};

pub(super) const METHODS: [&str; 2] = [
    methods::PROMPT_SUPPLEMENT_GET,
    methods::PROMPT_SUPPLEMENT_SET,
];

/// 可补充的管线，固定顺序（[`pipeline_order`] 让 `PromptPipeline` 加了新值时这里编不过）。
const PIPELINES: [PromptPipeline; 5] = [
    PromptPipeline::Chat,
    PromptPipeline::Agent,
    PromptPipeline::Complex,
    PromptPipeline::Subagent,
    PromptPipeline::SubagentOperator,
];

/// 穷举匹配：`PromptPipeline` 多了一个值就编不过，提醒把它加进 [`PIPELINES`]。
const fn pipeline_order(pipeline: PromptPipeline) -> usize {
    match pipeline {
        PromptPipeline::Chat => 0,
        PromptPipeline::Agent => 1,
        PromptPipeline::Complex => 2,
        PromptPipeline::Subagent => 3,
        PromptPipeline::SubagentOperator => 4,
    }
}

const fn pipelines_in_order() -> bool {
    let mut i = 0;
    while i < PIPELINES.len() {
        if pipeline_order(PIPELINES[i]) != i {
            return false;
        }
        i += 1;
    }
    true
}

const _: () = assert!(pipelines_in_order());

pub(super) async fn dispatch(ctx: &HostContext, method: &str, params: &Value) -> BridgeResult {
    if method == methods::PROMPT_SUPPLEMENT_GET {
        let state = state(ctx)?;
        let all = state.user_config.read().await.all_prompt_overrides();
        return Ok(shape(&all));
    }
    set(ctx, params).await
}

fn wire_name<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).unwrap_or(Value::Null)
}

/// 一条管线当前的补充 `{content, enabled}`；没有为 `null`（`base` 就按这个形状比）。
fn item_of(all: &[PromptOverride], pipeline: PromptPipeline) -> Value {
    all.iter()
        .find(|item| item.pipeline == pipeline && item.slot == PromptSlot::Role)
        .map_or(
            Value::Null,
            |item| json!({ fields::CONTENT: item.content, fields::ENABLED: item.enabled }),
        )
}

/// 应答：`{items: [{pipeline, content, enabled}], pipelines, max_chars}`，`items` 按 [`PIPELINES`] 排。
pub(super) fn shape(all: &[PromptOverride]) -> Value {
    let items: Vec<Value> = PIPELINES
        .iter()
        .filter_map(|pipeline| {
            let item = item_of(all, *pipeline);
            (!item.is_null()).then(|| {
                json!({
                    fields::PIPELINE: wire_name(pipeline),
                    fields::CONTENT: item[fields::CONTENT],
                    fields::ENABLED: item[fields::ENABLED],
                })
            })
        })
        .collect();
    let pipelines: Vec<Value> = PIPELINES.iter().map(wire_name).collect();
    json!({
        fields::ITEMS: items,
        fields::PIPELINES: pipelines,
        fields::MAX_CHARS: PROMPT_OVERRIDE_MAX_CHARS,
    })
}

/// 替换 `pipeline` 这一条后的全部补充；`content` 为空时删掉这条。
pub(super) fn replaced(
    all: &[PromptOverride],
    pipeline: PromptPipeline,
    content: &str,
    enabled: bool,
    updated_at: i64,
) -> Vec<PromptOverride> {
    let mut next: Vec<PromptOverride> = all
        .iter()
        .filter(|item| !(item.pipeline == pipeline && item.slot == PromptSlot::Role))
        .cloned()
        .collect();
    if !content.is_empty() {
        next.push(PromptOverride {
            schema_version: SCHEMA_VERSION,
            pipeline,
            slot: PromptSlot::Role,
            content: content.to_owned(),
            enabled,
            updated_at,
        });
    }
    next
}

async fn set(ctx: &HostContext, params: &Value) -> BridgeResult {
    let name = required_str(params, fields::PIPELINE)?;
    let pipeline: PromptPipeline = serde_json::from_value(Value::from(name))
        .map_err(|_| errors::invalid(fields::PIPELINE, name))?;
    let content = params
        .get(fields::CONTENT)
        .and_then(Value::as_str)
        .ok_or_else(|| bad_param(fields::CONTENT))?
        .trim();
    let enabled = match params.get(fields::ENABLED) {
        None => true,
        Some(value) => value.as_bool().ok_or_else(|| bad_param(fields::ENABLED))?,
    };
    let state = state(ctx)?;
    let _guard =
        crate::tui_bridge::manage::write_guard(state, methods::PROMPT_SUPPLEMENT_SET).await?;
    let all = state.user_config.read().await.all_prompt_overrides();
    let current = item_of(&all, pipeline);
    // `base` 这里是这条管线的 `{content, enabled}` 或 `null`（不是对象表），所以直接按键取。
    if let Some(expected) = params.get(fields::BASE) {
        if *expected != current {
            return Err(errors::stale(shape(&all)));
        }
    }
    let wanted = if content.is_empty() {
        Value::Null
    } else {
        json!({ fields::CONTENT: content, fields::ENABLED: enabled })
    };
    if wanted == current {
        return Ok(shape(&all));
    }
    let next = replaced(
        &all,
        pipeline,
        content,
        enabled,
        chrono::Utc::now().timestamp_millis(),
    );
    let patch = UserConfigPatch {
        prompt_overrides: Some(next),
        ..UserConfigPatch::default()
    };
    let saved = apply_patch(ctx, patch, SettingsInitiator::Terminal)
        .await
        .map_err(errors::from_user_config)?;
    Ok(shape(&saved.all_prompt_overrides()))
}

#[cfg(test)]
#[path = "prompt_supplement_tests.rs"]
mod tests;
