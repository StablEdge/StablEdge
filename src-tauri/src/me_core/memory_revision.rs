//! Q-554b 记忆维护调用前的配置版本（只在 Me 构建）：读本地核心的生效配置版本，以及它支不支持
//! 「期望配置版本」检查。
//!
//! 记忆框架把这里读到的 `active_revision` 原样放进 flow-llm 请求的 `expected_config_revision`；核心在发
//! 请求前比较，不一致回 `CONFIG_REVISION_MISMATCH`（没发、没记用量行）。`revision_check` 为假（旧包）时
//! 不要带期望版本去调用，sidecar 会回 `CORE_REVISION_CHECK_UNSUPPORTED`。只读，不改配置。

use serde_json::Value;

use super::channel::ChannelError;
use super::config_proxy;
use super::types::MeCoreConfigRequest;

const STATUS_ROUTE: &str = "/v1/config/status";
const METHOD_GET: &str = "GET";
/// 状态查询不带界面文字，语言随便给一个固定值。
const LOCALE: &str = "en-US";
const FIELD_ACTIVE_REVISION: &str = "active_revision";
const FIELD_FEATURES: &str = "features";
/// 核心能力表里的这一项 = 非流式调用认 `expected_config_revision`，并带类型化的「没发」标记。
const FEATURE_EXPECTED_CONFIG_REVISION: &str = "expected_config_revision";
/// 核心能力表里的这一项 = 非流式调用认调用方给的 `max_upstream_attempts` 上限。
const FEATURE_MAX_UPSTREAM_ATTEMPTS: &str = "max_upstream_attempts";
const REVISION_PREFIX: &str = "sha256:";
const REVISION_HEX_LEN: usize = 64;

const ERR_QUERY_FAILED: &str = "ME_MEMORY_REVISION_QUERY_FAILED";
const ERR_BAD_REPLY: &str = "ME_MEMORY_REVISION_BAD_REPLY";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MemoryCoreRevision {
    /// 生效配置版本，`sha256:` 加 64 位小写十六进制。
    pub active_revision: String,
    /// 核心支持期望配置版本检查；没有能力表或表里没有这一项都算不支持。
    pub revision_check: bool,
    /// 核心认调用方给的上游请求数上限；不支持时记忆维护调用会被 sidecar 拒发。
    pub attempt_cap: bool,
}

/// 配置版本的格式（和 sidecar `CONFIG_REVISION_PATTERN` 一致）。
pub(crate) fn valid_revision(revision: &str) -> bool {
    revision.strip_prefix(REVISION_PREFIX).is_some_and(|hex| {
        hex.len() == REVISION_HEX_LEN
            && hex
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

/// 读一次生效配置版本。组件没就绪、查询被拒或回包不认得时回 `Err`（当作没读到，不要发调用）。
pub(crate) async fn memory_core_revision() -> Result<MemoryCoreRevision, ChannelError> {
    let request = MeCoreConfigRequest {
        method: METHOD_GET.to_owned(),
        path: STATUS_ROUTE.to_owned(),
        query: None,
        body: None,
    };
    let reply = config_proxy::forward(&request, LOCALE).await?;
    if !(200..300).contains(&reply.status) {
        return Err(ChannelError::new(
            ERR_QUERY_FAILED,
            format!("config status query failed with HTTP {}", reply.status),
        ));
    }
    parse_status(&reply.body).ok_or_else(|| {
        ChannelError::new(ERR_BAD_REPLY, "config status returned an unexpected body")
    })
}

pub(super) fn parse_status(body: &Value) -> Option<MemoryCoreRevision> {
    let active = body.get(FIELD_ACTIVE_REVISION)?.as_str()?;
    if !valid_revision(active) {
        return None;
    }
    let features: &[Value] = match body.get(FIELD_FEATURES) {
        None | Some(Value::Null) => &[],
        Some(Value::Array(items)) => items,
        Some(_) => return None,
    };
    let has = |name: &str| features.iter().any(|item| item.as_str() == Some(name));
    Some(MemoryCoreRevision {
        active_revision: active.to_owned(),
        revision_check: has(FEATURE_EXPECTED_CONFIG_REVISION),
        attempt_cap: has(FEATURE_MAX_UPSTREAM_ATTEMPTS),
    })
}

#[cfg(test)]
#[path = "memory_revision_tests.rs"]
mod tests;
