//! 历史补拉的请求与结果配对：宿主写一个 `backfill` 控制帧，连接器把补到的消息按入站帧上送，
//! 最后回一个结果帧。调用方（issues 的补拉调度）拿结果决定推不推进自己的游标。
//!
//! 结果帧走**有序队列**（与入站帧同一条，见 [`super::runner`]）：连接器保证结果帧排在它统计过
//! 的入站帧后面，宿主也必须先把这些消息交给钩子入列、再把结果交给等待者——否则游标可能先于
//! 消息落库推进，这时崩溃就丢了那一段。
//!
//! 会话必须仍在放行名单里才发（失败即关闭）：撤销放行的群不再被读取历史。
use super::config::{ChannelConfig, ConnectorProvider};
use super::generated_backfill_request::ChannelBackfillRequest;
use super::generated_backfill_result::ChannelBackfillResult;
/// 连接器没在跑、写不进控制帧时 [`request`] 返回的码；补拉调度据此停掉整轮。
pub use super::lifecycle::CHANNEL_CONNECTOR_UNAVAILABLE;
/// 会话不在放行名单里（没放行或已撤销）时 [`request`] 返回的码；调用方据此报具名问题。
pub use super::policy::CHANNEL_INBOUND_DENIED;
pub use super::policy::{CHANNEL_ACCOUNT_DISABLED, CHANNEL_DISABLED};
use super::ChannelService;
use std::collections::HashMap;
use std::time::Duration;
use tokio::sync::oneshot;

/// 请求不合协议形状。
pub const CHANNEL_BACKFILL_REQUEST_INVALID: &str = "CHANNEL_BACKFILL_REQUEST_INVALID";
/// 连接器没在时限内回结果帧。
pub const CHANNEL_BACKFILL_TIMEOUT: &str = "CHANNEL_BACKFILL_TIMEOUT";

/// 谁在等哪次补拉的结果（只在内存里，生命周期就是一次补拉）。
#[derive(Debug, Default)]
pub struct BackfillWaiters {
    entries: HashMap<String, oneshot::Sender<ChannelBackfillResult>>,
}

impl BackfillWaiters {
    pub fn watch(&mut self, request_id: &str) -> oneshot::Receiver<ChannelBackfillResult> {
        let (tx, rx) = oneshot::channel();
        self.entries.insert(request_id.to_owned(), tx);
        rx
    }

    /// 交给等这次补拉的人；返回是否真有人在等（对不上的结果帧只记日志）。
    pub fn resolve(&mut self, result: ChannelBackfillResult) -> bool {
        let Some(sender) = self.entries.remove(&result.request_id) else {
            return false;
        };
        let _ = sender.send(result);
        true
    }

    pub fn forget(&mut self, request_id: &str) {
        self.entries.remove(request_id);
    }
}

/// 发补拉前的放行判定：远端控制开着、账号启用、会话在放行名单里。
pub fn authorize(
    config: &ChannelConfig,
    provider: ConnectorProvider,
    request: &ChannelBackfillRequest,
) -> Result<(), &'static str> {
    request
        .validate()
        .map_err(|_| CHANNEL_BACKFILL_REQUEST_INVALID)?;
    if !config.enabled {
        return Err(CHANNEL_DISABLED);
    }
    let account = config
        .accounts
        .iter()
        .find(|item| item.provider == provider && item.account_id == request.account_id)
        .filter(|item| item.enabled)
        .ok_or(CHANNEL_ACCOUNT_DISABLED)?;
    if !account.allows_peer(&request.peer_id) {
        return Err(CHANNEL_INBOUND_DENIED);
    }
    Ok(())
}

/// 发一次补拉并等结果帧。写不进连接器（没连上）、放行不过、超时都返回错误码，调用方不推进游标。
pub async fn request(
    channel: &ChannelService,
    config: &ChannelConfig,
    provider: ConnectorProvider,
    request: &ChannelBackfillRequest,
    wait: Duration,
) -> Result<ChannelBackfillResult, &'static str> {
    authorize(config, provider, request)?;
    let encoded = serde_json::to_value(request).map_err(|_| CHANNEL_BACKFILL_REQUEST_INVALID)?;
    let result = channel.watch_backfill(&request.request_id).await;
    if let Err(code) = channel.lifecycle.backfill(&encoded).await {
        channel.forget_backfill(&request.request_id).await;
        return Err(code);
    }
    match tokio::time::timeout(wait, result).await {
        Ok(Ok(result)) => Ok(result),
        _ => {
            channel.forget_backfill(&request.request_id).await;
            Err(CHANNEL_BACKFILL_TIMEOUT)
        }
    }
}

/// 有序队列里的结果帧：形状不对的丢掉（等待者会超时，按失败处理）。
pub async fn resolve_frame(channel: &ChannelService, payload: serde_json::Value) {
    let Ok(result) = serde_json::from_value::<ChannelBackfillResult>(payload) else {
        tracing::warn!("channel backfill result rejected: payload does not match channel-v1");
        return;
    };
    if result.validate().is_err() {
        tracing::warn!("channel backfill result rejected: invalid fields");
        return;
    }
    if !channel.resolve_backfill(result).await {
        tracing::debug!("channel backfill result had no waiter");
    }
}

#[cfg(test)]
#[path = "backfill_tests.rs"]
mod tests;
