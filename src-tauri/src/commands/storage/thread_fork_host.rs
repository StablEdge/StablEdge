//! 宿主侧分叉的共用主体（两种宿主都编）：终端桥 `threads.fork` 用，纯终端宿主的手机随行
//! （`mobile::business::headless::fork`）也能直接调。照图形版 `threadForkAction.ts`：
//!
//! 1. 判拒（`threadForkBlocker`）与取分叉点（`lastAssistantTurnId`，同侧栏「分叉」）：[`whole_anchor`]；
//! 2. 写库（`thread_fork::fork_thread`，与图形版 `thread_fork` 命令同一主体）→ 继承文件访问范围（失败就
//!    删掉新对话）→ 继承桌面安全档：[`fork`]。
//!
//! 沿用原对话的模型由调用方做（各自经模型目录校验）。新对话 id 由调用方生成（同图形版前端
//! `createThreadId`）。段是落库的 `ChatSegment` 形状（`role` / `turnId` / `seqNo` / `segType` /
//! `metadata.plan`），调用方可以先叠上在跑的那一轮。

use serde_json::Value;

use crate::commands::error::SerializableError;
use crate::state::AppState;
use crate::thread_safety::write::{self as safety, WriteOp, WriteRequest};
use crate::thread_safety::{Initiator, Reason};

use super::thread_fork::{fork_thread, ThreadForkRequest};
use super::thread_manage;
use super::types::ThreadInfo;

const CHANNEL_PREFIX: &str = "channel-";
/// 任务模式名（图形版 `UI_MODE_TASK`）。
const MODE_TASK: &str = "task";
/// 插话后续答回合的后缀（userSteer.ts `RUN_SUFFIX`）。
const RUN_SUFFIX: &str = "-run-";
const ROLE_ASSISTANT: &str = "assistant";
const SEG_PLAN: &str = "plan";
const LIFECYCLE_ACTIVE: &str = "active";

/// 不能分叉的原因（bridgeSend.ts `FORK_REASON` 与图形版 `ThreadForkBlocker`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ForkRefusal {
    Channel,
    Task,
    /// 分叉点那一轮还在写。
    Streaming,
    /// 复制范围里有进行中的 Complex 任务。
    ActivePlan,
    /// 没有已结束的 Agent 回答。
    NoAnchor,
    /// 只有项目对话能在独立工作树里分叉。
    WorktreeNeedsProject,
    /// 新对话的文件访问范围没设上，已撤销。
    ScopeInheritFailed,
}

impl ForkRefusal {
    /// 稳定的原因名（线上 `reason`、语言键后缀）。
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Channel => "channel",
            Self::Task => "task",
            Self::Streaming => "streaming",
            Self::ActivePlan => "activePlan",
            Self::NoAnchor => "noAnchor",
            Self::WorktreeNeedsProject => "worktreeNeedsProject",
            Self::ScopeInheritFailed => "scopeInheritFailed",
        }
    }

    /// 英文说明（bridgeSend.ts `FORK_REASON`、en-US `fork.scopeInheritFailed`；手机回执原样用）。
    pub(crate) fn message(self) -> &'static str {
        match self {
            Self::Channel => "channel conversations cannot be forked",
            Self::Task => "task-mode conversations cannot be forked",
            Self::Streaming => "this reply is still being written",
            Self::ActivePlan => "a complex task is still running in this range",
            Self::NoAnchor => "there is no finished Agent reply to fork from",
            Self::WorktreeNeedsProject => "only project conversations can fork into a worktree",
            Self::ScopeInheritFailed => {
                "Could not set file access for the new conversation, so it was not created. Try again."
            }
        }
    }
}

/// [`fork`] 没成：被拒（有原因），或宿主写库出错（原样带回宿主的错误）。
#[derive(Debug)]
pub(crate) enum ForkFailure {
    Refused(ForkRefusal),
    Host(SerializableError),
}

/// 要分叉的对话和判拒要看的东西。
pub(crate) struct ForkSource<'a> {
    pub parent: &'a ThreadInfo,
    /// 会话模式名（任务模式是 `task`）；不知道为 `None`。
    pub mode: Option<&'a str>,
    /// 原对话的段（可叠上在跑的那一轮）。
    pub segments: &'a [Value],
    /// 在跑那一轮的回合 id。
    pub streaming_turn: Option<&'a str>,
}

fn str_of<'a>(segment: &'a Value, key: &str) -> &'a str {
    segment.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn seq_of(segment: &Value) -> i64 {
    segment.get("seqNo").and_then(Value::as_i64).unwrap_or(0)
}

/// userSteer.ts `streamRootTurnId`：去掉 `-run-<n>` 后缀。
fn stream_root(turn_id: &str) -> &str {
    let Some(at) = turn_id.rfind(RUN_SUFFIX) else {
        return turn_id;
    };
    let rest = &turn_id[at + RUN_SUFFIX.len()..];
    if !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()) {
        &turn_id[..at]
    } else {
        turn_id
    }
}

/// userSteer.ts `isTurnOfStream`。
fn of_stream(turn_id: &str, root: Option<&str>) -> bool {
    match root {
        Some(root) if !turn_id.is_empty() && !root.is_empty() => {
            turn_id == root || turn_id.starts_with(&format!("{root}{RUN_SUFFIX}"))
        }
        _ => false,
    }
}

/// threadForkAction.ts `lastAssistantTurnId`：序号最大的已结束 assistant 回合（跳过在跑那一轮）。
pub(crate) fn last_finished_turn(segments: &[Value], streaming: Option<&str>) -> Option<String> {
    let root = streaming.map(stream_root);
    segments
        .iter()
        .filter(|segment| str_of(segment, "role") == ROLE_ASSISTANT)
        .filter(|segment| {
            let turn = str_of(segment, "turnId");
            !turn.is_empty() && !of_stream(turn, root)
        })
        .fold(None::<&Value>, |last, segment| match last {
            Some(last) if seq_of(segment) <= seq_of(last) => Some(last),
            _ => Some(segment),
        })
        .map(|segment| str_of(segment, "turnId").to_owned())
}

/// threadActionSupport.ts `findActiveHarnessPlan` 的单段判定。
fn active_plan(segment: &Value) -> bool {
    let resume = segment.pointer("/metadata/plan/harnessResume");
    str_of(segment, "segType") == SEG_PLAN
        && resume.is_some_and(|resume| {
            resume.get("lifecycle").and_then(Value::as_str) == Some(LIFECYCLE_ACTIVE)
                && resume.get("resumable").and_then(Value::as_bool) == Some(true)
        })
}

/// threadForkAction.ts `threadForkBlocker`（对话在不在由调用方先查）。
pub(crate) fn blocker(source: &ForkSource<'_>, anchor: &str) -> Option<ForkRefusal> {
    if source.parent.id.starts_with(CHANNEL_PREFIX) {
        return Some(ForkRefusal::Channel);
    }
    if source.mode == Some(MODE_TASK) {
        return Some(ForkRefusal::Task);
    }
    if of_stream(anchor, source.streaming_turn.map(stream_root)) {
        return Some(ForkRefusal::Streaming);
    }
    let cutoff = source
        .segments
        .iter()
        .filter(|segment| str_of(segment, "turnId") == anchor)
        .map(seq_of)
        .max()?;
    source
        .segments
        .iter()
        .any(|segment| seq_of(segment) <= cutoff && active_plan(segment))
        .then_some(ForkRefusal::ActivePlan)
}

/// 整条分叉（侧栏「分叉」、bridgeSend.ts `forkWhole`）：判拒后给出分叉点。
pub(crate) fn whole_anchor(source: &ForkSource<'_>, worktree: bool) -> Result<String, ForkRefusal> {
    if worktree && source.parent.workspace_uuid.is_none() {
        return Err(ForkRefusal::WorktreeNeedsProject);
    }
    let anchor =
        last_finished_turn(source.segments, source.streaming_turn).ok_or(ForkRefusal::NoAnchor)?;
    match blocker(source, &anchor) {
        Some(refusal) => Err(refusal),
        None => Ok(anchor),
    }
}

/// threadForkAction.ts `createForkThread` 判拒之后、沿用模型之前：写库（标题沿用原标题，同 `forkTitle`）、
/// 继承文件访问范围（失败撤销新对话）、继承桌面安全档（失败只记日志，新对话按全局默认，更安全的一侧）。
pub(crate) async fn fork(
    state: &AppState,
    parent: &ThreadInfo,
    new_thread_id: String,
    anchor_turn_id: String,
    worktree: bool,
) -> Result<ThreadInfo, ForkFailure> {
    let request = ThreadForkRequest {
        parent_thread_id: parent.id.clone(),
        new_thread_id,
        anchor_turn_id,
        title: parent.title.clone(),
        worktree,
    };
    let child = {
        let _scope = state.account_scope_write_lock.read().await;
        fork_thread(state, request)
            .await
            .map_err(ForkFailure::Host)?
    };
    let inherited = {
        let _scope = state.account_scope_write_lock.read().await;
        crate::thread_access_scope::write::inherit(state, &parent.id, &child.id).await
    };
    if let Err(error) = inherited {
        tracing::warn!(?error, "fork: access scope not inherited, undoing");
        if let Err(cleanup) = thread_manage::delete(state, &child.id, false).await {
            tracing::warn!(code = %cleanup.code, "fork: undo failed");
        }
        return Err(ForkFailure::Refused(ForkRefusal::ScopeInheritFailed));
    }
    let safety_inherit = WriteRequest {
        thread_id: child.id.clone(),
        op: WriteOp::Inherit {
            from: parent.id.clone(),
        },
        initiator: Initiator::Host,
        reason: Reason::Inherited,
        mobile: None,
    };
    if let Err(error) = safety::write(state, safety_inherit).await {
        tracing::warn!(?error, "fork: thread safety inherit failed");
    }
    Ok(child)
}

#[cfg(test)]
#[path = "thread_fork_host_tests.rs"]
mod tests;
