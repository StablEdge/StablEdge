//! 下载用的 Storage 会话：凭据与请求头同 `cloud_open::fetch::Session`（复用其 `get`），
//! 但 HTTP 客户端**关闭自动重定向**——307 由 [`super::redirect`] 判定后用无凭据客户端跟随。
//!
//! 不复用 `fetch::open_session`：它只接受 `AppState`（网关侧只有 `SecurityState`），且客户端
//! 会自动跟随重定向。

use super::codes;
use crate::commands::error::SerializableError;
use crate::commands::file_manager::cloud_open::fetch::Session;
use crate::credentials::{password_change_report, CredentialBroker, LeaseRequest};
use std::time::Duration;

/// 下载可能持续几分钟：只限连接与单次读取的等待，不限总时长。
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const READ_TIMEOUT: Duration = Duration::from_secs(60);
/// 取租约时要求的最小剩余有效期。
const LEASE_MINIMUM_TTL_SECS: i64 = 60;

fn no_redirect_client() -> Result<reqwest::Client, SerializableError> {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .read_timeout(READ_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| {
            SerializableError::new(
                codes::CLOUD_DRIVE_DOWNLOAD_FAILED,
                format!("http client: {e}"),
            )
        })
}

/// 跟随签名 URL 用的客户端：不设任何默认头、不跟随二次重定向。
pub(crate) fn follow_client() -> Result<reqwest::Client, SerializableError> {
    no_redirect_client()
}

pub(crate) async fn open(broker: &CredentialBroker) -> Result<Session, SerializableError> {
    let lease = broker
        .ensure_lease(LeaseRequest {
            minimum_ttl_secs: Some(LEASE_MINIMUM_TTL_SECS),
            ..Default::default()
        })
        .await
        .map_err(|e| {
            password_change_report::lease_command_error(&e).unwrap_or_else(|| {
                SerializableError::new(
                    codes::CLOUD_DRIVE_DOWNLOAD_FAILED,
                    format!("not signed in: {e}"),
                )
            })
        })?;
    Ok(Session {
        client: no_redirect_client()?,
        base_url: lease.backend_url.trim_end_matches('/').to_string(),
        token: lease.token,
        device_id: lease.device_uuid,
    })
}
