//! 前端认领到的一条任务投递（`issue_delivery_claim` 的返回）。原在 `model.rs`，那里经
//! `pub use` 保留原路径。

use super::model::DeliveryKind;
use serde::{Deserialize, Serialize};

/// 前端认领到的一条投递：以普通用户消息发出，送达后结算。`Default` 即「没有可认领的」。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueDeliveryClaim {
    pub claim_id: Option<String>,
    pub seq: i64,
    pub issue_id: String,
    pub kind: Option<DeliveryKind>,
    pub content: String,
    /// 没有可认领的、但还有在退避中的投递时，最早什么时候再来。
    pub retry_at: Option<i64>,
    /// 对话自己记住的模型（任务新开对话时选的，`thread.meta.model_key`）：只在认领到投递时带，
    /// 前端在对话还没跑过时采用（同跨对话来信的 `thread_model_key`）。旧宿主不带。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub thread_model_key: Option<String>,
}
