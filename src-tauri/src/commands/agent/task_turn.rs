//! 任务图 agent 节点的一轮隐藏对话（宿主任务引擎用；图形版对应 `task/runners/agentStream.ts`）。
//!
//! 走和会话、终端桥同一条 [`agent_send_message_inner`]（配额、凭据租约、无人值守裁决都一样），宿主
//! 自己当这条流的消费者：先订阅 `agent_stream` 再发送，按 `stream_id` 挑帧，逐帧落进本轮过程
//! （[`consume_event`]，与终端桥同一套落段规则），另收正文、`file_output` 产物与 `harness_summary`。
//!
//! - 对话是隐藏的（不进侧栏），先建好再发：宿主要在对话行上记用量分段；
//! - 这条流标成定时轮（[`crate::host::attention::mark_scheduled`]），结束时不发轮次完成 / 失败提醒，
//!   结果由任务运行记录交代；
//! - 过程边跑边整轮重写进这条对话（同终端桥），图形版按节点记录的 `threadRef` 打开就是普通历史；
//! - 中止不在这里：调用方丢弃 future 时自己调 `agent_abort_stream_inner`（原因带任务超时 / 取消）。

use serde_json::Value;

use super::constants::{defaults, sse};
use super::headless_frames::{consume_event, FrameOutcome};
use super::headless_transcript::TurnTranscript;
use super::request::SendMessageRequest;
use super::stream::agent_send_message_inner;
use crate::commands::error::SerializableError;
use crate::commands::storage::channel_threads::ChannelThreads;
use crate::host::events::{HostRecvError, HostSubscription};
use crate::ipc::constants::events::AGENT_STREAM;
use crate::state::AppState;

/// 帧类型与字段（同 `docs/events.md §2.1`、前端 `SSE_AGENT_EVENT`）。
const FRAME_TOKEN: &str = "token";
const FRAME_FILE_OUTPUT: &str = "file_output";
const FRAME_HARNESS_SUMMARY: &str = "harness_summary";
const FIELD_CONTENT: &str = "content";
const FIELD_FILE_NAME: &str = "file_name";
const FIELD_STORED_PATH: &str = "stored_path";
const FIELD_SUMMARY: &str = "summary";
const FIELD_CODE: &str = "code";
const LOG_TARGET: &str = "stabledge::task_turn";

/// 一轮的请求（由节点配置拼好）。
pub(crate) struct TaskTurn {
    pub thread_id: String,
    pub stream_id: String,
    /// 隐藏对话的标题（只在新建时写）。
    pub title: String,
    pub prompt: String,
    pub model_key: String,
    pub allowed_tools: Vec<String>,
    pub unattended_profile: String,
    pub enable_thinking: Option<bool>,
    pub reasoning_effort: Option<String>,
}

/// 一份产物（`file_output` 帧）。
pub(crate) struct TaskTurnArtifact {
    pub file_name: String,
    pub stored_path: String,
}

/// 正常结束时收回来的东西。
#[derive(Default)]
pub(crate) struct TaskTurnReply {
    pub text: String,
    pub summary: String,
    pub artifacts: Vec<TaskTurnArtifact>,
}

/// 没有正常结束。
pub(crate) enum TaskTurnFailure {
    /// 收尾帧是中止，但不是调用方发起的（调用方发起时 future 已被丢弃，到不了这里）。
    AbortedByHost,
    /// 服务端错误帧：`code: message`（没有码时只有 message）。
    Stream(String),
    /// 发送命令本身失败（没登录、对话正在跑…）。
    Command(SerializableError),
}

fn of_stream(frame: &Value, stream_id: &str) -> bool {
    frame.get(sse::STREAM_ID_FIELD).and_then(Value::as_str) == Some(stream_id)
}

async fn next_frame(frames: &mut HostSubscription, stream_id: &str) -> Option<Value> {
    loop {
        match frames.recv().await {
            Ok(frame) if of_stream(&frame, stream_id) => return Some(frame),
            Ok(_) => {}
            Err(HostRecvError::Lagged { skipped }) => {
                tracing::warn!(target: LOG_TARGET, skipped, "task turn frames lagged");
            }
            Err(HostRecvError::Closed) => return None,
        }
    }
}

fn drain_frames(frames: &mut HostSubscription, stream_id: &str) -> Vec<Value> {
    let mut out = Vec::new();
    loop {
        match frames.try_recv() {
            Ok(Some(frame)) if of_stream(&frame, stream_id) => out.push(frame),
            Ok(Some(_)) => {}
            Ok(None) | Err(HostRecvError::Closed) => return out,
            Err(HostRecvError::Lagged { skipped }) => {
                tracing::warn!(target: LOG_TARGET, skipped, "task turn frames lagged");
            }
        }
    }
}

/// 一轮的累积状态（纯数据，单测用）。
#[derive(Default)]
struct Collector {
    transcript: TurnTranscript,
    reply: TaskTurnReply,
    ending: Option<Result<(), TaskTurnFailure>>,
}

impl Collector {
    fn absorb(&mut self, frame: &Value) {
        let text = |field: &str| frame.get(field).and_then(Value::as_str);
        match frame.get(sse::TYPE_FIELD).and_then(Value::as_str) {
            Some(FRAME_TOKEN) => self
                .reply
                .text
                .push_str(text(FIELD_CONTENT).unwrap_or_default()),
            Some(FRAME_FILE_OUTPUT) => self.reply.artifacts.push(TaskTurnArtifact {
                file_name: text(FIELD_FILE_NAME).unwrap_or_default().to_owned(),
                stored_path: text(FIELD_STORED_PATH).unwrap_or_default().to_owned(),
            }),
            Some(FRAME_HARNESS_SUMMARY) => {
                if let Some(summary) = text(FIELD_SUMMARY) {
                    self.reply.summary = summary.to_owned();
                }
            }
            _ => {}
        }
        let ending = match consume_event(frame, &mut self.transcript) {
            FrameOutcome::Continue => return,
            FrameOutcome::Done => Ok(()),
            FrameOutcome::Aborted => Err(TaskTurnFailure::AbortedByHost),
            FrameOutcome::Failed(message) => Err(TaskTurnFailure::Stream(
                match text(FIELD_CODE).filter(|code| !code.is_empty()) {
                    Some(code) => format!("{code}: {message}"),
                    None => message,
                },
            )),
        };
        self.ending.get_or_insert(ending);
    }
}

async fn persist(threads: &ChannelThreads<'_>, turn: &TaskTurn, transcript: &TurnTranscript) {
    if transcript.is_empty() {
        return;
    }
    if let Err(error) = threads
        .replace_turn(&turn.thread_id, &turn.stream_id, transcript.segments())
        .await
    {
        tracing::warn!(target: LOG_TARGET, code = %error.code, "task turn persist failed");
    }
}

fn request_of(turn: &TaskTurn) -> SendMessageRequest {
    SendMessageRequest {
        message: turn.prompt.clone(),
        thread_id: turn.thread_id.clone(),
        stream_id: turn.stream_id.clone(),
        assistant_turn_id: Some(turn.stream_id.clone()),
        model_key: Some(turn.model_key.clone()),
        chat_mode: Some(defaults::DEFAULT_CHAT_MODE.to_owned()),
        unattended: Some(true),
        unattended_profile: Some(turn.unattended_profile.clone()),
        allowed_tools: Some(turn.allowed_tools.clone()),
        enable_thinking: turn.enable_thinking,
        reasoning_effort: turn.reasoning_effort.clone(),
        ..SendMessageRequest::default()
    }
}

/// 跑一轮，直到收尾帧或发送命令返回。
pub(crate) async fn run(
    state: &'static AppState,
    turn: TaskTurn,
) -> Result<TaskTurnReply, TaskTurnFailure> {
    let threads = ChannelThreads::from(state);
    crate::commands::storage::task_threads::ensure_hidden_thread(
        state,
        &turn.thread_id,
        &turn.title,
    )
    .await
    .map_err(TaskTurnFailure::Command)?;
    threads
        .append_inbound(&turn.thread_id, &turn.prompt)
        .await
        .map_err(TaskTurnFailure::Command)?;
    crate::host::attention::mark_scheduled(&turn.stream_id);
    // 先订阅再发送：这一轮的帧一条不漏。
    let mut frames = crate::host::subscribe(AGENT_STREAM);
    let mut request = request_of(&turn);
    let mut send = crate::runtime::spawn_background(async move {
        agent_send_message_inner(state, &mut request).await
    });
    let mut collected = Collector::default();
    let outcome = loop {
        tokio::select! {
            frame = next_frame(&mut frames, &turn.stream_id) => match frame {
                Some(frame) => {
                    collected.absorb(&frame);
                    if collected.transcript.should_flush() {
                        persist(&threads, &turn, &collected.transcript).await;
                        collected.transcript.mark_flushed();
                    }
                }
                None => break (&mut send).await,
            },
            result = &mut send => break result,
        }
    };
    for frame in drain_frames(&mut frames, &turn.stream_id) {
        collected.absorb(&frame);
    }
    drop(frames);
    persist(&threads, &turn, &collected.transcript).await;
    match outcome {
        Ok(Ok(())) => {}
        Ok(Err(error)) => return Err(TaskTurnFailure::Command(error)),
        Err(error) => {
            return Err(TaskTurnFailure::Command(SerializableError::internal(
                super::constants::agent_codes::OP_FAILED,
                error,
            )))
        }
    }
    match collected.ending {
        Some(Err(failure)) => Err(failure),
        // 命令正常返回就是这一轮结束了（收尾帧可能已在订阅外被丢）。
        Some(Ok(())) | None => Ok(collected.reply),
    }
}

#[cfg(test)]
#[path = "task_turn_tests.rs"]
mod tests;
