//! 一条入站消息从准入到起轮：旁路钩子 → 入站裁决 → 去重与匿名身份 → 专注对话转发 →
//! 定对话、落附件、记路由 → `!` 命令 → 落库 → 交给 [`super::turn::run_turn`]。
use super::turn::{run_turn, ChannelTurn};
use super::WakeQueue;
use crate::channel::background_wake::WakeTurn;
use crate::channel::config::{ConnectorAccountConfig, ConnectorProvider};
use crate::channel::generated_inbound::ChannelInboundEvent;
use crate::channel::peer_route::PeerRoute;
use crate::channel::thread_identity::{outbound_provider, thread_prefix, thread_title};
use crate::channel::{attachments, cli, inbound_message};
use crate::commands::storage::channel_threads::ChannelThreads;

pub(super) async fn handle_inbound(queue: &WakeQueue, payload: serde_json::Value) {
    let Ok(event) = serde_json::from_value::<ChannelInboundEvent>(payload) else {
        tracing::warn!("channel inbound frame rejected: payload does not match channel-v1");
        return;
    };
    let state = crate::host::app_state();
    let message = inbound_message::parse(&event.message);
    if !crate::channel::intake_hook::observe(state, &event, &message.attachment_ids).await {
        return;
    }
    let Some(config) =
        crate::channel::peer_admission::authorize(state, &event, &message.attachment_ids).await
    else {
        return;
    };
    let identity = match state.channel.admit_inbound(&event).await {
        Ok(identity) => identity,
        Err(code) => {
            // 重投的事件已经跑过一轮，它引用的字节不能留着占预算。
            state
                .channel
                .discard_attachments(&message.attachment_ids)
                .await;
            // 正常流量里 duplicate 占多数（provider 重投），不当错误刷日志。
            tracing::debug!(code, "channel inbound not admitted");
            return;
        }
    };
    if message.is_empty() {
        tracing::info!(kind = %message.kind, "channel inbound ignored: nothing to run");
        return;
    }
    if crate::channel::focus_relay::intercept(state, &event, &message).await {
        return;
    }

    let prefix = thread_prefix(
        ConnectorProvider::from(event.provider),
        &identity.opaque_subject,
    );
    let peer_id = event
        .peer
        .get("id")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    let account = config
        .accounts
        .iter()
        .find(|account| account.account_id == event.account_id);
    let workspace_uuid = account
        .and_then(|account| account.workspace_for(peer_id))
        .map(str::to_owned);
    // 认不出账号时按最小档：这一轮已经过了入站裁决，但"能做什么"不该在此放宽。
    let permission = account
        .map(|account| account.permission)
        .unwrap_or_default();
    let threads = ChannelThreads::from(state);
    let thread_id = threads
        .active_thread(&prefix)
        .await
        .unwrap_or(None)
        .unwrap_or_else(|| prefix.clone());
    // 到这里才落盘：会话已获准、对话已定下来，附件属于这条对话的输入。
    let staged = attachments::stage(
        &state.conversations_dir(),
        &thread_id,
        &state
            .channel
            .take_attachments(&message.attachment_ids)
            .await,
    );
    let route = PeerRoute {
        provider: outbound_provider(event.provider),
        account_id: event.account_id.clone(),
        peer: event.peer.clone(),
        reply_target: event.reply_target.clone(),
    };
    // 记下路由：agent 在这一轮中间要主动发文件时，它只知道自己在哪条对话里。
    state
        .channel
        .remember_route(&thread_id, route.clone())
        .await;
    let composed = inbound_message::compose(&message.text, &staged);
    let text = composed.as_str();
    if text.is_empty() {
        // 附件全落盘失败又没有正文：跑一轮也没有输入。
        tracing::warn!(kind = %message.kind, "channel inbound had no usable content");
        return;
    }
    // `!` 命令在这里就走完了：它要的答案宿主自己就有，起一轮 agent 只是让模型转述一遍。
    // 位置卡在落库之前——命令是控制指令，不该进对话历史，更不该给这条对话当标题。
    let ctx = cli::Context {
        thread_id: &thread_id,
        prefix: &prefix,
        threads: threads.clone(),
        state,
        config: &config,
        account_model: account.and_then(ConnectorAccountConfig::model),
    };
    if cli::handle(text, &ctx, &route, &event.event_id).await {
        return;
    }
    if let Err(error) = threads
        .ensure_thread(&thread_id, &thread_title(text), workspace_uuid.as_deref())
        .await
    {
        // 落库失败就不要往下跑：跑完也没人存得住，还会给对面一个"以后查不到"的回复。
        tracing::warn!(code = %error.code, "channel thread could not be persisted");
        return;
    }
    // 对话已落库、起轮之前：提醒用户来信了（系统通知方案 N6）。
    crate::channel::notify_events::inbound(&event, &message, &thread_id);
    let model_key = cli::turn_model(&ctx).await;
    run_turn(
        queue,
        &threads,
        ChannelTurn {
            event: &event,
            origin: &event,
            config: &config,
            route: &route,
            thread_id: &thread_id,
            text,
            images: inbound_message::image_attachments(&staged),
            model_key,
            permission,
            wake: WakeTurn::default(),
        },
    )
    .await;
}
