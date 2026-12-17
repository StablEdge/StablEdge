//! 上传与替换的 HTTP 传输：§5.4 单次 / 分片续传、§5.12 整份流式 PATCH。
//!
//! 凭据与请求头只来自 [`Session`]（`cloud_open::fetch` 的会话），这里不复制请求头常量的值。
//! 错误信息只写状态与服务端 `message`，不写令牌。

use super::{check_size, is_valid_object_uuid, CloudDriveUploadResult, UploadError};
use crate::commands::file_manager::cloud_open::fetch::{
    Session, CLIENT_PLATFORM, CLIENT_PLATFORM_HEADER, DEVICE_HEADER,
};
use crate::credentials::password_change_report;
use crate::media_types::media_type_for_extension;
use reqwest::multipart::{Form, Part};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::Path;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

const STORAGE_PATH: &str = "/api/v1/storage";
const UPLOAD_SUFFIX: &str = "/upload";
const IDEMPOTENCY_HEADER: &str = "Idempotency-Key";
/// 前缀 + 32 位 UUID，远低于服务端 160 字符上限。
const IDEMPOTENCY_PREFIX: &str = "stabledge-upload-";
const STORAGE_CODE_OK: i64 = 0;
const STATUS_COMPLETED: &str = "completed";
const STATUS_FINALIZING: &str = "finalizing";
const STATUS_UPLOADING: &str = "uploading";
const FORM_TRUE: &str = "true";
const HASH_BUFFER_BYTES: usize = 256 * 1024;
/// 扩展名不在表里时的分段类型，与 UB 缺省一致。
const FALLBACK_MEDIA_TYPE: &str = "application/octet-stream";
/// 最后一片之后服务端可能还在合并（`finalizing`）：按固定间隔查询进度。
const FINALIZE_POLL_ATTEMPTS: u32 = 30;
const FINALIZE_POLL_INTERVAL: Duration = Duration::from_secs(2);

mod field {
    pub const FILE: &str = "file";
    pub const FILE_HASH: &str = "file_hash";
    pub const PARENT_UUID: &str = "parent_uuid";
    pub const UPLOAD_ID: &str = "upload_id";
    pub const PART_NUMBER: &str = "part_number";
    pub const TOTAL_PARTS: &str = "total_parts";
    pub const TOTAL_SIZE: &str = "total_size";
    pub const CHUNK_HASH: &str = "chunk_hash";
    pub const UPLOAD_STATUS: &str = "upload_status";
    pub const STATUS: &str = "status";
    pub const OBJECT: &str = "object";
    pub const DEDUPLICATED: &str = "deduplicated";
}

#[derive(Deserialize)]
struct Envelope {
    code: i64,
    #[serde(default)]
    message: String,
    #[serde(default)]
    data: Option<Value>,
}

/// 分片计划：`(偏移, 长度)`，最后一片可小于 `chunk`。空文件没有分片。
pub(crate) fn plan_chunks(total: u64, chunk: u64) -> Vec<(u64, u64)> {
    let mut parts = Vec::new();
    let mut offset = 0;
    while offset < total {
        let len = chunk.min(total - offset);
        parts.push((offset, len));
        offset += len;
    }
    parts
}

fn authed(session: &Session, builder: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    builder
        .bearer_auth(&session.token)
        .header(CLIENT_PLATFORM_HEADER, CLIENT_PLATFORM)
        .header(DEVICE_HEADER, &session.device_id)
}

/// 发请求并解信封；非 2xx 或 `code != 0` 都按服务端拒绝返回（带状态与信封码）。
async fn send(builder: reqwest::RequestBuilder) -> Result<Value, UploadError> {
    let response = builder
        .send()
        .await
        .map_err(|e| UploadError::failed(format!("upload request: {e}")))?;
    let status = response.status();
    let raw = response.text().await.unwrap_or_default();
    if password_change_report::rejected(status.as_u16(), &raw) {
        return Err(UploadError::password_change_required(status.as_u16()));
    }
    let envelope: Option<Envelope> = serde_json::from_str(&raw).ok();
    match envelope {
        Some(env) if status.is_success() && env.code == STORAGE_CODE_OK => {
            Ok(env.data.unwrap_or(Value::Null))
        }
        other => {
            let message = other
                .as_ref()
                .map(|e| e.message.clone())
                .unwrap_or_default();
            Err(UploadError::rejected(
                status.as_u16(),
                other.map(|e| e.code),
                format!("storage HTTP {status}: {message}"),
            ))
        }
    }
}

async fn read_range(path: &Path, offset: u64, len: u64) -> Result<Vec<u8>, UploadError> {
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|e| UploadError::failed(format!("open source: {e}")))?;
    file.seek(std::io::SeekFrom::Start(offset))
        .await
        .map_err(|e| UploadError::failed(format!("seek source: {e}")))?;
    let len = usize::try_from(len).map_err(|_| UploadError::failed("chunk too large"))?;
    let mut buffer = vec![0u8; len];
    file.read_exact(&mut buffer)
        .await
        .map_err(|e| UploadError::failed(format!("read source: {e}")))?;
    Ok(buffer)
}

/// 整份文件的小写十六进制 SHA-256（流式，不整份读进内存）。
pub(crate) async fn file_sha256(path: &Path) -> Result<String, UploadError> {
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|e| UploadError::failed(format!("open source: {e}")))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; HASH_BUFFER_BYTES];
    loop {
        let read = file
            .read(&mut buffer)
            .await
            .map_err(|e| UploadError::failed(format!("read source: {e}")))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

pub(super) fn local_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default()
}

pub(super) async fn source_size(path: &Path) -> Result<u64, UploadError> {
    let size = tokio::fs::metadata(path)
        .await
        .map_err(|e| UploadError::failed(format!("stat source: {e}")))?
        .len();
    check_size(size)?;
    Ok(size)
}

/// UB 只认分段的 Content-Type、不按扩展名猜：不带就存成 octet-stream，预览时 PDF / 图片渲染不出来。
pub(super) fn part_media_type(file_name: &str) -> &'static str {
    Path::new(file_name)
        .extension()
        .and_then(|ext| ext.to_str())
        .and_then(media_type_for_extension)
        .unwrap_or(FALLBACK_MEDIA_TYPE)
}

fn typed_part(part: Part, file_name: &str) -> Result<Part, UploadError> {
    part.file_name(file_name.to_string())
        .mime_str(part_media_type(file_name))
        .map_err(|e| UploadError::failed(format!("part media type: {e}")))
}

fn file_part(bytes: Vec<u8>, file_name: &str) -> Result<Part, UploadError> {
    typed_part(Part::bytes(bytes), file_name)
}

/// `data.object` + `data.deduplicated` → 结果。
fn finished(path: &Path, size: u64, object: Option<Value>, data: &Value) -> CloudDriveUploadResult {
    CloudDriveUploadResult {
        path: path.to_string_lossy().to_string(),
        file_name: local_name(path),
        size_bytes: size,
        object,
        deduplicated: data
            .get(field::DEDUPLICATED)
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }
}

fn data_str<'a>(data: &'a Value, key: &str) -> Option<&'a str> {
    data.get(key).and_then(Value::as_str)
}

/// §5.4 上传到 `parent_uuid`（空表示根空间）：`size <= chunk` 单次上传，否则分片续传。
pub(crate) async fn upload_file(
    session: &Session,
    path: &Path,
    parent_uuid: Option<&str>,
    chunk: u64,
) -> Result<CloudDriveUploadResult, UploadError> {
    let size = source_size(path).await?;
    let name = local_name(path);
    let file_hash = file_sha256(path).await?;
    let url = format!("{}{STORAGE_PATH}{UPLOAD_SUFFIX}", session.base_url);
    let with_parent = |form: Form| match parent_uuid {
        Some(parent) => form.text(field::PARENT_UUID, parent.to_string()),
        None => form,
    };
    if size <= chunk {
        let bytes = read_range(path, 0, size).await?;
        let form = with_parent(
            Form::new()
                .part(field::FILE, file_part(bytes, &name)?)
                .text(field::FILE_HASH, file_hash),
        );
        let data = send(authed(session, session.client.post(&url)).multipart(form)).await?;
        return Ok(finished(
            path,
            size,
            data.get(field::OBJECT).cloned(),
            &data,
        ));
    }
    let key = format!("{IDEMPOTENCY_PREFIX}{}", uuid::Uuid::new_v4().simple());
    let plan = plan_chunks(size, chunk);
    let total_parts = plan.len();
    let mut upload_id: Option<String> = None;
    let mut last = Value::Null;
    for (index, (offset, len)) in plan.into_iter().enumerate() {
        let bytes = read_range(path, offset, len).await?;
        let chunk_hash = format!("{:x}", Sha256::digest(&bytes));
        let mut form = with_parent(
            Form::new()
                .part(field::FILE, file_part(bytes, &name)?)
                .text(field::FILE_HASH, file_hash.clone())
                .text(field::PART_NUMBER, (index + 1).to_string())
                .text(field::TOTAL_PARTS, total_parts.to_string())
                .text(field::TOTAL_SIZE, size.to_string())
                .text(field::CHUNK_HASH, chunk_hash),
        );
        if let Some(id) = &upload_id {
            form = form.text(field::UPLOAD_ID, id.clone());
        }
        let request = authed(session, session.client.post(&url)).header(IDEMPOTENCY_HEADER, &key);
        last = send(request.multipart(form)).await?;
        if upload_id.is_none() {
            let id = data_str(&last, field::UPLOAD_ID)
                .ok_or_else(|| UploadError::failed("first chunk response has no upload_id"))?;
            upload_id = Some(id.to_string());
        }
    }
    let upload_id = upload_id.unwrap_or_default();
    for _ in 0..FINALIZE_POLL_ATTEMPTS {
        match data_str(&last, field::STATUS) {
            Some(STATUS_COMPLETED) => {
                return Ok(finished(
                    path,
                    size,
                    last.get(field::OBJECT).cloned(),
                    &last,
                ))
            }
            Some(STATUS_FINALIZING) | Some(STATUS_UPLOADING) => {}
            other => {
                return Err(UploadError::failed(format!(
                    "upload ended with status {}",
                    other.unwrap_or("unknown")
                )))
            }
        }
        tokio::time::sleep(FINALIZE_POLL_INTERVAL).await;
        let form = Form::new()
            .text(field::UPLOAD_STATUS, FORM_TRUE)
            .text(field::UPLOAD_ID, upload_id.clone());
        let request = authed(session, session.client.post(&url)).header(IDEMPOTENCY_HEADER, &key);
        last = send(request.multipart(form)).await?;
    }
    Err(UploadError::failed("upload did not complete in time"))
}

/// §5.12 替换 `object_uuid` 的内容：整份流式 PATCH（服务端不支持分片替换）。
pub(crate) async fn replace_file(
    session: &Session,
    path: &Path,
    object_uuid: &str,
) -> Result<CloudDriveUploadResult, UploadError> {
    if !is_valid_object_uuid(object_uuid) {
        return Err(UploadError::failed("invalid object uuid"));
    }
    let size = source_size(path).await?;
    let file = tokio::fs::File::open(path)
        .await
        .map_err(|e| UploadError::failed(format!("open source: {e}")))?;
    let part = typed_part(
        Part::stream_with_length(reqwest::Body::from(file), size),
        &local_name(path),
    )?;
    let url = format!("{}{STORAGE_PATH}/{object_uuid}", session.base_url);
    let form = Form::new().part(field::FILE, part);
    let data = send(authed(session, session.client.patch(url)).multipart(form)).await?;
    Ok(finished(path, size, Some(data), &Value::Null))
}
