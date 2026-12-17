//! 云盘文件下载到指定位置（§5.15 attachment，流式写盘）。
//!
//! 两个入口共用本文件：
//! - `command::cloud_drive_download`：前端「下载 / 另存为」，目标路径来自用户在系统对话框里的
//!   选择（或系统下载目录），不经 fs_guard；
//! - 网关 `/secure/cloud-drive/download`：目标路径先由 fs_guard 按对话工作区校验。
//!
//! 写盘先落 `.part` 再改名；失败、取消、超限都删掉临时文件。
//! 307：只跟随一跳、按 [`RedirectPolicy`] 放行、跟随请求不带任何凭据；签名过期（403）或跟随
//! 失败时重新向 UB 取一次新的 307（[`MAX_RESIGN_ATTEMPTS`]），签名 URL 不缓存、不写日志。

use super::codes;
use super::redirect::RedirectPolicy;
use super::stream::{write_response, StreamCodes};
use crate::commands::error::SerializableError;
use crate::commands::file_manager::cloud_open::fetch::Session;
use crate::commands::file_manager::cloud_open::{fetch_name_and_size, safe_file_name};
use crate::credentials::password_change_report;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

const STORAGE_PATH: &str = "/api/v1/storage";
/// 签名 URL 过期（403）或跟随失败后，重新向 UB 取新 307 的次数上限。
pub(crate) const MAX_RESIGN_ATTEMPTS: usize = 1;
const PART_SUFFIX: &str = ".part";
/// 目录下已有同名文件时追加 ` (n)` 的尝试上限。
const MAX_UNIQUE_NAME_ATTEMPTS: usize = 999;
const STREAM_CODES: StreamCodes = StreamCodes {
    failed: codes::CLOUD_DRIVE_DOWNLOAD_FAILED,
    too_large: codes::CLOUD_DRIVE_TOO_LARGE,
    cancelled: codes::CLOUD_DRIVE_CANCELLED,
};

/// 下载结果（命令与网关路由共用）。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CloudDriveDownloadResult {
    /// 写入的本机路径。
    pub path: String,
    /// 服务端文件名（已做本机安全化）。
    pub file_name: String,
    pub size_bytes: u64,
}

/// 下载前取到的对象元数据。
pub(crate) struct RemoteMeta {
    pub name: String,
    pub size_bytes: u64,
}

fn failed(message: impl Into<String>) -> SerializableError {
    SerializableError::new(codes::CLOUD_DRIVE_DOWNLOAD_FAILED, message)
}

/// 取元数据并做大小预检；目录报错。
pub(crate) async fn prepare(
    session: &Session,
    uuid: &str,
    max_bytes: u64,
) -> Result<RemoteMeta, SerializableError> {
    let (name, size_bytes) = fetch_name_and_size(session, uuid).await.map_err(|e| {
        if password_change_report::is_command_rejection(&e) {
            return e;
        }
        SerializableError::new(codes::CLOUD_DRIVE_DOWNLOAD_FAILED, e.message)
    })?;
    let remote = RemoteMeta { name, size_bytes };
    if remote.size_bytes > max_bytes {
        return Err(SerializableError::new(
            codes::CLOUD_DRIVE_TOO_LARGE,
            format!("file exceeds {max_bytes} bytes"),
        ));
    }
    Ok(remote)
}

/// 目标是已存在的目录时，在其下用服务端文件名（重名追加 ` (n)`）；否则就是文件路径本身。
pub(crate) fn target_path(dest: &Path, remote_name: &str) -> PathBuf {
    if !dest.is_dir() {
        return dest.to_path_buf();
    }
    let name = safe_file_name(remote_name);
    let first = dest.join(&name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem.to_string(), format!(".{ext}")),
        _ => (name.clone(), String::new()),
    };
    (1..=MAX_UNIQUE_NAME_ATTEMPTS)
        .map(|n| dest.join(format!("{stem} ({n}){ext}")))
        .find(|candidate| !candidate.exists())
        .unwrap_or(first)
}

/// 向 UB 取 attachment；200 直接返回，307 按白名单跟随一跳（不带凭据），403 / 跟随失败时重取。
pub(crate) async fn fetch_attachment(
    session: &Session,
    follow: &reqwest::Client,
    policy: &RedirectPolicy,
    uuid: &str,
) -> Result<reqwest::Response, SerializableError> {
    let url = format!(
        "{}{STORAGE_PATH}?object_uuid={uuid}&disposition=attachment",
        session.base_url
    );
    let mut last_error = failed("download not attempted");
    for _ in 0..=MAX_RESIGN_ATTEMPTS {
        let response = session
            .get(url.clone())
            .send()
            .await
            .map_err(|e| failed(format!("download request: {}", e.without_url())))?;
        let status = response.status();
        if status.is_success() {
            return Ok(response);
        }
        if !status.is_redirection() {
            let gate = password_change_report::command_error_from(response).await;
            return Err(gate.unwrap_or_else(|| failed(format!("download HTTP {status}"))));
        }
        let location = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| response.url().join(value).ok())
            .ok_or_else(|| {
                SerializableError::new(
                    codes::CLOUD_DRIVE_REDIRECT_BLOCKED,
                    "redirect without location",
                )
            })?;
        let host = location.host_str().unwrap_or_default().to_string();
        if let Err(code) = policy.check(&location) {
            tracing::warn!(%host, code, "cloud drive download: redirect rejected");
            return Err(SerializableError::new(
                code,
                format!("redirect to {host} rejected"),
            ));
        }
        match follow.get(location).send().await {
            Ok(signed) if signed.status().is_success() => return Ok(signed),
            Ok(signed) if signed.status().is_redirection() => {
                tracing::warn!(%host, "cloud drive download: second redirect rejected");
                return Err(SerializableError::new(
                    codes::CLOUD_DRIVE_REDIRECT_BLOCKED,
                    format!("second redirect from {host} rejected"),
                ));
            }
            Ok(signed) => {
                tracing::warn!(%host, status = %signed.status(), "cloud drive download: signed url failed");
                last_error = failed(format!("signed download HTTP {}", signed.status()));
            }
            Err(error) => {
                tracing::warn!(%host, "cloud drive download: signed url transport failed");
                last_error = failed(format!("signed download: {}", error.without_url()));
            }
        }
    }
    Err(last_error)
}

/// 流式下载到 `target`（先写 `.part` 再改名，已存在则覆盖）；返回写入的字节数。
pub(crate) async fn download_object(
    session: &Session,
    policy: &RedirectPolicy,
    uuid: &str,
    target: &Path,
    max_bytes: u64,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(u64),
) -> Result<u64, SerializableError> {
    let follow = super::session::follow_client()?;
    let response = fetch_attachment(session, &follow, policy, uuid).await?;
    if let Some(parent) = target.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| failed(format!("create dir: {e}")))?;
    }
    let mut part_name = target.file_name().unwrap_or_default().to_os_string();
    part_name.push(PART_SUFFIX);
    let part = target.with_file_name(part_name);
    let result = write_response(
        response,
        &part,
        max_bytes,
        cancel,
        STREAM_CODES,
        &mut on_progress,
    )
    .await;
    let received = match result {
        Ok(received) => received,
        Err(error) => {
            let _ = tokio::fs::remove_file(&part).await;
            return Err(error);
        }
    };
    if let Err(error) = tokio::fs::rename(&part, target).await {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(failed(format!("commit file: {error}")));
    }
    Ok(received)
}

/// 返回给模型和前端的路径去掉 `\\?\` 前缀（规范化后的工作区根常带它），其它工具和用户看到的是普通路径。
pub(crate) fn result_for(target: &Path, size_bytes: u64) -> CloudDriveDownloadResult {
    let shown = crate::runtime_bin::strip_verbatim_prefix(target.to_path_buf());
    CloudDriveDownloadResult {
        path: shown.to_string_lossy().into_owned(),
        file_name: target
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        size_bytes,
    }
}

#[cfg(all(test, windows))]
mod result_path_tests {
    use super::result_for;
    use std::path::Path;

    #[test]
    fn result_path_drops_verbatim_prefix() {
        let result = result_for(Path::new(r"\\?\D:\ws\kb-test.md"), 7);
        assert_eq!(result.path, r"D:\ws\kb-test.md");
        assert_eq!(result.file_name, "kb-test.md");
        let unc = result_for(Path::new(r"\\?\UNC\srv\share\a.pdf"), 1);
        assert_eq!(unc.path, r"\\srv\share\a.pdf");
    }
}
