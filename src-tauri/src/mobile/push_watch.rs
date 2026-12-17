//! 手机离线推送的宿主侧触发：宿主提醒事件源 [`crate::host::attention`] 的第一个订阅方。
//!
//! 谁来推（逐条判定，`should_push`）：纯终端宿主（以及没有窗口的 `stabledge-host`）由这里推；
//! 图形版窗口在（[`super::business::window_present`]）且走宿主投影（齐5，缺省）时也由这里推，
//! 前端 `bridgeNotify.ts` 不再推；窗口在且退回窗口投影（`mobile.projection_source = ts`）时仍由前端
//! 推，这里跳过，同一条通知不发两遍。
//! 标题、正文、kind 与前端同一套：
//! - 待审批 / 提问：「需要你确认」/「有问题等你回答」，带 need id（`a:` / `q:`）；
//! - 待确定：同提问（「有问题等你回答」，kind `question`），need id `d:`，归属主对话；
//! - 轮次完成：事件源给的 `title_hint`（「等你确认」/「任务完成」/「已回复」），kind `done`；
//! - 轮次失败：「运行失败」，kind `failed`；
//! - 定时轮到终态：按 `body_params.status`（succeeded / needs_attention / failed / skipped）
//!   「定时任务已完成 / 需要你处理 / 失败 / 已跳过：<名称>」，名称取 `body_params.title`（没有时「对话定时」），
//!   失败 kind `failed`，其余 `done`；
//! - 方案等确认：「待确认」，kind `question`（同是等你拿主意）；不带 need id：手机的待处理里没有
//!   方案确认（`p:`），点开打开对话即可；
//! - 「不用再等」（`NeedResolved`）不推：手机下次同步时自然看不到这条待处理；
//! - 任务图 notify 节点：标题、正文是节点给的原文（标题空了用「任务」），kind `done`，不带对话；
//! - 其余正文是对话标题，没有标题时「新对话」；
//! - 收件类（新待办 `todo_new`、渠道等批准 `channel_peer`、渠道来信 `channel_inbound`，D9）：不看
//!   `should_push`，文字与闸门见 [`inbox`]。
//!
//! 在线的手机跳过（它们已经收到帧），走 [`super::push_route::dispatch`]（中转或直连 APNs）。
use std::collections::VecDeque;
use std::time::Instant;

use tokio::sync::broadcast::error::RecvError;

use super::relay::notify_crypto::Notice;
use super::relay::push_kind::PushKind;
use crate::host::attention::{self, AttentionEvent, AttentionKind};

const LOG_TARGET: &str = "stabledge::mobile_push_watch";
const UNTITLED_KEY: &str = "kb:channel.mobile.notify.untitled";
/// 没导入 .p8、也没有中转句柄时 `dispatch` 回的原因（不算失败，只记 debug）。
const NO_KEY: &str = "no_key";
/// 记住最近推过的去重键条数。
const RECENT_KEYS_MAX: usize = 256;

#[path = "push_watch_inbox.rs"]
mod inbox;

/// 启动时（[`super::listener_host::autostart`]）调：订提醒事件，逐条按 `should_push` 判定谁来推（窗口
/// 是否走宿主投影要等窗口送来第一份输入才知道，启动时定不下来）。
pub(super) fn spawn() {
    let mut events = attention::subscribe();
    crate::runtime::spawn_background(async move {
        let mut recent = RecentKeys::default();
        let mut gate = inbox::InboxGate::default();
        loop {
            match events.recv().await {
                Ok(event) if event.kind.is_inbox() => {
                    let wanted = enabled() && inbox::wanted(&event);
                    if !wanted || !recent.first_time(&event.dedupe_key) {
                        continue;
                    }
                    let notice = gate.admit(&event, Instant::now()).and_then(|text| {
                        let mut notice = notice(&event, text.title, text.body)?;
                        notice.group = Some(text.tag);
                        Some(notice)
                    });
                    if let Some(notice) = notice {
                        crate::runtime::spawn_background(async move { send(&event, notice).await });
                    }
                }
                Ok(event) => {
                    let wanted = should_push() && push_kind(&event).is_some();
                    if wanted && recent.first_time(&event.dedupe_key) {
                        crate::runtime::spawn_background(push(event));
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

/// 这一刻是否由宿主推：没有界面窗口接业务帧，或窗口把投影交给了宿主。
fn should_push() -> bool {
    decide(super::business::window_present(), window_host_mode())
}

fn decide(window_present: bool, window_host_mode: bool) -> bool {
    !window_present || window_host_mode
}

// 只服务于图形版窗口的投影，纯终端由 headless 投影负责。定时轮提醒（`host::delivery`）也看它。
#[cfg(feature = "gui")]
pub(crate) fn window_host_mode() -> bool {
    super::window_projection::host_mode()
}

#[cfg(not(feature = "gui"))]
pub(crate) fn window_host_mode() -> bool {
    false
}

/// 同一个去重键只推一次（事件源已按流去重；这里兜住跨流重复的 need）。
#[derive(Default)]
struct RecentKeys(VecDeque<String>);

impl RecentKeys {
    fn first_time(&mut self, key: &str) -> bool {
        if self.0.iter().any(|seen| seen == key) {
            return false;
        }
        if self.0.len() >= RECENT_KEYS_MAX {
            self.0.pop_front();
        }
        self.0.push_back(key.to_owned());
        true
    }
}

/// 「手机连接（Beta）」关着不推（同前端：总闸关着整个手机随行不工作）。
fn enabled() -> bool {
    super::listener_host::ready() && super::feature::beta_enabled()
}

async fn push(event: AttentionEvent) {
    if !enabled() {
        return;
    }
    let locale = ui_locale();
    let title = title(locale, &event);
    let body = if event.kind == AttentionKind::TaskNotify {
        attention::task_notify_body(&event.body_params)
    } else {
        thread_title(&event.thread_id).unwrap_or_else(|| render(locale, UNTITLED_KEY))
    };
    let Some(notice) = notice(&event, title, body) else {
        return;
    };
    tracing::debug!(
        target: LOG_TARGET,
        dedupe_key = %event.dedupe_key,
        params = ?event.body_params,
        "host-side mobile push"
    );
    send(&event, notice).await;
}

async fn send(event: &AttentionEvent, notice: Notice) {
    match super::push_route::dispatch(&notice, true).await {
        Ok(results) => tracing::info!(
            target: LOG_TARGET,
            stream_id = %event.stream_id,
            kind = notice.kind.as_str(),
            devices = results.len(),
            "host-side mobile push dispatched"
        ),
        Err(reason) if reason == NO_KEY => {
            tracing::debug!(target: LOG_TARGET, "no push route configured")
        }
        Err(reason) => tracing::warn!(target: LOG_TARGET, %reason, "host-side mobile push failed"),
    }
}

/// 定时轮的运行状态（`body_params.status`）。
fn schedule_status(event: &AttentionEvent) -> Option<&str> {
    event
        .body_params
        .get(attention::PARAM_SCHEDULE_STATUS)
        .map(String::as_str)
}

/// 推送 kind：审批 / 提问（含待确定）/ 失败各自对应，轮次完成是 `done`（同前端）；
/// 定时轮 `failed` 走 `failed`，其余终态 `done`；任务通知是 `done`（不新增 kind）；
/// 方案等确认同提问走 `question`；「不用再等」不推（`None`）；收件类各有自己的 kind（D9）。
fn push_kind(event: &AttentionEvent) -> Option<PushKind> {
    Some(match event.kind {
        AttentionKind::ApprovalPending => PushKind::Approval,
        AttentionKind::QuestionPending
        | AttentionKind::DecisionPending
        | AttentionKind::PlanConfirmPending => PushKind::Question,
        AttentionKind::TurnFailed => PushKind::Failed,
        AttentionKind::ScheduleDone
            if schedule_status(event) == Some(attention::SCHEDULE_FAILED) =>
        {
            PushKind::Failed
        }
        AttentionKind::TurnCompleted | AttentionKind::ScheduleDone | AttentionKind::TaskNotify => {
            PushKind::Done
        }
        AttentionKind::TodoNew => PushKind::TodoNew,
        AttentionKind::ChannelPeerPending => PushKind::ChannelPeer,
        AttentionKind::ChannelInbound => PushKind::ChannelInbound,
        AttentionKind::NoticePending => PushKind::Notice,
        AttentionKind::NeedResolved => return None,
    })
}

/// 标题原文：定时轮把任务名（`body_params.title`）填进 `{{name}}`，其余直接渲染标题键。
fn title(locale: &str, event: &AttentionEvent) -> String {
    if event.kind == AttentionKind::TaskNotify {
        return attention::task_notify_title(locale, &event.body_params);
    }
    let key = title_key(event);
    if event.kind != AttentionKind::ScheduleDone {
        return render(locale, &key);
    }
    let name = attention::schedule_name(locale, &event.body_params);
    stabledge_tui_client::i18n::tf_in(
        locale,
        &key,
        &[(attention::TEMPLATE_SCHEDULE_NAME, name.as_str())],
    )
}

/// 标题的语言键（宿主 i18n，`kb` / `chat` 命名空间，与前端同键）：事件源给了提示就用提示。
fn title_key(event: &AttentionEvent) -> String {
    if let Some(hint) = &event.title_hint {
        return hint.clone();
    }
    match event.kind {
        AttentionKind::ApprovalPending => "kb:channel.mobile.notify.approval",
        AttentionKind::QuestionPending | AttentionKind::DecisionPending => {
            "kb:channel.mobile.notify.question"
        }
        AttentionKind::TurnFailed => "kb:channel.mobile.notify.failed",
        AttentionKind::PlanConfirmPending => attention::TITLE_PLAN_PENDING,
        // 不推（见 `push_kind`）或文字另有来源（收件类，见 [`inbox`]），这里只为穷举。
        AttentionKind::TurnCompleted
        | AttentionKind::NeedResolved
        | AttentionKind::TodoNew
        | AttentionKind::ChannelPeerPending
        | AttentionKind::ChannelInbound
        | AttentionKind::NoticePending => attention::TITLE_TURN_REPLIED,
        AttentionKind::ScheduleDone => attention::schedule_title_key(schedule_status(event)),
        AttentionKind::TaskNotify => attention::TITLE_TASK_UNTITLED,
    }
    .to_owned()
}

/// 要推的那一条；不推的种类 `None`。
fn notice(event: &AttentionEvent, title: String, body: String) -> Option<Notice> {
    let kind = push_kind(event)?;
    let carries_need = kind.carries_need() && event.kind != AttentionKind::PlanConfirmPending;
    Some(Notice {
        kind,
        title,
        body,
        // 任务通知、新待办、等批准不归属对话（`thread_id` 为空）。
        conversation_id: Some(event.thread_id.clone()).filter(|id| !id.is_empty()),
        need_id: event.need_id.clone().filter(|_| carries_need),
        item_id: inbox::item_id(event).filter(|_| kind.carries_item()),
        // 收件类由调用方填合并组（闸门算出的 tag）。
        group: None,
        // 形态 identifier 由 `push_route::dispatch` 统一加（flavor_view::labeled）。
        app_id: None,
    })
}

/// 界面语言：与终端桥同源（UI 偏好 `ui.locale`，`system` 或缺失时取 OS 语言）。
fn ui_locale() -> &'static str {
    stabledge_tui_client::i18n::resolve_locale(
        &crate::plugin::window::web::title_i18n::current_tag(crate::host::try_app_state()),
    )
}

fn render(locale: &str, key: &str) -> String {
    stabledge_tui_client::i18n::tf_in(locale, key, &[])
}

fn thread_title(thread_id: &str) -> Option<String> {
    let state = crate::host::try_app_state()?;
    let conn = crate::storage::db::open_user_db(&state.user_root()).ok()?;
    crate::storage::db::thread_question::thread_title(&conn, thread_id)
        .ok()
        .flatten()
        .filter(|title| !title.trim().is_empty())
}

#[cfg(test)]
#[path = "push_watch_tests.rs"]
mod tests;
