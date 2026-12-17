//! 只读动作（text / screenshot）真正作用的表面，以及落到用户页面时的外部会话守门（Q396）。
//!
//! 后台浏览器被停用时（岛 + 「只用我的浏览器」，见 `agent_browser::island_mode`），
//! `target="agent"` 没有任何标签可读；直接改指用户页面，而不是回一个错误让 agent
//! 多绕一轮。落到用户页面时外部任务会话一律拒绝（`BROWSER_USER_TAB_EXTERNAL_DENIED`，不降级）。

use super::types::{map_error, ReadTarget};
use super::write_gate::GateIds;
use crate::agent_browser::service;
use crate::agent_browser::user_tab::target::user_read_target;
use crate::issues::external_gate::gate_thread;
use crate::security::error::SecurityError;
use crate::security::server::SecurityState;

/// 读 handler 进门过完执行封顶后调用；返回 `User` 时外部会话判定已经通过。
pub(super) async fn effective_read_target(
    state: &SecurityState,
    req: &impl GateIds,
    requested: ReadTarget,
) -> Result<ReadTarget, SecurityError> {
    let asked = requested == ReadTarget::User;
    let disabled = !asked && service::background_browser_disabled(&state.agent_browser).await;
    let (gate, thread_id) = req.gate_ids();
    let thread = gate_thread(gate, thread_id);
    let user = user_read_target(state.user_root(), thread, asked, disabled)
        .await
        .map_err(map_error)?;
    Ok(if user {
        ReadTarget::User
    } else {
        ReadTarget::Agent
    })
}
