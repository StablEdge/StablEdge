//! 浏览器写动作的任务守门（Q136-C9 P2）：受任务约束的会话不能点击、输入、执行 JS、登录、
//! 填生成的密码，判定见 [`crate::issues::external_gate`]。只读动作不经过这里。

use super::types::{
    BrowserToolFillGeneratedPasswordRequest, BrowserToolJsRequest, BrowserToolLoginRequest,
    BrowserToolPressKeyRequest, BrowserToolSelectorRequest, BrowserToolTypeRequest,
};
pub(super) use crate::issues::external_gate::BrowserWriteAction as WriteAction;
use crate::issues::external_gate::{deny_browser_write, gate_thread};
use crate::security::error::SecurityError;
use crate::security::server::SecurityState;

/// 写动作请求里判约束要用的两个 id：`gate_thread_id`（sidecar 按 shell 同口径给出）与 `thread_id`。
pub(super) trait GateIds {
    fn gate_ids(&self) -> (Option<String>, &str);
}

macro_rules! gate_ids {
    ($($request:ty),* $(,)?) => {
        $(impl GateIds for $request {
            fn gate_ids(&self) -> (Option<String>, &str) {
                (self.gate_thread_id.clone(), &self.thread_id)
            }
        })*
    };
}

gate_ids!(
    BrowserToolSelectorRequest,
    BrowserToolTypeRequest,
    BrowserToolJsRequest,
    BrowserToolLoginRequest,
    BrowserToolFillGeneratedPasswordRequest,
    BrowserToolPressKeyRequest,
);

/// 写动作执行前调用：判约束用 `gate_thread_id`，缺失或为空时用 `thread_id`。
pub(super) async fn guard(
    state: &SecurityState,
    request: &impl GateIds,
    action: WriteAction,
) -> Result<(), SecurityError> {
    // 执行封顶（Q315）先判：no_exec 下浏览器整类不可用；放开后写动作仍由下面的守门拒绝。
    super::exec_gate::guard(state, request).await?;
    let (gate, thread_id) = request.gate_ids();
    let thread = gate_thread(gate, thread_id);
    deny_browser_write(state.user_root(), thread, action)
        .await
        .map_err(SecurityError::Unauthorized)
}
