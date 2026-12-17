//! 消息窗口里的过程条目（processItems.ts）：思考与工具调用，按时间穿插在正文之间。
//!
//! 工具标题 / 探索 / 交付物：调用段有呈现提示（`SegmentHints::tool`）就用提示；没有时按
//! processItems.ts `toolTitle` / `isExplorationCall` / `isDeliverable` 现算（tool_title.rs），文案取
//! 对话的宿主语言。

use std::collections::HashMap;

use serde_json::Value;

use super::budget::{code_points, js_trim, json_bytes};
use super::messages::{Message, ThinkingItem, ToolItem, KIND_THINKING, KIND_TOOL};
use super::render_turns::{agent_turns, Body, Call};
use super::tool_cards::has_output;
use super::tool_title::tool_hint;
use super::types::{seg, TURN_TOOL_LIMIT};
use super::{Segment, Thread};

/// 不发给手机的工具（constants.ts `TOOL_NAME_TODO_WRITE`，待办走 activity）。
const TODO_WRITE: &str = "todo_write";
const MORE_NAME: &str = "more";
const TOOL_ID_PREFIX: &str = "tool:";
const MORE_ID_PREFIX: &str = "more:";
const STATUS_RUNNING: &str = "running";
const STATUS_OK: &str = "ok";
const STATUS_FAILED: &str = "failed";
/// 排序用的 `seq` 字段：参与过程条目的字节估算（TS 估算时还没去掉它），不发给手机。
const SEQ_KEY: &str = "seq";

/// 一条过程条目与它的排序位置。
#[derive(Debug, Clone)]
pub struct ProcessItem {
    pub seq: i64,
    pub message: Message,
}

/// processItems.ts `toolItem`：状态按 `getToolStatus`（未执行 / 失败 → failed，有输出 → ok，否则 running）。
fn tool_item(thread: &Thread<'_>, call: &Call, seq: i64) -> ProcessItem {
    let status = if call.not_executed || call.failed || call.output_failed {
        STATUS_FAILED
    } else if has_output(call) {
        STATUS_OK
    } else {
        STATUS_RUNNING
    };
    let hint = match thread
        .hint(&call.hint_id)
        .and_then(|hint| hint.tool.as_ref())
    {
        Some(hint) => hint.clone(),
        None => tool_hint(
            &call.name,
            &call.input,
            call.output.as_deref(),
            thread.texts,
            thread.workspace_root,
        ),
    };
    let message = Message::Tool(ToolItem {
        id: format!("{TOOL_ID_PREFIX}{}", call.id),
        is_user: false,
        text: String::new(),
        kind: KIND_TOOL,
        name: call.name.clone(),
        title: hint.title,
        explore: hint.explore,
        status,
        deliverable: hint.deliverable,
        count: None,
    });
    ProcessItem { seq, message }
}

/// processItems.ts `moreItem`。
fn more_item(id: String, count: usize, seq: i64) -> ProcessItem {
    let message = Message::Tool(ToolItem {
        id,
        is_user: false,
        text: String::new(),
        kind: KIND_TOOL,
        name: MORE_NAME.to_owned(),
        title: format!("另有 {count} 次工具调用"),
        explore: false,
        status: STATUS_OK,
        deliverable: false,
        count: Some(count),
    });
    ProcessItem { seq, message }
}

fn is_tool(item: &ProcessItem) -> bool {
    matches!(item.message, Message::Tool(_))
}

/// processItems.ts `thinkingIds`：每个 seqNo 上最后一个 thinking 段的 id。
fn thinking_ids(segments: &[Segment]) -> HashMap<i64, String> {
    segments
        .iter()
        .filter(|segment| segment.seg_type == seg::THINKING)
        .map(|segment| (segment.seq_no, segment.id.clone()))
        .collect()
}

/// processItems.ts `processTurns`：每轮的过程条目；工具超过 `TURN_TOOL_LIMIT` 的把较早的合成一条 `more`。
pub fn process_turns(thread: &Thread<'_>) -> Vec<Vec<ProcessItem>> {
    let ids = thinking_ids(&thread.segments);
    let failed = |id: &str| thread.hint(id).is_some_and(|hint| hint.failed);
    let mut turns = Vec::new();
    for turn in agent_turns(&thread.segments, failed) {
        let mut items: Vec<ProcessItem> = Vec::new();
        for part in &turn.parts {
            match &part.body {
                Body::Thinking(content) => {
                    let chars = code_points(js_trim(content));
                    if let Some(id) = ids.get(&part.seq).filter(|_| chars > 0) {
                        let message = Message::Thinking(ThinkingItem {
                            id: id.clone(),
                            is_user: false,
                            text: String::new(),
                            kind: KIND_THINKING,
                            chars,
                        });
                        items.push(ProcessItem {
                            seq: part.seq,
                            message,
                        });
                    }
                }
                Body::Tools(calls) => {
                    let shown = calls.iter().filter(|call| call.name != TODO_WRITE);
                    items.extend(shown.map(|call| tool_item(thread, call, part.seq)));
                }
                _ => {}
            }
        }
        let tools = items.iter().filter(|item| is_tool(item)).count();
        if tools > TURN_TOOL_LIMIT {
            let cut = tools - (TURN_TOOL_LIMIT - 1);
            let Some(first) = items.iter().position(is_tool) else {
                continue;
            };
            let merged = more_item(
                format!("{MORE_ID_PREFIX}{}", items[first].message.id()),
                cut,
                items[first].seq,
            );
            let mut dropped = 0;
            let mut kept: Vec<ProcessItem> = Vec::with_capacity(items.len());
            for item in items {
                if dropped < cut && is_tool(&item) {
                    dropped += 1;
                    continue;
                }
                kept.push(item);
            }
            kept.insert(first, merged);
            turns.push(kept);
        } else if !items.is_empty() {
            turns.push(items);
        }
    }
    turns
}

/// 字节估算口径：TS 的条目里还带着 `seq`（排在最后）。
fn sized(item: &ProcessItem) -> Value {
    let mut value = serde_json::to_value(&item.message).unwrap_or(Value::Null);
    if let Value::Object(map) = &mut value {
        map.insert(SEQ_KEY.to_owned(), Value::from(item.seq));
    }
    value
}

/// processItems.ts `fitProcess`：从最新一轮往前整轮放；放不下的轮只留一条带调用数的 `more`。
/// `from_seq` 之前（正文窗口之外）的不要。
pub fn fit_process(turns: Vec<Vec<ProcessItem>>, from_seq: i64, budget: usize) -> Vec<ProcessItem> {
    let mut out: Vec<Vec<ProcessItem>> = Vec::new();
    let mut used = 0;
    let mut full = true;
    for turn in turns.into_iter().rev() {
        let items: Vec<ProcessItem> = turn
            .into_iter()
            .filter(|item| item.seq >= from_seq)
            .collect();
        let Some(head) = items.first() else {
            continue;
        };
        let size = json_bytes(&items.iter().map(sized).collect::<Vec<_>>());
        if full && used + size <= budget {
            used += size;
            out.push(items);
            continue;
        }
        full = false;
        let count: usize = items
            .iter()
            .map(|item| match &item.message {
                Message::Tool(tool) => tool.count.unwrap_or(1),
                _ => 0,
            })
            .sum();
        if count == 0 {
            continue;
        }
        let merged = more_item(
            format!("{MORE_ID_PREFIX}{}", head.message.id()),
            count,
            head.seq,
        );
        used += json_bytes(&sized(&merged));
        if used > budget {
            break;
        }
        out.push(vec![merged]);
    }
    out.into_iter().rev().flatten().collect()
}

/// processItems.ts `thinkingRunText`：思考条目 id 对应的那段思考全文；不是思考段的开头为 `None`。
pub fn thinking_run_text(segments: &[Segment], id: &str) -> Option<String> {
    let start = segments.iter().find(|segment| segment.id == id)?;
    if start.seg_type != seg::THINKING {
        return None;
    }
    agent_turns(segments, |_| false)
        .into_iter()
        .find_map(|turn| {
            turn.parts.into_iter().find_map(|part| match part.body {
                Body::Thinking(content) if part.seq == start.seq_no => {
                    Some(js_trim(&content).to_owned())
                }
                _ => None,
            })
        })
}
