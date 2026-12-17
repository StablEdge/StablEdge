//! 等一次投递的真实结果。
//!
//! # 为什么需要它
//!
//! 投递是异步的：宿主把请求写进连接器的 stdin 就返回了，而"飞书到底收没收"要等一条 `ack`
//! 帧回来。对回复那条链路这没关系——没人在等答案，失败进日志就够了。但 agent 主动发文件时
//! 完全不同：它会把返回值当成"已送达"告诉对面。少了这一步，上传被拒（缺 `im:resource` 权限
//! 是最常见的一种）在 agent 眼里和成功一模一样，于是它一遍遍地说"已发送"，而对面什么都没
//! 收到——**它不知道自己在说谎**。
//!
//! # 为什么只在内存里
//!
//! 等待者的生命周期就是一次工具调用。进程重启后没有任何调用还在等，落库反而要处理"重启前
//! 那次到底算不算发出去了"这种答不出的问题。
use tokio::sync::oneshot;

/// 一次投递的最终结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeliveryOutcome {
    pub delivered: bool,
    /// provider 给的失败码（`CHANNEL_PROVIDER_LARK_UPLOAD_FAILED` 等），成功时为 `None`。
    pub error_code: Option<String>,
    /// 这条消息在 provider 侧的 id；流式回复靠它改写同一条消息。
    pub provider_message_id: Option<String>,
}

impl DeliveryOutcome {
    /// 从一条 `ack` 帧的载荷里读结果。
    ///
    /// 只有 `status == "delivered"` 算成功：连接器还会用 `failed` 报"字节没到""账号不认识"，
    /// 把它们当成功就又回到了谎报。
    pub fn from_ack(payload: &serde_json::Value) -> Self {
        let delivered =
            payload.get("status").and_then(serde_json::Value::as_str) == Some("delivered");
        let text = |field: &str| {
            payload
                .get(field)
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
        };
        Self {
            delivered,
            error_code: text("error_code"),
            provider_message_id: text("provider_message_id"),
        }
    }
}

/// 谁在等哪条投递。
#[derive(Debug, Default)]
pub struct AckWaiters {
    entries: Vec<(String, oneshot::Sender<DeliveryOutcome>)>,
}

impl AckWaiters {
    /// 开始等 `delivery_id`。必须在发出投递**之前**登记，否则 ack 可能先到。
    pub fn watch(&mut self, delivery_id: &str) -> oneshot::Receiver<DeliveryOutcome> {
        let (tx, rx) = oneshot::channel();
        self.entries.push((delivery_id.to_owned(), tx));
        rx
    }

    /// 唤醒等这条投递的人；返回是否真有人在等。
    ///
    /// 返回值是给日志用的，别省：**"没人等"和"等到了"在日志里长得一模一样**，而它们指向
    /// 完全不同的故障——前者说明 id 对不上（工具会一路等到超时，尽管 provider 早就回了
    /// `delivered`），后者说明链路是通的。少了这一位，定位只能靠猜时间戳。
    pub fn resolve(&mut self, delivery_id: &str, outcome: DeliveryOutcome) -> bool {
        let Some(index) = self
            .entries
            .iter()
            .position(|(waiting, _)| waiting == delivery_id)
        else {
            return false;
        };
        let (_, sender) = self.entries.remove(index);
        // 接收端可能已经超时走了，那时发送必然失败——那也算"认领到了"，因为 id 是对的。
        let _ = sender.send(outcome);
        true
    }

    /// 放弃等待（超时后清账，否则等待表会随失败次数一直长）。
    pub fn forget(&mut self, delivery_id: &str) {
        self.entries.retain(|(waiting, _)| waiting != delivery_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ack(status: &str, error: Option<&str>) -> serde_json::Value {
        serde_json::json!({"status": status, "error_code": error})
    }

    #[test]
    fn only_delivered_counts_as_success() {
        assert!(DeliveryOutcome::from_ack(&ack("delivered", None)).delivered);
        // 「字节没到」也是一条 ack，当成功就等于继续谎报。
        let failed = DeliveryOutcome::from_ack(&ack("failed", Some("CHANNEL_ATTACHMENT_MISSING")));
        assert!(!failed.delivered);
        assert_eq!(
            failed.error_code.as_deref(),
            Some("CHANNEL_ATTACHMENT_MISSING")
        );
        // 缺 status 字段的畸形 ack 不能碰巧算成功。
        assert!(!DeliveryOutcome::from_ack(&serde_json::json!({})).delivered);
    }

    #[tokio::test]
    async fn a_waiter_receives_its_own_delivery_result() {
        let mut waiters = AckWaiters::default();
        let mine = waiters.watch("d-1");
        let other = waiters.watch("d-2");
        waiters.resolve("d-2", DeliveryOutcome::from_ack(&ack("delivered", None)));
        waiters.resolve(
            "d-1",
            DeliveryOutcome::from_ack(&ack("failed", Some("CHANNEL_PROVIDER_LARK_UPLOAD_FAILED"))),
        );

        // 串台的话 agent 会把别人那条的成功当成自己这条的。
        assert_eq!(
            mine.await.expect("resolved").error_code.as_deref(),
            Some("CHANNEL_PROVIDER_LARK_UPLOAD_FAILED")
        );
        assert!(other.await.expect("resolved").delivered);
    }

    #[tokio::test]
    async fn nobody_waiting_is_not_an_error_but_is_reported() {
        // 回复那条链路从不登记等待者，ack 照样要能正常走完——但返回值必须能区分这一情况，
        // 否则"id 对不上"（工具白等到超时）在日志里和正常投递长得一样。
        let mut waiters = AckWaiters::default();
        assert!(!waiters.resolve(
            "d-unknown",
            DeliveryOutcome::from_ack(&ack("delivered", None)),
        ));
        let _watched = waiters.watch("d-known");
        assert!(waiters.resolve(
            "d-known",
            DeliveryOutcome::from_ack(&ack("delivered", None))
        ));
    }

    #[tokio::test]
    async fn forgetting_a_waiter_drops_its_channel() {
        let mut waiters = AckWaiters::default();
        let abandoned = waiters.watch("d-1");
        waiters.forget("d-1");
        // 超时后清账：之后到的 ack 找不到人，等待表也不会一直长。
        waiters.resolve("d-1", DeliveryOutcome::from_ack(&ack("delivered", None)));
        assert!(abandoned.await.is_err());
    }
}
