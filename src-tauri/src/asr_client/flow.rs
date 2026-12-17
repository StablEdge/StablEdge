//! 一条龙转写：提交（含重试）→ 等 1 秒 → 每 2～5 秒查询 → 结果。
//!
//! 内置的重试只有这几种，调用方不要再叠加：
//! - 503 队列满：按 `retry_after` 起步、每次翻倍退避，最多再提交 [`QUEUE_FULL_MAX_RESUBMITS`] 次；
//! - 上传中断 / 长度不符：直接重提 [`UPLOAD_MAX_RESUBMITS`] 次；
//! - 404 模型不存在：强制刷新能力声明，按声明重选模型后重提一次；
//! - 任务 failed 且说明是 [`ASR_INTERRUPTED_RETRY_MESSAGE`]：重提一次。
//!
//! 取消：上传中直接中断；排队中先调一次取消接口；识别中只停止查询（服务端仍会识别完）。
//! 三种情况都返回 `Cancelled`。

use super::cancel::AsrCancel;
use super::client::AsrClient;
use super::constants::{
    ASR_INTERRUPTED_RETRY_MESSAGE, POLL_TRANSIENT_ERROR_LIMIT, QUEUE_FULL_MAX_RESUBMITS,
    UPLOAD_MAX_RESUBMITS,
};
use super::errors::{AsrError, AsrErrorKind};
use super::transport::AsrTransport;
use super::types::{AsrOutcome, AsrPhase, AsrSubmit, AsrTaskState};
use std::time::{Duration, Instant};

/// 睡一段时间；期间被取消返回 true。
async fn sleep_or_cancel(duration: Duration, cancel: &AsrCancel) -> bool {
    if cancel.is_cancelled() {
        return true;
    }
    tokio::select! {
        _ = tokio::time::sleep(duration) => cancel.is_cancelled(),
        _ = cancel.cancelled() => true,
    }
}

impl<T: AsrTransport> AsrClient<T> {
    /// `timeout` 只管提交成功之后的排队加识别；上传超时由客户端按体积自己算。
    pub async fn transcribe(
        &self,
        mut request: AsrSubmit,
        timeout: Duration,
        mut on_phase: impl FnMut(AsrPhase),
        cancel: &AsrCancel,
    ) -> Result<AsrOutcome, AsrError> {
        let mut interrupted_retried = false;
        loop {
            on_phase(AsrPhase::Uploading);
            let task_id = self.submit_with_retry(&mut request, cancel).await?;
            on_phase(AsrPhase::Waiting);
            match self.wait(&task_id, timeout, &mut on_phase, cancel).await {
                Err(error)
                    if error.kind == AsrErrorKind::TaskFailed
                        && error.message == ASR_INTERRUPTED_RETRY_MESSAGE
                        && !interrupted_retried =>
                {
                    interrupted_retried = true;
                    tracing::info!(target: "asr_client", "asr task interrupted upstream, resubmitting once");
                }
                other => return other,
            }
        }
    }

    async fn submit_with_retry(
        &self,
        request: &mut AsrSubmit,
        cancel: &AsrCancel,
    ) -> Result<String, AsrError> {
        let mut queue_full_resubmits = 0;
        let mut upload_resubmits = 0;
        let mut model_refreshed = false;
        let mut backoff: Option<Duration> = None;
        loop {
            if cancel.is_cancelled() {
                return Err(AsrError::cancelled());
            }
            let error = tokio::select! {
                result = self.submit(request) => match result {
                    Ok(task_id) => return Ok(task_id),
                    Err(error) => error,
                },
                _ = cancel.cancelled() => return Err(AsrError::cancelled()),
            };
            match error.kind {
                AsrErrorKind::QueueFull if queue_full_resubmits < QUEUE_FULL_MAX_RESUBMITS => {
                    queue_full_resubmits += 1;
                    let delay = next_backoff(backoff, error.retry_after, &self.timing);
                    backoff = Some(delay);
                    if sleep_or_cancel(delay, cancel).await {
                        return Err(AsrError::cancelled());
                    }
                }
                AsrErrorKind::UploadFailed if upload_resubmits < UPLOAD_MAX_RESUBMITS => {
                    upload_resubmits += 1;
                }
                AsrErrorKind::ModelNotFound if !model_refreshed => {
                    model_refreshed = true;
                    let capability = self.capability(true).await?;
                    let Some(model) = capability.model_for(request.mode) else {
                        return Err(error);
                    };
                    request.model = Some(model.model.clone());
                }
                _ => return Err(error),
            }
        }
    }

    async fn wait(
        &self,
        task_id: &str,
        timeout: Duration,
        on_phase: &mut impl FnMut(AsrPhase),
        cancel: &AsrCancel,
    ) -> Result<AsrOutcome, AsrError> {
        let deadline = Instant::now() + timeout;
        let mut delay = self.timing.first_delay;
        let mut interval = self.timing.interval_min;
        let mut phase = AsrPhase::Waiting;
        let mut transient_errors = 0;
        loop {
            if sleep_or_cancel(delay, cancel).await {
                self.abandon(task_id, phase).await;
                return Err(AsrError::cancelled());
            }
            if Instant::now() >= deadline {
                self.abandon(task_id, phase).await;
                return Err(AsrError::new(AsrErrorKind::Timeout, "等待识别结果超时"));
            }
            delay = interval;
            interval = (interval + self.timing.interval_step).min(self.timing.interval_max);
            let status = match self.poll(task_id).await {
                Ok(status) => status,
                Err(error)
                    if error.kind.transient() && transient_errors < POLL_TRANSIENT_ERROR_LIMIT =>
                {
                    transient_errors += 1;
                    continue;
                }
                Err(error) => return Err(error),
            };
            transient_errors = 0;
            match status.state {
                AsrTaskState::Waiting => {}
                AsrTaskState::Processing => {
                    if phase != AsrPhase::Processing {
                        phase = AsrPhase::Processing;
                        on_phase(phase);
                    }
                }
                AsrTaskState::Completed(result) => {
                    return Ok(AsrOutcome {
                        result,
                        usage: status.usage,
                        model: status.model,
                    })
                }
                AsrTaskState::Failed(message) => {
                    return Err(AsrError::new(AsrErrorKind::TaskFailed, message))
                }
                AsrTaskState::Cancelled => return Err(AsrError::cancelled()),
            }
        }
    }

    /// 不再等结果：还在排队就顺手取消（尽力而为，失败不影响返回）；已在识别就只是不再查询。
    async fn abandon(&self, task_id: &str, phase: AsrPhase) {
        if phase == AsrPhase::Waiting {
            let _ = self.cancel(task_id).await;
        }
    }
}

/// 队列满的退避：第一次用服务端给的 `retry_after`（没给就用默认值），之后每次翻倍，封顶。
fn next_backoff(
    previous: Option<Duration>,
    retry_after: Option<Duration>,
    timing: &super::client::AsrTiming,
) -> Duration {
    let next = match previous {
        Some(previous) => previous * 2,
        None => retry_after.unwrap_or(timing.queue_full_backoff),
    };
    next.min(timing.queue_full_max_backoff)
}

#[cfg(test)]
#[path = "flow_tests.rs"]
mod tests;
