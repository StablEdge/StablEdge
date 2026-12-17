//! 插件来源发送的薄入口（Q459 契约 §6）：带 `plugin_origin` 时按界面会话核来源、判这一轮是不是
//! 普通 Agent Lite，并写审计（判定与审计在 `plugin::workspace::agent_origin`）；受理后用会话的
//! `plugin_id`、`surface_kind` 覆盖请求里的值。没带 `plugin_origin` 的请求原样放过。
//! 不做按插件的并发、频率或时长限制（用户定：插件发起 Agent 不限）。

use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin::workspace::PluginAgentRunInput;
use crate::state::AppState;

use super::helpers::agent_step_err;
use super::request::SendMessageRequest;

const OP: &str = "agent_send_message";
const STEP: &str = "plugin_origin_task";

pub(super) async fn admit_plugin_origin(
    state: &AppState,
    request: &mut SendMessageRequest,
) -> CommandResult<()> {
    let Some(origin) = request.plugin_origin.clone() else {
        return Ok(());
    };
    let input = PluginAgentRunInput {
        instance_id: origin.instance_id,
        run_id: origin.run_id,
        declared_plugin_id: origin.plugin_id,
        declared_surface_kind: origin.surface_kind,
        thread_id: request.thread_id.clone(),
        model_key: request.model_key.clone(),
        summon: request.plugin_run_summon(),
        has_capture: request.plugin_run_has_capture(),
        ineligible_field: request.plugin_origin_violation(),
    };
    let service = state.plugin_workspace.clone();
    // 审计要开库写盘，可能等锁退避，放到阻塞线程。
    let verdict = tokio::task::spawn_blocking(move || service.admit_agent_run(&input))
        .await
        .map_err(|error| agent_step_err(OP, STEP, error))?;
    let admitted = verdict
        .map_err(|rejection| SerializableError::new(rejection.code(), rejection.message()))?;
    if let Some(origin) = request.plugin_origin.as_mut() {
        origin.plugin_id = admitted.plugin_id;
        origin.surface_kind = admitted.surface_kind;
    }
    Ok(())
}
