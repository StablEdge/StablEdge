//! 跑在渠道对话上的一轮 agent：入站消息起的轮与后台结论唤醒的轮共用 [`run_turn`]。
//!
//! 过程边跑边落库并推给对面（流式回复），结束后收输入态、发交付物、发最终文本。
use super::error_reply;
use super::WakeQueue;
use crate::channel::background_wake::{self, WakeJob, WakeTurn};
use crate::channel::config::{ChannelConfig, RemotePermission};
use crate::channel::generated_inbound::ChannelInboundEvent;
use crate::channel::peer_route::PeerRoute;
use crate::channel::placeholder_reply::{self, Ending};
use crate::channel::{auto_deliver, cli_plugin, outbound_text, typing};
use crate::commands::agent::headless::{run_headless_turn, HeadlessTurn};
use crate::commands::storage::channel_threads::{ChannelThreads, TurnSegment};
use crate::ipc::constants::events;

const HISTORY_MESSAGES: usize = 8; // user / assistant 交替，8 条 ≈ 最近 4 轮问答。
const HISTORY_ITEM_CHARS: usize = 2000; // 单条历史的字符上限。

/// 跑在渠道对话上的一轮：用户的入站消息，或宿主为后台结论排的唤醒。
pub(super) struct ChannelTurn<'a> {
    /// 这一轮自己的事件：typing、流式回复与回复幂等键都由它的 `event_id` 派生。
    pub(super) event: &'a ChannelInboundEvent,
    /// 引出这一串轮次的那条用户消息；唤醒轮用它续接下一次唤醒。
    pub(super) origin: &'a ChannelInboundEvent,
    pub(super) config: &'a ChannelConfig,
    pub(super) route: &'a PeerRoute,
    pub(super) thread_id: &'a str,
    pub(super) text: &'a str,
    pub(super) images: Vec<serde_json::Value>,
    pub(super) model_key: Option<String>,
    pub(super) permission: RemotePermission,
    pub(super) wake: WakeTurn<'a>,
}

pub(super) async fn run_turn(
    queue: &WakeQueue,
    threads: &ChannelThreads<'_>,
    turn: ChannelTurn<'_>,
) {
    let ChannelTurn {
        event,
        origin,
        config,
        route,
        thread_id,
        text,
        images,
        model_key,
        permission,
        wake,
    } = turn;
    let state = crate::host::app_state();
    let thread_id = thread_id.to_owned();
    let history = threads
        .thread_history(&thread_id, HISTORY_MESSAGES, HISTORY_ITEM_CHARS)
        .await
        .unwrap_or_default();
    // 入站先落库、先通知：等整轮结束才写库，桌面端这一分钟里看不出"有人正在远端说话"。
    if let Err(error) = wake.persist(state, threads, &thread_id, text).await {
        tracing::warn!(code = %error.code, "channel inbound could not be persisted");
        return;
    }
    notify_thread(&thread_id, true);
    // 过程边跑边落库：渠道对面只要最终结论，桌面端要的是"它做过什么"。整轮覆盖写，因此
    // 每次快照都是这一轮到此刻的全部内容（见 `channel_threads::replace_turn`）。
    let turn_id = format!("turn-assistant-{}", uuid::Uuid::new_v4());
    // 同一批快照也推给对面（支持改写消息的渠道）：回复在对方那边边生成边长出来。
    let stream = placeholder_reply::start(config, route, event).await;
    let progress = |segments: Vec<TurnSegment>| {
        let threads = threads.clone();
        let thread_id = thread_id.clone();
        let turn_id = turn_id.clone();
        let stream = stream.clone();
        async move {
            match threads.replace_turn(&thread_id, &turn_id, &segments).await {
                // 仍是 busy：这条事件既刷侧栏也让正看着这条对话的人看到过程在长。
                Ok(()) => notify_thread(&thread_id, true),
                Err(error) => {
                    tracing::warn!(code = %error.code, "channel turn progress could not be persisted");
                }
            }
            stream.push(&segments).await;
        }
    };
    // 对面从现在开始看到"正在输入"。一轮常跑一分钟以上，没有这个信号那段时间在对方屏幕上
    // 与"机器人挂了"完全一样。
    typing::signal(state, config, event, true, false).await;
    // 这一轮的流 id 在这里生成而不是由 `run_headless_turn` 内部造：轮次结束后要靠它把本轮
    // 登记的交付物挑出来发给对面。
    let stream_id = uuid::Uuid::new_v4().to_string();
    let plugin_bindings = cli_plugin::turn_bindings(state, threads, &thread_id, permission).await;
    let turn = run_headless_turn(
        state,
        HeadlessTurn {
            thread_id: &thread_id,
            stream_id: &stream_id,
            message: text,
            system_origin: wake.system_origin(),
            history: history.items,
            cache_epoch: history.cache_epoch,
            model_key: model_key.as_deref(),
            permission,
            images,
            plugin_bindings,
        },
        progress,
    )
    .await;
    // 成败都要看一眼：失败的一轮也可能已经派出了后台子代理。
    background_wake::arm(
        queue.clone(),
        WakeJob {
            thread_id: thread_id.clone(),
            event: origin.clone(),
            route: route.clone(),
            model_key,
            permission,
            depth: wake.depth,
        },
    );
    // 无论这一轮成没成，输入态都要收掉：留着它对面会一直等一条不会来的回复。
    typing::signal(state, config, event, false, turn.is_err()).await;
    // 交付物照发，哪怕这一轮最后失败了：文件已经做出来并登记过，对面不该因为收尾出错就拿不到。
    // 必须 spawn 出去——单个文件等 ACK 最长 150 秒，串行发几个大文件会把严格串行的入站队列
    // 堵住好几分钟，期间所有渠道对话都收不到消息。
    auto_deliver::spawn(auto_deliver::Delivery {
        thread_id: thread_id.clone(),
        stream_id,
        route: route.clone(),
        config: config.clone(),
        event_id: event.event_id.clone(),
    });
    let reply = match turn {
        Ok(reply) => reply,
        Err(error) => {
            tracing::warn!(error = %error, "channel turn failed");
            notify_thread(&thread_id, false);
            let safe = error_reply::safe_channel_error_reply(&error);
            if let Some(message) = placeholder_reply::settle_failure(&stream, event, safe).await {
                outbound_text::deliver(
                    &state.channel,
                    config,
                    route,
                    &format!("reply:{}", event.event_id),
                    message,
                    outbound_text::Speaker::System,
                )
                .await;
            }
            return;
        }
    };
    let reply = reply.trim();
    notify_thread(&thread_id, false);
    if reply.is_empty() {
        tracing::info!("channel turn produced no text; nothing to deliver");
        placeholder_reply::settle(&stream, event, Ending::Empty).await;
        return;
    }
    if stream.finish(reply).await {
        return;
    }
    outbound_text::deliver(
        &state.channel,
        config,
        route,
        &format!("reply:{}", event.event_id),
        reply,
        outbound_text::Speaker::Agent,
    )
    .await;
}

/// 后台子代理的结论到了：认领后作为一轮新的输入跑一遍，回复作为新消息发给对面。
///
/// 认领放在轮到它时才做：排队期间对面若先来了一条消息，那一轮已经把结论吃进去了，这里
/// 认领为空就什么都不发。
pub(super) async fn handle_wake(queue: &WakeQueue, job: WakeJob) {
    let state = crate::host::app_state();
    let config = state.user_config.read().await.channel_config.clone();
    // 等结论的这段时间里渠道 / 账号可能被关掉、会话可能被移出名单：用户的决定优先，结论只留在
    // 桌面端，不再外发。
    if let Err(code) = crate::channel::policy::authorize_inbound(&config, &job.event) {
        tracing::info!(
            code,
            "channel background wake dropped: session no longer authorized"
        );
        return;
    }
    let Some(claimed) = background_wake::claim(state, &job.thread_id).await else {
        return;
    };
    let threads = ChannelThreads::from(state);
    let event = job.wake_event();
    run_turn(
        queue,
        &threads,
        ChannelTurn {
            event: &event,
            origin: &job.event,
            config: &config,
            route: &job.route,
            thread_id: &job.thread_id,
            text: &claimed.content,
            images: Vec::new(),
            model_key: job.model_key.clone(),
            permission: job.permission,
            wake: claimed.turn(job.depth),
        },
    )
    .await;
}

/// 告诉前端这条渠道对话变了，以及它此刻是否正在被回答。
///
/// 对话列表只在挂载时拉一次，不发这条事件就要等重启才看得见远端聊过的对话；`busy` 让
/// 侧栏能在这一轮跑完前就转起来——远端一轮往往要跑一分钟，没有它界面上完全是静止的。
fn notify_thread(thread_id: &str, busy: bool) {
    let _ = crate::host::emit(
        events::CHANNEL_THREAD_CHANGED,
        serde_json::json!({"thread_id": thread_id, "busy": busy}),
    );
}
