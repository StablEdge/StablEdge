//! 运行中往 Connector 写的单帧控制：出站投递与历史补拉。两者都只在已连上时可写，写不进去即
//! [`CHANNEL_CONNECTOR_UNAVAILABLE`]；结果（ack / backfill 结果帧）都走 stdout 异步回来。
use super::{as_object, write_control, ConnectorLifecycle, CHANNEL_CONNECTOR_UNAVAILABLE};
use crate::channel::generated_control::ConnectorControlAction;

impl ConnectorLifecycle {
    /// 把一条出站投递交给 Connector；ACK 走 stdout 帧异步回来。
    pub async fn deliver(&self, request: &serde_json::Value) -> Result<(), &'static str> {
        self.write_one(ConnectorControlAction::Deliver, request)
            .await
    }

    /// 让 Connector 补拉一个会话的历史；补到的消息按入站帧上送，最后回一个 backfill 结果帧。
    pub async fn backfill(&self, request: &serde_json::Value) -> Result<(), &'static str> {
        self.write_one(ConnectorControlAction::Backfill, request)
            .await
    }

    async fn write_one(
        &self,
        action: ConnectorControlAction,
        payload: &serde_json::Value,
    ) -> Result<(), &'static str> {
        let mut runtime = self.runtime.lock().await;
        let stdin = runtime
            .stdin
            .as_mut()
            .ok_or(CHANNEL_CONNECTOR_UNAVAILABLE)?;
        write_control(stdin, action, as_object(payload.clone()))
            .await
            .map_err(|_| CHANNEL_CONNECTOR_UNAVAILABLE)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[tokio::test]
    async fn a_stopped_connector_refuses_backfill_and_delivery() {
        let (frames, _receiver) = tokio::sync::mpsc::unbounded_channel();
        let lifecycle = ConnectorLifecycle::new(PathBuf::from("."), true, frames);
        let request = serde_json::json!({"request_id": "bf-1"});
        assert_eq!(
            lifecycle.backfill(&request).await,
            Err(CHANNEL_CONNECTOR_UNAVAILABLE)
        );
        assert_eq!(
            lifecycle.deliver(&request).await,
            Err(CHANNEL_CONNECTOR_UNAVAILABLE)
        );
    }
}
