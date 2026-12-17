//! broker 的两个调用入口：普通 `invoke`（按需拉起进程）与宿主通知用的
//! `invoke_if_running`（只发给已在运行的进程）。两者共用审计、声明校验与策略校验。

use super::super::codes::PLUGIN_WORKER_BINDING_INVALID;
use super::super::types::{WorkerInvokeRequest, WorkerInvokeResult};
use super::HostWorkerBroker;
use crate::plugin::layout::STUDIO_PREVIEW_CONFIRM_PLUGIN_ID;

impl HostWorkerBroker {
    pub async fn invoke(&self, request: WorkerInvokeRequest) -> Result<WorkerInvokeResult, String> {
        reject_confirm_caller(&request)?;
        self.invoke_inner(request, false).await
    }

    /// 宿主通知类调用：只发给已在运行的 Worker 进程，不拉起、不改运行态记录。
    /// 进程不在时返回 `PLUGIN_WORKER_NOT_RUNNING`。
    pub async fn invoke_if_running(
        &self,
        request: WorkerInvokeRequest,
    ) -> Result<WorkerInvokeResult, String> {
        reject_confirm_caller(&request)?;
        self.invoke_inner(request, true).await
    }

    /// 测试用：该插件 Worker 是否有进程槽位（验证宿主通知不拉起进程）。
    #[cfg(test)]
    pub(crate) async fn has_plugin_process_for_test(
        &self,
        plugin_id: &str,
        plugin_version: &str,
        worker_id: &str,
    ) -> bool {
        self.global
            .has_process_slot(&format!("plugin:{plugin_id}@{plugin_version}:{worker_id}"))
            .await
    }
}

/// `invoke_inner` 在校验之前就按调用方自报的 plugin_id 写 started 审计；确认专用保留 id
/// 必须在这之前拒掉，否则任何调用方都能往确认记录名下塞行。
fn reject_confirm_caller(request: &WorkerInvokeRequest) -> Result<(), String> {
    if request.caller.plugin_id == STUDIO_PREVIEW_CONFIRM_PLUGIN_ID {
        return Err(PLUGIN_WORKER_BINDING_INVALID.to_owned());
    }
    Ok(())
}

#[cfg(test)]
#[path = "confirm_caller_tests.rs"]
mod tests;
