//! 摘要里的续跑卡与预发送队列：resumable.ts `resumableOf`、bridgeView.ts `queuedFor` / `withoutFileMarkers`。

use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;
use serde::Serialize;

use super::budget::{code_point_prefix, js_trim, str_of, truthy, utf16_prefix};
use super::types::{role, seg, HARNESS_TODO_LIMIT, QUEUED_MAX_CHARS, QUEUED_MAX_ITEMS};
use super::Thread;

/// 失败记录里的「自动选择」不算具体模型（resumable.ts `failureModelKey`）。
const AUTO_MODEL: &str = "auto";
/// bridgeView.ts `FILE_MARKER_GLOBAL_RE` 与连续空格。
const FILE_MARKER: &str = r"<file:[^|<>]+\|[^|<>]+\|[^<>]*>";
const SPACE_RUN: &str = r"[ \t]{2,}";

/// 续跑卡（resumable.ts `MobileResumable`）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Resumable {
    Harness {
        plan_id: String,
        revision: i64,
        #[serde(skip_serializing_if = "Option::is_none")]
        todo: Option<String>,
    },
    ModelFailure {
        model_key: Option<String>,
    },
    Agent,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct QueuedItem {
    pub id: String,
    pub text: String,
}

fn cached(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("queued text pattern is valid"))
}

/// bridgeView.ts `queuedFor` / `withoutFileMarkers`：前 5 条、每条前 200 个码元，去掉附件标记。
pub fn queued_of(thread: &Thread<'_>) -> Option<Vec<QueuedItem>> {
    static MARKER: OnceLock<Regex> = OnceLock::new();
    static SPACES: OnceLock<Regex> = OnceLock::new();
    let queue = &thread.input.queue;
    if queue.is_empty() {
        return None;
    }
    let items = queue.iter().take(QUEUED_MAX_ITEMS).map(|item| {
        let stripped = cached(&MARKER, FILE_MARKER).replace_all(&item.content, "");
        let collapsed = cached(&SPACES, SPACE_RUN).replace_all(&stripped, " ");
        let text = utf16_prefix(js_trim(&collapsed), QUEUED_MAX_CHARS).to_owned();
        QueuedItem {
            id: item.id.clone(),
            text,
        }
    });
    Some(items.collect())
}

/// resumable.ts `modelFailureOf`：最后一轮的模型失败恢复卡（之后没有别的轮次），且有摘要段。
fn model_failure_key(thread: &Thread<'_>) -> Option<Option<String>> {
    let segments = &thread.segments;
    let summarized = segments
        .iter()
        .any(|segment| segment.seg_type == seg::SUMMARY && !js_trim(&segment.content).is_empty());
    if !summarized {
        return None;
    }
    let mut failure = None;
    for segment in segments {
        if segment.seg_type == seg::RECOVERABLE_MODEL_FAILURE {
            failure = Some(segment);
        } else if failure.is_some_and(|f| segment.turn_id != f.turn_id && segment.seq_no > f.seq_no)
        {
            failure = None;
        }
    }
    let key = str_of(failure?.meta("modelKey"));
    Some((!key.is_empty() && key != AUTO_MODEL).then(|| key.to_owned()))
}

/// resumable.ts `danglingTool`：最后一轮是 Agent 回合，且有（不隐藏的）工具调用没等到结果。
fn dangling_tool(thread: &Thread<'_>) -> bool {
    let Some(last) = thread
        .segments
        .last()
        .filter(|last| last.role != role::USER)
    else {
        return false;
    };
    let turn: Vec<_> = thread
        .segments
        .iter()
        .filter(|s| s.turn_id == last.turn_id)
        .collect();
    let done: HashSet<&str> = turn
        .iter()
        .filter(|s| s.seg_type == seg::TOOL_RESULT)
        .map(|s| s.tool_call_id.as_deref().unwrap_or(""))
        .collect();
    turn.iter().any(|s| {
        let id = s.tool_call_id.as_deref().unwrap_or("");
        s.seg_type == seg::TOOL_CALL
            && !id.is_empty()
            && !done.contains(id)
            && !truthy(s.meta("hidden"))
    })
}

/// resumable.ts `resumableOf`：在跑时没有；计划被打断 > 模型失败恢复卡 > 可重试错误或悬空工具。
pub fn resumable_of(thread: &Thread<'_>) -> Option<Resumable> {
    let input = thread.input;
    if input.streaming {
        return None;
    }
    if let Some(plan) = &input.harness {
        let todo = plan
            .todo
            .as_deref()
            .map(js_trim)
            .filter(|todo| !todo.is_empty());
        return Some(Resumable::Harness {
            plan_id: plan.plan_id.clone(),
            revision: plan.revision,
            todo: todo.map(|todo| code_point_prefix(todo, HARNESS_TODO_LIMIT).to_owned()),
        });
    }
    if let Some(model_key) = model_failure_key(thread) {
        return Some(Resumable::ModelFailure { model_key });
    }
    let retryable = input
        .error_notice
        .as_ref()
        .is_some_and(|notice| notice.can_retry);
    (retryable || dangling_tool(thread)).then_some(Resumable::Agent)
}
