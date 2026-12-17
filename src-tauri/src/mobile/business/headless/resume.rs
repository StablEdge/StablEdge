//! `conversation.resume` / `conversation.abandon`（bridgeResume.ts、resumable.ts `resumableOf`）：
//! Complex 计划被打断 → 带方案续跑；最后一轮是模型失败恢复卡 → 不写用户消息重跑；上一轮失败或有
//! 悬空的工具调用 → 发一条「继续」。放弃只对 Complex 计划有意义（`host_api::harness_abandon`）。
use std::collections::HashSet;

use serde_json::{json, Value};

use super::super::view::{HarnessInput, Segment};
use super::ack::{self, code, fail, Ack};
use super::{inputs, live, send, Core};
use crate::tui_bridge::host_api::{self, TurnInput};

/// 普通对话续跑时发出的正文（bridgeResume.ts `AGENT_CONTINUE_TEXT`）。
const AGENT_CONTINUE_TEXT: &str = "继续";
/// 续跑判定读多少段。
const RESUME_TAIL: usize = 600;
/// 失败记录里的「自动选择」不算具体模型（resumable.ts `failureModelKey`）。
const AUTO_MODEL: &str = "auto";
const MODE_COMPLEX: &str = "agent_complex";

#[derive(Debug, Clone, PartialEq)]
pub(super) enum Resumable {
    Harness { plan_id: String, revision: i64 },
    ModelFailure { model_key: Option<String> },
    Agent,
}

fn text(segment: &Segment, key: &str) -> String {
    segment
        .meta(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned()
}

/// resumable.ts `modelFailureOf` + `failureModelKey`。
fn model_failure(segments: &[Segment]) -> Option<Option<String>> {
    let summarized = segments
        .iter()
        .any(|s| s.seg_type == "summary" && !s.content.trim().is_empty());
    if !summarized {
        return None;
    }
    let mut failure: Option<&Segment> = None;
    for segment in segments {
        if segment.seg_type == "recoverable_model_failure" {
            failure = Some(segment);
        } else if failure.is_some_and(|f| segment.turn_id != f.turn_id && segment.seq_no > f.seq_no)
        {
            failure = None;
        }
    }
    let key = text(failure?, "modelKey");
    Some((!key.is_empty() && key != AUTO_MODEL).then_some(key))
}

/// resumable.ts `danglingTool`：最后一轮是 Agent 回合，且有不隐藏的工具调用没等到结果。
fn dangling_tool(segments: &[Segment]) -> bool {
    let Some(last) = segments.last().filter(|last| last.role != "user") else {
        return false;
    };
    let turn: Vec<&Segment> = segments
        .iter()
        .filter(|s| s.turn_id == last.turn_id)
        .collect();
    let done: HashSet<&str> = turn
        .iter()
        .filter(|s| s.seg_type == "tool_result")
        .map(|s| s.tool_call_id.as_deref().unwrap_or(""))
        .collect();
    turn.iter().any(|s| {
        let id = s.tool_call_id.as_deref().unwrap_or("");
        let hidden = s.meta("hidden").is_some_and(|v| v.as_bool() == Some(true));
        s.seg_type == "tool_call" && !id.is_empty() && !done.contains(id) && !hidden
    })
}

/// resumable.ts `resumableOf`（调用方已确认没在跑）。
pub(super) fn resumable_of(
    segments: &[Segment],
    harness: Option<&HarnessInput>,
    retryable: bool,
) -> Option<Resumable> {
    if let Some(plan) = harness {
        return Some(Resumable::Harness {
            plan_id: plan.plan_id.clone(),
            revision: plan.revision,
        });
    }
    if let Some(model_key) = model_failure(segments) {
        return Some(Resumable::ModelFailure { model_key });
    }
    (retryable || dangling_tool(segments)).then_some(Resumable::Agent)
}

/// 找对话、确认空闲，读出续跑要看的段与计划（计划强制重查，同图形版先水合）。
async fn prepare(
    core: &mut Core,
    body: &Value,
) -> Result<(String, Vec<Segment>, Option<HarnessInput>, bool), ack::Fail> {
    let thread_id = ack::str_of(body, "conversation_id");
    let Some(info) = inputs::thread(core, thread_id).await else {
        return Err(ack::Fail::new(code::NOT_FOUND, ""));
    };
    if inputs::busy(thread_id).await {
        return Err(ack::Fail::new(
            code::BUSY,
            "conversation is still answering",
        ));
    }
    core.caches.invalidate(Some(thread_id));
    let tail = core.caches.tail(&info, RESUME_TAIL).await;
    let (raw, failed) = {
        let live = live::lock();
        (live.overlay(thread_id, tail), live.failed(thread_id))
    };
    let complex =
        host_api::mode_from(thread_id, info.mode_signature.as_deref()) == Some(MODE_COMPLEX);
    let harness = if complex {
        core.caches.harness(&info).await
    } else {
        None
    };
    let segments = raw.iter().map(Segment::from_value).collect();
    Ok((thread_id.to_owned(), segments, harness, failed))
}

pub(super) async fn resume(body: &Value) -> Ack {
    let mut core = super::core().await;
    let (thread_id, segments, harness, failed) = prepare(&mut core, body).await?;
    let Some(resumable) = resumable_of(&segments, harness.as_ref(), failed) else {
        return fail(code::REJECTED, "nothing to resume");
    };
    let mut turn = TurnInput {
        thread_id: thread_id.clone(),
        plugins: core.plugins.get(&thread_id).cloned().unwrap_or_default(),
        ..TurnInput::default()
    };
    match resumable {
        Resumable::Harness { plan_id, revision } => {
            turn.mode = Some(MODE_COMPLEX.to_owned());
            turn.harness = Some((plan_id, u64::try_from(revision).unwrap_or(0)));
        }
        Resumable::ModelFailure { model_key } => {
            turn.resume_failure = true;
            turn.model = model_key;
        }
        Resumable::Agent => turn.text = AGENT_CONTINUE_TEXT.to_owned(),
    }
    drop(core);
    let started = send::start(turn).await;
    let mut core = super::core().await;
    core.dirty = true;
    super::kick();
    if started.is_err() {
        return fail(code::REJECTED, "desktop did not resume it");
    }
    core.watch(&thread_id);
    Ok(json!({ "conversation_id": thread_id }))
}

pub(super) async fn abandon(body: &Value) -> Ack {
    let mut core = super::core().await;
    let (thread_id, _, harness, _) = prepare(&mut core, body).await?;
    let Some(plan) = harness else {
        return fail(code::REJECTED, "no interrupted complex plan");
    };
    let revision = u64::try_from(plan.revision).unwrap_or(0);
    if let Err(refusal) = host_api::harness_abandon(&thread_id, &plan.plan_id, revision).await {
        // 修订号过期（别处先改了方案）：线上仍是 `rejected`，日志里记内部码。
        let stale = refusal.is_stale();
        let message = Some(refusal.message).filter(|m| !m.is_empty());
        let fail = ack::Fail::new(
            code::REJECTED,
            message.unwrap_or_else(|| "could not abandon it".into()),
        );
        return Err(if stale {
            fail.internal(ack::internal::STATE_STALE)
        } else {
            fail
        });
    }
    core.caches.invalidate(Some(&thread_id));
    core.watch(&thread_id);
    super::kick();
    Ok(json!({ "conversation_id": thread_id }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(raw: Value) -> Segment {
        Segment::from_value(&raw)
    }

    #[test]
    fn harness_wins_over_everything_else() {
        let plan = HarnessInput {
            plan_id: "p1".into(),
            revision: 4,
            todo: None,
        };
        let got = resumable_of(&[], Some(&plan), true);
        assert_eq!(
            got,
            Some(Resumable::Harness {
                plan_id: "p1".into(),
                revision: 4
            })
        );
    }

    #[test]
    fn model_failure_needs_a_summary_and_no_later_turn() {
        let failure = seg(json!({ "turnId": "t2", "seqNo": 5, "role": "assistant",
            "segType": "recoverable_model_failure", "metadata": { "modelKey": "m1" } }));
        let summary = seg(json!({ "turnId": "t1", "seqNo": 1, "role": "assistant",
            "segType": "summary", "content": "s" }));
        let got = resumable_of(&[summary.clone(), failure.clone()], None, false);
        assert_eq!(
            got,
            Some(Resumable::ModelFailure {
                model_key: Some("m1".into())
            })
        );
        assert_eq!(
            resumable_of(std::slice::from_ref(&failure), None, false),
            None
        );
        let later = seg(json!({ "turnId": "t3", "seqNo": 6, "role": "user", "segType": "user" }));
        assert_eq!(resumable_of(&[summary, failure, later], None, false), None);
    }

    #[test]
    fn retryable_errors_and_dangling_tools_resume_with_continue() {
        assert_eq!(resumable_of(&[], None, true), Some(Resumable::Agent));
        let call = seg(json!({ "turnId": "t1", "seqNo": 1, "role": "assistant",
            "segType": "tool_call", "toolCallId": "c1" }));
        assert_eq!(
            resumable_of(std::slice::from_ref(&call), None, false),
            Some(Resumable::Agent)
        );
        let result = seg(json!({ "turnId": "t1", "seqNo": 2, "role": "assistant",
            "segType": "tool_result", "toolCallId": "c1" }));
        assert_eq!(resumable_of(&[call, result], None, false), None);
    }
}
