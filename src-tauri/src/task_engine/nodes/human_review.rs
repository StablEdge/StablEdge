//! human_review：登记待审项、等作答（同 `humanReview.ts`：通过就透传 `input ?? inputs`，驳回整次失败）。
//!
//! 宿主多一条上限：等满 [`HUMAN_REVIEW_TIMEOUT_SECS`] 没人作答，节点失败（`TASK_ENGINE_REVIEW_TIMEOUT`）。

use std::time::Duration;

use chrono::Utc;
use serde_json::Value;

use super::mismatch;
use crate::commands::task_storage::types::TaskNode;
use crate::task_engine::codes::TASK_ENGINE_REVIEW_TIMEOUT;
use crate::task_engine::constants::{
    ports, HUMAN_REVIEW_TIMEOUT_SECS, LOG_LEVEL_INFO, MS_PER_SECOND,
};
use crate::task_engine::registry::{NodeCall, NodeError, NodeFuture, Outputs};
use crate::task_engine::review::{self, PendingReview, Verdict};
use crate::task_engine::text::{keys, limit_text, params, RunText};

fn expires_at(limit: Duration) -> String {
    chrono::Duration::from_std(limit)
        .ok()
        .and_then(|d| Utc::now().checked_add_signed(d))
        .map(|at| at.to_rfc3339())
        .unwrap_or_default()
}

pub(super) fn human_review(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::HumanReview { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let limit = Duration::from_secs(HUMAN_REVIEW_TIMEOUT_SECS);
        call.log(LOG_LEVEL_INFO, &RunText::new(keys::REVIEW_WAITING));
        let pending = PendingReview {
            task_id: call.env.task_id.clone(),
            run_id: call.env.run_id.clone(),
            node_id: call.node_id.to_string(),
            instruction: config.instruction.clone(),
            expires_at: expires_at(limit),
        };
        match review::wait(pending, limit).await {
            Verdict::Approved => {
                call.log(LOG_LEVEL_INFO, &RunText::new(keys::REVIEW_APPROVED));
                let output = match call.inputs.get(ports::INPUT) {
                    Some(value) if !value.is_null() => value.clone(),
                    _ => Value::Object(call.inputs.clone()),
                };
                let mut out = Outputs::new();
                out.insert(ports::OUTPUT.to_string(), output);
                Ok(out)
            }
            Verdict::Rejected => Err(NodeError::Failed(RunText::new(keys::REVIEW_REJECTED))),
            Verdict::TimedOut => {
                let limit_ms = HUMAN_REVIEW_TIMEOUT_SECS.saturating_mul(MS_PER_SECOND);
                Err(NodeError::Failed(
                    RunText::new(keys::REVIEW_TIMEOUT)
                        .with(params::LIMIT, limit_text(limit_ms))
                        .code(TASK_ENGINE_REVIEW_TIMEOUT),
                ))
            }
        }
    })
}
