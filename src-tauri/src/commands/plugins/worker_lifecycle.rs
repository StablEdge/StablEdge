//! 界面握手补发 Worker 运行状态（插件平台 #10b 跟进），判定见
//! `plugin/workspace/worker_lifecycle_replay.rs`。

use serde::Serialize;
#[cfg(feature = "gui")]
use tauri::State;

use super::workspace_error::workspace_error;
use crate::commands::error::CommandResult;
use crate::plugin_worker::lifecycle_notify::WorkerLifecycleChange;
use crate::state::AppState;

/// 一个 Worker 上次推出去的状态，与 `worker.lifecycle_changed` 的载荷同形：不带插件身份，
/// `error_code` 只有错误码。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct PluginWorkerLifecycleState {
    pub worker_id: String,
    pub state: String,
    pub error_code: Option<String>,
}

impl From<WorkerLifecycleChange> for PluginWorkerLifecycleState {
    fn from(change: WorkerLifecycleChange) -> Self {
        Self {
            worker_id: change.worker_id,
            state: change.state,
            error_code: change.error_code,
        }
    }
}

/// 宿主前端在界面 `bridge.ready` 应答之后调用一次，结果只投给这个实例。不进 iframe Bridge，
/// 插件自己调不到；应用启动后还没推过状态的 Worker 不在结果里。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_worker_lifecycle_replay(
    state: State<'_, AppState>,
    instance_id: String,
) -> CommandResult<Vec<PluginWorkerLifecycleState>> {
    state
        .plugin_workspace
        .worker_lifecycle_replay(&instance_id)
        .map(|changes| changes.into_iter().map(Into::into).collect())
        .map_err(workspace_error)
}
