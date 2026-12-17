//! 宿主投递环（`host::delivery`）在桥上的方法、推送与错误码（plan-c-t1a C2）。
//!
//! 单拆一个文件：`protocol.rs` 只多一行再导出（`protocol::delivery`）。同其他 `protocol_*.rs`，这些常量
//! 进 `scripts/gen-bridge-protocol-doc.mjs` 生成的表；字段说明另手写在 `docs/桥协议.md` §4「投递轮」。
//! 加方法、加事件按次版本兼容：旧客户端不认识的事件按现有逻辑忽略，`PROTOCOL_VERSION` 不改。

/// 方法名。
pub(super) mod methods {
    /// 宿主正在跑的投递轮：`{active: [{thread_id, stream_id, source, run_id?, started_at}], host_claims}`。
    /// `source` 取 `peer` / `issue` / `subagent` / `schedule` / `question`；`host_claims` 为真表示本宿主在认领投递。
    pub const STATUS: &str = "delivery.status";
    /// 观看一轮投递轮：`{stream_id}` → `{attached}`。之后本连接收到这一轮的 `stream` 帧，收尾看
    /// `delivery_turn_ended`；轮已结束回 `attached: false`，不是投递轮回 `DELIVERY_TURN_NOT_FOUND`。
    pub const WATCH: &str = "delivery.watch";
}

/// 推送事件名（广播给所有已认证连接）。
pub(super) mod events {
    /// 宿主起了一轮投递轮：`{thread_id, stream_id, source, run_id?}`。
    pub const TURN_STARTED: &str = "delivery_turn_started";
    /// 投递轮结束：`{thread_id, stream_id?, source, run_id?, error?, outcome}`；`outcome` 取
    /// `completed` / `failed` / `aborted` / `refused`（没开轮，`error` 说明原因，如 `DELIVERY_CHAIN_LIMIT`）。
    pub const TURN_ENDED: &str = "delivery_turn_ended";
}

/// 错误码。
pub(crate) mod codes {
    /// `delivery.watch` 的 `stream_id` 不是宿主起过的投递轮。
    /// 处理：当作没有这一轮，刷新 `delivery.status`；不要重试。
    pub const TURN_NOT_FOUND: &str = "DELIVERY_TURN_NOT_FOUND";
    /// 同一条对话由宿主连续开轮超过上限（8 次），宿主已停下；只进日志和 `delivery_turn_ended.error`。
    /// 处理：提示用户这条对话的自动投递已暂停，用户自己发一句后恢复。
    pub const CHAIN_LIMIT: &str = "DELIVERY_CHAIN_LIMIT";
}
