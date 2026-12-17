//! 不起 agent 的帧：附件分块入内存、续传游标落盘、投递 ACK 认领。
//!
//! ACK 与游标走帧循环的快通道（见 [`super::pump`]），附件分块走有序队列；三者都只做
//! 记账，不产生回复。
use crate::channel::ack_waiters::DeliveryOutcome;
use crate::channel::config::ConnectorProvider;
use crate::channel::generated_attachment::ChannelAttachmentChunk;
use crate::channel::generated_provider_state::ChannelProviderState;

/// 收一块入站附件字节。被拒的那块只记日志：分块帧不该有回执路径，否则一个坏连接器能靠
/// 反复发坏块把出站队列灌满。
pub(super) async fn handle_attachment(payload: serde_json::Value) {
    let Ok(chunk) = serde_json::from_value::<ChannelAttachmentChunk>(payload) else {
        tracing::warn!("channel attachment frame rejected: payload does not match channel-v1");
        return;
    };
    let state = crate::host::app_state();
    if let Err(code) = state.channel.accept_attachment(&chunk).await {
        tracing::warn!(code, "channel attachment chunk refused");
    }
}

/// 连接器报上来的续传游标：落盘，下次启动帧带回去。
///
/// 不记游标本身——它是 provider 的不透明串，长度不定且属于会话状态。
pub(super) async fn handle_provider_state(payload: serde_json::Value) {
    let Ok(state) = serde_json::from_value::<ChannelProviderState>(payload) else {
        tracing::warn!("channel state frame rejected: payload does not match channel-v1");
        return;
    };
    if state.validate().is_err() {
        return;
    }
    let provider = ConnectorProvider::from(state.provider);
    let advanced = crate::host::app_state()
        .channel
        .remember_provider_cursor(provider.slug(), &state.account_id, &state.cursor)
        .await;
    if advanced {
        tracing::debug!(
            provider = provider.slug(),
            account_id = state.account_id,
            "channel provider cursor advanced"
        );
    }
}

/// 一条投递的结果回来了：记日志，并唤醒在等它的人。
///
/// 回复那条链路没人等（失败进日志就够了）；agent 主动发文件时必须有人等，否则工具会把"已写
/// 进连接器 stdin"当成"对面已收到"报上去（见 [`crate::channel::ack_waiters`]）。
pub(super) async fn handle_ack(payload: &serde_json::Value) {
    let status = payload
        .get("status")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("unknown");
    let delivery_id = payload
        .get("delivery_id")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let error_code = payload
        .get("error_code")
        .and_then(serde_json::Value::as_str);
    if delivery_id.is_empty() {
        tracing::warn!(status, "channel ack arrived without a delivery id");
        return;
    }
    let claimed = crate::host::app_state()
        .channel
        .resolve_delivery(delivery_id, DeliveryOutcome::from_ack(payload))
        .await;
    // 失败码要记：它是"为什么对面没收到"唯一的线索（缺 im:resource 权限就长这样）。
    // `claimed` 同样要记：这条 ack **有没有被在等的人认领**。回复与命令回执本来就没人等
    // （`claimed=false` 正常），但发文件必须有人等——那种场景下 `claimed=false` 意味着 id
    // 对不上，发送方会一路空等到超时然后当成"没送到"，而 provider 这边明明回的是 delivered。
    // 少了这一位，两种情况在日志里完全一样。
    // 除此之外不记正文：ACK 里可能带 provider 原文。
    tracing::info!(
        status,
        delivery_id,
        error_code = error_code.unwrap_or(""),
        claimed,
        "channel delivery acknowledged"
    );
}
