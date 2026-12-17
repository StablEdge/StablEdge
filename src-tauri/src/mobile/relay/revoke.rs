//! 作废会合 id（relay-service.md §6.1、§2.6）：`POST /v1/rv/revoke`，用旧 `rv_secret` 签名。
//!
//! 重新注册前必须先作废旧 rv（DAB 10-31 确认格式）：
//! * 头：`Content-Type: application/json`（缺了回 400）+ `X-Relay-Signature: v1=…`，不带 ts / nonce 头；
//! * 体：`{"rv_id":"r_…","ts":<毫秒>}`，窗口 `[now − 30 天, now + 120 s]`；
//! * 签名：`HMAC(rv_key, "stabledge-relay/v1\nPOST\n/v1/rv/revoke\n" ‖ 原始体字节)`——签的字节就是发出去的字节。
//!
//! 只有成功（含 rv 已不存在）或确定性拒绝（`bad_signature` / 400）之后，调用方才丢弃旧凭据；
//! 网络错误、5xx、重试耗尽保留旧 `rv_secret` 按退避再试，最多 [`RETIRE_MAX_ATTEMPTS`] 轮。
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use super::backoff::{random_unit, Backoff};
use super::codes::MOBILE_RELAY_REVOKE_FAILED;
use super::constants::{
    ERROR_STALE_TIMESTAMP, HEADER_RETRY_AFTER, HEADER_SERVER_TIME, HEADER_SIGNATURE,
    HTTP_BAD_REQUEST, HTTP_GONE, HTTP_TOO_MANY_REQUESTS, HTTP_UNAUTHORIZED, HTTP_UNAVAILABLE,
    PATH_RV_REVOKE, RETIRE_MAX_ATTEMPTS, REVOKE_CONTENT_TYPE, REVOKE_MAX_ATTEMPTS,
    REVOKE_RETRY_AFTER_MAX_SECS, REVOKE_RETRY_DEFAULT_SECS,
};
use super::control::{self, ControlHandler, RelayStatus};
use super::dial::{now_ms, Endpoint};
use super::register::Registration;
use super::sign::{decode_key, http_signature, mask};

#[derive(Serialize)]
struct RevokeBody<'a> {
    rv_id: &'a str,
    ts: i64,
}

#[derive(Deserialize, Default)]
struct ErrorBody {
    #[serde(default)]
    error: Option<ErrorDetail>,
    #[serde(default)]
    server_time: Option<i64>,
}

#[derive(Deserialize)]
struct ErrorDetail {
    code: String,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum RevokeError {
    #[error("relay url invalid")]
    BadUrl,
    /// 旧 secret 已失配：作废不了，也没人能再用它，直接放弃（§2.6 出队）。
    #[error("revoke rejected: bad signature")]
    BadSignature,
    /// 400：本端实现错误，重试无用。
    #[error("revoke rejected: bad request")]
    BadRequest,
    #[error("revoke failed: http {0}")]
    Http(u16),
    #[error("revoke network error: {0}")]
    Network(String),
}

impl RevokeError {
    /// 旧 rv 可能还活着、稍后值得再试：保留旧凭据。
    pub fn keeps_old(&self) -> bool {
        matches!(self, Self::Http(_) | Self::Network(_))
    }
}

/// 请求体原始字节：字段顺序固定（rv_id、ts），签名与发送共用这一份。
pub fn revoke_body(rv_id: &str, ts_ms: i64) -> Vec<u8> {
    serde_json::to_vec(&RevokeBody { rv_id, ts: ts_ms }).unwrap_or_default()
}

pub fn revoke_signature(key: &super::noise::Key32, body: &[u8]) -> String {
    http_signature(key, PATH_RV_REVOKE, body)
}

fn header_number(response: &reqwest::Response, name: &str) -> Option<i64> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse().ok())
}

pub async fn revoke(
    client: &reqwest::Client,
    base: &str,
    registration: &Registration,
) -> Result<(), RevokeError> {
    let base = base.trim_end_matches('/');
    Endpoint::parse(base).ok_or(RevokeError::BadUrl)?;
    let key = decode_key(&registration.rv_secret).ok_or(RevokeError::BadSignature)?;
    let url = format!("{base}{PATH_RV_REVOKE}");
    let rv_id = mask(&registration.rv_id);
    let (mut offset_ms, mut resynced) = (0_i64, false);
    let mut last = RevokeError::Network(String::new());
    for attempt in 1..=REVOKE_MAX_ATTEMPTS {
        let body = revoke_body(&registration.rv_id, now_ms() + offset_ms);
        let response = client
            .post(&url)
            .header(reqwest::header::CONTENT_TYPE, REVOKE_CONTENT_TYPE)
            .header(HEADER_SIGNATURE, revoke_signature(&key, &body))
            .body(body)
            .send()
            .await
            .map_err(|error| RevokeError::Network(error.without_url().to_string()))?;
        let status = response.status().as_u16();
        // 410：rv 已不存在，等同作废完成（§6.1 说明作废幂等，正常不回 410）。
        if response.status().is_success() || status == HTTP_GONE {
            tracing::info!(%rv_id, status, "mobile relay rv revoked");
            return Ok(());
        }
        let retry_after = header_number(&response, HEADER_RETRY_AFTER)
            .and_then(|secs| u64::try_from(secs).ok())
            .unwrap_or(REVOKE_RETRY_DEFAULT_SECS)
            .min(REVOKE_RETRY_AFTER_MAX_SECS);
        let header_time = header_number(&response, HEADER_SERVER_TIME);
        let detail: ErrorBody = response.json().await.unwrap_or_default();
        let stale = detail
            .error
            .as_ref()
            .is_some_and(|error| error.code == ERROR_STALE_TIMESTAMP);
        tracing::warn!(%rv_id, status, attempt, stale, "mobile relay revoke rejected");
        last = RevokeError::Http(status);
        match status {
            HTTP_UNAUTHORIZED if stale && !resynced => {
                resynced = true;
                if let Some(server_time) = detail.server_time.or(header_time) {
                    offset_ms = server_time - now_ms();
                }
            }
            // 校时后仍过期：多半本机时钟在乱跳，保留旧凭据稍后再试。
            HTTP_UNAUTHORIZED if stale => return Err(last),
            HTTP_UNAUTHORIZED => return Err(RevokeError::BadSignature),
            HTTP_BAD_REQUEST => {
                tracing::error!(%rv_id, "mobile relay revoke: request malformed (implementation bug)");
                return Err(RevokeError::BadRequest);
            }
            HTTP_TOO_MANY_REQUESTS | HTTP_UNAVAILABLE if attempt < REVOKE_MAX_ATTEMPTS => {
                tokio::time::sleep(std::time::Duration::from_secs(retry_after)).await;
            }
            _ => return Err(last),
        }
    }
    Err(last)
}

/// 重新注册前退役旧 rv：作废成功或确定作废不了（密钥失配 / 400）才通知丢弃旧凭据；
/// 网络错误、429/503 耗尽、其它 5xx 保留旧 `rv_secret`，按退避重试（关闭中转时随任务 abort）。
/// 旧中转可能永远连不上（换了环境）：连续 [`RETIRE_MAX_ATTEMPTS`] 轮都失败就放弃作废、丢弃旧凭据。
pub(crate) async fn retire(
    client: &reqwest::Client,
    base: &str,
    registration: &Registration,
    handler: &dyn ControlHandler,
    backoff: &mut Backoff,
) {
    let mut attempts = 0_u32;
    loop {
        attempts += 1;
        match revoke(client, base, registration).await {
            Ok(()) => break,
            Err(error) if !error.keeps_old() => {
                tracing::warn!(%error, "mobile relay: old rv cannot be revoked; dropping it");
                break;
            }
            Err(error) if attempts >= RETIRE_MAX_ATTEMPTS => {
                tracing::warn!(
                    %error,
                    attempts,
                    rv_id = %mask(&registration.rv_id),
                    "mobile relay: giving up revoking old rv; dropping it and registering anew"
                );
                break;
            }
            Err(error) => {
                tracing::warn!(%error, "mobile relay revoke failed; keeping old rv for retry");
                handler.on_status(RelayStatus::Retrying {
                    code: MOBILE_RELAY_REVOKE_FAILED,
                });
                tokio::time::sleep(backoff.next_delay(random_unit())).await;
            }
        }
    }
    handler.on_retired(registration);
}

/// 一份已存的 rv 凭据及它注册时的中转基础地址。
pub(crate) struct Stale {
    pub base: String,
    pub registration: Registration,
}

/// 凭据按 base URL 隔离：已存 rv 属于另一个中转时，先在**旧地址**退役它（[`retire`]，失败按退避重试、
/// 有上限），再交给 [`control::run`] 在新地址注册并常驻。无论地址是经设置改的还是内置常量随版本变的，
/// 都走这一段。
pub(crate) async fn run_isolated(
    client: reqwest::Client,
    base: String,
    stale: Option<Stale>,
    credentials: Option<Registration>,
    handler: Arc<dyn ControlHandler>,
    backoff: &mut Backoff,
) -> &'static str {
    if let Some(old) = stale {
        tracing::info!(rv_id = %mask(&old.registration.rv_id), "mobile relay url changed; retiring old rv first");
        retire(&client, &old.base, &old.registration, &*handler, backoff).await;
    }
    control::run(client, base, credentials, handler).await
}

#[cfg(test)]
#[path = "revoke_isolation_tests.rs"]
mod isolation_tests;
#[cfg(test)]
#[path = "revoke_tests.rs"]
mod tests;
