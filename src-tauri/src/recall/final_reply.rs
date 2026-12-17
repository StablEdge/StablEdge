//! 本轮结论判定（与 TS 权威实现 `src/entities/chat/finalReply.ts` 同一规则）。
//!
//! segType `assistant_final` 表示「助手的可见正文」，不表示「本轮最终回答」：同一轮里工具调用前的
//! 进度话和最后的结论都是它。这里只做读时推导，不改 segType、不改库：
//!
//! 1. 进度段：同一轮里有 `modelIterationId` 相同的 tool_call 段的非空正文段；
//! 2. 旧数据（没有 modelIterationId，或是 `__legacy__` 占位键）退回按位置判定：同一轮里这段之后
//!    还有 tool_call 段就是进度段；
//! 3. 本轮结论：本轮所有非进度、非空正文段按顺序拼接；一段都没有时退回本轮最后一段非空正文；
//! 4. 审批卡、提问卡等其他段不影响判定。
//!
//! 「同一轮」与 TS `isTurnOfStream` 同口径：root 回合加上插话后的续答回合 `<root>-run-N`。
//! 共用夹具：`protocol/recall-v1/final-reply-vectors.json`（见 `final_reply_tests.rs`）。

use std::collections::{HashMap, HashSet};

use serde_json::Value;

/// 历史重建给缺迭代 id 的段用的占位键，按「没有迭代 id」处理。
pub const LEGACY_ITERATION_KEY: &str = "__legacy__";
/// recall `conversation get` 给进度段输出的角色（结论段仍是 `assistant_final`）。
pub const PROGRESS_ROLE: &str = "assistant_progress";

const TEXT_SEG_TYPE: &str = "assistant_final";
const TOOL_CALL_SEG_TYPE: &str = "tool_call";
const RUN_SUFFIX: &str = "-run-";

/// 判定只用到的字段。`has_text` 只对正文段有意义：正文去掉首尾空白后非空。
#[derive(Debug, Clone, Copy)]
pub struct SegmentFacts<'a> {
    pub turn_id: &'a str,
    pub seg_type: &'a str,
    pub iteration: Option<&'a str>,
    pub has_text: bool,
}

impl<'a> SegmentFacts<'a> {
    pub fn from_value(segment: &'a Value) -> Self {
        let text = move |key: &str| segment.get(key).and_then(Value::as_str);
        Self {
            turn_id: text("turnId").unwrap_or_default(),
            seg_type: text("segType").unwrap_or_default(),
            iteration: text("modelIterationId"),
            has_text: text("content").is_some_and(|content| !content.trim().is_empty()),
        }
    }

    fn is_text(&self) -> bool {
        self.seg_type == TEXT_SEG_TYPE && self.has_text
    }

    fn iteration_key(&self) -> Option<&'a str> {
        self.iteration
            .filter(|iteration| !iteration.is_empty() && *iteration != LEGACY_ITERATION_KEY)
    }
}

/// `turn_id` 所在流的 root 回合：去掉末尾的 `-run-<数字>`。
pub fn stream_root(turn_id: &str) -> &str {
    match turn_id.rfind(RUN_SUFFIX) {
        Some(at) => {
            let run = &turn_id[at + RUN_SUFFIX.len()..];
            if !run.is_empty() && run.bytes().all(|byte| byte.is_ascii_digit()) {
                &turn_id[..at]
            } else {
                turn_id
            }
        }
        None => turn_id,
    }
}

/// `turn_id` 是否属于以 `root` 为 assistant 回合的那条流（root 本身或插话后的续答回合）。
pub fn is_turn_of_stream(turn_id: &str, root: &str) -> bool {
    if turn_id.is_empty() || root.is_empty() {
        return false;
    }
    turn_id == root
        || turn_id
            .strip_prefix(root)
            .is_some_and(|rest| rest.starts_with(RUN_SUFFIX))
}

/// 每段是不是进度段（下标与 `facts` 一一对应）。`facts` 可以是整条线程，按各段自己所在的轮判定；
/// 没有 turnId 的段不属于任何轮，永远不是进度段。
pub fn interim_flags(facts: &[SegmentFacts<'_>]) -> Vec<bool> {
    let mut tool_iterations: HashSet<(&str, &str)> = HashSet::new();
    let mut last_tool_call: HashMap<&str, usize> = HashMap::new();
    for (position, fact) in facts.iter().enumerate() {
        if fact.seg_type != TOOL_CALL_SEG_TYPE || fact.turn_id.is_empty() {
            continue;
        }
        let root = stream_root(fact.turn_id);
        last_tool_call.insert(root, position);
        if let Some(iteration) = fact.iteration_key() {
            tool_iterations.insert((root, iteration));
        }
    }
    facts
        .iter()
        .enumerate()
        .map(|(position, fact)| {
            if !fact.is_text() || fact.turn_id.is_empty() {
                return false;
            }
            let root = stream_root(fact.turn_id);
            match fact.iteration_key() {
                Some(iteration) => tool_iterations.contains(&(root, iteration)),
                None => last_tool_call
                    .get(root)
                    .is_some_and(|&last| last > position),
            }
        })
        .collect()
}

/// `segments` 里 `root_turn_id` 这一轮的结论文本（先按 [`is_turn_of_stream`] 归组）。
///
/// 宿主里暂无消费方（渠道回复 `headless_transcript.reply` / `stream_reply.reply_text` 这次不动），
/// 只供夹具一致性测试与 TS 对照；接入渠道时去掉 `cfg(test)`。
#[cfg(test)]
pub fn turn_final_reply_text(segments: &[Value], root_turn_id: &str) -> String {
    let turn: Vec<&Value> = segments
        .iter()
        .filter(|segment| {
            let turn_id = segment
                .get("turnId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            is_turn_of_stream(turn_id, root_turn_id)
        })
        .collect();
    let facts: Vec<SegmentFacts<'_>> = turn.iter().copied().map(SegmentFacts::from_value).collect();
    let flags = interim_flags(&facts);
    let content = |index: usize| {
        turn[index]
            .get("content")
            .and_then(Value::as_str)
            .unwrap_or_default()
    };
    let texts: Vec<usize> = (0..facts.len()).filter(|&i| facts[i].is_text()).collect();
    let finals: Vec<usize> = texts.iter().copied().filter(|&i| !flags[i]).collect();
    if finals.is_empty() {
        return texts
            .last()
            .map(|&i| content(i).to_string())
            .unwrap_or_default();
    }
    finals.into_iter().map(content).collect()
}

#[cfg(test)]
#[path = "final_reply_tests.rs"]
mod tests;
