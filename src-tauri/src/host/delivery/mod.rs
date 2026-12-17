//! 空闲对话投递环（方案 C t1a C2，两种宿主共用一个入口，见对齐稿 §1）。
//!
//! 图形版里四个前端投递器（来信、任务、子代理唤醒、定时）和问题表回传在两轮之间往对话里送东西；
//! 没有窗口的宿主（纯终端 `stabledge-host`，或 `--headless` 启动的图形版）由这里接手：
//!
//! - 谁投：[`claimer::host_claims`]，每认领一条都重新判；正常启动的图形版恒为假，行为不变。
//! - 触发：`peer_inbox_changed`、`thread_question_inbox_changed`、`issue_delivery_changed`
//!   （按对话）、`agent_thread_idle`（这条对话补查一遍，顺带盯后台子代理）、
//!   `thread_schedule_run_changed`（`queued` 时补查定时；终态交 [`attention_hook`] 提醒）；
//!   启动后补查一次，之后每 [`SWEEP_INTERVAL`] 兜底补查（事件丢了也不会卡住）。
//! - 一条对话：回答回传 → 来信 → 任务，一次只开一轮（[`claimer::admit`]），开起来的轮跑完才放；
//!   宿主连续开轮超过 8 次停下，记 warn 并广播 `delivery_turn_ended`（`outcome: refused`）。
//! - 起轮走桥的投递轮（`tui_bridge::start_delivery_turn`），终端可 `delivery.watch` 观看、答卡。
//! - 没登录时什么都不认领（补查会再来）。

mod attention_hook;
mod claimer;
mod question;
mod schedule;
mod sources;
mod subagent;
mod turn;

use std::sync::OnceLock;
use std::time::Duration;

use serde_json::Value;
use tokio::sync::mpsc;

use claimer::Admit;
use sources::LOG_TARGET;
use turn::{hold_until_end, Flow};

pub(crate) use attention_hook::scheduled_turn_started;
pub(crate) use claimer::{host_claims, note_user_turn};

use crate::host::events::HostRecvError;
use crate::ipc::constants::{events, thread_events};
use crate::tui_bridge::{self, delivery_codes, DeliverySource};

/// 兜底补查间隔。
const SWEEP_INTERVAL: Duration = Duration::from_secs(30);
const STATUS_QUEUED: &str = "queued";

/// 投递环收到的活。
enum Kick {
    /// 这条对话补查一遍；带来源的是事件触发的（超限时报给这个来源）。
    Thread(String, Option<DeliverySource>),
    /// 这条对话有后台子代理结论待送达。
    Subagent(String),
    /// 补查定时运行。
    Schedules,
    /// 全部补查。
    All,
}

static KICKS: OnceLock<mpsc::UnboundedSender<Kick>> = OnceLock::new();

fn kick(job: Kick) {
    if let Some(sender) = KICKS.get() {
        let _ = sender.send(job);
    }
}

fn kick_thread(thread_id: &str) {
    kick(Kick::Thread(thread_id.to_owned(), None));
}

fn kick_subagent(thread_id: &str) {
    kick(Kick::Subagent(thread_id.to_owned()));
}

/// 到 `at_ms` 再补查这条对话（任务投递在退避中）。
fn kick_thread_at(thread_id: &str, at_ms: i64) {
    let wait = u64::try_from(at_ms - sources::now_ms()).unwrap_or(0);
    let thread_id = thread_id.to_owned();
    crate::runtime::spawn_background(async move {
        tokio::time::sleep(Duration::from_millis(wait)).await;
        kick(Kick::Thread(thread_id, Some(DeliverySource::Issue)));
    });
}

fn thread_of(payload: &Value) -> Option<String> {
    payload
        .get("thread_id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
}

/// 订一个宿主事件，每来一条按 `map` 交活；落后时补查全部。
fn forward(event: &'static str, map: fn(&Value) -> Option<Kick>) {
    let mut subscription = crate::host::subscribe(event);
    crate::runtime::spawn_background(async move {
        loop {
            match subscription.recv().await {
                Ok(payload) => {
                    if let Some(job) = map(&payload) {
                        kick(job);
                    }
                }
                Err(HostRecvError::Lagged { skipped }) => {
                    tracing::warn!(target: LOG_TARGET, event, skipped, "host delivery lagged");
                    kick(Kick::All);
                }
                Err(HostRecvError::Closed) => break,
            }
        }
    });
}

fn on_idle(payload: &Value) -> Option<Kick> {
    let thread_id = thread_of(payload)?;
    if host_claims() {
        subagent::arm(&thread_id);
    }
    Some(Kick::Thread(thread_id, None))
}

fn on_run_changed(payload: &Value) -> Option<Kick> {
    attention_hook::run_changed(payload);
    let queued = payload.get("status").and_then(Value::as_str) == Some(STATUS_QUEUED);
    queued.then_some(Kick::Schedules)
}

/// 起投递环（`host::startup::spawn_background_services` 调一次）。
pub(crate) fn spawn() {
    let (sender, receiver) = mpsc::unbounded_channel();
    if KICKS.set(sender).is_err() {
        return;
    }
    forward(events::PEER_INBOX_CHANGED, |p| {
        thread_of(p).map(|t| Kick::Thread(t, Some(DeliverySource::Peer)))
    });
    forward(events::THREAD_QUESTION_INBOX_CHANGED, |p| {
        thread_of(p).map(|t| Kick::Thread(t, Some(DeliverySource::Question)))
    });
    forward(events::ISSUE_DELIVERY_CHANGED, |p| {
        thread_of(p).map(|t| Kick::Thread(t, Some(DeliverySource::Issue)))
    });
    forward(thread_events::AGENT_THREAD_IDLE, on_idle);
    forward(thread_events::THREAD_SCHEDULE_RUN_CHANGED, on_run_changed);
    crate::runtime::spawn_background(run(receiver));
}

async fn run(mut receiver: mpsc::UnboundedReceiver<Kick>) {
    // 第一下立刻到：启动补查。
    let mut sweep = tokio::time::interval(SWEEP_INTERVAL);
    sweep.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        let job = tokio::select! {
            _ = sweep.tick() => Kick::All,
            job = receiver.recv() => match job {
                Some(job) => job,
                None => break,
            },
        };
        if ready().await {
            handle(job).await;
        }
    }
}

/// 宿主是认领者且已登录。
async fn ready() -> bool {
    host_claims()
        && crate::host::app_state()
            .credential_broker
            .snapshot()
            .await
            .is_some()
}

async fn handle(job: Kick) {
    match job {
        Kick::Thread(thread_id, source) => sweep_thread(&thread_id, source).await,
        Kick::Subagent(thread_id) => deliver_subagent(&thread_id).await,
        Kick::Schedules => schedule::sweep().await,
        Kick::All => {
            schedule::sweep().await;
            let mut threads = question::pending_threads().await;
            threads.extend(sources::pending_threads().await);
            threads.sort();
            threads.dedup();
            for thread_id in threads {
                sweep_thread(&thread_id, None).await;
            }
        }
    }
}

/// 进闸；超限时报一次。
async fn admit(thread_id: &str, source: Option<DeliverySource>) -> Option<claimer::Lease> {
    // 先看忙不忙再认领：忙的对话认领了也发不出去，释放又会再广播一次。
    if tui_bridge::thread_busy(thread_id).await {
        return None;
    }
    match claimer::admit(thread_id, true) {
        Admit::Go(lease) => Some(lease),
        Admit::Skip => None,
        Admit::ChainLimit => {
            tracing::warn!(
                target: LOG_TARGET,
                thread_id,
                limit = claimer::MAX_CHAINED_TURNS,
                "host delivery chain limit reached; waiting for the user"
            );
            tui_bridge::refuse_delivery(thread_id, source, delivery_codes::CHAIN_LIMIT);
            None
        }
    }
}

async fn sweep_thread(thread_id: &str, source: Option<DeliverySource>) {
    let Some(lease) = admit(thread_id, source).await else {
        return;
    };
    let mut flow = question::deliver(&lease).await;
    if matches!(flow, Flow::Nothing) {
        flow = sources::peer(&lease).await;
    }
    if matches!(flow, Flow::Nothing) {
        flow = sources::issue(&lease).await;
    }
    if let Flow::Started(started) = flow {
        hold_until_end(lease, started.end);
    }
}

async fn deliver_subagent(thread_id: &str) {
    let Some(lease) = admit(thread_id, Some(DeliverySource::Subagent)).await else {
        return;
    };
    if let Flow::Started(started) = subagent::deliver(&lease).await {
        hold_until_end(lease, started.end);
    }
}
