//! 研判后端：生产经回环 HTTP 调 sidecar（sidecar 再经 desktopAgentBackend 调模型，宿主不持有
//! 模型凭据）；测试注入假实现。

use super::constants::JUDGE_TIMEOUT_SECS;
use super::judge::{JudgeRequest, RawJudgement};
use crate::commands::agent::constants::sidecar_routes;
use futures_util::future::BoxFuture;
use serde::Deserialize;
use std::time::Duration;

/// 研判失败的结构化原因：sidecar 信封里的码与 `retryable`；宿主本地的失败（连不上、回包不成形、
/// 结论校验不过）没有码、不可重试。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JudgeError {
    pub code: Option<String>,
    pub message: String,
    pub retryable: bool,
}

impl JudgeError {
    /// 宿主本地的失败：没有码、不可重试。
    pub fn local(message: impl Into<String>) -> Self {
        Self {
            code: None,
            message: message.into(),
            retryable: false,
        }
    }
}

pub trait JudgeBackend: Send + Sync {
    fn judge(&self, request: JudgeRequest) -> BoxFuture<'_, Result<RawJudgement, JudgeError>>;
}

/// sidecar 的统一信封（`ApiError` 的 `code` / `retryable` 可缺省）。
#[derive(Debug, Deserialize)]
struct Envelope {
    success: bool,
    #[serde(default)]
    data: Option<RawJudgement>,
    #[serde(default)]
    error: Option<String>,
    #[serde(default, alias = "error_code")]
    code: Option<String>,
    #[serde(default)]
    retryable: Option<bool>,
}

impl Envelope {
    fn into_result(self) -> Result<RawJudgement, JudgeError> {
        match (self.success, self.data) {
            (true, Some(data)) => Ok(data),
            _ => Err(JudgeError {
                code: self.code.filter(|c| !c.trim().is_empty()),
                message: self.error.unwrap_or_default(),
                retryable: self.retryable == Some(true),
            }),
        }
    }
}

pub struct SidecarJudge {
    pub generation: u64,
}

impl SidecarJudge {
    async fn call(&self, request: JudgeRequest) -> Result<RawJudgement, JudgeError> {
        // 经私有管道钉在建判定器时的 sidecar 代际上；换代后回错，不会发给新进程。
        let client =
            crate::sidecar::SidecarHttp::with_timeout(Duration::from_secs(JUDGE_TIMEOUT_SECS))
                .pinned(self.generation);
        let envelope: Envelope = client
            .post(sidecar_routes::AGENT_ISSUE_INTAKE_JUDGE)
            .json(&request)
            .send()
            .await
            .and_then(crate::sidecar::SidecarResponse::error_for_status)
            .map_err(|e| JudgeError::local(e.to_string()))?
            .json()
            .await
            .map_err(|e| JudgeError::local(e.to_string()))?;
        envelope.into_result()
    }
}

impl JudgeBackend for SidecarJudge {
    fn judge(&self, request: JudgeRequest) -> BoxFuture<'_, Result<RawJudgement, JudgeError>> {
        Box::pin(self.call(request))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(body: &str) -> Result<RawJudgement, JudgeError> {
        serde_json::from_str::<Envelope>(body)
            .unwrap()
            .into_result()
    }

    #[test]
    fn envelope_error_carries_code_and_retryable() {
        let err = parse(
            r#"{"success":false,"error":"no model","code":"INTAKE_JUDGE_NO_MODEL","retryable":null}"#,
        )
        .unwrap_err();
        assert_eq!(err.code.as_deref(), Some("INTAKE_JUDGE_NO_MODEL"));
        assert!(!err.retryable);
        let err = parse(r#"{"success":false,"error":"upstream","retryable":true}"#).unwrap_err();
        assert_eq!(err.code, None);
        assert!(err.retryable);
    }
}
