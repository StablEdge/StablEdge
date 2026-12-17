//! 云盘对象的元数据与内容下载（Storage API §5.11、§5.15），凭据来自宿主凭据 broker 的租约，
//! 与前端 `storageClient` 带同样的请求头。

use super::{codes, CloudOpenError};
use crate::commands::file_manager::cloud_drive::codes as drive_codes;
use crate::commands::file_manager::cloud_drive::download::fetch_attachment;
use crate::commands::file_manager::cloud_drive::redirect::RedirectPolicy;
use crate::commands::file_manager::cloud_drive::session::follow_client;
use crate::commands::file_manager::cloud_drive::stream::{write_response, StreamCodes};
use crate::credentials::{password_change_report, LeaseRequest};
use crate::state::AppState;
use serde::Deserialize;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

const STORAGE_PATH: &str = "/api/v1/storage";
pub(crate) const CLIENT_PLATFORM_HEADER: &str = "X-Client-Platform";
pub(crate) const CLIENT_PLATFORM: &str = "stabledge-desktop";
pub(crate) const DEVICE_HEADER: &str = "X-Device-Id";
/// Storage 信封的成功码（与前端 `STORAGE_CODE_OK` 一致）。
const STORAGE_CODE_OK: i64 = 0;
const OBJECT_KIND_FOLDER: &str = "folder";
const OBJECT_KIND_DOC: &str = "doc";
/// 原生文档没有扩展名时，服务端按 Markdown 交付（§5.15 `original`）。
const DOC_DEFAULT_EXT: &str = "md";
/// 下载可能持续几分钟：只限连接与单次读取的等待，不限总时长。
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const READ_TIMEOUT: Duration = Duration::from_secs(60);
/// 取租约时要求的最小剩余有效期。
const LEASE_MINIMUM_TTL_SECS: i64 = 60;

pub(crate) struct Session {
    pub(crate) client: reqwest::Client,
    pub(crate) base_url: String,
    pub(crate) token: String,
    pub(crate) device_id: String,
}

/// 服务端对象的元数据（只取需要的字段）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct RemoteObject {
    pub name: String,
    pub size_bytes: u64,
    /// 缓存版本：`updated_at|size_bytes`。
    pub revision: String,
}

#[derive(Deserialize)]
struct Envelope {
    code: i64,
    #[serde(default)]
    message: String,
    data: Option<ObjectData>,
}

#[derive(Deserialize)]
struct ObjectData {
    name: String,
    #[serde(default)]
    object_kind: String,
    #[serde(default)]
    is_dir: bool,
    #[serde(default)]
    size_bytes: u64,
    #[serde(default)]
    updated_at: Option<String>,
}

fn failed(message: impl Into<String>) -> CloudOpenError {
    CloudOpenError::new(codes::CLOUD_OPEN_FAILED, message)
}

pub(crate) async fn open_session(state: &AppState) -> Result<Session, CloudOpenError> {
    let lease = state
        .credential_broker
        .ensure_lease(LeaseRequest {
            minimum_ttl_secs: Some(LEASE_MINIMUM_TTL_SECS),
            ..Default::default()
        })
        .await
        .map_err(|e| {
            password_change_report::lease_command_error(&e)
                .unwrap_or_else(|| failed(format!("not signed in: {e}")))
        })?;
    // 不自动跟随：下载的 307 走 `fetch_attachment` 的白名单与 https 判定，和「下载」同一口径。
    let client = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .read_timeout(READ_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| failed(format!("http client: {e}")))?;
    Ok(Session {
        client,
        base_url: lease.backend_url.trim_end_matches('/').to_string(),
        token: lease.token,
        device_id: lease.device_uuid,
    })
}

impl Session {
    pub(crate) fn get(&self, url: String) -> reqwest::RequestBuilder {
        self.client
            .get(url)
            .bearer_auth(&self.token)
            .header(CLIENT_PLATFORM_HEADER, CLIENT_PLATFORM)
            .header(DEVICE_HEADER, &self.device_id)
    }
}

/// 把服务端对象数据转成缓存要用的元数据；目录返回 `None`。
fn to_remote(data: ObjectData) -> Option<RemoteObject> {
    if data.is_dir || data.object_kind == OBJECT_KIND_FOLDER {
        return None;
    }
    let has_ext = data
        .name
        .rsplit_once('.')
        .is_some_and(|(stem, _)| !stem.is_empty());
    let name = if data.object_kind == OBJECT_KIND_DOC && !has_ext {
        format!("{}.{DOC_DEFAULT_EXT}", data.name)
    } else {
        data.name
    };
    let revision = format!(
        "{}|{}",
        data.updated_at.unwrap_or_default(),
        data.size_bytes
    );
    Some(RemoteObject {
        name,
        size_bytes: data.size_bytes,
        revision,
    })
}

pub(super) async fn fetch_object(
    session: &Session,
    uuid: &str,
) -> Result<RemoteObject, CloudOpenError> {
    let url = format!("{}{STORAGE_PATH}/{uuid}", session.base_url);
    let response = session
        .get(url)
        .send()
        .await
        .map_err(|e| failed(format!("metadata request: {e}")))?;
    let status = response.status();
    let raw = response
        .text()
        .await
        .map_err(|e| failed(format!("metadata HTTP {status}: {e}")))?;
    if password_change_report::rejected(status.as_u16(), &raw) {
        return Err(password_change_report::command_error());
    }
    let envelope: Envelope =
        serde_json::from_str(&raw).map_err(|e| failed(format!("metadata HTTP {status}: {e}")))?;
    if !status.is_success() || envelope.code != STORAGE_CODE_OK {
        return Err(failed(format!(
            "metadata HTTP {status}, code={}: {}",
            envelope.code, envelope.message
        )));
    }
    let data = envelope
        .data
        .ok_or_else(|| failed("metadata response has no data"))?;
    to_remote(data).ok_or_else(|| CloudOpenError::validation("cloud folders cannot be opened"))
}

/// 流式下载到 `part`，每收到一块回调一次已收字节；超过 `max_bytes` 或被取消时删掉临时文件。
pub(super) async fn download(
    session: &Session,
    uuid: &str,
    part: &Path,
    max_bytes: u64,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(u64),
) -> Result<u64, CloudOpenError> {
    let result = stream_to_file(session, uuid, part, max_bytes, cancel, &mut on_progress).await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(part).await;
    }
    result
}

async fn stream_to_file(
    session: &Session,
    uuid: &str,
    part: &Path,
    max_bytes: u64,
    cancel: &AtomicBool,
    on_progress: &mut impl FnMut(u64),
) -> Result<u64, CloudOpenError> {
    let follow = follow_client().map_err(as_open_error)?;
    let response = fetch_attachment(session, &follow, &RedirectPolicy::from_deployment(), uuid)
        .await
        .map_err(as_open_error)?;
    write_response(response, part, max_bytes, cancel, STREAM_CODES, on_progress).await
}

/// 下载侧的通用失败换成本模块的码（前端按 `openWith.error.<code>` 出文案）；重定向拒绝、改密门禁等具名码原样保留。
pub(super) fn as_open_error(mut error: CloudOpenError) -> CloudOpenError {
    if error.code == drive_codes::CLOUD_DRIVE_DOWNLOAD_FAILED {
        error.code = codes::CLOUD_OPEN_FAILED.to_string();
    }
    error
}

const STREAM_CODES: StreamCodes = StreamCodes {
    failed: codes::CLOUD_OPEN_FAILED,
    too_large: codes::CLOUD_OPEN_TOO_LARGE,
    cancelled: codes::CLOUD_OPEN_CANCELLED,
};

#[cfg(test)]
pub(super) fn remote_for_tests(
    name: &str,
    kind: &str,
    size: u64,
    updated: Option<&str>,
) -> Option<RemoteObject> {
    to_remote(ObjectData {
        name: name.to_string(),
        object_kind: kind.to_string(),
        is_dir: kind == OBJECT_KIND_FOLDER,
        size_bytes: size,
        updated_at: updated.map(str::to_string),
    })
}
