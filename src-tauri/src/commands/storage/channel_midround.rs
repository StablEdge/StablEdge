//! 渠道（无界面）轮次里的轮中送达段：形状、回合编号与历史回放，与前端同一套约定。
//!
//! 前端（`entities/chat/midRoundDelivery.ts` + `stores/streamHandlers/streamMidRoundDelivery.ts`）
//! 把一次轮中送达写成一条系统轮用户段：turnId `<root>-steer-N`，metadata 带 `systemOrigin`、
//! `midRoundDelivery`（协议 `MidRoundDeliveryMarker`）与 `modelContent`（与 content 不同时才写），
//! 之后的回答换到 `<root>-run-N`。渠道对话存进同一张表、由同一套组件渲染，所以这里照抄：
//! 桌面端打开渠道对话时同样画出「轮中送达」提示条，下一轮历史里同样回放模型当时看到的全文。
//!
//! 纯函数，不碰库；由 [`super::channel_segments::merge_turn`] / `channel_history::history_from_segments` 调用，
//! 送达段本身由 headless 轮的 `TurnTranscript`（`commands/agent/headless_midround.rs`）攒出。

use crate::commands::agent::generated_midround_delivery::{
    MidRoundDelivery, MidRoundDeliveryMarker,
};

use super::channel_segments::{TurnSegment, ROLE_USER};

const STEER_SUFFIX: &str = "-steer-";
const RUN_SUFFIX: &str = "-run-";
/// 段 metadata 的键，与前端 `MID_ROUND_DELIVERY_METADATA_KEY` / 系统轮来源键同值。
pub(crate) const MID_ROUND_DELIVERY_METADATA_KEY: &str = "midRoundDelivery";
const SYSTEM_ORIGIN_METADATA_KEY: &str = "systemOrigin";
const MODEL_CONTENT_METADATA_KEY: &str = "modelContent";
const DELIVERY_ID_FIELD: &str = "delivery_id";

/// 一次轮中送达的用户段（content = 展示原文，modelContent = 模型看到的全文，不同时才写）。
pub(crate) fn delivery_segment(delivery: &MidRoundDelivery) -> TurnSegment {
    let marker = MidRoundDeliveryMarker {
        delivery_id: delivery.delivery_id.clone(),
        worker_ids: delivery.worker_ids.clone(),
    };
    let mut metadata = serde_json::json!({
        SYSTEM_ORIGIN_METADATA_KEY: delivery.system_origin,
        MID_ROUND_DELIVERY_METADATA_KEY: marker,
    });
    if delivery.model_content != delivery.content {
        metadata[MODEL_CONTENT_METADATA_KEY] = serde_json::json!(delivery.model_content);
    }
    TurnSegment::user(delivery.content.clone(), metadata)
}

/// 段上的送达 id；不是轮中送达段时为 None。
pub(crate) fn delivery_id_of(segment: &TurnSegment) -> Option<&str> {
    segment
        .metadata
        .as_ref()?
        .get(MID_ROUND_DELIVERY_METADATA_KEY)?
        .get(DELIVERY_ID_FIELD)?
        .as_str()
        .filter(|id| !id.is_empty())
}

fn numbered_suffix(rest: &str, suffix: &str) -> bool {
    rest.strip_prefix(suffix)
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// `turn_id` 是否属于以 `root` 起头的这一轮（root 本身，或送达切出来的 steer / run 回合）。
pub(crate) fn belongs_to_turn(turn_id: &str, root: &str) -> bool {
    match turn_id.strip_prefix(root) {
        Some("") => true,
        Some(rest) => numbered_suffix(rest, STEER_SUFFIX) || numbered_suffix(rest, RUN_SUFFIX),
        None => false,
    }
}

/// 每段落在哪个回合：送达段各占 `<root>-steer-N`，之后的段落到 `<root>-run-N`，之前的留在 root。
pub(crate) fn turn_ids(root: &str, segments: &[TurnSegment]) -> Vec<String> {
    let mut run = 0usize;
    let mut current = root.to_owned();
    segments
        .iter()
        .map(|segment| {
            if segment.role != ROLE_USER {
                return current.clone();
            }
            run += 1;
            current = format!("{root}{RUN_SUFFIX}{run}");
            format!("{root}{STEER_SUFFIX}{run}")
        })
        .collect()
}

/// 历史里这段该回放的正文：有 `metadata.modelContent` 时用它（模型当时看到的全文），否则用 content。
pub(crate) fn history_content(segment: &serde_json::Value) -> Option<&str> {
    let model = segment
        .get("metadata")
        .and_then(|metadata| metadata.get(MODEL_CONTENT_METADATA_KEY))
        .and_then(serde_json::Value::as_str)
        .filter(|text| !text.trim().is_empty());
    model.or_else(|| segment.get("content").and_then(serde_json::Value::as_str))
}

#[cfg(test)]
#[path = "channel_midround_tests.rs"]
mod tests;
