//! 界面握手完成时补发 Worker 运行状态（插件平台 #10b 跟进）。
//!
//! `worker.lifecycle_changed` 只在状态变化时推，后打开的界面实例或插件窗口在状态不再变化时永远
//! 收不到。所以界面 `bridge.ready` 应答之后，宿主前端拿本会话的 instance 来取一次，只投给这一个
//! 实例。数据只取 `lifecycle_notify` 内存里各 Worker 上次推出去的状态，不读运行状态表。
//! 只给注册表里当前启用的版本、且会话也是这个版本时才给，插件升级后旧版本的状态不会补给新界面；
//! 预览会话不给（预览 Worker 的状态不归注册表里的版本）。

use super::{PluginWorkspaceError, PluginWorkspaceService};
use crate::plugin_worker::lifecycle_notify::{self, WorkerLifecycleChange};

/// 注册表里可用插件的状态值。
const PLUGIN_STATUS_ENABLED: &str = "enabled";

impl PluginWorkspaceService {
    /// 本会话插件当前启用版本各 Worker 上次推出去的状态；会话不在或已过期返回 `SessionExpired`。
    pub fn worker_lifecycle_replay(
        &self,
        instance_id: &str,
    ) -> Result<Vec<WorkerLifecycleChange>, PluginWorkspaceError> {
        self.worker_lifecycle_replay_from(instance_id, lifecycle_notify::delivered_for)
    }

    /// 同上，`delivered(plugin_id, version)` 给出已推状态（单测换成自己的合并器）。
    pub(super) fn worker_lifecycle_replay_from(
        &self,
        instance_id: &str,
        delivered: impl Fn(&str, &str) -> Vec<WorkerLifecycleChange>,
    ) -> Result<Vec<WorkerLifecycleChange>, PluginWorkspaceError> {
        let now = chrono::Utc::now().timestamp();
        let scope = self.scope_user_hash();
        let (plugin_id, session_version, is_preview) = self
            .sessions
            .read()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .values()
            .find(|record| {
                record.instance_id == instance_id
                    && record.scope_user_hash == scope
                    && record.expires_at >= now
            })
            .map(|record| {
                let preview = record.preview_source.is_some();
                (record.plugin_id.clone(), record.version.clone(), preview)
            })
            .ok_or(PluginWorkspaceError::SessionExpired)?;
        if is_preview {
            return Ok(Vec::new());
        }
        let enabled = self
            .registry
            .get(&plugin_id)
            .map_err(|_| PluginWorkspaceError::Storage)?
            .filter(|plugin| plugin.status == PLUGIN_STATUS_ENABLED);
        match enabled {
            Some(plugin) if plugin.version == session_version => {
                Ok(delivered(&plugin_id, &plugin.version))
            }
            _ => Ok(Vec::new()),
        }
    }
}

#[cfg(test)]
#[path = "worker_lifecycle_replay_tests.rs"]
mod tests;
