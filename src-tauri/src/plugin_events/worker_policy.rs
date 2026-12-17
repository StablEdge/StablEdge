//! 事件通道投递用的执行策略：与定时触发、启动拉起同一推导（`worker_execution_policy`），
//! 放宽档的授权仍由 broker 在 `invoke` 里检查，未授权直接拒绝。

use crate::plugin::manifest::PluginWorkerManifest;
use crate::plugin_worker::policy::worker_execution_policy;
use crate::plugin_worker::types::WorkerExecutionPolicy;

/// 事件通道声明的 `worker` 不在 manifest `workers` 里。
pub(super) const PLUGIN_EVENT_WORKER_NOT_FOUND: &str = "PLUGIN_EVENT_WORKER_NOT_FOUND";

pub(super) fn channel_worker_policy(
    workers: &[PluginWorkerManifest],
    worker_id: &str,
) -> Result<WorkerExecutionPolicy, String> {
    workers
        .iter()
        .find(|worker| worker.id == worker_id)
        .map(worker_execution_policy)
        .ok_or_else(|| PLUGIN_EVENT_WORKER_NOT_FOUND.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin::manifest::{PluginWorkerExecutionPolicy, PluginWorkerIsolation};
    use crate::plugin_worker::policy::tests::worker;

    const WORKER_ID: &str = "main";
    const MISSING_WORKER_ID: &str = "missing";

    #[test]
    fn dev_unrestricted_channel_worker_is_delivered_as_unrestricted() {
        let workers = [worker(
            PluginWorkerIsolation::DevUnrestricted,
            PluginWorkerExecutionPolicy::Sandbox,
        )];
        assert_eq!(
            channel_worker_policy(&workers, WORKER_ID),
            Ok(WorkerExecutionPolicy::Unrestricted)
        );
    }

    #[test]
    fn sandboxed_channel_worker_keeps_declared_policy() {
        let workers = [worker(
            PluginWorkerIsolation::SandboxedPlugin,
            PluginWorkerExecutionPolicy::Trusted,
        )];
        assert_eq!(
            channel_worker_policy(&workers, WORKER_ID),
            Ok(WorkerExecutionPolicy::Trusted)
        );
    }

    #[test]
    fn undeclared_channel_worker_is_an_error() {
        assert_eq!(
            channel_worker_policy(&[], MISSING_WORKER_ID),
            Err(PLUGIN_EVENT_WORKER_NOT_FOUND.to_owned())
        );
    }
}
