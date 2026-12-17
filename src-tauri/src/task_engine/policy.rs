//! 节点运行策略：超时、重试、取消（移植 `policyRegistry.ts` + `nodeRuntime.ts`）。
//!
//! - 超时：节点配置 `timeoutSecs`（>0）优先，否则 registry `timeout_policy.default_ms`；都没有就不设
//!   超时。按 `max_ms`（缺省 30 分钟）和 30 分钟硬上限收紧。
//! - 尝试次数：节点配置 `retryCount`（≥0）+1，否则 registry `retry_policy.max_attempts`，缺省 1；
//!   上限 6。第 n 次重试前等 `backoff_ms × n`（缺省 500）。
//! - 超时也会重试；取消立即结束，不再重试。

use std::time::Duration;

use serde_json::Value;

use super::active::CancelToken;
use super::constants::{
    MS_PER_SECOND, NODE_MAX_ATTEMPTS_CAP, NODE_RETRY_BACKOFF_DEFAULT_MS, NODE_TIMEOUT_HARD_MAX_MS,
};
use super::registry::{NodeError, NodeFuture, Outputs};
use crate::commands::task_storage::types::TaskNode;

/// 配置与 registry 里的字段名（wire 形状）。
mod fields {
    pub const CONFIG: &str = "config";
    pub const TIMEOUT_SECS: &str = "timeoutSecs";
    pub const RETRY_COUNT: &str = "retryCount";
    pub const DEFAULT_MS: &str = "default_ms";
    pub const MAX_MS: &str = "max_ms";
    pub const MAX_ATTEMPTS: &str = "max_attempts";
    pub const BACKOFF_MS: &str = "backoff_ms";
}

/// 超时上限从哪来（只用于日志）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TimeoutSource {
    Config,
    Registry,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Policy {
    pub timeout_ms: Option<u64>,
    pub timeout_source: Option<TimeoutSource>,
    pub max_attempts: u32,
    pub retry_delay_ms: u64,
}

fn positive_u64(value: Option<&Value>) -> Option<u64> {
    value
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(|v| v.trunc() as u64)
}

/// 按节点配置与 registry 求策略。
pub(crate) fn resolve(node: &TaskNode) -> Policy {
    let config = serde_json::to_value(node)
        .ok()
        .and_then(|mut v| v.get_mut(fields::CONFIG).map(Value::take))
        .unwrap_or(Value::Null);
    let spec = crate::node::registry()
        .ok()
        .and_then(|specs| specs.iter().find(|s| s.r#type == node.node_type()));
    let timeout = spec.map(|s| &s.timeout_policy);
    let retry = spec.map(|s| &s.retry_policy);

    let configured = positive_u64(config.get(fields::TIMEOUT_SECS)).map(|s| s * MS_PER_SECOND);
    let registry_default = positive_u64(timeout.and_then(|t| t.get(fields::DEFAULT_MS)));
    let max = positive_u64(timeout.and_then(|t| t.get(fields::MAX_MS)))
        .unwrap_or(NODE_TIMEOUT_HARD_MAX_MS)
        .min(NODE_TIMEOUT_HARD_MAX_MS);
    let (timeout_ms, timeout_source) = match (configured, registry_default) {
        (Some(ms), _) => (Some(ms.clamp(1, max)), Some(TimeoutSource::Config)),
        (None, Some(ms)) => (Some(ms.clamp(1, max)), Some(TimeoutSource::Registry)),
        (None, None) => (None, None),
    };

    let retries = config
        .get(fields::RETRY_COUNT)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 0.0);
    let max_attempts = match retries {
        Some(r) => (r.trunc() as u32).saturating_add(1),
        None => positive_u64(retry.and_then(|r| r.get(fields::MAX_ATTEMPTS)))
            .map_or(1, |v| u32::try_from(v).unwrap_or(u32::MAX)),
    };
    let retry_delay_ms = positive_u64(retry.and_then(|r| r.get(fields::BACKOFF_MS)))
        .unwrap_or(NODE_RETRY_BACKOFF_DEFAULT_MS);
    Policy {
        timeout_ms,
        timeout_source,
        max_attempts: max_attempts.clamp(1, NODE_MAX_ATTEMPTS_CAP),
        retry_delay_ms,
    }
}

async fn timeout_after(timeout_ms: Option<u64>) {
    match timeout_ms {
        Some(ms) => tokio::time::sleep(Duration::from_millis(ms)).await,
        None => std::future::pending::<()>().await,
    }
}

/// 按策略跑一个节点：每次尝试由 `attempt` 新建 future；超时、取消与节点自己的结果三者先到先得。
pub(crate) async fn run_with_policy<'a, F>(
    policy: &Policy,
    cancel: &CancelToken,
    mut attempt: F,
) -> Result<Outputs, NodeError>
where
    F: FnMut() -> NodeFuture<'a>,
{
    let mut last = NodeError::Cancelled;
    for n in 1..=policy.max_attempts {
        if cancel.is_cancelled() {
            return Err(NodeError::Cancelled);
        }
        let outcome = tokio::select! {
            result = attempt() => result,
            _ = cancel.cancelled() => Err(NodeError::Cancelled),
            _ = timeout_after(policy.timeout_ms) => Err(NodeError::Timeout {
                limit_ms: policy.timeout_ms.unwrap_or_default(),
            }),
        };
        match outcome {
            Ok(outputs) => return Ok(outputs),
            Err(NodeError::Cancelled) => return Err(NodeError::Cancelled),
            Err(error) => last = error,
        }
        if n < policy.max_attempts {
            let delay = Duration::from_millis(policy.retry_delay_ms.saturating_mul(u64::from(n)));
            tokio::select! {
                _ = tokio::time::sleep(delay) => {}
                _ = cancel.cancelled() => return Err(NodeError::Cancelled),
            }
        }
    }
    Err(last)
}

#[cfg(test)]
#[path = "policy_tests.rs"]
mod tests;
