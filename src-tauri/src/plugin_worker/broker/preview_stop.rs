//! 停工作室预览时收掉它在宿主侧的 Worker 运行态：保留 id 名下的进行中调用、文件令牌、
//! 服务调用方登记与 Worker 进程（连同崩溃预算）。
//!
//! Worker 进程键是 `plugin:<id>@<version>:<worker>`，不含预览 epoch：同版本再开一次预览，
//! 键与上一次相同。不在这里停掉，第二次预览会直接复用第一次的进程（旧代码、旧授权）。
//! 停止、重新预览、关创作模式三条路径都经 `plugin_studio::close_preview_workspace`
//! 调到这里；切账号走 `clear_sessions`，本来就停掉全部进程、清空全部令牌。

use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;

use super::{plugin_worker_key_prefix, HostWorkerBroker, InflightTarget};

impl HostWorkerBroker {
    /// 先中止保留 id 名下还没返回的调用（已中止的调用之后不会再拉起进程），再撤令牌、
    /// 停进程。只动保留 id，正式插件（包括与预览包同真实 id 的）的进程与令牌不受影响。
    pub async fn stop_preview_workers(&self) {
        let prefix = plugin_worker_key_prefix(STUDIO_PREVIEW_PLUGIN_ID);
        self.abort_inflight_with_prefix(&prefix).await;
        self.tokens.revoke_plugin(STUDIO_PREVIEW_PLUGIN_ID).await;
        self.global
            .release_service_caller(None, STUDIO_PREVIEW_PLUGIN_ID, None)
            .await;
        self.global.stop_prefix_and_reset_budget(&prefix).await;
    }

    async fn abort_inflight_with_prefix(&self, prefix: &str) {
        self.inflight.lock().await.retain(|_, request| {
            let is_preview = matches!(
                &request.target,
                InflightTarget::Plugin(key) if key.starts_with(prefix)
            );
            if is_preview {
                request.abort.abort();
            }
            !is_preview
        });
    }
}

#[cfg(test)]
#[path = "preview_stop_tests.rs"]
mod tests;
