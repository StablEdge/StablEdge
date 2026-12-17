//! 浏览器全部动作的执行封顶守门（Q315）：外部任务会话在 `no_exec` 下不能开浏览器、读页面、
//! 截图、切标签、改登录共享，判定见 [`crate::issues::exec_cap`]。写动作放开后仍由 [`super::write_gate`]
//! 接管（只读）。判约束用 `gate_thread_id`，缺失时用 `thread_id`（与写动作同口径）。

use super::types::{
    BrowserToolLoginChoiceRequest, BrowserToolLoginSharingRequest, BrowserToolOpenRequest,
    BrowserToolTabRequest, BrowserToolThreadRequest,
};
use super::write_gate::GateIds;
use crate::issues::exec_cap::{self, ExecCategory, ExecOrigin};
use crate::issues::external_gate::gate_thread;
use crate::security::error::SecurityError;
use crate::security::server::SecurityState;

macro_rules! gate_ids_required {
    ($($request:ty),* $(,)?) => {
        $(impl GateIds for $request {
            fn gate_ids(&self) -> (Option<String>, &str) {
                (self.gate_thread_id.clone(), &self.thread_id)
            }
        })*
    };
}

gate_ids_required!(
    BrowserToolOpenRequest,
    BrowserToolThreadRequest,
    BrowserToolTabRequest,
    BrowserToolLoginChoiceRequest,
);

impl GateIds for BrowserToolLoginSharingRequest {
    fn gate_ids(&self) -> (Option<String>, &str) {
        (
            self.gate_thread_id.clone(),
            self.thread_id.as_deref().unwrap_or_default(),
        )
    }
}

/// 每个浏览器 handler 进门先调（在写动作守门之前）。
pub(super) async fn guard(
    state: &SecurityState,
    request: &impl GateIds,
) -> Result<(), SecurityError> {
    let (gate, thread_id) = request.gate_ids();
    let thread = gate_thread(gate, thread_id);
    exec_cap::guard(
        state.user_root(),
        thread,
        ExecOrigin::Agent,
        ExecCategory::Browser,
    )
    .await
    .map_err(|denied| SecurityError::Unauthorized(denied.message))
}
