//! 宿主侧的通知触发（只在纯终端宿主里起，见 [`super::spawn_headless`]）：订宿主提醒事件
//! [`crate::host::attention`]，按图形版前端同一套标题 / 去重键发通知。
//!
//! - 待审批 / 提问：待处理（`action_required`），标题「需要你确认」/「有问题等你回答」，tag 即去重键（`approval:<id>` / `question:<id>`）；
//! - 一轮结束：纯信息，标题取事件源给的「等你确认 / 任务完成 / 已回复」；一轮失败：「运行失败」；
//! - 正文是对话标题，没有标题时「新对话」（此时 `body_key` 是它的键）；
//! - 一轮结束（完成或失败）时撤回这条流还挂着的待审批 / 提问通知：卡片已经答完或随轮次作废；
//! - 待确定问题：同提问（待处理、「有问题等你回答」），但不随轮次撤回（它比那一轮活得久）；
//! - 定时轮结束：纯信息，标题按运行状态、任务名填 `{{name}}`（同手机推送），和一轮结束一样撤回挂着的卡。
//! - 任务图 notify 节点：纯信息，标题、正文是节点给的原文（标题空了用「任务」），不指向对话、不撤回别的卡；同图形版 notify 节点，用户在看时也提醒（`background_only` 为假）。
//! - 方案等确认：待处理，标题「待确认」、正文「方案已生成…」（同前端 `notifyPlanConfirmation`），tag `plan:<thread>:<turnId>`；不随轮次撤回（方案比那一轮活得久），收到「不用再等」时撤回。
//! - 收件类（新待办、渠道新会话等批准、渠道来信、企业通知待处理）：见 [`super::triggers_inbox`]，不撤回别的卡。
//!
//! 事件源没有专注回复和「已在别处处理」的事件，以后加到事件源后在 [`request_for`] 里补。

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::time::Instant;

use tokio::sync::broadcast::error::RecvError;

use super::request::{DesktopNotifyKind, DesktopNotifyTarget, NotifyRequest, NotifyTopic};
use super::text::{self, keys};
use super::LOG_TARGET;
use crate::host::attention::{self, AttentionEvent, AttentionKind};

/// 同时记着待处理通知的流数（超出丢最早的）。
const TRACKED_STREAMS_MAX: usize = 256;
/// `params` 里的对话标题（有标题时才带）。
pub(super) const PARAM_THREAD_TITLE: &str = "thread_title";

/// 一条事件引出的动作。
#[derive(Debug)]
pub(super) enum Action {
    Show(Box<NotifyRequest>),
    Retract {
        tag: String,
        target: Option<DesktopNotifyTarget>,
    },
}

/// 记着每条流还挂着哪些待处理通知的 tag（一轮结束时撤回），以及收件类合并组的件数。
#[derive(Default)]
pub(super) struct Triggers {
    pending: HashMap<String, Vec<String>>,
    order: VecDeque<String>,
    inbox: super::triggers_inbox::Tally,
}

impl Triggers {
    /// 喂一条提醒事件；`thread_title` 是对话标题（查不到为 `None`）。
    pub(super) fn on_event(
        &mut self,
        event: &AttentionEvent,
        locale: &str,
        thread_title: Option<String>,
    ) -> Vec<Action> {
        if let Some(request) =
            super::triggers_inbox::request_for(event, locale, &mut self.inbox, Instant::now())
        {
            return vec![Action::Show(Box::new(request))];
        }
        let request = request_for(event, locale, thread_title);
        match event.kind {
            AttentionKind::ApprovalPending | AttentionKind::QuestionPending => {
                if let Some(tag) = request.effective_tag() {
                    self.remember(&event.stream_id, tag);
                }
                vec![Action::Show(Box::new(request))]
            }
            AttentionKind::DecisionPending
            | AttentionKind::PlanConfirmPending
            | AttentionKind::TaskNotify
            | AttentionKind::TodoNew
            | AttentionKind::ChannelPeerPending
            | AttentionKind::ChannelInbound
            | AttentionKind::NoticePending => vec![Action::Show(Box::new(request))],
            AttentionKind::NeedResolved => vec![Action::Retract {
                tag: event.dedupe_key.clone(),
                target: request.target,
            }],
            AttentionKind::TurnCompleted
            | AttentionKind::TurnFailed
            | AttentionKind::ScheduleDone => {
                let mut actions: Vec<Action> = self
                    .finish(&event.stream_id)
                    .into_iter()
                    .map(|tag| Action::Retract {
                        tag,
                        target: request.target.clone(),
                    })
                    .collect();
                actions.push(Action::Show(Box::new(request)));
                actions
            }
        }
    }

    fn remember(&mut self, stream_id: &str, tag: &str) {
        if !self.pending.contains_key(stream_id) {
            if self.order.len() >= TRACKED_STREAMS_MAX {
                if let Some(oldest) = self.order.pop_front() {
                    self.pending.remove(&oldest);
                }
            }
            self.order.push_back(stream_id.to_owned());
        }
        let tags = self.pending.entry(stream_id.to_owned()).or_default();
        if !tags.iter().any(|seen| seen == tag) {
            tags.push(tag.to_owned());
        }
    }

    fn finish(&mut self, stream_id: &str) -> Vec<String> {
        self.order.retain(|id| id != stream_id);
        self.pending.remove(stream_id).unwrap_or_default()
    }
}

/// 标题的语言键：事件源给了提示就用提示，否则按种类（同 `mobile::push_watch`）。
fn title_key(event: &AttentionEvent) -> &str {
    if let Some(hint) = event.title_hint.as_deref() {
        return hint;
    }
    match event.kind {
        AttentionKind::ApprovalPending => keys::TITLE_APPROVAL,
        AttentionKind::QuestionPending | AttentionKind::DecisionPending => keys::TITLE_QUESTION,
        AttentionKind::TurnFailed => keys::TITLE_FAILED,
        // 收件类在 `triggers_inbox` 里渲染，这里只为穷举。
        AttentionKind::TurnCompleted
        | AttentionKind::NeedResolved
        | AttentionKind::TodoNew
        | AttentionKind::ChannelPeerPending
        | AttentionKind::ChannelInbound
        | AttentionKind::NoticePending => attention::TITLE_TURN_REPLIED,
        AttentionKind::PlanConfirmPending => attention::TITLE_PLAN_PENDING,
        AttentionKind::ScheduleDone => attention::schedule_title_key(
            event
                .body_params
                .get(attention::PARAM_SCHEDULE_STATUS)
                .map(String::as_str),
        ),
        AttentionKind::TaskNotify => attention::TITLE_TASK_UNTITLED,
    }
}

fn kind_of(kind: AttentionKind) -> DesktopNotifyKind {
    match kind {
        AttentionKind::ApprovalPending
        | AttentionKind::QuestionPending
        | AttentionKind::DecisionPending
        | AttentionKind::PlanConfirmPending
        | AttentionKind::ChannelPeerPending
        | AttentionKind::NoticePending => DesktopNotifyKind::ActionRequired,
        AttentionKind::TurnCompleted
        | AttentionKind::TurnFailed
        | AttentionKind::ScheduleDone
        | AttentionKind::TaskNotify
        | AttentionKind::NeedResolved
        | AttentionKind::TodoNew
        | AttentionKind::ChannelInbound => DesktopNotifyKind::Info,
    }
}

/// 一条提醒事件对应的通知（`locale` 渲染标题和正文）。
pub(super) fn request_for(
    event: &AttentionEvent,
    locale: &str,
    thread_title: Option<String>,
) -> NotifyRequest {
    if event.kind == AttentionKind::TaskNotify {
        return task_request(event, locale);
    }
    let mut params: BTreeMap<String, String> = event.body_params.clone();
    if event.kind == AttentionKind::ScheduleDone {
        let name = attention::schedule_name(locale, &params);
        params.insert(attention::TEMPLATE_SCHEDULE_NAME.to_owned(), name);
    }
    let title_key = title_key(event).to_owned();
    let title = text::render(locale, &title_key, &params);
    let (body, body_key) = match thread_title {
        // 方案确认同前端：正文是固定的「方案已生成…」，不放对话标题。
        _ if event.kind == AttentionKind::PlanConfirmPending => (
            text::render(locale, attention::BODY_PLAN_PENDING, &params),
            Some(attention::BODY_PLAN_PENDING.to_owned()),
        ),
        Some(thread_title) => {
            params.insert(PARAM_THREAD_TITLE.to_owned(), thread_title.clone());
            (thread_title, None)
        }
        None => (
            text::render(locale, keys::UNTITLED, &params),
            Some(keys::UNTITLED.to_owned()),
        ),
    };
    let kind = kind_of(event.kind);
    NotifyRequest {
        title,
        body,
        target: Some(DesktopNotifyTarget::Thread {
            thread_id: event.thread_id.clone(),
            segment_id: None,
        }),
        dedupe_key: Some(event.dedupe_key.clone()),
        // 同图形版：纯信息只在用户不在看时提醒（宿主判断不了，交给客户端）。
        background_only: kind == DesktopNotifyKind::Info,
        kind,
        tag: Some(event.dedupe_key.clone()),
        // 定时轮归「定时与任务」，其余按分类推。
        topic: (event.kind == AttentionKind::ScheduleDone).then_some(NotifyTopic::Task),
        title_key: Some(title_key),
        body_key,
        params,
        ..Default::default()
    }
}

/// 任务图 notify 节点的通知：原文标题与正文，无目标；只有标题退回「任务」时带 `title_key`。
fn task_request(event: &AttentionEvent, locale: &str) -> NotifyRequest {
    let params = event.body_params.clone();
    let title = attention::task_notify_title(locale, &params);
    let fallback = params
        .get(attention::PARAM_TASK_TITLE)
        .is_none_or(|raw| raw.trim().is_empty());
    NotifyRequest {
        title,
        body: attention::task_notify_body(&params),
        target: None,
        dedupe_key: Some(event.dedupe_key.clone()),
        background_only: false,
        kind: kind_of(event.kind),
        tag: Some(event.dedupe_key.clone()),
        topic: Some(NotifyTopic::Task),
        title_key: fallback.then(|| title_key(event).to_owned()),
        params,
        ..Default::default()
    }
}

/// 对话标题；空白或查不到为 `None`。
fn thread_title(thread_id: &str) -> Option<String> {
    let state = crate::host::try_app_state()?;
    let conn = crate::storage::db::open_user_db(&state.user_root()).ok()?;
    crate::storage::db::thread_question::thread_title(&conn, thread_id)
        .ok()
        .flatten()
        .filter(|title| !title.trim().is_empty())
}

async fn run(action: Action) {
    match action {
        Action::Show(request) => {
            let tag = request.effective_tag().map(str::to_owned);
            let outcome = super::deliver(text::with_action_labels(*request)).await;
            tracing::debug!(
                target: LOG_TARGET,
                ?tag,
                os_delivered = outcome.os_delivered,
                deduped = outcome.deduped,
                "host notification"
            );
        }
        Action::Retract { tag, target } => {
            let removed = super::retract(tag, target).await;
            tracing::debug!(target: LOG_TARGET, removed, "host notification retracted");
        }
    }
}

/// 订提醒事件，起后台任务发通知（收件类不查对话标题）。
pub(super) fn spawn() {
    let mut events = attention::subscribe();
    crate::runtime::spawn_background(async move {
        let mut triggers = Triggers::default();
        loop {
            match events.recv().await {
                Ok(event) => {
                    let title = match (!event.kind.is_inbox()).then(|| event.thread_id.clone()) {
                        Some(id) => crate::runtime::spawn_blocking(move || thread_title(&id))
                            .await
                            .ok()
                            .flatten(),
                        None => None,
                    };
                    for action in triggers.on_event(&event, text::ui_locale(), title) {
                        run(action).await;
                    }
                }
                Err(RecvError::Lagged(skipped)) => {
                    tracing::warn!(target: LOG_TARGET, skipped, "attention events lagged");
                }
                Err(RecvError::Closed) => break,
            }
        }
    });
}

#[cfg(test)]
#[path = "triggers_tests.rs"]
mod tests;
