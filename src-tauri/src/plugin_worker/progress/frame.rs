//! `worker.progress` 帧本身的校验：字段白名单、取值范围与登记册里的两条上限。
//!
//! 只做纯判定，不碰 task-local scope、限频和投递（那些在上级 `progress.rs`）。字段名与上限
//! 都从生成物 `generated_worker_protocol` 取，不另抄一份；读不到上限就整体不转发。

use std::sync::OnceLock;

use serde_json::Value;

use crate::plugin::generated_worker_protocol::{notifications::WORKER_PROGRESS, REGISTRY_JSON};

const PARAM_REQUEST_ID: &str = "request_id";
const PARAM_PROGRESS: &str = "progress";
const PARAM_MESSAGE: &str = "message";
const PROGRESS_MIN: f64 = 0.0;
const PROGRESS_MAX: f64 = 1.0;

/// 登记册里 `worker.progress` 的两条数值上限；读不到就整体不转发（fail closed）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct ProgressLimits {
    pub(super) frame_bytes: usize,
    pub(super) message_chars: usize,
}

/// 从生成物里的登记册 JSON 取上限：`maxPayloadBytes` 与 `params.message.maxLength`。
fn read_limits() -> Option<ProgressLimits> {
    let registry: Value = serde_json::from_str(REGISTRY_JSON).ok()?;
    let entry = registry
        .get("notifications")?
        .as_array()?
        .iter()
        .find(|item| item.get("name").and_then(Value::as_str) == Some(WORKER_PROGRESS))?;
    let frame_bytes = entry.get("maxPayloadBytes")?.as_u64()? as usize;
    let message_chars = entry
        .get("params")?
        .get("properties")?
        .get(PARAM_MESSAGE)?
        .get("maxLength")?
        .as_u64()? as usize;
    Some(ProgressLimits {
        frame_bytes,
        message_chars,
    })
}

pub(super) fn limits() -> Option<&'static ProgressLimits> {
    static LIMITS: OnceLock<Option<ProgressLimits>> = OnceLock::new();
    LIMITS.get_or_init(read_limits).as_ref()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum DropReason {
    LimitsUnavailable,
    FrameTooLarge,
    NoHostContext,
    ServiceProcess,
    NoScope,
    NoSurfaceTarget,
    IdentityMismatch,
    ParamsNotObject,
    ExtraField,
    RequestMismatch,
    ProgressInvalid,
    MessageInvalid,
}

impl DropReason {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::LimitsUnavailable => "limits_unavailable",
            Self::FrameTooLarge => "frame_too_large",
            Self::NoHostContext => "no_host_context",
            Self::ServiceProcess => "service_process",
            Self::NoScope => "no_scope",
            Self::NoSurfaceTarget => "no_surface_target",
            Self::IdentityMismatch => "identity_mismatch",
            Self::ParamsNotObject => "params_not_object",
            Self::ExtraField => "extra_field",
            Self::RequestMismatch => "request_mismatch",
            Self::ProgressInvalid => "progress_invalid",
            Self::MessageInvalid => "message_invalid",
        }
    }
}

#[derive(Debug, PartialEq)]
pub(super) struct Parsed {
    pub(super) progress: f64,
    pub(super) message: Option<String>,
}

/// 帧校验：`request_id` 必须与当前 JSON-RPC id 字符串相等（integer 型按不匹配丢弃），
/// `progress` 有限且在 [0,1]，不得有多余字段。
pub(super) fn parse_params(
    params: Option<&Value>,
    request_id: &str,
    limits: &ProgressLimits,
) -> Result<Parsed, DropReason> {
    let params = params
        .and_then(Value::as_object)
        .ok_or(DropReason::ParamsNotObject)?;
    if params
        .keys()
        .any(|key| ![PARAM_REQUEST_ID, PARAM_PROGRESS, PARAM_MESSAGE].contains(&key.as_str()))
    {
        return Err(DropReason::ExtraField);
    }
    if params.get(PARAM_REQUEST_ID).and_then(Value::as_str) != Some(request_id) {
        return Err(DropReason::RequestMismatch);
    }
    let progress = params
        .get(PARAM_PROGRESS)
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && (PROGRESS_MIN..=PROGRESS_MAX).contains(value))
        .ok_or(DropReason::ProgressInvalid)?;
    let message = match params.get(PARAM_MESSAGE) {
        None => None,
        Some(value) => {
            let text = value.as_str().ok_or(DropReason::MessageInvalid)?;
            if text.chars().count() > limits.message_chars {
                return Err(DropReason::MessageInvalid);
            }
            Some(text.to_owned())
        }
    };
    Ok(Parsed { progress, message })
}

#[cfg(test)]
#[path = "frame_tests.rs"]
mod tests;
