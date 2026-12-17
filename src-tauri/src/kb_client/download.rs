//! 云盘文件下载（`docs/手机随行配对方案.md` §6.18「云盘文件下载」，前端 `bridgeKbDownload.ts`）：
//! 先取元数据做目录与大小预检，再经 `cloud_drive::download::fetch_attachment` 取内容
//! （307 按部署白名单只跟随一跳、跟随请求不带凭据、签名过期重取一次），带上限读进内存。
//! 分块、sha256、`busy` 与作废时间是 mobile 下载流程的事，不在这里。
//!
//! 签名 URL 与 token 都不进日志和错误；拼 `Session` 用的 token 副本用完即清零。

use super::api;
use super::codes::{msg_file_too_large, MSG_FOLDER_DOWNLOAD};
use super::constants::{BYTES_PER_MB, DEFAULT_MIME, KB_MAX_DOWNLOAD_BYTES, KIND_FOLDER};
use super::error::{KbError, KbErrorKind};
use super::http::StorageHttp;
use crate::commands::error::SerializableError;
use crate::commands::file_manager::cloud_drive::codes::{
    CLOUD_DRIVE_REDIRECT_BLOCKED, CLOUD_DRIVE_REDIRECT_INSECURE,
};
use crate::commands::file_manager::cloud_drive::download::fetch_attachment;
use crate::commands::file_manager::cloud_drive::redirect::RedirectPolicy;
use crate::commands::file_manager::cloud_drive::session::follow_client;
use crate::commands::file_manager::cloud_open::fetch::Session;
use crate::credentials::password_change_report;
use crate::credentials::password_change_required::HOST_ERROR_MESSAGE;
use futures_util::StreamExt;
use std::fmt;
use zeroize::Zeroize;

/// 下载到的文件内容。`Debug` 只打名称、类型与长度，不打内容。
pub struct KbBlob {
    /// 云端文件名（未做本机安全化，手机自己处理）。
    pub name: String,
    /// `mime_type`，缺省 `application/octet-stream`。
    pub mime: String,
    pub bytes: Vec<u8>,
}

impl fmt::Debug for KbBlob {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("KbBlob")
            .field("name", &self.name)
            .field("mime", &self.mime)
            .field("len", &self.bytes.len())
            .finish()
    }
}

fn too_large() -> KbError {
    KbError::new(
        KbErrorKind::TooLarge,
        Some(msg_file_too_large(KB_MAX_DOWNLOAD_BYTES / BYTES_PER_MB)),
    )
}

fn limit() -> usize {
    usize::try_from(KB_MAX_DOWNLOAD_BYTES).unwrap_or(usize::MAX)
}

/// `fetch_attachment` 的失败：改密门禁 → forbidden；跳转被白名单拒绝是部署问题 → internal；
/// 其余（网络、签名 URL 失败、非 2xx）→ 云端暂时无法访问。message 可能带主机名，不下发。
fn attachment_error(error: SerializableError) -> KbError {
    tracing::warn!(code = %error.code, "kb download: attachment request failed");
    if password_change_report::is_command_rejection(&error) {
        return KbError::new(KbErrorKind::Forbidden, Some(HOST_ERROR_MESSAGE.to_string()));
    }
    match error.code.as_str() {
        CLOUD_DRIVE_REDIRECT_BLOCKED | CLOUD_DRIVE_REDIRECT_INSECURE => {
            KbError::new(KbErrorKind::Internal, None)
        }
        _ => KbError::unreachable(),
    }
}

async fn read_capped(response: reqwest::Response) -> Result<Vec<u8>, KbError> {
    let cap = limit();
    let hint = response
        .content_length()
        .and_then(|len| usize::try_from(len).ok())
        .unwrap_or_default();
    let mut bytes = Vec::with_capacity(hint.min(cap));
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| {
            tracing::warn!(
                timeout = error.is_timeout(),
                "kb download: content stream failed"
            );
            KbError::unreachable()
        })?;
        if bytes.len().saturating_add(chunk.len()) > cap {
            return Err(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

/// 取一个文件或原生文档（得到原文）的内容；目录 → `bad_request`，超过 20 MB → `too_large`。
pub(crate) async fn fetch_content(
    http: &StorageHttp,
    object_uuid: &str,
) -> Result<KbBlob, KbError> {
    let detail = api::object_detail(http, object_uuid).await?;
    if detail.is_dir || detail.object_kind == KIND_FOLDER {
        return Err(KbError::bad_request(MSG_FOLDER_DOWNLOAD));
    }
    if detail.size_bytes > KB_MAX_DOWNLOAD_BYTES {
        return Err(too_large());
    }
    let credential = http.credential().await?;
    let follow = follow_client().map_err(|_| KbError::new(KbErrorKind::Internal, None))?;
    let policy = RedirectPolicy::from_deployment();
    let mut session = Session {
        client: http.client().clone(),
        base_url: credential.base_url.clone(),
        token: credential.token.as_str().to_string(),
        device_id: credential.device_id.clone(),
    };
    let fetched = fetch_attachment(&session, &follow, &policy, object_uuid).await;
    session.token.zeroize();
    let bytes = read_capped(fetched.map_err(attachment_error)?).await?;
    let mime = detail
        .mime_type
        .filter(|mime| !mime.is_empty())
        .unwrap_or_else(|| DEFAULT_MIME.to_string());
    Ok(KbBlob {
        name: detail.name,
        mime,
        bytes,
    })
}
