//! 手机分叉（bridgeSend.ts `handleFork` / `forkWhole`，threadForkAction.ts `createForkThread`）：
//! `conversation.fork`（带 `message_id` 从那条 Agent 回复分叉，不带就整条）与
//! `conversation.fork_worktree`（整条、在独立 git 工作树里继续）。
//!
//! 判拒、写库、继承文件访问范围（失败撤销新对话）与桌面安全档都走纯终端宿主的
//! [`thread_fork_host`]（终端桥 `threads.fork` 同一个主体）；这里只多沿用原对话的模型。
//! 模式随模式签名一起复制。
use serde_json::{json, Value};

use super::super::view::Segment;
use super::ack::{self, code, fail, Ack};
use super::{inputs, live};
use crate::commands::storage::thread_fork_host::{self, ForkFailure, ForkSource};
use crate::commands::storage::ThreadInfo;
use crate::tui_bridge::host_api;

const ROLE_ASSISTANT: &str = "assistant";

/// 读出分叉要看的：对话、窗口里的原始段（叠上在跑的那一轮）、在跑那一轮的回合 id。
async fn prepare(thread_id: &str) -> Option<(ThreadInfo, Vec<Value>, Option<String>)> {
    let mut core = super::core().await;
    let info = inputs::thread(&mut core, thread_id).await?;
    let raw = inputs::window(&mut core, &info).await;
    let streaming = live::lock().streaming_turn(thread_id);
    Some((info, raw, streaming))
}

/// 判拒要看的：对话、模式、原始段、在跑那一轮。
fn source<'a>(
    info: &'a ThreadInfo,
    raw: &'a [Value],
    streaming: Option<&'a str>,
) -> ForkSource<'a> {
    ForkSource {
        parent: info,
        mode: host_api::mode_from(&info.id, info.mode_signature.as_deref()),
        segments: raw,
        streaming_turn: streaming,
    }
}

/// threadForkAction.ts `createForkThread` 拒绝之后的部分：写库与继承交给 [`thread_fork_host::fork`]，
/// 这里再沿用模型。失败回说明。
async fn run(parent: &ThreadInfo, anchor: String, worktree: bool) -> Result<String, String> {
    let state = crate::host::app_state();
    let child = thread_fork_host::fork(state, parent, host_api::new_thread_id(), anchor, worktree)
        .await
        .map_err(|failure| match failure {
            ForkFailure::Refused(refusal) => refusal.message().to_owned(),
            ForkFailure::Host(error) => error.message,
        })?;
    if let Ok((Some(model), effort)) = host_api::thread_model(&parent.id).await {
        if let Err(refusal) = host_api::set_thread_model(&child.id, &model, effort.as_deref()).await
        {
            tracing::warn!(code = %refusal.code, "mobile fork: model not carried over");
        }
    }
    Ok(child.id)
}

async fn forked(child: String) -> Ack {
    super::core().await.caches.invalidate(Some(&child));
    Ok(json!({ "conversation_id": child }))
}

/// bridgeSend.ts `forkWhole`：复制到最后一个已结束的 Agent 回合。
pub(super) async fn whole(body: &Value, worktree: bool) -> Ack {
    let thread_id = ack::str_of(body, "conversation_id");
    let Some((info, raw, streaming)) = prepare(thread_id).await else {
        return fail(code::NOT_FOUND, "");
    };
    // 判断顺序同图形版：先看要不要项目，再找分叉点，最后判拒。
    let anchor = match thread_fork_host::whole_anchor(
        &source(&info, &raw, streaming.as_deref()),
        worktree,
    ) {
        Ok(anchor) => anchor,
        Err(refusal) => return fail(code::BAD_REQUEST, refusal.message()),
    };
    match run(&info, anchor, worktree).await {
        Ok(child) => forked(child).await,
        Err(message) => fail(code::BAD_REQUEST, message),
    }
}

/// bridgeSend.ts `handleFork`：从这条 Agent 回复分叉；不带 `message_id` 同 [`whole`]。
pub(super) async fn from_reply(body: &Value) -> Ack {
    let message_id = ack::str_of(body, "message_id");
    if message_id.is_empty() {
        return whole(body, false).await;
    }
    let thread_id = ack::str_of(body, "conversation_id");
    let Some((info, raw, streaming)) = prepare(thread_id).await else {
        return fail(code::NOT_FOUND, "");
    };
    let Some(segment) = raw
        .iter()
        .map(Segment::from_value)
        .find(|segment| segment.id == message_id)
    else {
        return fail(code::NOT_FOUND, "message not found");
    };
    if segment.role != ROLE_ASSISTANT || segment.turn_id.is_empty() {
        return fail(code::BAD_REQUEST, "fork from an Agent reply");
    }
    let anchor = segment.turn_id;
    if let Some(refusal) =
        thread_fork_host::blocker(&source(&info, &raw, streaming.as_deref()), &anchor)
    {
        return fail(code::BAD_REQUEST, refusal.message());
    }
    match run(&info, anchor, false).await {
        Ok(child) => forked(child).await,
        Err(message) => {
            tracing::info!(%message, "mobile fork refused by host");
            fail(code::REJECTED, "")
        }
    }
}
