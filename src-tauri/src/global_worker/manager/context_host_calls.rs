//! Worker 的 `host.agent.context.get`（插件平台 7c-2）：读本次 Agent 调用绑定的界面快照。
//!
//! 只在 Agent 带齐界面绑定调 Worker 的那次 `worker.invoke` 处理期间可用（入口已做
//! `validate_agent_binding`）；界面、渠道、事件、定时等来源，或 Agent 没带绑定时，报
//! `PLUGIN_WORKER_CONTEXT_UNAVAILABLE`。读取当下的会话复核在
//! `plugin::workspace::worker_context`。只返回绑定信息和界面自己发布的快照，不含对话正文。

use serde_json::{json, Value};

use crate::plugin::generated_workspace_protocol::errors as workspace_codes;
use crate::plugin::host_permissions::PERMISSION_AGENT_CONTEXT;
use crate::plugin::workspace::{
    PluginWorkspaceContextSnapshot, PluginWorkspaceError, WorkerContextBinding,
};
use crate::plugin_worker::codes::PLUGIN_WORKER_CONTEXT_UNAVAILABLE;
use crate::plugin_worker::types::{WorkerCaller, WorkerCallerOrigin};

use super::host_calls::ensure_worker_permission;
use super::GlobalWorkerManager;

/// 不是 Agent 发起，或 Agent 调用没带齐四项界面绑定。
const DETAIL_NOT_AGENT_BINDING: &str = "not_agent_binding";
/// 绑定的界面会话已关闭或过期。
const DETAIL_SESSION_EXPIRED: &str = "session_expired";
/// 界面不再获授 `agent.context`、被换成别的插件 / workspace，或快照已从头计数。
const DETAIL_BINDING_REVOKED: &str = "binding_revoked";
const DETAIL_STORAGE: &str = "storage";

pub(super) fn get(manager: &GlobalWorkerManager, caller: &WorkerCaller) -> Result<Value, String> {
    ensure_worker_permission(manager, caller, PERMISSION_AGENT_CONTEXT)?;
    let unavailable = || format!("{PLUGIN_WORKER_CONTEXT_UNAVAILABLE}:{DETAIL_NOT_AGENT_BINDING}");
    if caller.origin != WorkerCallerOrigin::Agent {
        return Err(unavailable());
    }
    let (Some(workspace_id), Some(instance_id), Some(snapshot_version), Some(skill_name)) = (
        caller.workspace_id.as_deref(),
        caller.workspace_instance_id.as_deref(),
        caller.snapshot_version,
        caller.skill_name.as_deref(),
    ) else {
        return Err(unavailable());
    };
    let binding = WorkerContextBinding {
        instance_id,
        plugin_id: &caller.plugin_id,
        workspace_id,
        snapshot_version,
    };
    let snapshot = manager
        .workspace()
        .worker_agent_context(&binding)
        .map_err(context_error)?;
    Ok(json!({
        "thread_id": caller.thread_id,
        "workspace_id": workspace_id,
        "workspace_instance_id": instance_id,
        "snapshot_version": snapshot_version,
        "skill_name": skill_name,
        "snapshot": snapshot_json(snapshot)?,
    }))
}

fn snapshot_json(snapshot: PluginWorkspaceContextSnapshot) -> Result<Value, String> {
    let value: Value = serde_json::from_str(&snapshot.context_json)
        .map_err(|_| format!("{PLUGIN_WORKER_CONTEXT_UNAVAILABLE}:{DETAIL_STORAGE}"))?;
    Ok(json!({
        "version": snapshot.version,
        "value": value,
        "published_at": snapshot.updated_at,
        "size_bytes": snapshot.size_bytes,
    }))
}

fn context_error(error: PluginWorkspaceError) -> String {
    let detail = match &error {
        PluginWorkspaceError::ReadRateLimited | PluginWorkspaceError::RateLimited => {
            return format!("{}:{error}", workspace_codes::PLUGIN_WORKSPACE_RATE_LIMITED);
        }
        PluginWorkspaceError::SessionExpired => DETAIL_SESSION_EXPIRED,
        PluginWorkspaceError::PermissionDenied | PluginWorkspaceError::NotFound => {
            DETAIL_BINDING_REVOKED
        }
        _ => DETAIL_STORAGE,
    };
    format!("{PLUGIN_WORKER_CONTEXT_UNAVAILABLE}:{detail}")
}

#[cfg(test)]
#[path = "context_host_calls_tests.rs"]
mod tests;
