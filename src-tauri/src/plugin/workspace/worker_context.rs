//! Worker 读 Agent 绑定的界面快照（插件平台 7c-2，Worker 宿主调用 `host.agent.context.get`）。
//!
//! Agent 经 `/secure/plugin/worker/invoke` 调 Worker 且带齐四项界面绑定时，入口已按
//! [`PluginWorkspaceService::validate_agent_binding`] 校验过（含 Skill 名与快照版本）。这里在
//! Worker 读取的当下再核一次会话本身：仍然有效、界面仍获授 `agent.context`、插件与 workspace
//! 对得上、快照版本不低于绑定时的版本（界面重开后快照从头计数，旧绑定随之作废）。快照照常
//! 返回最新的一版，由插件自己拿 `version` 与绑定时的 `snapshot_version` 比对。
//! Worker 自己的 `agent.context` 授权由调用方（`global_worker::manager::context_host_calls`）判。

use crate::plugin::host_permissions::PERMISSION_AGENT_CONTEXT;

use super::{PluginWorkspaceContextSnapshot, PluginWorkspaceError, PluginWorkspaceService};

/// Worker 读快照时核对的 Agent 绑定（取自本次调用的 caller）。
pub struct WorkerContextBinding<'a> {
    pub instance_id: &'a str,
    pub plugin_id: &'a str,
    pub workspace_id: &'a str,
    pub snapshot_version: u64,
}

impl PluginWorkspaceService {
    /// 读取与界面 `context.get` 共用每会话的读限流（每分钟
    /// [`super::context::MAX_CONTEXT_READS_PER_WINDOW`] 次）。
    pub fn worker_agent_context(
        &self,
        binding: &WorkerContextBinding<'_>,
    ) -> Result<PluginWorkspaceContextSnapshot, PluginWorkspaceError> {
        let session = self.authorized_session(binding.instance_id, PERMISSION_AGENT_CONTEXT)?;
        if session.plugin_id != binding.plugin_id || session.workspace_id != binding.workspace_id {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        self.get_context(binding.instance_id)?
            .filter(|snapshot| snapshot.version >= binding.snapshot_version)
            .ok_or(PluginWorkspaceError::PermissionDenied)
    }
}

#[cfg(test)]
#[path = "worker_context_tests.rs"]
mod tests;
