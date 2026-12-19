//! 无界面轮次的 sidecar SSE 帧归并：一帧落进本轮过程（[`TurnTranscript`]），并告诉调用方这一帧
//! 之后该继续读、正常收尾、被中止还是失败。
//!
//! 渠道轮次（[`super::headless`]）和 TUI 桥（`crate::tui_bridge::turn`）都从这里进，两边落段规则
//! 一致；方案帧另由 [`super::headless_plan`] 落段，轮中送达帧由 `headless_midround` 落段，压缩帧由
//! [`super::headless_compact`] 落成摘要段。

use super::constants::sse;
use super::headless_transcript::{TurnTranscript, SEG_FINAL, SEG_THINKING};

/// 与 `python/app/tools/deferred_tool_constants.py` 同名。
pub(super) const CALL_DEFERRED_TOOL_NAME: &str = "call_deferred_tool";

pub(crate) enum FrameOutcome {
    Continue,
    /// 正常收尾（`done`）。
    Done,
    /// 收尾帧是用户中止（`done` 且 `reason = "aborted"`）：流到此结束，但这一轮不算成功。
    Aborted,
    Failed(String),
}

/// 一段 SSE 原文（`data: {...}`）落进本轮过程；不是 `data:` 行或不是 JSON 的忽略。
pub(super) fn consume_frame(frame: &str, transcript: &mut TurnTranscript) -> FrameOutcome {
    let Some(payload) = frame
        .lines()
        .find_map(|line| line.strip_prefix(sse::DATA_PREFIX))
    else {
        return FrameOutcome::Continue;
    };
    let Ok(event) = serde_json::from_str::<serde_json::Value>(payload) else {
        return FrameOutcome::Continue;
    };
    consume_event(&event, transcript)
}

/// 已解析的一帧落进本轮过程；TUI 桥（`crate::tui_bridge`）也从这里进，与渠道轮次同一套落段规则。
pub(crate) fn consume_event(
    event: &serde_json::Value,
    transcript: &mut TurnTranscript,
) -> FrameOutcome {
    // 先记下迭代：本帧落的文本 / 工具调用都要打上它。
    transcript.note_iteration(event);
    // 轮中送达帧落段；收尾帧上的送达清单补上途中丢的帧（按 delivery_id 只落一段）。
    super::headless_midround::absorb(transcript, event);
    // 方案卡 / 待办 / Complex 总结落成前端同形的段（`headless_plan`）。
    if super::headless_plan::absorb(transcript, event) {
        return FrameOutcome::Continue;
    }
    // 子代理 / 办公室成员帧聚成前端同形的 `worker_group` 段（`headless_workers`）。
    if super::headless_workers::absorb(transcript, event) {
        return FrameOutcome::Continue;
    }
    // 压缩结果落成摘要段，下一轮从它切起重建 history（`headless_compact`）。
    if super::headless_compact::absorb(transcript, event) {
        return FrameOutcome::Continue;
    }
    let text = |field: &str| {
        event
            .get(field)
            .and_then(|value| value.as_str())
            .unwrap_or_default()
    };
    let kind = event.get(sse::TYPE_FIELD).and_then(|v| v.as_str());
    if kind == Some(sse::DONE_TYPE) || kind == Some(sse::ERROR_TYPE) {
        // 收尾帧的版本号提示：宿主消费的流由宿主自己上报（前端的流仍由前端报），见 `sync::frame_hints`。
        crate::team_sync::frame_hint(event, kind == Some(sse::DONE_TYPE));
    }
    // 帧字段名与前端 `streamHandlers` 同源（`docs/events.md §2.1`）：改名要同改两侧，
    // 否则表现为"远端能答，但桌面端这条对话缺了工具卡片"。
    match kind {
        Some(sse::DONE_TYPE) if super::headless_plan::aborted_done(event) => FrameOutcome::Aborted,
        Some(sse::DONE_TYPE) => FrameOutcome::Done,
        Some(sse::ERROR_TYPE) => FrameOutcome::Failed(
            event
                .get(sse::MESSAGE_FIELD)
                .and_then(|v| v.as_str())
                .unwrap_or("stream failed")
                .to_owned(),
        ),
        Some("token") => {
            transcript.push_text(SEG_FINAL, text("content"));
            FrameOutcome::Continue
        }
        Some("thinking") => {
            transcript.push_text(SEG_THINKING, text("content"));
            FrameOutcome::Continue
        }
        // 只认 `tool_start` 不认 `tool_delta`：delta 是给 UI 做"入参正在输入"动效的增量，
        // 而 `tool_start` 一帧就带着完整入参，无人值守下没有必要复现打字过程。
        Some("tool_start") => {
            let call_id = event
                .get("call_id")
                .or_else(|| event.get("id"))
                .and_then(|value| value.as_str());
            if event.get("deferred").and_then(|v| v.as_bool()) == Some(true) {
                // 延迟调用：帧里是真实工具，历史要的是模型发出的外层调用。
                let arguments = serde_json::from_str::<serde_json::Value>(text("input"))
                    .ok()
                    .filter(|value| value.is_object())
                    .unwrap_or_else(|| serde_json::json!({}));
                let input = serde_json::json!({ "name": text("tool"), "arguments": arguments });
                transcript.push_tool_call(call_id, CALL_DEFERRED_TOOL_NAME, &input.to_string());
            } else {
                transcript.push_tool_call(call_id, text("tool"), text("input"));
            }
            FrameOutcome::Continue
        }
        Some("tool_result") => {
            let call_id = event.get("call_id").and_then(|value| value.as_str());
            transcript.push_tool_result(call_id, text("tool"), text("output"));
            FrameOutcome::Continue
        }
        // 签名思考块（含 redacted_thinking / 仅签名块）没有可展示内容，渠道历史又只取问答
        // （`channel_history::history_from_segments`），无人值守不落这一段：不报错、不外发。
        Some(sse::THINKING_BLOCKS_TYPE) => FrameOutcome::Continue,
        _ => FrameOutcome::Continue,
    }
}
