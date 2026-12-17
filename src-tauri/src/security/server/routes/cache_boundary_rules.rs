//! Cache Boundary 提交的入参校验、CAS 裁决（纯函数，不碰数据库）与冲突的 409 响应体。
//!
//! epoch 只增不减：普通提交按 `expected_epoch` 做 CAS，`final_epoch` 只能保持或 +1；
//! `catch_up` 提交用于 Host 落后于 Sidecar 已发给 DAB 的 epoch（提交降级没写进来、或 409 后按
//! DAB 的 next_free_epoch 一次跳多格），按 max(已存, 新值) 前移，绝不把已存的 epoch 往回写。

use super::CacheBoundaryCommitRequest;
use crate::security::error::SecurityError;
use axum::response::{IntoResponse, Response};
use serde_json::Value;

/// 统一错误体 `{success, error}` 里错误对象的字段名（见 `SecurityError::error_body`）。
const GATEWAY_ERROR_FIELD: &str = "error";
/// 409 错误对象里 Host 已存的 epoch：sidecar 优先用它决定要不要追赶，读 Host 只作后备。
pub(super) const STORED_EPOCH_FIELD: &str = "stored_epoch";
const FINGERPRINT_PREFIX: &str = "sha256:";
const FINGERPRINT_LEN: usize = 71;
const MODE_SIGNATURE_MAX_LEN: usize = 128;

/// 一次提交在 Host 上的处理结果。
#[derive(Debug, PartialEq, Eq)]
pub(super) enum CasOutcome {
    /// 写入 `final_epoch` 与快照。
    Write,
    /// 同一 epoch 已用同一份快照提交过：幂等成功，不再写。
    AlreadyCommitted,
    /// 拒绝写入（409）。
    Conflict(String),
}

/// 提交失败：网关通用错误照旧返回；CAS 冲突在统一错误体的错误对象里另带 Host 已存的 epoch，
/// 是事务里读到的那个值（与裁决同一时刻），sidecar 不必再排队读一次。
#[derive(Debug)]
pub(crate) enum CommitError {
    Gateway(SecurityError),
    Conflict { message: String, stored_epoch: u64 },
}

impl From<SecurityError> for CommitError {
    fn from(error: SecurityError) -> Self {
        Self::Gateway(error)
    }
}

impl CommitError {
    /// 响应状态与错误体：冲突时状态、`type`、`message` 与 `SecurityError::Conflict` 一致。
    pub(super) fn parts(&self) -> (axum::http::StatusCode, Value) {
        let (error, stored_epoch) = match self {
            Self::Gateway(error) => return (error.status(), error.error_body()),
            Self::Conflict {
                message,
                stored_epoch,
            } => (SecurityError::Conflict(message.clone()), *stored_epoch),
        };
        let mut body = error.error_body();
        if let Some(detail) = body
            .get_mut(GATEWAY_ERROR_FIELD)
            .and_then(Value::as_object_mut)
        {
            detail.insert(STORED_EPOCH_FIELD.to_string(), stored_epoch.into());
        }
        (error.status(), body)
    }
}

impl IntoResponse for CommitError {
    fn into_response(self) -> Response {
        let (status, body) = self.parts();
        (status, axum::Json(body)).into_response()
    }
}

/// Host 当前已存的边界状态。
pub(super) struct StoredBoundary<'a> {
    pub epoch: u64,
    pub structure: &'a str,
    pub same_snapshot: bool,
}

fn valid_fingerprint(value: &str) -> bool {
    value.len() == FINGERPRINT_LEN
        && value.starts_with(FINGERPRINT_PREFIX)
        && value[FINGERPRINT_PREFIX.len()..]
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
}

pub(super) fn validate_request(request: &CacheBoundaryCommitRequest) -> Result<(), SecurityError> {
    if request.thread_id.trim().is_empty() {
        return Err(SecurityError::Validation("thread_id 不能为空".to_string()));
    }
    if request.expected_epoch < 1 {
        return Err(SecurityError::Validation(
            "expected_epoch 必须大于等于 1".to_string(),
        ));
    }
    if request.catch_up {
        if request.final_epoch < request.expected_epoch {
            return Err(SecurityError::Validation(
                "catch_up 的 final_epoch 不能小于 expected_epoch".to_string(),
            ));
        }
    } else if request.final_epoch != request.expected_epoch
        && request.final_epoch != request.expected_epoch + 1
    {
        return Err(SecurityError::Validation(
            "final_epoch 只能保持不变或单调 +1".to_string(),
        ));
    }
    let snapshot = &request.snapshot;
    for (name, value) in [
        ("system_fingerprint", &snapshot.system_fingerprint),
        ("tools_fingerprint", &snapshot.tools_fingerprint),
        (
            "history_prefix_fingerprint",
            &snapshot.history_prefix_fingerprint,
        ),
        ("model_fingerprint", &snapshot.model_fingerprint),
        (
            "request_options_fingerprint",
            &snapshot.request_options_fingerprint,
        ),
        ("scope_fingerprint", &snapshot.scope_fingerprint),
        (
            "instruction_snapshot_fingerprint",
            &snapshot.instruction_snapshot_fingerprint,
        ),
        ("structure_fingerprint", &snapshot.structure_fingerprint),
    ] {
        if !valid_fingerprint(value) {
            return Err(SecurityError::Validation(format!(
                "{name} 不是合法 SHA-256 摘要"
            )));
        }
    }
    if !snapshot.model_config_fingerprint.is_empty()
        && !valid_fingerprint(&snapshot.model_config_fingerprint)
    {
        return Err(SecurityError::Validation(
            "model_config_fingerprint 不是合法 SHA-256 摘要".to_string(),
        ));
    }
    if snapshot.mode_signature.len() > MODE_SIGNATURE_MAX_LEN {
        return Err(SecurityError::Validation("mode_signature 过长".to_string()));
    }
    Ok(())
}

fn same_epoch_outcome(request: &CacheBoundaryCommitRequest, stored: &StoredBoundary) -> CasOutcome {
    if stored.same_snapshot && stored.structure == request.snapshot.structure_fingerprint {
        CasOutcome::AlreadyCommitted
    } else {
        CasOutcome::Conflict("cache epoch already committed with a different snapshot".to_string())
    }
}

pub(super) fn cas_outcome(
    request: &CacheBoundaryCommitRequest,
    stored: &StoredBoundary,
) -> CasOutcome {
    if request.catch_up {
        return match stored.epoch.cmp(&request.final_epoch) {
            std::cmp::Ordering::Less => CasOutcome::Write,
            std::cmp::Ordering::Equal => same_epoch_outcome(request, stored),
            std::cmp::Ordering::Greater => CasOutcome::Conflict(format!(
                "cache epoch catch-up would move backwards: final {}, stored {}",
                request.final_epoch, stored.epoch
            )),
        };
    }
    if request.final_epoch != request.expected_epoch
        && stored.epoch == request.final_epoch
        && stored.structure == request.snapshot.structure_fingerprint
    {
        return same_epoch_outcome(request, stored);
    }
    if stored.epoch != request.expected_epoch {
        return CasOutcome::Conflict(format!(
            "cache epoch CAS failed: expected {}, stored {}",
            request.expected_epoch, stored.epoch
        ));
    }
    CasOutcome::Write
}
