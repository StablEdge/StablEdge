//! 外部审批决定的宿主事件 `issue_ext_decision_changed`（0.4.7 P6，`docs/events.md` §2.65），全窗口广播；
//! 待办详情与收件箱据此重读。只带 id 与状态，不带标题、理由。
//!
//! payload 的形状两种形态都编（codegen 登记到前端类型）；从决定结果换算与广播只在团队版
//! （换算在 `ext_decide_host`）。

#[cfg(not(feature = "me"))]
use crate::ipc::constants::events::ISSUE_EXT_DECISION_CHANGED;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct IssueExtDecisionChangedPayload {
    pub decision_id: String,
    pub platform: String,
    pub external_id: String,
    pub intake_id: Option<String>,
    pub issue_id: Option<String>,
    /// `succeeded` / `already_handled` / `failed`。
    pub state: String,
}

#[cfg(not(feature = "me"))]
pub fn changed(payload: &IssueExtDecisionChangedPayload) {
    let Ok(app) = crate::host::context() else {
        return;
    };
    if let Err(error) = app.emit(ISSUE_EXT_DECISION_CHANGED, payload.clone()) {
        tracing::warn!(%error, platform = %payload.platform, "emit issue_ext_decision_changed failed");
    }
}
