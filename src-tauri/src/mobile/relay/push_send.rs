//! 中转推送客户端（relay-service.md §2.2、§2.3、§2.6）：`POST /v1/push/send` 与 `/v1/push/revoke`。
//!
//! 签名一律对**线上原样的请求体字节**算（§1.2）：先 `serde_json::to_vec` 出一份字节，签名与发送共用它。
//! send 的结果按 §2.6 处理：410 → 句柄失效（调用方删句柄、不再发）；429 与 `maintenance` → 丢弃
//! （只在 Retry-After 很短时等一次）；`apns_throttled` → 不早于 Retry-After 重试一次；500 / 502 /
//! 网络错误 → 退避重试一次；401 `stale_timestamp` → 校时重签一次。日志里句柄一律 mask。
use std::time::Duration;

use serde::Deserialize;

use super::constants::{
    CONTENT_TYPE_JSON, ERROR_STALE_TIMESTAMP, HEADER_RETRY_AFTER, HEADER_SERVER_TIME,
    HEADER_SIGNATURE, HTTP_GONE, HTTP_TOO_MANY_REQUESTS, HTTP_UNAUTHORIZED, HTTP_UNAVAILABLE,
    PATH_PUSH_SEND,
};
use super::dial::{now_ms, Endpoint};
use super::noise::Key32;
pub use super::push_body::{revoke_body, send_body, SendContent};
use super::push_constants::{
    ERROR_APNS_THROTTLED, ERROR_BAD_SIGNATURE, ERROR_MAINTENANCE, HTTP_BAD_GATEWAY, HTTP_INTERNAL,
    PATH_PUSH_REVOKE, PUSH_RETRY_BACKOFF_MS, PUSH_REVOKE_MAX_ATTEMPTS, PUSH_SEND_MAX_RETRIES,
    PUSH_SHORT_WAIT_MAX_SECS, PUSH_THROTTLED_WAIT_MAX_SECS,
};
use super::push_streak;
use super::sign::{decode_key, http_signature, mask, request_nonce};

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

/// 一次 send 的最终结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SendOutcome {
    Sent,
    /// 410 `handle_gone`：句柄已不存在，删本地句柄、不再给它发（§2.6 410 行）；
    /// 同一句柄连续 3 次 `bad_signature` 也归到这里（[`push_streak`]）。
    Gone,
    /// 本条通知放弃（已重试或按规范不重试）；带 HTTP 状态或错误码，供日志与结果展示。
    Dropped(String),
}

/// 一份待发的签名请求（中转的一个 POST 接口）。
struct Signed<'a> {
    base: &'a str,
    path: &'a str,
    key: Key32,
}

struct Reply {
    status: u16,
    retry_after: Option<u64>,
    server_time: Option<i64>,
    code: Option<String>,
}

fn header_number(response: &reqwest::Response, name: &str) -> Option<i64> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse().ok())
}

impl Signed<'_> {
    async fn post(&self, client: &reqwest::Client, body: Vec<u8>) -> Result<Reply, String> {
        let response = client
            .post(format!("{}{}", self.base, self.path))
            .header(reqwest::header::CONTENT_TYPE, CONTENT_TYPE_JSON)
            .header(
                HEADER_SIGNATURE,
                http_signature(&self.key, self.path, &body),
            )
            .body(body)
            .send()
            .await
            .map_err(|error| error.without_url().to_string())?;
        let status = response.status().as_u16();
        let retry_after =
            header_number(&response, HEADER_RETRY_AFTER).and_then(|secs| u64::try_from(secs).ok());
        let header_time = header_number(&response, HEADER_SERVER_TIME);
        let detail: ErrorBody = if response.status().is_success() {
            ErrorBody::default()
        } else {
            response.json().await.unwrap_or_default()
        };
        Ok(Reply {
            status,
            retry_after,
            server_time: detail.server_time.or(header_time),
            code: detail.error.map(|error| error.code),
        })
    }
}

/// 下一步：成功 / 失效 / 丢弃，或等一会儿再发一次（同时决定是否按服务器时间校时）。
enum Step {
    Done(SendOutcome),
    Retry(Duration),
    Resync(i64),
}

fn wait_within(retry_after: Option<u64>, max_secs: u64) -> Option<Duration> {
    retry_after
        .filter(|secs| *secs <= max_secs)
        .map(Duration::from_secs)
}

fn short_wait_or_drop(reply: &Reply, retried: bool, give_up: impl FnOnce() -> Step) -> Step {
    match wait_within(reply.retry_after, PUSH_SHORT_WAIT_MAX_SECS) {
        Some(wait) if !retried => Step::Retry(wait),
        _ => give_up(),
    }
}

/// §2.6 send 列的映射；`retried` 为真时所有"重试一次"都已用掉。
fn classify(reply: &Reply, retried: bool, resynced: bool) -> Step {
    let code = reply.code.as_deref().unwrap_or_default();
    let give_up = || Step::Done(SendOutcome::Dropped(format!("{} {code}", reply.status)));
    match reply.status {
        status if (200..300).contains(&status) => Step::Done(SendOutcome::Sent),
        HTTP_GONE => Step::Done(SendOutcome::Gone),
        HTTP_UNAUTHORIZED if code == ERROR_STALE_TIMESTAMP && !resynced => {
            reply.server_time.map_or_else(give_up, Step::Resync)
        }
        // 429 / maintenance：通知过时即无意义；只有中转重启这类秒级等待值得等一次。
        HTTP_TOO_MANY_REQUESTS => short_wait_or_drop(reply, retried, give_up),
        HTTP_UNAVAILABLE if code == ERROR_MAINTENANCE => {
            short_wait_or_drop(reply, retried, give_up)
        }
        HTTP_UNAVAILABLE if code == ERROR_APNS_THROTTLED && !retried => {
            match wait_within(reply.retry_after, PUSH_THROTTLED_WAIT_MAX_SECS) {
                Some(wait) => Step::Retry(wait),
                None => give_up(),
            }
        }
        HTTP_UNAVAILABLE if !retried => {
            match wait_within(reply.retry_after, PUSH_SHORT_WAIT_MAX_SECS) {
                Some(wait) => Step::Retry(wait),
                None => give_up(),
            }
        }
        HTTP_INTERNAL | HTTP_BAD_GATEWAY if !retried => {
            Step::Retry(Duration::from_millis(PUSH_RETRY_BACKOFF_MS))
        }
        _ => give_up(),
    }
}

/// 发一条已加密的通知。密文由 [`super::notify_crypto::encrypt_notice`] 产出。
pub async fn send(
    client: &reqwest::Client,
    base: &str,
    push_id: &str,
    push_secret: &str,
    content: SendContent<'_>,
) -> SendOutcome {
    let base = base.trim_end_matches('/');
    let Some(key) = decode_key(push_secret).filter(|_| Endpoint::parse(base).is_some()) else {
        return SendOutcome::Dropped("bad_handle".into());
    };
    let request = Signed {
        base,
        path: PATH_PUSH_SEND,
        key,
    };
    let handle = mask(push_id);
    let (mut offset_ms, mut retries, mut resynced) = (0_i64, 0_u32, false);
    loop {
        let body = send_body(push_id, content, now_ms() + offset_ms, &request_nonce());
        let retried = retries >= PUSH_SEND_MAX_RETRIES;
        let step = match request.post(client, body).await {
            Ok(reply) => {
                tracing::info!(%handle, status = reply.status, code = ?reply.code, "mobile relay push sent");
                match classify(&reply, retried, resynced) {
                    Step::Done(outcome) => {
                        let bad_signature = reply.status == HTTP_UNAUTHORIZED
                            && reply.code.as_deref() == Some(ERROR_BAD_SIGNATURE);
                        return push_streak::settle(push_id, outcome, bad_signature);
                    }
                    other => other,
                }
            }
            Err(error) if !retried => {
                tracing::warn!(%handle, %error, "mobile relay push network error; retrying once");
                Step::Retry(Duration::from_millis(PUSH_RETRY_BACKOFF_MS))
            }
            Err(error) => Step::Done(SendOutcome::Dropped(error)),
        };
        match step {
            Step::Done(outcome) => return outcome,
            Step::Retry(wait) => {
                retries += 1;
                tokio::time::sleep(wait).await;
            }
            Step::Resync(server_time) => {
                resynced = true;
                offset_ms = server_time - now_ms();
            }
        }
    }
}

/// 作废推送句柄（§2.3、§6.2 桌面移除手机）。验签通过即 200（幂等）；失败只记日志，返回是否成功。
pub async fn revoke_handle(
    client: &reqwest::Client,
    base: &str,
    push_id: &str,
    push_secret: &str,
    reason: &str,
) -> bool {
    let base = base.trim_end_matches('/');
    let Some(key) = decode_key(push_secret).filter(|_| Endpoint::parse(base).is_some()) else {
        return false;
    };
    let request = Signed {
        base,
        path: PATH_PUSH_REVOKE,
        key,
    };
    let handle = mask(push_id);
    let (mut offset_ms, mut resynced) = (0_i64, false);
    for attempt in 1..=PUSH_REVOKE_MAX_ATTEMPTS {
        let body = revoke_body(push_id, now_ms() + offset_ms, &request_nonce(), reason);
        let reply = match request.post(client, body).await {
            Ok(reply) => reply,
            Err(error) => {
                tracing::warn!(%handle, %error, "mobile relay push revoke network error");
                return false;
            }
        };
        match classify(&reply, false, resynced) {
            Step::Done(SendOutcome::Sent | SendOutcome::Gone) => {
                tracing::info!(%handle, "mobile relay push handle revoked");
                return true;
            }
            Step::Resync(server_time) => {
                resynced = true;
                offset_ms = server_time - now_ms();
            }
            Step::Retry(wait) if attempt < PUSH_REVOKE_MAX_ATTEMPTS => {
                tokio::time::sleep(wait).await;
            }
            _ => {
                tracing::warn!(%handle, status = reply.status, code = ?reply.code, "mobile relay push revoke failed");
                return false;
            }
        }
    }
    false
}

#[cfg(test)]
#[path = "push_send_tests.rs"]
mod tests;
