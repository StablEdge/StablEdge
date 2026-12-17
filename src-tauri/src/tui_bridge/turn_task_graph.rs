//! 任务档一轮里的改图：图形版在前端接 `task_graph_op` 帧改画布草稿（`chatTaskGraphOps.ts`），
//! 终端没有前端，这一步挪到桥里。
//!
//! - [`TaskGraphTurn::intercept`]：这一轮的 `task_graph_op` 帧不进转写、不转给终端，交给后台 worker；
//! - worker 按到达顺序逐个执行（sidecar 逐个等结果，天然串行），结果经
//!   `agent_submit_task_graph_operation_result_inner` 回给 sidecar，同时广播一条
//!   `task.graph_changed` 给终端逐行显示；
//! - 写过的草稿送回轮次循环，[`TaskGraphTurn::apply`] 落成本轮的 `task_draft` 段，随整轮重写落库，
//!   图形版打开同一条对话看到的草稿卡与它自己跑出来的一样。

use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::sync::mpsc;

use super::broadcast;
use super::protocol::task_draft::{events, fields};
use super::LOG_TARGET;
use crate::commands::agent::constants::sse::TYPE_FIELD;
use crate::commands::agent::headless_transcript::TurnTranscript;
use crate::commands::agent::hitl::agent_submit_task_graph_operation_result_inner;
use crate::commands::agent::request::SendMessageRequest;
use crate::commands::storage::channel_threads::TurnSegment;
use crate::commands::storage::task_draft_segments;
use crate::ipc::constants::agent_sse_events::TASK_GRAPH_OP;
use crate::task_graph::constants::{META_TASK_DRAFT, TASK_DRAFT_SEG_TYPE};
use crate::task_graph::draft::{segment_metadata, DraftBook};
use crate::task_graph::draft_types::ChatTaskDraft;
use crate::task_graph::ops::{self, OpOutcome};

const FIELD_OPERATION_ID: &str = "operation_id";
const FIELD_OPERATION: &str = "operation";
const FIELD_ARGUMENTS: &str = "arguments";
/// 草稿里的任务 id 键（`ChatTaskDraft.taskId`）。
const DRAFT_TASK_ID: &str = "taskId";
/// 一轮结束后等 worker 把手上的操作做完的上限；超时就不等了（草稿已存的仍在任务中心）。
const FINISH_TIMEOUT: Duration = Duration::from_secs(10);

/// 一次待执行的操作。
struct OpRequest {
    operation_id: String,
    operation: String,
    arguments: Map<String, Value>,
}

/// 一轮里的改图状态；不是任务档的轮次两头都是 `None`，什么都不做。
#[derive(Default)]
pub(super) struct TaskGraphTurn {
    ops: Option<mpsc::UnboundedSender<OpRequest>>,
    updates: Option<mpsc::UnboundedReceiver<ChatTaskDraft>>,
}

impl TaskGraphTurn {
    /// 任务档（`task_builder = true`）的轮次起一个 worker；别的轮次返回空壳。
    pub(super) fn start(request: &SendMessageRequest) -> Self {
        if request.task_builder != Some(true) {
            return Self::default();
        }
        let (ops_tx, ops_rx) = mpsc::unbounded_channel();
        let (updates_tx, updates_rx) = mpsc::unbounded_channel();
        let thread_id = request.thread_id.clone();
        let turn_id = request.stream_id.clone();
        crate::runtime::spawn_background(work(thread_id, turn_id, ops_rx, updates_tx));
        Self {
            ops: Some(ops_tx),
            updates: Some(updates_rx),
        }
    }

    /// 是这一轮的 `task_graph_op` 帧就收下（返回 `true`，调用方不再转写、转发）。
    pub(super) fn intercept(&self, frame: &Value) -> bool {
        let Some(ops) = &self.ops else {
            return false;
        };
        if frame.get(TYPE_FIELD).and_then(Value::as_str) != Some(TASK_GRAPH_OP) {
            return false;
        }
        let text = |key: &str| frame.get(key).and_then(Value::as_str).unwrap_or_default();
        let operation_id = text(FIELD_OPERATION_ID);
        // 没有 id 的帧回不了结果，同图形版直接丢掉。
        if !operation_id.is_empty() {
            let request = OpRequest {
                operation_id: operation_id.to_owned(),
                operation: text(FIELD_OPERATION).to_owned(),
                arguments: frame
                    .get(FIELD_ARGUMENTS)
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default(),
            };
            if ops.send(request).is_err() {
                tracing::warn!(target: LOG_TARGET, "task graph worker gone; operation dropped");
            }
        }
        true
    }

    /// 下一份写过的草稿；不是任务档或 worker 已结束时一直挂起（`select!` 里不会被选中）。
    pub(super) async fn next_update(&mut self) -> ChatTaskDraft {
        if let Some(updates) = &mut self.updates {
            if let Some(draft) = updates.recv().await {
                return draft;
            }
        }
        std::future::pending().await
    }

    /// 一轮结束：不再收新操作，等 worker 做完手上的，把剩下的草稿都落进转写。
    pub(super) async fn finish(&mut self, transcript: &mut TurnTranscript) {
        self.ops = None;
        let Some(mut updates) = self.updates.take() else {
            return;
        };
        let drained = tokio::time::timeout(FINISH_TIMEOUT, async {
            while let Some(draft) = updates.recv().await {
                apply(transcript, draft);
            }
        })
        .await;
        if drained.is_err() {
            tracing::warn!(target: LOG_TARGET, "task graph worker still busy at turn end");
        }
    }
}

fn segment_task_id(segment: &TurnSegment) -> Option<&str> {
    if segment.seg_type != TASK_DRAFT_SEG_TYPE {
        return None;
    }
    segment
        .metadata
        .as_ref()?
        .get(META_TASK_DRAFT)?
        .get(DRAFT_TASK_ID)?
        .as_str()
}

/// 把写过的草稿落成本轮的 `task_draft` 段（`chatTaskGraphOps.ts::writeDraft`）：本轮已有该任务的卡
/// 且它是最新一张草稿卡就原地换；不是最新的就挪到最后，成为当前任务；没有就新加一张。
pub(super) fn apply(transcript: &mut TurnTranscript, draft: ChatTaskDraft) {
    let segments = transcript.edit_segments();
    let own = segments
        .iter()
        .position(|segment| segment_task_id(segment) == Some(draft.task_id.as_str()));
    let latest = segments
        .iter()
        .rposition(|segment| segment.seg_type == TASK_DRAFT_SEG_TYPE);
    let metadata = segment_metadata(&draft);
    match own {
        Some(index) if Some(index) == latest => segments[index].metadata = Some(metadata),
        Some(index) => {
            let mut segment = segments.remove(index);
            segment.metadata = Some(metadata);
            segments.push(segment);
        }
        None => {
            let mut segment = TurnSegment::text(TASK_DRAFT_SEG_TYPE, String::new());
            segment.metadata = Some(metadata);
            segments.push(segment);
        }
    }
}

/// 这条对话已有的各任务草稿；读不出来按还没有任务（模型照样能新建）。
async fn load_book(thread_id: &str) -> DraftBook {
    match task_draft_segments::load(crate::host::app_state(), thread_id).await {
        Ok(segments) => DraftBook::from_segments(&segments),
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, code = %error.code, "task drafts unreadable; starting empty");
            DraftBook::default()
        }
    }
}

/// 任务档请求的 `task_builder_context`（`chatTaskDraft.ts::taskBuilderRequestFields`）；
/// `model` 是本轮模型，agent 节点没指定模型时默认用它。
pub(super) async fn builder_context(thread_id: &str, model: &str) -> Value {
    let book = load_book(thread_id).await;
    crate::task_graph::context::build(crate::host::app_state(), &book, model).await
}

/// 后台 worker：读这条对话已有的草稿，逐个执行操作。
async fn work(
    thread_id: String,
    turn_id: String,
    mut ops_rx: mpsc::UnboundedReceiver<OpRequest>,
    updates_tx: mpsc::UnboundedSender<ChatTaskDraft>,
) {
    let mut book = load_book(&thread_id).await;
    while let Some(op) = ops_rx.recv().await {
        let outcome = match crate::host::context() {
            Ok(ctx) => {
                ops::run_operation(ctx, &mut book, &thread_id, &op.operation, &op.arguments).await
            }
            Err(error) => OpOutcome {
                written: None,
                result: Err(crate::task_graph::codes::OpError::new(
                    crate::task_graph::codes::TASK_GRAPH_OP_UNKNOWN,
                    error,
                )),
            },
        };
        announce(&thread_id, &turn_id, &book, &op, &outcome);
        if let Some(draft) = outcome.written.clone() {
            // 轮次循环已收尾时收不到，草稿仍在 book 里、存过的仍在任务中心。
            let _ = updates_tx.send(draft);
        }
        submit(op.operation_id, outcome).await;
    }
}

/// 广播一条 `task.graph_changed`。
fn announce(thread_id: &str, turn_id: &str, book: &DraftBook, op: &OpRequest, outcome: &OpOutcome) {
    let task_id = outcome
        .written
        .as_ref()
        .or(book.current())
        .map(|draft| draft.task_id.clone());
    broadcast::publish(
        events::TASK_GRAPH_CHANGED,
        json!({
            fields::THREAD_ID: thread_id,
            fields::TURN_ID: turn_id,
            fields::TASK_ID: task_id,
            fields::OPERATION: op.operation,
            fields::SUCCESS: outcome.result.is_ok(),
            fields::PARAMS: ops::summary_params(&op.arguments, outcome),
        }),
    );
}

/// 把结果交回 sidecar；它已放弃该操作（超时 / 流已结束）时只记一笔，它自己会收尾本轮。
async fn submit(operation_id: String, outcome: OpOutcome) {
    let (success, result_json, error) = match outcome.result {
        Ok(result) => (true, Some(result.to_string()), None),
        Err(error) => (false, None, Some(error.message)),
    };
    let state = crate::host::app_state();
    match agent_submit_task_graph_operation_result_inner(
        state,
        operation_id,
        success,
        result_json,
        error,
    )
    .await
    {
        Ok(ack) if ack.accepted() => {}
        Ok(_) => tracing::warn!(target: LOG_TARGET, "sidecar gave up a task graph operation"),
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, code = %error.code, "task graph result not delivered")
        }
    }
}

#[cfg(test)]
#[path = "turn_task_graph_tests.rs"]
mod tests;
