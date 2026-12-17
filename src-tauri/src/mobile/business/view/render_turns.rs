//! 桌面 `buildRenderTurns`（stores/renderTurns.ts 及 renderTurnsToolPairing.ts / renderTurnsSegments.ts，
//! 工具卡修正在 tool_cards.rs）里过程条目用得到的子集：只建 Agent 轮，只保留影响思考 / 工具切分的 part。
//!
//! 不产出过程条目的 part 只占位（`Body::Other`）：它们在桌面会隔开相邻的思考 / 工具。含
//! `thinking_blocks` 里被上游隐藏的思考（entities/chat/thinkingBlocks.ts）、模型切换 / 断网等待提示
//! （model-failover/failoverParts.ts）、隐藏的 `artifact_report` 结果里登记的图片
//! （artifact-image/artifactImageSegment.ts）。用户轮不建（不产出过程条目，TS 的归并键带角色）。

use std::collections::HashMap;

use serde_json::Value;

use super::tool_cards::{link_failed, resolve_identity, suppress_delegation};
use super::tool_kinds::{is_failed_tool_output, output_image_paths};
use super::types::{role, seg};
use super::Segment;

const DEFAULT_APPROVAL_STATUS: &str = "pending";
/// 结果段 `metadata.executed === false`：工具没跑（toolSegmentMetadata.ts `EXECUTED_METADATA_KEY`）。
const EXECUTED_KEY: &str = "executed";
const HIDDEN_KEY: &str = "hidden";
/// 模型切换 / 断网等待 / 输出上限提示段（model-failover/constants.ts `NOTICE_SEG_TYPES`）。
const NOTICE_SEG_TYPES: &[&str] = &["model_failover", "network_wait", "output_limit"];
/// 上游隐藏的思考块（thinkingBlocks.ts `REDACTED_THINKING_BLOCK_TYPE`）。
const REDACTED_THINKING_BLOCK_TYPE: &str = "redacted_thinking";
const BLOCK_FIELD_TYPE: &str = "type";
/// 登记产出物的隐藏工具（artifact-image/constants.ts `TOOL_NAME_ARTIFACT_REPORT`）。
const TOOL_NAME_ARTIFACT_REPORT: &str = "artifact_report";
const PLAN_KEY: &str = "plan";
/// planHelpers.ts `isStoredPlan` 要求是字符串的字段。
const STORED_PLAN_FIELDS: &[&str] = &["plan_id", "title"];

/// 一次工具调用（`RenderTurn.toolCalls[number]`）。`hint_id` 是取呈现提示用的段 id。
#[derive(Debug, Clone)]
pub struct Call {
    pub id: String,
    pub name: String,
    pub input: String,
    pub output: Option<String>,
    pub failed: bool,
    pub not_executed: bool,
    pub output_failed: bool,
    pub hint_id: String,
}

#[derive(Debug, Clone)]
pub enum Body {
    Thinking(String),
    Output,
    Tools(Vec<Call>),
    /// plan / worker_group / todo_list：同轮只留一个，原位替换。
    Unique(&'static str),
    Permission {
        approval_id: String,
        tool_name: String,
        status: String,
    },
    Other,
}

#[derive(Debug, Clone)]
pub struct Part {
    pub seq: i64,
    pub body: Body,
}

#[derive(Debug, Default)]
pub struct Turn {
    pub created_at: i64,
    pub parts: Vec<Part>,
    calls: Vec<Call>,
}

/// thinkingBlocks.ts `hasRedactedThinking(parseThinkingBlocks(content))`：块数组里有被隐藏的思考。
fn has_redacted_thinking(content: &str) -> bool {
    let Ok(Value::Array(blocks)) = serde_json::from_str::<Value>(content) else {
        return false;
    };
    blocks.iter().any(|block| {
        block
            .as_object()
            .and_then(|record| record.get(BLOCK_FIELD_TYPE))
            == Some(&Value::from(REDACTED_THINKING_BLOCK_TYPE))
    })
}

/// planHelpers.ts `isStoredPlan`：对象，且 `plan_id` / `title` 是字符串。
fn is_stored_plan(plan: Option<&Value>) -> bool {
    let Some(Value::Object(plan)) = plan else {
        return false;
    };
    STORED_PLAN_FIELDS
        .iter()
        .all(|key| plan.get(*key).is_some_and(Value::is_string))
}

/// artifactImageSegment.ts `isArtifactImageSegment`：`artifact_report` 的结果段里登记了图片。
fn is_artifact_image(segment: &Segment) -> bool {
    segment.seg_type == seg::TOOL_RESULT
        && segment.tool_name.as_deref() == Some(TOOL_NAME_ARTIFACT_REPORT)
        && !output_image_paths(&segment.content).is_empty()
}

/// renderTurnsSegments.ts `sortSegments`：按 seqNo，再按 createdAt（稳定排序）。
fn sorted(segments: &[Segment]) -> Vec<&Segment> {
    let mut out: Vec<&Segment> = segments.iter().collect();
    out.sort_by_key(|segment| (segment.seq_no, segment.created_at));
    out
}

/// renderTurnsToolPairing.ts `mergeRenderToolCall`：名字 / 参数非空才覆盖，结果沿用旧的。
fn merge(current: &mut Call, incoming: &Call) {
    if !incoming.name.is_empty() {
        current.name = incoming.name.clone();
    }
    if !incoming.input.is_empty() {
        current.input = incoming.input.clone();
    }
    current.hint_id = incoming.hint_id.clone();
}

impl Turn {
    /// renderTurnsToolPairing.ts `applyToolCallSegment`。
    fn apply_call(&mut self, segment: &Segment) {
        let id = segment
            .tool_call_id
            .clone()
            .unwrap_or_else(|| format!("{}:{}", segment.turn_id, segment.seq_no));
        let raw_name = segment.tool_name.as_deref().unwrap_or("");
        let (name, input) = resolve_identity(raw_name, &segment.content);
        let call = Call {
            id,
            name,
            input,
            output: None,
            failed: false,
            not_executed: false,
            output_failed: false,
            hint_id: segment.id.clone(),
        };
        match self.calls.iter_mut().find(|item| item.id == call.id) {
            Some(existing) => merge(existing, &call),
            None => self.calls.push(call.clone()),
        }
        if let Some(Part {
            body: Body::Tools(calls),
            ..
        }) = self.parts.last_mut()
        {
            match calls.iter_mut().find(|item| item.id == call.id) {
                Some(existing) => merge(existing, &call),
                None => calls.push(call),
            }
            return;
        }
        let part = Part {
            seq: segment.seq_no,
            body: Body::Tools(vec![call]),
        };
        self.parts.push(part);
    }

    /// renderTurnsToolPairing.ts `applyToolResultSegment`；输出判失败是 `getToolStatus` 里的
    /// `isFailedToolOutput(output)`（提示说失败也算）。
    fn apply_result(&mut self, segment: &Segment, output_failed: bool) {
        let output_failed = output_failed || is_failed_tool_output(&segment.content);
        let id = segment.tool_call_id.clone().unwrap_or_default();
        let not_executed = segment.meta(EXECUTED_KEY) == Some(&Value::Bool(false));
        let index = self.calls.iter().position(|call| call.id == id);
        let mut resolved = match index {
            Some(index) => self.calls[index].clone(),
            None => Call {
                id: id.clone(),
                name: segment.tool_name.clone().unwrap_or_default(),
                input: String::new(),
                output: None,
                failed: false,
                not_executed: false,
                output_failed: false,
                hint_id: segment.id.clone(),
            },
        };
        resolved.output = Some(segment.content.clone());
        resolved.not_executed |= not_executed;
        resolved.output_failed = output_failed;
        match index {
            Some(index) => self.calls[index] = resolved.clone(),
            None => self.calls.push(resolved.clone()),
        }
        for part in self.parts.iter_mut().rev() {
            if let Body::Tools(calls) = &mut part.body {
                if let Some(call) = calls.iter_mut().find(|call| call.id == id) {
                    *call = resolved;
                    return;
                }
            }
        }
        let part = Part {
            seq: segment.seq_no,
            body: Body::Tools(vec![resolved]),
        };
        self.parts.push(part);
    }

    fn push_other(&mut self, seq: i64) {
        self.parts.push(Part {
            seq,
            body: Body::Other,
        });
    }

    fn push_unique(&mut self, kind: &'static str, seq: i64) {
        let part = Part {
            seq,
            body: Body::Unique(kind),
        };
        let found = self
            .parts
            .iter()
            .position(|p| matches!(p.body, Body::Unique(k) if k == kind));
        match found {
            Some(index) => self.parts[index] = part,
            None => self.parts.push(part),
        }
    }

    fn apply(&mut self, segment: &Segment, output_failed: bool) {
        let seq = segment.seq_no;
        match segment.seg_type.as_str() {
            seg::THINKING => match self.parts.last_mut() {
                Some(Part {
                    body: Body::Thinking(text),
                    ..
                }) => text.push_str(&segment.content),
                _ => self.parts.push(Part {
                    seq,
                    body: Body::Thinking(segment.content.clone()),
                }),
            },
            seg::ASSISTANT_FINAL if !segment.content.is_empty() => {
                if !matches!(
                    self.parts.last(),
                    Some(Part {
                        body: Body::Output,
                        ..
                    })
                ) {
                    self.parts.push(Part {
                        seq,
                        body: Body::Output,
                    });
                }
            }
            seg::THINKING_BLOCKS if has_redacted_thinking(&segment.content) => {
                self.push_other(seq);
            }
            seg::PLAN if is_stored_plan(segment.meta(PLAN_KEY)) => {
                self.push_unique(seg::PLAN, seq);
            }
            seg::WORKER_GROUP => self.push_unique(seg::WORKER_GROUP, seq),
            seg::TODO_LIST => self.push_unique(seg::TODO_LIST, seq),
            seg::TOOL_PERMISSION => {
                let text = |key: &str| {
                    segment
                        .meta(key)
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned()
                };
                let status = text("status");
                let status = if status.is_empty() {
                    DEFAULT_APPROVAL_STATUS.to_owned()
                } else {
                    status
                };
                let body = Body::Permission {
                    approval_id: text("approvalId"),
                    tool_name: text("toolName"),
                    status,
                };
                self.parts.push(Part { seq, body });
            }
            seg::SUMMARY | seg::RECOVERABLE_MODEL_FAILURE | seg::ASK_QUESTION => {
                self.push_other(seq);
            }
            // renderTurns.ts 的 meta part 与 `failoverNoticePart`。
            other if seg::OTHER_PARTS.contains(&other) || NOTICE_SEG_TYPES.contains(&other) => {
                self.push_other(seq);
            }
            seg::TOOL_CALL => self.apply_call(segment),
            seg::TOOL_RESULT => self.apply_result(segment, output_failed),
            _ => {}
        }
    }
}

/// stores/renderTurns.ts `buildRenderTurns` 的 Agent 轮：按轮归并、part 按 seqNo 排、轮按开始时间排。
/// `output_failed(结果段 id)` 给 `isFailedToolOutput` 的结论。
pub fn agent_turns(segments: &[Segment], output_failed: impl Fn(&str) -> bool) -> Vec<Turn> {
    let mut order: Vec<String> = Vec::new();
    let mut turns: HashMap<String, Turn> = HashMap::new();
    for segment in sorted(segments) {
        let hidden = segment.meta(HIDDEN_KEY) == Some(&Value::Bool(true));
        if segment.role != role::ASSISTANT || (hidden && !is_artifact_image(segment)) {
            continue;
        }
        let key = segment.turn_id.clone();
        let turn = turns.entry(key.clone()).or_insert_with(|| {
            order.push(key);
            Turn {
                created_at: segment.created_at,
                ..Turn::default()
            }
        });
        turn.created_at = turn.created_at.min(segment.created_at);
        if hidden {
            // renderTurns.ts：隐藏段里只有登记了图片的 artifact_report 结果要渲染，就地出图。
            turn.push_other(segment.seq_no);
            continue;
        }
        turn.apply(segment, output_failed(&segment.id));
    }
    let mut out: Vec<Turn> = order.iter().filter_map(|key| turns.remove(key)).collect();
    for turn in &mut out {
        turn.parts.sort_by_key(|part| part.seq);
        suppress_delegation(&mut turn.parts);
        link_failed(&mut turn.parts);
    }
    out.sort_by_key(|turn| turn.created_at);
    out
}
