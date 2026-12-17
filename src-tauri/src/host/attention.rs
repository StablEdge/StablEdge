//! 提醒事件源（宿主侧，两种宿主共用）：从 agent 流里认出「该提醒用户了」的时刻，发成
//! [`AttentionEvent`] 给订阅方（[`subscribe`]）。
//!
//! 触发点与图形版前端（手机推送 `bridgeNotify.ts`、桌面系统通知）同一批：
//! - 待审批：`tool_permission_request` → [`AttentionKind::ApprovalPending`]，need id `a:<approval_id>`；
//! - 提问：`ask_user_question` → [`AttentionKind::QuestionPending`]，need id `q:<question_id>`；
//!   同一条流里同一个 need 只发一次；
//! - 轮次完成：`done`（非中止）→ [`AttentionKind::TurnCompleted`]，`title_hint` 按本轮情况取
//!   「等你确认 / 任务完成 / 已回复」（判定同 `desktop-notification/turnSummaryTitle.ts`；「等你确认」同
//!   桌面通知看 `await_user_confirm`，即 `streamPlan.ts` 挂起方案确认的那一帧）；
//! - 轮次失败：`error` → [`AttentionKind::TurnFailed`]。用户中止（`done` + `reason=aborted`）不发；每条流只发一次结束。
//! - 待确定表（`thread_question` 的 pending）新出现的问题 → [`AttentionKind::DecisionPending`]，
//!   need id `d:<question_id>`（见 `attention_decisions.rs`）；
//! - 定时轮结束 → [`AttentionKind::ScheduleDone`]，由执行定时轮的一方经 [`publish`] 发；它开跑时用
//!   [`mark_scheduled`] 标记的流，结束时不再发轮次完成 / 失败（见 `attention_schedule.rs`）。
//! - 任务图 notify 节点 → [`AttentionKind::TaskNotify`]，由宿主任务引擎经 [`publish`] 发
//!   （见 `attention_task.rs`）。
//! - 方案等确认：`await_user_confirm` → [`AttentionKind::PlanConfirmPending`]，need id `p:<plan_id>`；
//!   不再等时 → [`AttentionKind::NeedResolved`]（见 `attention_plan.rs`）。发过方案提醒的那一轮结束时
//!   不再发「等你确认」的轮次完成（同一件事不提醒两遍）。
//!
//! 第一个订阅时才订 `AGENT_STREAM`、起观察任务。订阅方：手机离线推送（`mobile::push_watch`，两种宿主都订；
//! 图形版窗口走投影 `ts` 时由前端推，它逐条跳过）、纯终端宿主的系统通知（`notify::triggers`）。
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::sync::OnceLock;

use serde_json::Value;
use tokio::sync::broadcast;

use super::attention_frames::{self as frames, need_of, str_field, todos_all_completed};
use super::attention_plan::Plans;
pub use super::attention_plan::{BODY_PLAN_PENDING, TITLE_PLAN_PENDING};
pub(crate) use super::attention_schedule::mark_scheduled;
pub use super::attention_schedule::{
    schedule_name, schedule_title_key, PARAM_SCHEDULE_NAME, PARAM_SCHEDULE_STATUS, SCHEDULE_FAILED,
    TEMPLATE_SCHEDULE_NAME,
};
pub use super::attention_task::{
    task_notify, task_notify_body, task_notify_title, PARAM_TASK_TITLE, TITLE_TASK_UNTITLED,
};
use super::events::{HostRecvError, HostSubscription};
use crate::commands::agent::constants::sse;

/// need id 前缀（与前端 `mobile-companion/snapshot.ts` 的 `NEED_APPROVAL` / `NEED_QUESTION` 同值）。
pub const NEED_APPROVAL_PREFIX: &str = "a:";
pub const NEED_QUESTION_PREFIX: &str = "q:";
pub const NEED_DECISION_PREFIX: &str = "d:";
/// 轮次完成的 `title_hint`（宿主 i18n 键，与前端 `TURN_TITLE_KEY` 同键）。
pub const TITLE_TURN_REPLIED: &str = "chat:notify.turnReplied.title";
pub const TITLE_TURN_COMPLETED: &str = "chat:notify.turnCompleted.title";
pub const TITLE_TURN_PENDING: &str = "chat:notify.turnSummary.titlePending";
/// `body_params` 的键：待审批的工具名、提问的第一题原文（裁到 [`PARAM_TEXT_MAX_CHARS`]）。
pub const PARAM_TOOL_NAME: &str = "tool_name";
pub const PARAM_QUESTION: &str = "question";
pub const PARAM_TEXT_MAX_CHARS: usize = 120;

const LOG_TARGET: &str = "stabledge::attention";
/// 订阅方落后时最多攒这么多条（提醒很稀疏，够用）。
const ATTENTION_CAPACITY: usize = 64;
/// 同时跟踪的流、记住「已结束」的流各留多少条（超出丢最早的，防止长跑进程越攒越多）。
const TRACKED_STREAMS_MAX: usize = 256;

/// 提醒的种类（照 `bridgeNotify.ts` 的分类）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttentionKind {
    /// 一轮正常结束（标题看 `title_hint`）。
    TurnCompleted,
    /// 一轮出错结束。
    TurnFailed,
    /// 工具调用等你批准（HITL）。
    ApprovalPending,
    /// 提问等你回答（HITL）。
    QuestionPending,
    /// 待确定表里新出现的问题（不阻塞的 question_ask）。
    DecisionPending,
    /// 一次定时轮到终态（标题按 `body_params` 的 [`PARAM_SCHEDULE_STATUS`]，任务名在 [`PARAM_SCHEDULE_NAME`]；由投递环造）。
    ScheduleDone,
    /// 任务图 notify 节点的通知（标题、正文是原文，在 `body_params`；不归属对话；由任务引擎造）。
    TaskNotify,
    /// 方案等你确认（`await_user_confirm`）：待处理，去重键 / tag `plan:<thread>:<turnId>`，need id `p:<plan_id>`，标题 [`TITLE_PLAN_PENDING`]、正文 [`BODY_PLAN_PENDING`]。
    PlanConfirmPending,
    /// 待处理提醒不用再等了（`dedupe_key` 是要撤回的那条）；目前只有方案确认发（开始执行、新一轮、中止）。
    NeedResolved,
    /// 收件类（见 `attention_inbox.rs`）：新待办、渠道新会话等批准、渠道来信、企业通知待处理（Q-314；来自统一同步，Me 没有）。
    TodoNew,
    ChannelPeerPending,
    ChannelInbound,
    #[cfg_attr(feature = "me", allow(dead_code))]
    NoticePending,
}

/// 一条提醒。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttentionEvent {
    pub kind: AttentionKind,
    /// 帧归属的对话（宿主注入的 `stream_thread_id`）。
    pub thread_id: String,
    pub stream_id: String,
    /// 只有待审批 / 提问 / 待确定带：`a:` / `q:` / `d:` + id（手机原样带回）。
    pub need_id: Option<String>,
    /// 事件源给的标题 i18n 键（`ns:key`）；`None` 时订阅方按 kind 用自己的默认标题。
    pub title_hint: Option<String>,
    /// 正文模板参数（键见 `PARAM_*`）；对话标题不在这里，订阅方按 `thread_id` 自己取。
    pub body_params: BTreeMap<String, String>,
    /// 去重键（同前端口径）：`approval:<id>`、`question:<id>`、`decision:<id>`、
    /// `<thread>:stream-done:<stream>`、`<thread>:stream-failed:<stream>`、
    /// `thread-schedule-run:<run_id>`、`plan:<thread>:<turnId>`（[`AttentionKind::NeedResolved`]
    /// 带被撤回的那条）。
    pub dedupe_key: String,
}

static CHANNEL: OnceLock<broadcast::Sender<AttentionEvent>> = OnceLock::new();

/// 订阅提醒事件。第一次调用时起观察任务（进程内只起一次），要在宿主上下文装好之后调。
/// 落后超过容量时 `recv` 回 `Lagged`，跳过即可。
pub fn subscribe() -> broadcast::Receiver<AttentionEvent> {
    CHANNEL
        .get_or_init(|| {
            let (sender, _) = broadcast::channel(ATTENTION_CAPACITY);
            let frames = super::subscribe(crate::ipc::constants::events::AGENT_STREAM);
            crate::runtime::spawn_background(watch(frames, sender.clone()));
            super::attention_decisions::spawn();
            sender
        })
        .subscribe()
}

/// 流以外的发起方（待确定表、定时轮结束）发一条提醒。还没人订阅时丢掉（同流帧）。
pub(crate) fn publish(event: AttentionEvent) {
    if let Some(sender) = CHANNEL.get() {
        let _ = sender.send(event);
    }
}

async fn watch(mut frames: HostSubscription, sender: broadcast::Sender<AttentionEvent>) {
    let mut tracker = Tracker::default();
    loop {
        match frames.recv().await {
            Ok(frame) => {
                let turn_id = match super::attention_plan::confirm_stream(&frame) {
                    Some(stream_id) => super::attention_plan::turn_id_for(stream_id).await,
                    None => None,
                };
                for event in tracker.observe_all(&frame, turn_id.as_deref()) {
                    let _ = sender.send(event); // 没有订阅方时发送失败，丢掉即可。
                }
            }
            Err(HostRecvError::Lagged { skipped }) => {
                tracing::warn!(target: LOG_TARGET, skipped, "attention source lagged");
            }
            Err(HostRecvError::Closed) => break,
        }
    }
    tracing::info!(target: LOG_TARGET, "attention source stopped");
}

/// 一条流这一轮的情况。
#[derive(Default)]
struct StreamTurn {
    todos_all_completed: bool,
    plan_pending: bool,
    /// 这一轮发过 [`AttentionKind::PlanConfirmPending`]。
    plan_notified: bool,
    needs: HashSet<String>,
}

/// 纯状态机：逐帧喂进来，该提醒时返回 [`AttentionEvent`]。
#[derive(Default)]
struct Tracker {
    turns: HashMap<String, StreamTurn>,
    order: VecDeque<String>,
    finished: VecDeque<String>,
    plans: Plans,
}

impl Tracker {
    /// 逐帧喂：先看方案确认的撤回 / 挂起（`turn_id` 是 `await_user_confirm` 那条流查到的轮次 id），
    /// 再看 [`Self::observe`] 的其余提醒。
    fn observe_all(&mut self, frame: &Value, turn_id: Option<&str>) -> Vec<AttentionEvent> {
        let mut events = Vec::new();
        let ids = str_field(frame, sse::STREAM_ID_FIELD)
            .filter(|stream_id| !self.finished.iter().any(|id| id == stream_id))
            .zip(str_field(frame, sse::STREAM_THREAD_ID_FIELD))
            .zip(str_field(frame, sse::TYPE_FIELD));
        if let Some(((stream_id, thread_id), kind)) = ids {
            events.extend(self.plans.before(kind, thread_id, stream_id, frame));
            if kind == frames::AWAIT_USER_CONFIRM {
                if let Some(event) = self.plans.confirm(thread_id, stream_id, frame, turn_id) {
                    self.turn(stream_id).plan_notified = true;
                    events.push(event);
                }
            }
        }
        events.extend(self.observe(frame));
        events
    }

    fn observe(&mut self, frame: &Value) -> Option<AttentionEvent> {
        let stream_id = str_field(frame, sse::STREAM_ID_FIELD)?;
        if self.finished.iter().any(|id| id == stream_id) {
            return None;
        }
        let kind = str_field(frame, sse::TYPE_FIELD)?;
        let thread_id = str_field(frame, sse::STREAM_THREAD_ID_FIELD)?;
        let event = |kind, title_hint: Option<&str>, dedupe_key| AttentionEvent {
            kind,
            thread_id: thread_id.to_owned(),
            stream_id: stream_id.to_owned(),
            need_id: None,
            title_hint: title_hint.map(str::to_owned),
            body_params: BTreeMap::new(),
            dedupe_key,
        };
        match kind {
            frames::TOOL_PERMISSION_REQUEST | frames::ASK_USER_QUESTION => {
                let need = need_of(kind, frame)?;
                if !self.turn(stream_id).needs.insert(need.need_id.clone()) {
                    return None;
                }
                Some(AttentionEvent {
                    need_id: Some(need.need_id),
                    body_params: need.params,
                    ..event(need.kind, None, need.dedupe_key)
                })
            }
            frames::TODO_UPDATE => {
                self.turn(stream_id).todos_all_completed = todos_all_completed(frame);
                None
            }
            frames::AWAIT_USER_CONFIRM => {
                self.turn(stream_id).plan_pending = true;
                None
            }
            frames::PLAN_EXECUTE_STARTED => {
                self.turn(stream_id).plan_pending = false;
                None
            }
            sse::DONE_TYPE | sse::ERROR_TYPE => {
                let turn = self.finish(stream_id);
                // 定时轮的结束由执行方发 ScheduleDone。
                if super::attention_schedule::take_scheduled(stream_id) {
                    return None;
                }
                if kind == sse::ERROR_TYPE {
                    let key = format!("{thread_id}:stream-failed:{stream_id}");
                    return Some(event(AttentionKind::TurnFailed, None, key));
                }
                if str_field(frame, sse::REASON_FIELD) == Some(sse::ABORTED_REASON) {
                    return None;
                }
                // 方案提醒已经发过，「等你确认」的轮次完成不再发。
                if turn
                    .as_ref()
                    .is_some_and(|turn| turn.plan_pending && turn.plan_notified)
                {
                    return None;
                }
                let title = match turn {
                    Some(turn) if turn.plan_pending => TITLE_TURN_PENDING,
                    Some(turn) if turn.todos_all_completed => TITLE_TURN_COMPLETED,
                    _ => TITLE_TURN_REPLIED,
                };
                let key = format!("{thread_id}:stream-done:{stream_id}");
                Some(event(AttentionKind::TurnCompleted, Some(title), key))
            }
            _ => None,
        }
    }

    fn turn(&mut self, stream_id: &str) -> &mut StreamTurn {
        if !self.turns.contains_key(stream_id) {
            if self.order.len() >= TRACKED_STREAMS_MAX {
                if let Some(oldest) = self.order.pop_front() {
                    self.turns.remove(&oldest);
                }
            }
            self.order.push_back(stream_id.to_owned());
        }
        self.turns.entry(stream_id.to_owned()).or_default()
    }

    /// 记下这条流已结束（之后的帧不再提醒），取走它这一轮的情况。
    fn finish(&mut self, stream_id: &str) -> Option<StreamTurn> {
        if self.finished.len() >= TRACKED_STREAMS_MAX {
            self.finished.pop_front();
        }
        self.finished.push_back(stream_id.to_owned());
        self.order.retain(|id| id != stream_id);
        self.turns.remove(stream_id)
    }
}

#[cfg(test)]
#[path = "attention_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "attention_plan_tests.rs"]
mod plan_tests;
