//! 提示词补充的落盘形状（0.4.6 S8）。
//!
//! 对外（设置页、sidecar）始终是一个列表；落盘分两个字段：
//! - `prompt_overrides`：0.4.6 及以前的宿主认识的管线；
//! - `prompt_overrides_ext`：之后新增的管线（目前只有 `subagent_operator`）。
//!
//! 老宿主的 `PromptPipeline` 没有兜底分支，在 `prompt_overrides` 里见到不认识的值会让整份
//! user_config 解析失败；新字段老宿主会忽略（`UserConfig` 没有 deny_unknown_fields），降级时
//! 只丢新管线那几条补充。本版起两个字段都按 [`deserialize_lenient`] 读：遇到不认识的管线跳过
//! 并打 warn，以后再加管线就不必每次开新字段（ext 仍要留着，兜住 0.4.6 的降级）。

use super::{PromptOverride, UserConfig};
use crate::prompt::generated_contract::PromptPipeline;
use serde::{Deserialize, Deserializer};

/// `(prompt_overrides, prompt_overrides_ext)` 两个落盘字段。
pub type SplitOverrides = (Vec<PromptOverride>, Vec<PromptOverride>);

/// 0.4.6 的宿主不认识、要存进 `prompt_overrides_ext` 的管线。
fn stored_in_ext(pipeline: PromptPipeline) -> bool {
    matches!(pipeline, PromptPipeline::SubagentOperator)
}

/// 读提示词补充：管线不认识的条目（更新的版本写的）跳过并打 warn，其余错误照常报。
pub(super) fn deserialize_lenient<'de, D>(deserializer: D) -> Result<Vec<PromptOverride>, D::Error>
where
    D: Deserializer<'de>,
{
    let raw = Vec::<serde_json::Value>::deserialize(deserializer)?;
    let mut out = Vec::with_capacity(raw.len());
    for item in raw {
        let pipeline = item
            .get("pipeline")
            .cloned()
            .unwrap_or(serde_json::Value::Null);
        if serde_json::from_value::<PromptPipeline>(pipeline.clone()).is_err() {
            tracing::warn!(%pipeline, "user_config: 跳过不认识的提示词补充管线");
            continue;
        }
        out.push(serde_json::from_value(item).map_err(serde::de::Error::custom)?);
    }
    Ok(out)
}

impl UserConfig {
    /// 全部提示词补充（两个落盘字段合并），设置页和 sidecar 看到的就是它。
    pub fn all_prompt_overrides(&self) -> Vec<PromptOverride> {
        self.prompt_overrides
            .iter()
            .chain(&self.prompt_overrides_ext)
            .cloned()
            .collect()
    }

    /// 先按合并后的整份校验（重复管线/槽位等），再按落盘字段拆成
    /// `(prompt_overrides, prompt_overrides_ext)`。
    pub fn split_prompt_overrides(all: Vec<PromptOverride>) -> Result<SplitOverrides, String> {
        Self::validate_prompt_overrides(&all)?;
        Ok(all
            .into_iter()
            .partition(|item| !stored_in_ext(item.pipeline)))
    }
}
