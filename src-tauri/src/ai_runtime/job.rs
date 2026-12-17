//! 后台长任务（安装 / 模型下载）的状态机：忙判定、取消通道、日志分段与终态归一。

use std::sync::Arc;

use tokio::sync::watch;

use super::{AiRuntimeService, AiRuntimeStatus};

impl AiRuntimeService {
    /// 启动后台长任务（安装 / 模型下载）并立即返回状态快照。
    ///
    /// 两条入口共用同一套状态机：忙判定、取消通道、日志分段、终态归一。
    /// 调用方负责持有 `install_gate`（tokio 的 Mutex 不可重入，这里不能再锁）。
    pub(super) async fn spawn_job<Fut>(
        self: &Arc<Self>,
        budget_bytes: u64,
        phase: &'static str,
        run: impl FnOnce(Arc<Self>, watch::Receiver<bool>) -> Fut + Send + 'static,
    ) -> Result<AiRuntimeStatus, String>
    where
        Fut: std::future::Future<Output = Result<(), String>> + Send + 'static,
    {
        {
            let job = self.job.read().await;
            if matches!(job.state.as_str(), "installing" | "cancelling") {
                return Err("AI_RUNTIME_JOB_BUSY".to_owned());
            }
        }
        let job_id = uuid::Uuid::new_v4().to_string();
        let (cancel_tx, cancel_rx) = watch::channel(false);
        *self.cancel.lock().await = Some(cancel_tx);
        self.log.lock().await.start_job(&job_id);
        self.usage.lock().await.reset();
        self.set_job("installing", Some(phase), None, Some(job_id.clone()))
            .await;
        let service = self.clone();
        crate::runtime::spawn_background(async move {
            let result = run(service.clone(), cancel_rx).await;
            *service.cancel.lock().await = None;
            match result {
                Ok(()) => {
                    service
                        .set_job("installed", Some("complete"), None, Some(job_id))
                        .await;
                }
                Err(error) if error == "AI_RUNTIME_JOB_CANCELLED" => {
                    service
                        .set_job("cancelled", None, Some(error), Some(job_id))
                        .await;
                }
                Err(error) => {
                    tracing::warn!(target: "ai_runtime", %error, "AI runtime job failed");
                    service
                        .set_job("failed", None, Some(error), Some(job_id))
                        .await;
                }
            }
        });
        Ok(self.status(budget_bytes).await)
    }
}
